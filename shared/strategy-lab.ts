import { Decimal } from "decimal.js";
import { closedSessionBars } from "#desk/akshare";
import {
  planStatus,
  referenceBand,
  type DailyPlan,
  type PlanStock,
} from "#desk/daily-plan";
import { buyCapacity, capitalSplit } from "#desk/ledger";
import { marketRegime } from "#desk/market-regime";
import {
  protectionLine,
  riskAdjustedShares,
  stockIndividualGate,
} from "#desk/stock-risk";
import { tradeFee } from "#desk/trade-fees";
import { marketOpen } from "#desk/trading-schedule";
import { shDay, type Account, type Book, type Quote } from "#desk/types";

export const patterns = ["突破", "趋势回调", "支撑企稳"] as const;
export type Formation = (typeof patterns)[number];
export type LabInput = {
  quotes: Quote[];
  plan: DailyPlan | null;
  book: Book;
  account: Account;
  now: number;
};
const step = 300_000;
const barTime = (t: string) => Date.parse(t.replace(" ", "T") + "+08:00");
const aligned = (now: number) => Math.floor(now / step) * step;
function current(q: Quote, now: number) {
  const b = q.bars.at(-1);
  return (
    !!b &&
    !q.warnings.length &&
    b.v > 0 &&
    b.c === q.price &&
    Date.parse(q.at) === aligned(now) &&
    barTime(b.t) === Date.parse(q.at) &&
    closedSessionBars([b], now).length === 1
  );
}

// 形态只用截至此刻已收线的行情，资金与准入另行校验。
export function detectFormation(
  q: Quote,
  now = Date.now(),
): Formation | undefined {
  const { basis, ma, atr } = q;
  if (
    !marketOpen(now) ||
    !current(q, now) ||
    !basis ||
    q.indicatorDay !== shDay(now) ||
    basis.day !== q.previousDay ||
    basis.day >= shDay(now) ||
    !ma ||
    !atr ||
    atr <= 0
  )
    return;
  const status = planStatus("buy", basis, q, true, now);
  if (status === "已触发买入观察") return "突破";
  if (status !== "等待触发" || basis.close <= ma) return;
  const bars = q.bars.slice(-3);
  if (
    bars.length !== 3 ||
    closedSessionBars(bars, now).length !== 3 ||
    bars.some((b, i) => !b.v || barTime(b.t) !== aligned(now) - (2 - i) * step)
  )
    return;
  const a = bars[0]!,
    b = bars[1]!,
    c = bars[2]!;
  if (c.c <= c.o || c.c <= b.c || c.v < b.v * 0.8) return;
  // 冲高后回踩昨收附近，重新站上昨收且收复回落幅度的一半。
  if (
    a.h >= basis.close + atr * 0.5 &&
    a.h - b.l >= atr * 0.25 &&
    Math.abs(b.l - basis.close) <= atr * 0.35 &&
    b.c < a.c &&
    c.c >= Math.max(basis.close, (a.h + b.l) / 2)
  )
    return "趋势回调";
  // 两次测试昨低或 MA20 中较高的支撑，第二次低点不再下移。
  const support = Math.max(ma, basis.low);
  if (
    Math.abs(a.l - support) <= atr * 0.2 &&
    b.l >= a.l &&
    b.l <= support + atr * 0.2 &&
    c.l >= a.l &&
    c.c > Math.max(support, b.h)
  )
    return "支撑企稳";
}

