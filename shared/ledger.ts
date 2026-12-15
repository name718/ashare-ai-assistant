import { Decimal } from "decimal.js";
import type { Account, Entry, Settings } from "./types.ts";
// 券商回填时间精确到秒。同秒事件按登记顺序回放。
export const tradeSecond = (time: string) =>
  Math.floor(Date.parse(time) / 1000);

export function ledgerView(
  entries: Entry[],
  verifiedTradingDay?: string,
): Account {
  let cash = new Decimal(0),
    day = "";
  let holdings = new Map<
    string,
    { shares: number; available: number; basis: Decimal }
  >();
  function rollover(next: string) {
    if (day && next > day)
      for (const p of holdings.values()) p.available = p.shares;
    day = next;
  }
  for (const e of [...entries].sort(
    (a, b) => tradeSecond(a.at) - tradeSecond(b.at),
  )) {
    if (e.type === "fill" && e.void) continue;
    if (e.type === "account" && e.cashOnly) {
      // 出入金按增量回放，撤销较早的误录成交时仍保留真实转账。余额核对才使用绝对值。
      cash =
        e.cashDelta != null
          ? cash.plus(e.cashDelta)
          : new Decimal(e.account.cash);
      if (cash.isNegative())
        throw Error("回放到出金时余额不足，请先核对转账或成交");
      continue;
    }
    rollover(
      new Date(Date.parse(e.at) + 8 * 3600000).toISOString().slice(0, 10),
    );
    if (e.type === "account") {
      cash = new Decimal(e.account.cash);
      holdings = new Map(
        e.account.positions.map((p) => [
          p.code,
          {
            shares: p.shares,
            available: p.available,
            basis: new Decimal(p.cost).times(p.shares),
          },
        ]),
      );
      continue;
    }
    const f = e.fill,
      p = holdings.get(f.code) ?? {
        shares: 0,
        available: 0,
        basis: new Decimal(0),
      };
    const amount = new Decimal(f.price).times(f.qty).toDecimalPlaces(2);
    if (f.side === "buy") {
      const debit = amount.plus(f.fee);
      if (cash.lt(debit)) throw new Error("现金不足，请核对成交或先校正账户");
      cash = cash.minus(debit);
      p.basis = p.basis.plus(debit);
      p.shares += f.qty;
    } else {
      if (f.qty > p.available) throw new Error("成交数量超过该日期的可卖数量");
      cash = cash.plus(amount).minus(f.fee);
      if (cash.isNegative()) throw new Error("成交费用超过可用现金");
      p.basis = p.basis.times(p.shares - f.qty).div(p.shares);
      p.shares -= f.qty;
      p.available -= f.qty;
    }
    if (p.shares) holdings.set(f.code, p);
    else holdings.delete(f.code);
  }
  if (verifiedTradingDay && verifiedTradingDay > day)
    rollover(verifiedTradingDay);
  return {
    cash: cash.toFixed(2),
    date: day,
    positions: [...holdings].map(([code, p]) => ({
      code,
      shares: p.shares,
      available: p.available,
      cost: p.basis.div(p.shares).toFixed(6),
    })),
  };
}
// 与下单股数使用同一费用估算：5 元加成交额的 0.1%，向上取分。
export function estimatedDebit(shares: number, price: number) {
  return shares
    ? new Decimal(shares)
        .times(price)
        .times("1.001")
        .plus(5)
        .toDP(2, Decimal.ROUND_CEIL)
    : new Decimal(0);
}
export function affordableShares(money: Decimal.Value, price: number) {
  if (!(price > 0)) return 0;
  return Math.max(
    0,
    new Decimal(money)
      .minus(5)
      .div(new Decimal(price).times("1.001"))
      .div(100)
      .floor()
      .toNumber() * 100,
  );
}
export function simpleAmount(s: Settings) {
  return s.tradeAmount ?? s.single;
}
export function capitalSplit(account: Account, total: string) {
  const invested = account.positions.reduce(
    (sum, p) => sum.plus(new Decimal(p.cost).times(p.shares)),
    new Decimal(0),
  );
  const remaining = Decimal.max(0, new Decimal(total).minus(invested)).toDP(
    2,
    Decimal.ROUND_DOWN,
  );
  const tranche = new Decimal(total).div(5).toDP(2, Decimal.ROUND_DOWN);
  return {
    invested: invested.toFixed(2),
    remaining: remaining.toFixed(2),
    tranche: tranche.toFixed(2),
    allowance: Decimal.min(tranche, remaining).toFixed(2),
  };
}
// A completed buy consumes the opportunity based on the previous session, including after a restart.
export function trancheUsed(entries: Entry[], basisDay: string) {
  return entries.some(
    (e) =>
      e.type === "fill" &&
      !e.void &&
      e.fill.side === "buy" &&
      new Date(Date.parse(e.at) + 28800000).toISOString().slice(0, 10) >
        basisDay,
  );
}
export function buyCapacity(
  ac: Account,
  code: string,
  high: number,
  marks: Record<string, number>,
  limits: Settings,
  factor: 0 | 0.25 | 0.5 | 1 = 1,
) {
  return affordableShares(buyingPower(ac, code, marks, limits, factor), high);
}

export function buyingPower(
  ac: Account,
  code: string,
  marks: Record<string, number>,
  limits: Settings,
  factor: 0 | 0.25 | 0.5 | 1 = 1,
) {
  if (limits.budgetMode === "auto") {
    const split = capitalSplit(ac, limits.budget);
    return Decimal.min(
      ac.cash,
      split.remaining,
      new Decimal(split.tranche).times(factor),
    );
  }
  if (limits.budgetMode === "simple")
    return Decimal.min(
      ac.cash,
      new Decimal(simpleAmount(limits)).times(factor),
    );
  let total = new Decimal(0),
    own = new Decimal(0);
  for (const p of ac.positions) {
    const mark = marks[p.code];
    if (!mark || mark <= 0) return new Decimal(0);
    const val = new Decimal(mark).times(p.shares);
    total = total.plus(val);
    if (p.code === code) own = val;
  }
  const room = Decimal.min(
    new Decimal(ac.cash),
    new Decimal(limits.single).times(factor),
    new Decimal(limits.budget).minus(total),
    new Decimal(limits.perStock).minus(own),
  );
  return Decimal.max(0, room);
}
