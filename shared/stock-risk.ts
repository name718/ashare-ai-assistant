import { Decimal } from "decimal.js";
import { marketRegime } from "#desk/market-regime";
import { wilderAtrSeries } from "#desk/indicators";
import type { Candle, Quote, Settings } from "./types.ts";
import { tradeFee } from "#desk/trade-fees";
import type { Mark } from "./performance.ts";

export type MarketTrend = {
  source?: string;
  day: string;
  close: number;
  ma: number;
  mom20?: number | null;
};

// 输入为已去重、排序并收线的 5 分钟数据。半天的残缺历史不能充当日线。
export function dailyCandles(bars: Candle[]) {
  const sessions = new Map<string, Candle[]>();
  for (const bar of bars) {
    const day = bar.t.slice(0, 10);
    if (!sessions.has(day)) sessions.set(day, []);
    sessions.get(day)!.push(bar);
  }
  const result: Candle[] = [];
  for (const rows of sessions.values()) {
    if (rows.length !== 48 || !rows.some((r) => r.v > 0)) continue;
    const last = rows.at(-1)!;
    result.push({
      t: last.t,
      o: rows[0]!.o,
      c: last.c,
      h: Math.max(...rows.map((r) => r.h)),
      l: Math.min(...rows.map((r) => r.l)),
      v: rows.reduce((n, r) => n + r.v, 0),
      amount: rows.every(
        (r) => r.amount != null && Number.isFinite(r.amount) && r.amount >= 0,
      )
        ? rows.reduce((n, r) => n + r.amount!, 0)
        : undefined,
    });
  }
  return result;
}

export function stockBuyGate(
  market: MarketTrend | undefined,
  day: string,
  close: number,
  ma: number | null,
  atr: number | null,
  amount?: number,
  stockMom20?: number | null,
) {
  const regime = marketRegime(market);
  if (!market || market.day !== day || regime.deviation === null)
    return "大盘数据待更新";
  if (!regime.factor) return "大盘偏弱";
  return stockIndividualGate(market, day, close, ma, atr, amount, stockMom20);
}

export function stockIndividualGate(
  market: MarketTrend | undefined,
  day: string,
  close: number,
  ma: number | null,
  atr: number | null,
  amount?: number,
  stockMom20?: number | null,
) {
  if (!market || market.day !== day) return "大盘数据待更新";
  if (ma == null || !atr || atr <= 0) return "日线样本不足";
  if (close <= ma) return "个股未站上20日均线";
  if (close > ma * 1.08) return "偏离20日均线超8%不追高";
  if (amount == null) return "成交额待核对";
  if (amount < 100_000_000) return "日成交额不足1亿元";
  if (market.mom20 != null && stockMom20 != null && stockMom20 <= market.mom20)
    return "20日表现弱于沪深300";
  return "";
}

export function protectionLine(price: number, atr: number, multiple = 2) {
  if (!(price > 0 && atr > 0 && multiple > 0)) return null;
  const level = new Decimal(price)
    .minus(new Decimal(atr).times(multiple))
    .toDP(2, Decimal.ROUND_FLOOR);
  return level.gt(0) ? level.toNumber() : null;
}

export function planBuyRestriction(market: MarketTrend | undefined, q: Quote) {
  if (!q.basis || q.indicatorDay == null) return "日线样本不足";
  return stockBuyGate(
    market,
    q.basis.day,
    q.basis.close,
    q.ma,
    q.atr,
    q.dailyAmount,
    q.mom20,
  );
}

export function cashAtRisk(
  entry: number,
  stop: number | null | undefined,
  qty: number,
) {
  if (stop == null || qty <= 0 || entry <= 0 || stop <= 0) return null;
  const buy = new Decimal(entry).mul(qty);
  const sale = new Decimal(stop).mul(qty);
  return buy
    .minus(sale)
    .plus(tradeFee(buy, false))
    .plus(tradeFee(sale, true))
    .toDP(2)
    .toNumber();
}

export function riskBudget(settings: Settings) {
  if (settings.riskLimit) return Number(settings.riskLimit);
  return settings.budgetMode === "auto"
    ? new Decimal(settings.budget)
        .div(100)
        .toDP(2, Decimal.ROUND_DOWN)
        .toNumber()
    : null;
}

/** 买入按参考上沿和双边费用测算，股数只能在原资金上限内下调。 */
export function riskAdjustedShares(
  qty: number,
  high: number,
  stop: number | null | undefined,
  settings: Settings,
) {
  const limit = riskBudget(settings);
  if (limit == null || qty === 0) return qty;
  if (!stop || stop <= 0 || stop >= high) return 0;
  let lo = 0,
    hi = Math.floor(qty / 100);
  while (lo < hi) {
    const mid = Math.ceil((hi + lo) / 2);
    const loss = cashAtRisk(high, stop, mid * 100);
    if (loss != null && loss <= limit) lo = mid;
    else hi = mid - 1;
  }
  return lo * 100;
}

// 保留已完整收盘的日线。ATR 使用首 14 个 TR 初始化，随后按 Wilder 递推。
export function riskSessions(
  history: Record<string, Mark>,
  through: string,
  asOf?: string | null,
) {
  const rows = Object.entries(history)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([day, m]) => {
      const bar =
        asOf === undefined
          ? m.daily
          : asOf && m.adjustedAsOf === asOf
            ? m.adjusted
            : undefined;
      return day <= through && bar && m.daily
        ? [{ day, bar, factor: bar.c / m.daily.c }]
        : [];
    });
  const series = wilderAtrSeries(rows.map((r) => r.bar));
  return rows.map((r, i) => ({
    day: r.day,
    close: r.bar.c,
    factor: r.factor,
    atr: series[i] ?? null,
  }));
}
