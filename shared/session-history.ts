import type { Candle, DailySource } from "./types";
import type { Mark } from "./performance";
import { dailyCandles } from "#desk/stock-risk";

// 日线负责收盘估值与指标；当天未收盘时，最新分钟线只更新盘中估值。
export function mergeSessions(
  saved: Record<string, Mark>,
  minutes: Candle[],
  official: Candle[],
  adjusted: Candle[] = [],
  asOf?: string,
  provider: DailySource = "腾讯日线",
) {
  const result = { ...saved };
  const apply = (bar: Candle, source: Mark["dailySource"]) => {
    const day = bar.t.slice(0, 10),
      old = result[day];
    if (
      (!source || source === "分钟汇总") &&
      old?.dailySource &&
      old.dailySource !== "分钟汇总"
    ) {
      if (
        source &&
        old.daily &&
        old.daily.amount == null &&
        bar.amount != null
      ) {
        result[day] = { ...old, daily: { ...old.daily, amount: bar.amount } };
      }
      return;
    }
    if (source && old?.daily?.amount != null && bar.amount == null) {
      bar = { ...bar, amount: old.daily.amount };
    }
    result[day] = {
      ...old,
      time: bar.t,
      price: bar.c,
      prev: old?.prev,
      daily: source ? bar : old?.daily,
      dailySource: source ?? old?.dailySource,
    };
  };
  for (const bar of minutes) {
    const old = result[bar.t.slice(0, 10)];
    if (!old || old.time <= bar.t) apply(bar, undefined);
  }
  for (const bar of dailyCandles(minutes)) apply(bar, "分钟汇总");
  for (const bar of official) apply(bar, provider);
  // 切换供应商或重拉同日序列时，不能将两套复权价混成一条均线。
  if (asOf && adjusted.length) {
    for (const [day, mark] of Object.entries(result)) {
      if (mark.adjustedAsOf === asOf)
        result[day] = { ...mark, adjusted: undefined, adjustedAsOf: undefined };
    }
  }
  for (const rows of [minutes, official]) {
    let prior: Candle | undefined;
    for (const b of rows) {
      const day = b.t.slice(0, 10);
      if (prior && !prior.t.startsWith(day) && prior.t.endsWith("15:00:00")) {
        const m = result[day]!;
        result[day] = { ...m, prev: result[prior.t.slice(0, 10)]!.price };
      }
      prior = b;
    }
  }
  if (asOf)
    for (const b of adjusted) {
      const day = b.t.slice(0, 10);
      if (result[day]?.daily)
        result[day] = { ...result[day]!, adjusted: b, adjustedAsOf: asOf };
    }
  return result;
}
