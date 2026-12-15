import assert from "node:assert/strict";
import test from "node:test";
import { netHistory, closedTradeStats } from "../shared/account-review.ts";
import type { Entry } from "../shared/types.ts";
const code = "601000",
  time = (d: number) => "2026-12-" + String(d).padStart(2, "0") + "T03:00:00Z";
const open: Entry = {
  type: "account",
  id: "a",
  at: time(1),
  account: {
    cash: "500",
    date: "2026-12-01",
    positions: [{ code, cost: "5", shares: 100, available: 100 }],
  },
};
function fill(
  d: number,
  side: "buy" | "sell",
  qty: number,
  price: string,
  idea?: string,
): Entry {
  return {
    id: "f" + d,
    type: "fill",
    at: time(d),
    fill: { at: time(d), side, qty, price, fee: "2", code, idea },
  };
}
test("净值按同日起算，资金校正和缺价不制造回撤", () => {
  const dates = [1, 2, 3, 4].map((d) => time(d).slice(0, 10));
  const quotes = Object.fromEntries(
    dates.map((day, i) => [day, { time: day + " 15:00:00", price: 5 - i }]),
  );
  const index = dates.map((day, i) => ({ day, close: 200 + i }));
  const original = netHistory([open], { [code]: quotes }, index, dates[0]!);
  assert.equal(original.curve.at(-1)?.account, 0.7);
  assert.ok(Math.abs(original.drawdown! - 30) < 1e-9);
  const updated = netHistory(
    [open, { ...open, at: time(3), cashOnly: true }],
    { [code]: quotes },
    index,
    dates[0]!,
  );
  assert.deepEqual(updated, original);
  const reset = netHistory(
    [open, { ...open, at: time(3) }],
    { [code]: quotes },
    index,
    dates[0]!,
  );
  assert.equal(reset.curve[0]?.day, dates[2]);
  assert.equal(reset.curve[0]?.index, 1);
  delete quotes[dates[2]!];
  assert.equal(
    netHistory([open], { [code]: quotes }, index, dates[0]!).drawdown,
    null,
  );
});

test("现金转入、转出与部分成交费用分开核算，账户净值连续", () => {
  const days = [1, 2, 3, 4].map((day) => time(day).slice(0, 10));
  const series = days.map((day) => ({ day, close: 4000 }));
  const quotes = Object.fromEntries(
    days.map((day) => [day, { time: day + " 15:00:00", price: 5 }]),
  );
  const deposit: Entry = {
    ...open,
    at: time(2),
    cashOnly: true,
    account: { ...open.account, cash: "1500" },
  };
  const sale = fill(2, "sell", 50, "5");
  const withdrawal: Entry = {
    ...open,
    at: time(3),
    cashOnly: true,
    account: { ...open.account, cash: "748" },
  };
  const result = netHistory(
    [open, deposit, sale, withdrawal],
    { [code]: quotes },
    series,
    days[0]!,
  );
  assert.deepEqual(
    result.curve.map((x) => x.account),
    [1, 0.999, 0.999, 0.999],
  );
});
test("卖出先扣快照仓，再按批次结算，按开仓关联归因", () => {
  const e = [
    open,
    fill(2, "buy", 200, "5", "id"),
    fill(3, "buy", 100, "5"),
    fill(4, "sell", 200, "6"),
  ];
  assert.equal(closedTradeStats(e).linked.count, 0);
  const stats = closedTradeStats([
    ...e,
    fill(5, "sell", 100, "6"),
    fill(6, "sell", 100, "4"),
  ]);
  assert.deepEqual(stats.linked, { count: 1, winRate: 100, ratio: null });
  assert.deepEqual(stats.manual, { count: 1, winRate: 0, ratio: null });
});
