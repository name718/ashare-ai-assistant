import { Decimal } from "decimal.js";
import { tradeFee } from "#desk/trade-fees";
import { shDay, type Candle } from "#desk/types";

export const pickPeriods = [1, 3, 5, 10] as const;
export type PickPeriod = (typeof pickPeriods)[number];

export type PickGroup =
  | "AI 通过"
  | "AI 警惕"
  | "AI 否决"
  | "弱市观察"
  | "规则通过"
  | "规则筛除";

export type PickSnapshot = {
  at: string;
  code: string;
  name: string;
  quoteAt: string;
  price: number;
  group: PickGroup;
  signal: "5 分钟突破" | "未见突破";
  decision: "买入预案" | "池内观察" | "潜力观察" | "防守观察" | "未入池";
  reason: string;
  blockedBy?: string;
  analyst: string;
  review?: { why: string; risk: string; abandon: string };
};

export type PickOutcome = {
  day: string;
  change: number;
  net: number;
};

export type PickProgress = {
  results: Partial<Record<PickPeriod, PickOutcome>>;
  adverse?: number;
  observed: number;
  missing?: string;
};

// 从记录后的下一个交易日开始，严格使用交易所日历。停牌或缺行情不能把下一根当作缺失日。
export function evaluatePick(
  sample: PickSnapshot,
  sessions: string[],
  raw: Candle[],
  adjusted: Candle[],
  now: number,
): PickProgress {
  const result: PickProgress = { results: {}, observed: 0 };
  const at = Date.parse(sample.at);
  const quoteAt = Date.parse(sample.quoteAt);
  if (
    !Number.isFinite(at) ||
    !Number.isFinite(quoteAt) ||
    !Number.isFinite(now) ||
    quoteAt > at ||
    at > now ||
    !Number.isFinite(sample.price) ||
    !(sample.price > 0)
  )
    return result;
  const baseDay = shDay(quoteAt);
  const close = (day: string) => day + " 15:00:00";
  const baseRaw = raw.find((b) => b.t === close(baseDay));
  const baseAdjusted = adjusted.find((b) => b.t === close(baseDay));
  if (
    !baseRaw ||
    !baseAdjusted ||
    ![baseRaw.c, baseAdjusted.c, baseRaw.v, baseAdjusted.v].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    Date.parse(baseDay + "T15:00:00+08:00") > now
  ) {
    result.missing = baseDay;
    return result;
  }
  // 同一批前复权价格比较，按记录时的原价折算每一手的双边交易成本。
  const adjustedEntry = new Decimal(sample.price)
    .times(baseAdjusted.c)
    .div(baseRaw.c);
  const gross = new Decimal(sample.price).times(100);
  const debit = gross.plus(tradeFee(gross, false));
  let prior = shDay(at);
  let low = 0;
  for (const day of sessions.slice(0, 10)) {
    const end = Date.parse(day + "T15:00:00+08:00");
    if (day <= prior || !Number.isFinite(end) || end > now) break;
    const bar = adjusted.find((b) => b.t === close(day));
    if (
      !bar ||
      ![bar.v, bar.c, bar.l, bar.h].every((n) => Number.isFinite(n) && n > 0) ||
      bar.l > bar.c ||
      bar.c > bar.h
    ) {
      result.missing = day;
      break;
    }
    prior = day;
    result.observed++;
    low = Math.min(
      low,
      new Decimal(bar.l).div(adjustedEntry).minus(1).times(100).toNumber(),
    );
    result.adverse = Number(low.toFixed(2));
    const n = result.observed;
    if (n !== 1 && n !== 3 && n !== 5 && n !== 10) continue;
    const ratio = new Decimal(bar.c).div(adjustedEntry);
    const credit = gross.times(ratio);
    result.results[n] = {
      day,
      change: ratio.minus(1).times(100).toDP(2).toNumber(),
      net: credit
        .minus(tradeFee(credit, true))
        .div(debit)
        .minus(1)
        .times(100)
        .toDP(2)
        .toNumber(),
    };
  }
  return result;
}
