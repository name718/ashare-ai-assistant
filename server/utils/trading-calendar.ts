import { get, put } from "./storage";
import { parseCalendar, tradingClock } from "#desk/trading-schedule";
type Calendar = { checked: string; days: Record<string, boolean> };
type Month = {
  calendar: Calendar | null;
  retry: number;
  pending?: Promise<void>;
};
const months = new Map<string, Month>();
export async function exchangeOpen(at = Date.now()) {
  const { day, weekday } = tradingClock(at);
  if (weekday === 0 || weekday === 6) return false;
  const month = day.slice(0, 7),
    today = tradingClock().day;
  let state = months.get(month);
  if (!state) {
    state = {
      calendar: JSON.parse(get("exchangeCalendar/" + month) || "null"),
      retry: 0,
    };
    months.set(month, state);
  }
  const entry = state;
  if (
    entry.calendar?.checked !== today &&
    Date.now() >= entry.retry &&
    !entry.pending
  ) {
    entry.retry = Date.now() + 300000;
    entry.pending = (async () => {
      try {
        const res = await fetch(
          "https://www.szse.cn/api/report/exchange/onepersistenthour/monthList?month=" +
            month,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!res.ok) return;
        const days = parseCalendar(month, (await res.json()).data);
        const result = { checked: today, days };
        put("exchangeCalendar/" + month, JSON.stringify(result));
        entry.calendar = result;
      } catch {
        /* Use the last complete exchange calendar if the network drops. */
      }
    })().finally(() => {
      entry.pending = undefined;
    });
  }
  if (entry.pending) await entry.pending;
  return entry.calendar?.days[day] ?? null;
}

export async function priorTradingDay(day: string) {
  const noon = Date.parse(day + "T12:00:00+08:00");
  for (let n = 1; n <= 20; n++) {
    const time = noon - n * 86400000,
      open = await exchangeOpen(time);
    if (open == null) return null;
    if (open) return tradingClock(time).day;
  }
  return null;
}

export async function latestClosedDay(now = Date.now()) {
  const { day, minute } = tradingClock(now);
  if (minute >= 900) {
    const open = await exchangeOpen(now);
    if (open == null) return null;
    if (open) return day;
  }
  return priorTradingDay(day);
}
