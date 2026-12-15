import { notificationDefaults, minutesAt } from "#desk/notification-settings";
export function tradingClock(now = Date.now()) {
  const d = new Date(now + 8 * 3600000);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes(),
    day = d.toISOString().slice(0, 10),
    weekday = d.getUTCDay();
  const session =
    minute >= 570 && minute < 690
      ? "上午"
      : minute >= 780 && minute < 895
        ? "下午"
        : null;
  return { day, minute, weekday, session };
}
export function marketOpen(now: number) {
  const { weekday, session } = tradingClock(now);
  return weekday > 0 && weekday < 6 && session !== null;
}
/** 交易提醒只在产生行情的盯盘时段内有效。 */
export function tradeSignalExpiry(at: number, expires: number) {
  if (!Number.isFinite(at) || !Number.isFinite(expires) || expires <= at)
    return 0;
  const { day, weekday, session } = tradingClock(at);
  if (!session || weekday === 0 || weekday === 6) return 0;
  const close = session === "上午" ? "11:30" : "14:55";
  return Math.min(expires, Date.parse(day + "T" + close + ":00+08:00"));
}
export type ReportKind = "morning" | "close" | "week";
export function dueReports(
  now: number,
  prefs = notificationDefaults,
): ReportKind[] {
  const { minute, weekday } = tradingClock(now);
  if (weekday === 0 || weekday === 6) return [];
  if (prefs.morning && minute >= minutesAt(prefs.morningTime) && minute < 570)
    return ["morning"];
  const due: ReportKind[] = [];
  if (minute < 960) {
    if (prefs.close && minute >= minutesAt(prefs.closeTime)) due.push("close");
    if (prefs.week && weekday === 5 && minute >= minutesAt(prefs.weekTime))
      due.push("week");
  }
  return due;
}
export function reportExpiry(day: string, kind: ReportKind) {
  return Date.parse(
    day + (kind === "morning" ? "T09:30" : "T16:00") + ":00+08:00",
  );
}
export function parseCalendar(month: string, rows: unknown) {
  if (!Array.isArray(rows)) throw Error("未取得交易日历");
  const count = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0),
  ).getUTCDate();
  const days: Record<string, boolean> = {};
  for (const row of rows) {
    if (
      !row ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.jyrq) ||
      !row.jyrq.startsWith(month + "-") ||
      !["0", "1"].includes(row.jybz)
    )
      continue;
    days[row.jyrq] = row.jybz === "1";
  }
  for (let i = 1; i <= count; i++)
    if (days[month + "-" + String(i).padStart(2, "0")] === undefined)
      throw Error("交易日历不完整");
  return days;
}
