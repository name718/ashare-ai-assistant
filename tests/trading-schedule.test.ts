import { notificationDefaults } from "../shared/notification-settings.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  dueReports,
  tradingClock,
  parseCalendar,
  tradeSignalExpiry,
  reportExpiry,
} from "../shared/trading-schedule.ts";
const t = (s: string) => Date.parse(s + "+08:00");
test("到价提醒在午休或盯盘结束时失效，拒绝休市行情", () => {
  for (const [from, limit, expected] of [
    ["10:00", "10:06", "10:06"],
    ["11:25", "11:31", "11:30"],
    ["14:50", "14:56", "14:55"],
  ] as const) {
    const time = (s: string) => t("2026-12-11T" + s);
    assert.equal(tradeSignalExpiry(time(from), time(limit)), time(expected));
  }
  for (const at of [
    t("2026-12-11T11:30"),
    t("2026-12-11T14:55"),
    t("2026-12-12T10:00"),
    NaN,
  ])
    assert.equal(tradeSignalExpiry(at, at + 360000), 0);
});
test("北京交易时段与周报窗口，收盘后晚启动不补发", () => {
  for (const [time, want] of [
    ["09:04", []],
    ["09:05", ["morning"]],
    ["09:30", []],
    ["15:15", ["close"]],
    ["15:30", ["close", "week"]],
    ["16:00", []],
  ] as const)
    assert.deepEqual(dueReports(t("2026-12-11T" + time)), want);
  for (const time of ["11:30", "12:59", "14:55"])
    assert.equal(tradingClock(t("2026-12-11T" + time)).session, null);
  assert.equal(tradingClock(t("2026-12-11T13:00")).session, "下午");
  assert.deepEqual(dueReports(t("2026-12-12T15:30")), []);
  assert.equal(reportExpiry("2026-12-11", "morning"), t("2026-12-11T09:30"));
});
test("按完整交易所交易日历识别节假日和调休周末", () => {
  const days = Array.from({ length: 31 }, (_, i) => ({
    jyrq: "2026-10-" + String(i + 1).padStart(2, "0"),
    jybz: i === 7 ? "1" : "0",
  }));
  const cal = parseCalendar("2026-10", days);
  assert.equal(cal["2026-10-01"], false);
  assert.equal(cal["2026-10-08"], true);
  assert.equal(cal["2026-10-10"], false);
  assert.throws(() => parseCalendar("2026-10", days.slice(1)));
});

test("自选时间、分别关闭通知及补发窗口", () => {
  const prefs = {
    ...notificationDefaults,
    morningTime: "09:12",
    close: false,
    weekTime: "15:42",
  };
  const due = (at: string) => dueReports(t("2026-12-11T" + at), prefs);
  assert.deepEqual(due("09:11"), []);
  assert.deepEqual(due("09:12"), ["morning"]);
  assert.deepEqual(due("09:30"), []);
  assert.deepEqual(due("15:41"), []);
  assert.deepEqual(due("15:42"), ["week"]);
  assert.deepEqual(due("16:00"), []);
});