export type LabGroup = "原突破" | "多策略";
type Intent = {
  code: string;
  name: string;
  pattern: Formation;
  at: number;
  low: number;
  high: number;
  qty: number;
  stop: number;
};
type Holding = {
  code: string;
  name: string;
  pattern: Formation;
  qty: number;
  stop: number;
  debit: number;
  opened: number;
  days: number;
  lastDay: string;
  exit?: { at: number; reason: string };
};
type Wallet = {
  group: LabGroup;
  cash: number;
  equity: number;
  peak: number;
  drawdown: number;
  orders: number;
  lastBuy?: string;
  pending?: Intent;
  positions: Holding[];
  status: string;
};
export type LabState = {
  start: number;
  capital: number;
  through: number;
  valuedAt: number;
  sessions: number;
  wallets: Wallet[];
};
export type LabEvent = {
  at: number;
  group: LabGroup;
  code: string;
  name: string;
  pattern: Formation;
  action: "待买" | "未成交" | "买入" | "待卖" | "卖出";
  reason: string;
  qty: number;
  stop: number;
  band?: [number, number];
  price?: number;
  fee?: number;
  net?: number;
};
function initialize(input: LabInput, at: number): LabState | undefined {
  const { account, book } = input;
  const capital = Decimal.min(
    account.cash,
    capitalSplit(account, book.settings.budget).remaining,
  )
    .toDP(2, Decimal.ROUND_DOWN)
    .toNumber();
  if (!(capital > 0)) return;
  const make = (group: LabGroup): Wallet => ({
    group,
    cash: capital,
    equity: capital,
    peak: capital,
    drawdown: 0,
    orders: 0,
    positions: [],
    status: "",
  });
  return {
    start: at,
    capital,
    through: 0,
    valuedAt: 0,
    sessions: 0,
    wallets: [make("原突破"), make("多策略")],
  };
}

type Rate = 0 | 0.25 | 0.5 | 1;
function admitted(
  input: LabInput,
  group: LabGroup,
  prices: Map<string, Quote>,
) {
  const p = input.plan,
    at = aligned(input.now),
    market = p?.marketTrend;
  if (
    !p ||
    !market ||
    p.reviewWarning ||
    p.marketWarning ||
    !(Date.parse(p.generated) <= at) ||
    !(market.ma > 0 && market.close > 0)
  )
    return [];
  const original = group === "原突破";
  const limit = original
    ? market.close >= market.ma
      ? 1
      : 0
    : marketRegime(market).labFactor;
  if (!limit) return [];
  const pool = original
    ? (p.baselineBuys ?? p.buys)
    : [...p.buys, ...(p.labCandidates ?? [])];
  const unique = new Set<string>();
  return pool.flatMap((item) => {
    const { code, basis, review } = item;
    const q = prices.get(code);
    if (
      !q?.basis ||
      unique.has(code) ||
      q.indicatorDay !== shDay(at) ||
      !q.atr ||
      basis.day !== q.previousDay ||
      basis.day !== q.basis.day ||
      basis.day >= shDay(at) ||
      basis.close !== q.basis.close ||
      basis.high !== q.basis.high ||
      basis.low !== q.basis.low ||
      (original && item.observeOnly) ||
      (input.book.settings.analyst === "codex" && !review) ||
      review?.verdict === "否决" ||
      review?.factor === 0 ||
      stockIndividualGate(
        market,
        basis.day,
        basis.close,
        q.ma,
        q.atr,
        q.dailyAmount,
        q.mom20,
      )
    )
      return [];
    unique.add(code);
    return [{ item, q, rate: Math.min(limit, review?.factor ?? 1) as Rate }];
  });
}

