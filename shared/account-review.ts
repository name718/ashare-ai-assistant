import { Decimal } from "decimal.js";
import { ledgerView, tradeSecond } from "#desk/ledger";
import { shDay, type Entry } from "#desk/types";
import type { History } from "./performance";

// 从最近一次账户校正或缺失收盘价后重设基准，外部资金变化不计入收益。
export function netHistory(
  entries: Entry[],
  history: History,
  index: { day: string; close: number }[],
  since: string,
) {
  let curve: { day: string; account: number; index: number }[] = [],
    initial = 0,
    market = 0,
    peak = 1,
    drawdown = 0;
  let previousDay = "";
  for (const row of index.filter((r) => r.day >= since)) {
    const known = entries.filter(
      (e) =>
        shDay(Date.parse(e.at)) <= row.day && (e.type === "account" || !e.void),
    );
    if (!known.length) continue;
    const account = ledgerView(known);
    const reset = known.some(
      (e) => e.type === "account" && shDay(Date.parse(e.at)) > previousDay,
    );
    previousDay = row.day;
    let equity = Number(account.cash);
    for (const p of account.positions) {
      const mark = history[p.code]?.[row.day];
      if (!mark?.time.endsWith("15:00:00")) {
        equity = NaN;
        break;
      }
      equity += mark.price * p.shares;
    }
    if (reset || !Number.isFinite(equity) || equity <= 0) {
      curve = [];
      initial = 0;
      drawdown = 0;
      peak = 1;
    }
    if (!Number.isFinite(equity) || equity <= 0) continue;
    if (!initial) {
      initial = equity;
      market = row.close;
    }
    const nav = equity / initial;
    peak = Math.max(peak, nav);
    drawdown = Math.max(drawdown, 100 * (1 - nav / peak));
    curve.push({ day: row.day, account: nav, index: row.close / market });
  }
  return { curve, drawdown: curve.length > 1 ? drawdown : null };
}

// 成交按买入批次 FIFO 配对。只在该批全部卖出时计数，快照导入的存量仓不参与归因。
export function closedTradeStats(
  entries: Entry[],
  since = "",
  through = "9999-12-31",
) {
  type Lot = {
    remaining: number;
    group: "linked" | "manual" | null;
    pnl: Decimal;
  };
  const positions = new Map<string, Lot[]>(),
    results: { linked: number[]; manual: number[] } = {
      linked: [],
      manual: [],
    };
  for (const e of [...entries].sort(
    (a, b) => tradeSecond(a.at) - tradeSecond(b.at),
  )) {
    if (e.type === "account") {
      if (e.cashOnly) continue;
      positions.clear();
      for (const p of e.account.positions)
        positions.set(p.code, [
          { remaining: p.shares, group: null, pnl: new Decimal(0) },
        ]);
      continue;
    }
    if (e.void) continue;
    const f = e.fill,
      lots = positions.get(f.code) ?? [];
    if (f.side === "buy") {
      lots.push({
        remaining: f.qty,
        group: f.idea ? "linked" : "manual",
        pnl: new Decimal(f.price).times(-f.qty).minus(f.fee),
      });
      positions.set(f.code, lots);
      continue;
    }
    let left = f.qty;
    const net = new Decimal(f.price).minus(new Decimal(f.fee).div(f.qty));
    while (left && lots.length) {
      const lot = lots[0]!,
        qty = Math.min(left, lot.remaining);
      lot.pnl = lot.pnl.plus(net.times(qty));
      left -= qty;
      lot.remaining -= qty;
      if (!lot.remaining) {
        if (
          lot.group &&
          shDay(Date.parse(e.at)) >= since &&
          shDay(Date.parse(e.at)) <= through
        )
          results[lot.group].push(lot.pnl.toDP(2).toNumber());
        lots.shift();
      }
    }
  }
  function stats(pnl: number[]) {
    const wins = pnl.filter((n) => n > 0),
      losses = pnl.filter((n) => n < 0);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    return {
      count: pnl.length,
      winRate: pnl.length ? (100 * wins.length) / pnl.length : null,
      ratio: wins.length && losses.length ? avg(wins) / -avg(losses) : null,
    };
  }
  return { linked: stats(results.linked), manual: stats(results.manual) };
}
