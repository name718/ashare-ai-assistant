import { test } from "node:test";
import assert from "node:assert/strict";
import { performance, type History } from "../shared/performance.ts";
import type { Entry } from "../shared/types.ts";
const code = "601000",
  day = "2026-12-10",
  now = Date.parse(day + "T16:00:00+08:00");
const base: Entry = {
  id: "a",
  type: "account",
  at: "2026-12-09T09:00:00Z",
  account: {
    date: "2026-12-09",
    cash: "5000",
    positions: [{ code, shares: 100, available: 100, cost: "5.1901" }],
  },
};
const marks: History = {
  [code]: { [day]: { time: day + " 15:00:00", price: 5.2, prev: 5.14 } },
};
function fill(side: "buy" | "sell", qty: number, price: string): Entry {
  return {
    id: "f",
    type: "fill",
    at: day + "T02:00:00Z",
    fill: { at: day + "T02:00:00Z", code, side, qty, price, fee: "1" },
  };
}
test("daily change uses previous close, initial snapshot has no daily PnL", () => {
  const r = performance([base], marks, now);
  assert.equal(r.days[0]?.value, 6);
  assert.equal(r.days[1]?.value, null);
});
test("registered buys, liquidations and fees, voids and corrections", () => {
  assert.equal(
    performance([base, fill("buy", 100, "5.15")], marks, now).days[0]?.value,
    10,
  );
  assert.equal(
    performance([base, fill("sell", 100, "5.10")], marks, now).days[0]?.value,
    -5,
  );
  assert.equal(
    performance(
      [base, { ...fill("sell", 100, "5.10"), void: true } as Entry],
      marks,
      now,
    ).days[0]?.value,
    6,
  );
  assert.equal(
    performance([base, { ...base, at: day + "T06:00:00Z" }], marks, now).days[0]
      ?.value,
    null,
  );
});
test("missing previous close stays unknown", () => {
  assert.equal(
    performance(
      [base],
      { [code]: { [day]: { time: day + " 15:00:00", price: 5.2 } } },
      now,
    ).days[0]?.value,
    null,
  );
});
test("入金不影响当日盈亏，休市日只更新现金不生成收益行", () => {
  const entries: Entry[] = [
    base,
    { ...base, at: day + "T02:00:00Z", cashOnly: true, cashDelta: "300" },
    { ...base, at: "2026-12-12T02:00:00Z", cashOnly: true, cashDelta: "-100" },
  ];
  const result = performance(
    entries,
    marks,
    Date.parse("2026-12-12T09:00:00Z"),
  );
  assert.deepEqual(
    result.days.map((r) => r.day),
    [day, "2026-12-09"],
  );
  assert.equal(result.days[0]?.value, 6);
});
