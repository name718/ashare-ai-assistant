import type { Candle } from "./types.ts";
export function mean(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
export function trend(bars: Candle[], period = 20) {
  return bars.length < period
    ? null
    : mean(bars.slice(-period).map((b) => b.c));
}
export function wilderAtrSeries(bars: Candle[], n = 14) {
  let sum = 0,
    atr: number | null = null;
  return bars.map((b, i): number | null => {
    if (!i) return null;
    const prev = bars[i - 1]!.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
    if (atr != null) atr = (atr * (n - 1) + tr) / n;
    else {
      sum += tr;
      if (i === n) atr = sum / n;
    }
    return atr;
  });
}
export function wilderAtr(bars: Candle[], n = 14) {
  return wilderAtrSeries(bars, n).at(-1) ?? null;
}
export function relativeVolume(bar: Candle, history: Candle[]) {
  const days = new Map<string, number>();
  for (const b of history)
    if (
      b.t.slice(0, 10) < bar.t.slice(0, 10) &&
      b.t.slice(11, 16) === bar.t.slice(11, 16)
    )
      days.set(b.t.slice(0, 10), b.v);
  const sample = [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-20)
    .map(([, v]) => v);
  const avg = mean(sample);
  return sample.length >= 5 && avg > 0 ? bar.v / avg : null;
}
export function relativeStrength(
  price: number,
  prev: number,
  benchmark: number,
  benchmarkPrev: number,
) {
  return [price, prev, benchmark, benchmarkPrev].every(
    (n) => Number.isFinite(n) && n > 0,
  )
    ? price / prev / (benchmark / benchmarkPrev) - 1
    : null;
}
