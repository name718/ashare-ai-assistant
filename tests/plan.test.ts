import test from "node:test";
import assert from "node:assert/strict";
import {
  buyRows,
  planStatus,
  reduceQuantity,
  referenceBand,
} from "../shared/daily-plan.ts";
import { defaults, type Quote } from "../shared/types.ts";
const basis = { day: "2026-12-09", low: 4.8, high: 5, close: 4.95 };
const p = { code: "600000", name: "浦发银行", reason: "观察", basis };
test("separate theoretical and cash-funded lots", () => {
  const rows = buyRows(
    [p],
    { cash: "0", positions: [], date: "" },
    { ...defaults, budgetMode: "simple" },
    {},
  );
  assert.equal(rows[0]?.actualQty, 0);
  assert.equal(rows[0]?.budgetQty, 500);
  assert.equal(reduceQuantity(100), 100);
  assert.equal(reduceQuantity(0), 0);
});
test("conditional prediction needs a fresh confirmed next-session candle", () => {
  const at = "2026-12-10T10:05:00+08:00",
    now = Date.parse(at) + 2000;
  const q = {
    at,
    price: 5.01,
    warnings: [],
    bars: [{ t: "2026-12-10 10:05:00", c: 5.01, v: 10 }],
    previousDay: basis.day,
  } as Quote;
  assert.equal(referenceBand(basis, "buy").low, 5.01);
  assert.equal(planStatus("buy", basis, q, true, now), "已触发买入观察");
  assert.equal(
    planStatus("buy", basis, q, true, now + 360000),
    "行情过期或已休市",
  );
  assert.equal(
    planStatus("buy", basis, { ...q, previousDay: undefined }, true, now),
    "参考已过期",
  );
});