function shares(
  input: LabInput,
  wallet: Wallet,
  marks: Record<string, number>,
  intent: Intent,
  rate: Rate,
) {
  const {
    account,
    book: { settings },
  } = input;
  const positions = [
    ...account.positions,
    ...wallet.positions.map((p) => ({
      code: p.code,
      shares: p.qty,
      available: 0,
      cost: new Decimal(p.debit).div(p.qty).toString(),
    })),
  ];
  const available = {
    ...account,
    cash: Decimal.min(wallet.cash, account.cash).toString(),
    positions,
  };
  const qty = buyCapacity(
    available,
    intent.code,
    intent.high,
    marks,
    settings,
    rate,
  );
  return riskAdjustedShares(qty, intent.high, intent.stop, settings);
}
function signal(
  item: PlanStock,
  q: Quote,
  pattern: Formation,
  at: number,
): Intent | undefined {
  const { low, high } =
    pattern === "突破"
      ? referenceBand(item.basis, "buy")
      : {
          low: new Decimal(q.price)
            .times("0.995")
            .toDP(2, Decimal.ROUND_UP)
            .toNumber(),
          high: new Decimal(q.price)
            .times("1.005")
            .toDP(2, Decimal.ROUND_DOWN)
            .toNumber(),
        };
  const stop = pattern === "突破" ? item.stop : protectionLine(high, q.atr!);
  if (!stop || stop <= 0 || stop >= low) return;
  return {
    code: item.code,
    name: item.name,
    pattern,
    at,
    low,
    high,
    qty: 0,
    stop,
  };
}

// 收线信号不允许回填同一根。假设下一根收盘价向不利方向滑一分，并要求在真实波幅内。
function execution(q: Quote, sell: boolean) {
  const bar = q.bars.at(-1)!;
  const price = new Decimal(bar.c).plus(sell ? -0.01 : 0.01).toDP(2);
  if (bar.h <= bar.l || price.lt(bar.l) || price.gt(bar.h) || price.lte(0))
    return;
  return price;
}

function simulate(
  input: LabInput,
  wallet: Wallet,
  prices: Map<string, Quote>,
  events: LabEvent[],
  at: number,
) {
  const day = shDay(at),
    group = wallet.group;
  const choices = admitted(input, group, prices);
  const marks = Object.fromEntries(
    [...prices].map(([code, q]) => [code, q.price]),
  );
  function record(
    entry: Holding | Intent,
    action: LabEvent["action"],
    reason: string,
    price?: number,
    fee?: number,
    net?: number,
  ) {
    const { code, name, pattern, qty } = entry;
    events.push({
      at,
      group,
      code,
      name,
      pattern,
      qty,
      stop: entry.stop,
      band: "low" in entry ? [entry.low, entry.high] : undefined,
      action,
      reason,
      price,
      fee,
      net,
    });
  }
  wallet.positions = wallet.positions.filter((p) => {
    const q = prices.get(p.code);
    if (!q || shDay(p.opened) >= day) return true;
    if (p.lastDay !== day) {
      p.days++;
      p.lastDay = day;
    }
    if (p.exit && p.exit.at + step === at) {
      const price = execution(q, true);
      if (price) {
        const gross = price.times(p.qty),
          fee = tradeFee(gross, true),
          proceeds = gross.minus(fee);
        if (proceeds.plus(wallet.cash).gte(0)) {
          wallet.cash = proceeds.plus(wallet.cash).toNumber();
          wallet.orders++;
          record(
            p,
            "卖出",
            p.exit.reason,
            price.toNumber(),
            fee.toNumber(),
            proceeds.div(p.debit).minus(1).times(100).toDP(2).toNumber(),
          );
          return false;
        }
      }
    }
    // 离线时段不补成交。保护触发后若未成交，必须等下一次可验证收线继续尝试。
    if (p.exit || q.price <= p.stop || p.days >= 5) {
      const reason =
        p.exit?.reason ?? (q.price <= p.stop ? "触及保护线" : "观察期满");
      if (!p.exit) record(p, "待卖", reason);
      p.exit = { at, reason };
    }
    return true;
  });

  const pending = wallet.pending;
  if (pending) {
    delete wallet.pending;
    const valid = choices.find((c) => c.item.code === pending.code);
    const price = valid && execution(valid.q, false);
    let reason = "";
    if (at !== pending.at + step) reason = "未取得下一根有效收线";
    else if (!valid) reason = "行情或准入条件变化";
    else if (
      !price ||
      price.gt(pending.high) ||
      price.lt(pending.low) ||
      valid.q.price < pending.low ||
      valid.q.price > pending.high
    )
      reason = "超出价格区间或无法撮合";
    else if (shares(input, wallet, marks, pending, valid.rate) < pending.qty)
      reason = "可用资金或风险限额变化";
    else {
      const gross = price.times(pending.qty),
        fee = tradeFee(gross, false),
        debit = gross.plus(fee);
      if (debit.gt(wallet.cash)) reason = "模拟余额不足";
      else {
        wallet.cash = new Decimal(wallet.cash).minus(debit).toNumber();
        wallet.lastBuy = day;
        wallet.orders++;
        const { code, name, pattern, qty, stop } = pending;
        wallet.positions.push({
          code,
          name,
          pattern,
          qty,
          stop,
          debit: debit.toNumber(),
          opened: at,
          lastDay: day,
          days: 0,
        });
        record(
          pending,
          "买入",
          "下一根收线确认",
          price.toNumber(),
          fee.toNumber(),
        );
      }
    }
    if (reason) record(pending, "未成交", reason);
  }
  const trend = input.plan?.marketTrend;
  wallet.status =
    wallet.lastBuy === day
      ? "本日已有模拟买入"
      : !trend || input.plan?.reviewWarning || input.plan?.marketWarning
        ? "等待行情和预案复核完成"
        : group === "原突破" && trend.close < trend.ma
          ? "指数低于均线，原策略暂停新买入"
          : !marketRegime(trend).labFactor
            ? "大盘极弱或数据不全，暂停新买入"
            : !choices.length
              ? "等待合资格候选与有效行情"
              : "等待形态确认";
  if (wallet.lastBuy === day || !marketOpen(at + step)) return;
  for (const { item, q, rate } of choices) {
    if (wallet.positions.some((p) => p.code === item.code)) continue;
    const pattern = detectFormation(q, input.now);
    if (!pattern || (group === "原突破" && pattern !== "突破")) continue;
    const order = signal(item, q, pattern, at);
    if (!order) continue;
    order.qty = shares(input, wallet, marks, order, rate);
    if (!order.qty) {
      wallet.status = pattern + " · 超过资金或风险限额";
      continue;
    }
    wallet.pending = order;
    wallet.status = item.name + " · " + pattern + " · 等下一根收线";
    record(order, "待买", "等待下一根收线");
    break;
  }
}

