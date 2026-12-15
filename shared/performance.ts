import { Decimal } from "decimal.js";
import { shDay, type Candle, type Entry, type DailySource } from "#desk/types";
import { tradeSecond } from "#desk/ledger";

export type Mark = {
  time: string;
  price: number;
  prev?: number;
  daily?: Candle;
  adjusted?: Candle;
  adjustedAsOf?: string;
  dailySource?: DailySource | "分钟汇总";
};
export type History = Record<string, Record<string, Mark>>;
export type DayReturn = { day: string; value: number | null; note: string };
export type Performance = {
  days: DayReturn[];
  floating: number | null;
  asOf: string;
  warning: string;
};

export function performance(
  entries: Entry[],
  history: History,
  now = Date.now(),
): Performance {
  const today = shDay(now),
    start = shDay(now - 29 * 86400000);
  const events = entries
    .filter((e) => e.type === "account" || !e.void)
    .sort((a, b) => tradeSecond(a.at) - tradeSecond(b.at));
  const byDay = new Map<string, Entry[]>();
  for (const e of events) {
    const day = shDay(Date.parse(e.at));
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(e);
  }
  const dates = new Set(byDay.keys());
  for (const marks of Object.values(history))
    for (const d of Object.keys(marks)) if (d >= start) dates.add(d);
  const qty = new Map<string, number>();
  let opened = false;
  const days: DayReturn[] = [];
  for (const day of [...dates].sort()) {
    if (day > today) break;
    const sameDay = byDay.get(day) || [];
    const initial = new Map(qty);
    let flows = new Decimal(0),
      correction = false;
    for (const e of sameDay) {
      if (e.type === "account") {
        if (e.cashOnly && opened) continue;
        opened = true;
        correction = true;
        qty.clear();
        for (const p of e.account.positions) qty.set(p.code, p.shares);
      } else {
        const f = e.fill,
          delta = f.side === "buy" ? f.qty : -f.qty;
        qty.set(f.code, (qty.get(f.code) || 0) + delta);
        if (!qty.get(f.code)) qty.delete(f.code);
        flows = flows
          .minus(new Decimal(f.price).times(delta).toDecimalPlaces(2))
          .minus(f.fee);
      }
    }
    if (!opened || day < start) continue;
    if (correction) {
      days.push({
        day,
        value: null,
        note: "当日建账或校正，缺少可核对的期初基准",
      });
      continue;
    }
    if (
      !sameDay.some((e) => e.type === "fill") &&
      ![...qty.keys()].some((code) => history[code]?.[day])
    )
      continue;
    let note = "",
      at = "";
    for (const code of new Set([...initial.keys(), ...qty.keys()])) {
      const marks = history[code] || {},
        mark = marks[day];
      const before = initial.get(code) || 0,
        after = qty.get(code) || 0;
      if (before) {
        if (!mark?.prev) {
          note = "缺少可核对的前收盘价";
          break;
        }
        flows = flows.minus(new Decimal(mark.prev).times(before));
      }
      if (after) {
        if (!mark || (day !== today && !mark.time.endsWith("15:00:00"))) {
          note = "等待完整持仓行情";
          break;
        }
        if (at && at !== mark.time) {
          note = "等待各持仓报价对齐";
          break;
        }
        at = mark.time;
        if (
          sameDay.some(
            (e) =>
              e.type === "fill" &&
              e.fill.code === code &&
              Date.parse(e.at) >
                Date.parse(mark.time.replace(" ", "T") + "+08:00") &&
              !mark.time.endsWith("15:00:00"),
          )
        ) {
          note = "等待成交后的报价";
          break;
        }
        flows = flows.plus(new Decimal(mark.price).times(after));
      }
    }
    days.push({
      day,
      value: note ? null : flows.toDecimalPlaces(2).toNumber(),
      note:
        note ||
        (at
          ? at.slice(11, 16) + (at.endsWith("15:00:00") ? " 收盘" : " 估算")
          : "按已登记成交结算"),
    });
  }
  return { days: days.reverse(), floating: null, asOf: "", warning: "" };
}
