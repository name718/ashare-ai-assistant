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
  // Gap-up > 3% above previous close should be blocked
  assert.equal(
    planStatus(
      "buy",
      basis,
      {
        ...q,
        bars: [
          {
            t: "2026-12-10 09:35:00",
            o: 5.15,
            h: 5.2,
            l: 5.0,
            c: 5.05,
            v: 100,
          },
          {
            t: "2026-12-10 10:05:00",
            o: 5.02,
            h: 5.05,
            l: 5.0,
            c: 5.01,
            v: 120,
          },
        ],
      } as Quote,
      true,
      now,
    ),
    "高开超3%不追",
  );
  // Thin volume breakout bar (< 80% of earlier intraday average) waits for volume confirmation
  assert.equal(
    planStatus(
      "buy",
      basis,
      {
        ...q,
        bars: [
          {
            t: "2026-12-10 09:35:00",
            o: 4.96,
            h: 4.99,
            l: 4.95,
            c: 4.98,
            v: 100,
          },
          {
            t: "2026-12-10 09:40:00",
            o: 4.98,
            h: 5.0,
            l: 4.97,
            c: 4.99,
            v: 100,
          },
          {
            t: "2026-12-10 10:05:00",
            o: 4.99,
            h: 5.02,
            l: 4.99,
            c: 5.01,
            v: 50,
          },
        ],
      } as Quote,
      true,
      now,
    ),
    "等待放量确认",
  );
});