/** 每个时点只用本轮有效报价，不从历史行情补造信号、成交或净值。 */
export function advanceLab(previous: LabState | undefined, input: LabInput) {
  const { now, book, quotes } = input;
  if (book.settings.feed !== "akshare" || !marketOpen(now)) return;
  const at = aligned(now);
  if (previous && previous.through >= at) return;
  const prices = new Map(
    quotes.filter((q) => current(q, now)).map((q) => [q.code, q] as const),
  );
  if (!prices.size) return;
  const state = previous ? structuredClone(previous) : initialize(input, at);
  if (!state) return;
  if (!state.through || shDay(state.through) !== shDay(at)) state.sessions++;
  state.through = at;
  const events: LabEvent[] = [];
  for (const wallet of state.wallets)
    simulate(input, wallet, prices, events, at);
  // 同步按市价估值。任一组缺持仓报价时，两边都保留上一个可对照的时点。
  if (
    state.wallets.every((w) => w.positions.every((p) => prices.has(p.code)))
  ) {
    for (const w of state.wallets) {
      w.equity = w.positions
        .reduce(
          (sum, p) =>
            sum.plus(new Decimal(prices.get(p.code)!.price).times(p.qty)),
          new Decimal(w.cash),
        )
        .toDP(2)
        .toNumber();
      w.peak = Math.max(w.equity, w.peak);
      w.drawdown = Math.min(w.drawdown, 100 * (w.equity / w.peak - 1));
    }
    state.valuedAt = at;
  }
  return { state, events };
}
