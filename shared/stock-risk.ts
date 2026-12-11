import { Decimal } from "decimal.js";
import { wilderAtrSeries } from "#desk/indicators";
import type { Candle } from "./types.ts";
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
  if (!market || market.day !== day) return "大盘数据待更新";
  if (market.close < market.ma) return "大盘偏弱";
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

export function cashAtRisk(
  entry: number,
  stop: number | null | undefined,
  qty: number,
) {
  return stop != null && qty > 0
    ? new Decimal(entry).minus(stop).times(qty).toDP(2).toNumber()
    : null;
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
