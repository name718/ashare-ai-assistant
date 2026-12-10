import type { Candle } from "./types";
export type ChartLevel = { name: string; price: number; color: string };
export function chartLevels(
  bars: Candle[],
  levels: ChartLevel[],
  band?: { low: number; high: number },
) {
  if (!bars.length)
    return {
      min: undefined,
      max: undefined,
      lines: [],
      outside: [],
      band: undefined,
      offBand: undefined,
    };
  const low = Math.min(...bars.map((b) => b.l)),
    high = Math.max(...bars.map((b) => b.h));
  const close = bars.at(-1)!.c,
    pad = Math.max(0.01, (high - low) * 0.1);
  const margin = Math.min(close * 0.03, Math.max(0.02, (high - low) * 0.5));
  const near = (p: number) => p >= low - margin && p <= high + margin;
  const lines = levels.filter((l) => near(l.price));
  const inBand = band && near(band.low) && near(band.high);
  const points = lines.map((l) => l.price);
  if (inBand) points.push(band.low, band.high);
  return {
    min: Math.max(0, Math.floor((Math.min(low, ...points) - pad) * 100) / 100),
    max: Math.ceil((Math.max(high, ...points) + pad) * 100) / 100,
    lines,
    outside: levels.filter((l) => !near(l.price)),
    band: inBand ? band : undefined,
    offBand: inBand ? undefined : band,
  };
}
