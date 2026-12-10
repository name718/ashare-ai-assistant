import type { Candle } from "./types.ts";

// Sina and Eastmoney label a five-minute candle by its closing time (Shanghai).
export function closedSessionBars(rows: Candle[], now = Date.now()): Candle[] {
  const unique = new Map<string, Candle>();
  for (const bar of rows) {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/.test(bar.t)) continue;
    const hour = Number(bar.t.slice(11, 13)),
      minute = Number(bar.t.slice(14, 16)),
      time = hour * 60 + minute;
    if (
      minute % 5 ||
      !((time > 570 && time <= 690) || (time > 780 && time <= 900))
    )
      continue;
    const end = Date.parse(bar.t.replace(" ", "T") + "+08:00");
    if (!Number.isFinite(end) || end > now) continue;
    if (
      ![bar.o, bar.h, bar.l, bar.c].every((n) => Number.isFinite(n) && n > 0) ||
      bar.l > Math.min(bar.o, bar.c) ||
      bar.h < Math.max(bar.o, bar.c) ||
      !Number.isFinite(bar.v) ||
      bar.v < 0
    )
      continue;
    unique.set(bar.t, bar);
  }
  return [...unique.values()].sort((a, b) => a.t.localeCompare(b.t));
}

export function researchSignals(bars: Candle[]) {
  const signals: {
    time: string;
    title: string;
    price: number;
    level: number;
  }[] = [];
  for (let i = 5; i < bars.length; i++) {
    const current = bars[i]!,
      prior = bars.slice(i - 5, i);
    if (!current.v || prior[0]!.t.slice(0, 10) !== current.t.slice(0, 10))
      continue;
    const high = Math.max(...prior.map((b) => b.h)),
      low = Math.min(...prior.map((b) => b.l));
    if (current.c > high || current.c < low)
      signals.push({
        time: current.t,
        title: current.c > high ? "收盘突破前五根高点" : "收盘跌破前五根低点",
        price: current.c,
        level: current.c > high ? high : low,
      });
  }
  return signals.reverse();
}
