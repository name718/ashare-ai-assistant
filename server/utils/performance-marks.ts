import { mergeSessions } from "../../shared/session-history";
import { get, put } from "./storage";
import type { Candle, DailySource } from "../../shared/types";
import type { Mark } from "../../shared/performance";
const key = (code: string) => "pnl-bars:" + code;
export function marks(code: string): Record<string, Mark> {
  return JSON.parse(get(key(code)) || "{}");
}

export function saveDailyMarks(
  code: string,
  bars: Candle[],
  official: Candle[],
  adjusted: Candle[],
  asOf: string,
  provider?: DailySource,
) {
  const previous = get(key(code)) || "{}";
  const saved = mergeSessions(
    JSON.parse(previous),
    bars,
    official,
    adjusted,
    asOf,
    provider,
  );
  const value = JSON.stringify(saved);
  if (value !== previous) put(key(code), value);
  return saved;
}
