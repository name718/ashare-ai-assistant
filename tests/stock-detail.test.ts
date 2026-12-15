import test from "node:test";
import assert from "node:assert/strict";
import {
  estimate,
  holdingProtection,
  remainingLots,
  sellReferences,
} from "../shared/stock-detail.ts";
import type { Entry, Quote } from "../shared/types.ts";
const code = "601000";
const buy: Entry = {
  type: "fill",
  id: "buy",
  at: "2026-12-09T02:00:00Z",
  fill: {
    code,
    side: "buy",
    qty: 200,
    price: "5.00",
    fee: "0",
    at: "2026-12-09T02:00:00Z",
  },
};
const hist = Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => {
    const d = "2026-11-" + String(i + 1).padStart(2, "0");
    return [
      d,
      {
        price: 5,
        time: d + " 15:00:00",
        prev: 4.95,
        daily: { t: d + " 15:00:00", h: 5.125, l: 4.875, o: 5, c: 5, v: 100 },
      },
    ];
  }),
);
const q = {
  code,
  at: "2026-12-10T02:05:00Z",
  previousDay: "2026-12-09",
  price: 4.5,
  bars: [{ v: 100 }],
  warnings: [],
} as Quote;
const now = Date.parse(q.at);
test("insufficient or future history is excluded", () => {
  assert.equal(estimate(hist, "2026-11-10"), null);
  assert.equal(estimate(hist, "2026-11-18")?.count, 18);
  assert.ok(
    Math.abs(estimate(hist, "2026-11-20")!.upper - (5 / 4.95 - 1) * 100) <
      0.0001,
  );
});
test("protection uses actual buy cost, respects T+1 and stays active until sold", () => {
  const next = sellReferences([buy], q, hist, 200, now)[0]!;
  assert.equal(next.target, 4.5);
  assert.equal(next.tradable, 200);
  assert.equal(next.reached, true);
  assert.equal(sellReferences([buy], q, hist, 0, now)[0]?.reached, false);
  assert.equal(
    sellReferences([buy], q, hist, 200, now + 400000)[0]?.reached,
    false,
  );
  assert.equal(
    sellReferences(
      [buy],
      { ...q, at: buy.at, previousDay: "2026-12-08" },
      hist,
      200,
      Date.parse(buy.at),
    )[0]?.tradable,
    0,
  );
  assert.equal(
    sellReferences(
      [buy],
      { ...q, previousDay: "2026-12-10", at: "2026-12-11T02:00:00Z" },
      hist,
      200,
      now,
    )[0]?.tradable,
    200,
  );
});
test("sells, corrections and voids reconcile actual quantities", () => {
  const sale: Entry = {
    ...buy,
    id: "s",
    at: q.at,
    fill: { ...buy.fill, side: "sell", qty: 100, at: q.at },
  };
  assert.equal(
    sellReferences([buy, sale], q, hist, 100, now)[0]?.tradable,
    100,
  );
  assert.equal(
    remainingLots([buy, { ...sale, void: true }], code)[0]?.qty,
    200,
  );
  assert.equal(
    remainingLots(
      [
        buy,
        {
          id: "a",
          type: "account",
          at: q.at,
          account: { cash: "0", positions: [], date: "2026-12-10" },
        },
      ],
      code,
    ).length,
    0,
  );
});
test("保护线次日才生效，收盘下跌不放宽，旧账缺少日线不编造价位", () => {
  const mark = (day: string, close: number) => ({
    price: close,
    time: day + " 15:00:00",
    daily: {
      t: day + " 15:00:00",
      o: close,
      h: close + 0.125,
      l: close - 0.125,
      c: close,
      v: 100,
    },
  });
  const history = { ...hist, "2026-12-10": mark("2026-12-10", 6) };
  const x = sellReferences([buy], q, history, 200, now)[0]!;
  assert.equal(x.target, 4.5);
  assert.ok(x.nextLine! > x.target!);
  assert.deepEqual(
    holdingProtection([x, { ...x, id: "another-lot", tradable: 100 }]),
    {
      protectionLevels: [{ price: 4.5, qty: 300 }],
      holdingStops: [4.5],
      protectionQty: 300,
    },
  );
  // +20% gain (5.0 -> 6.0) should tighten protection multiple to 1.2x ATR
  assert.equal(x.atrMultiple, 1.2);
  assert.equal(
    sellReferences(
      [buy],
      { ...q, at: "2026-12-11T07:00:00Z" },
      { ...history, "2026-12-11": mark("2026-12-11", 4) },
      200,
      now,
    )[0]?.nextLine,
    x.nextLine,
  );
  assert.equal(sellReferences([buy], q, {}, 200, now)[0]?.target, null);
});

test("两笔 50 股合并保护，跨档只在累计可卖整手时提醒，不提前卖出锁定股", () => {
  if (buy.type !== "fill") throw Error();
  const a = { ...buy, fill: { ...buy.fill, qty: 50 } };
  const b = { ...a, id: "b" };
  const merge = (last: Entry, price = 4.5) =>
    holdingProtection(
      sellReferences([a, last], { ...q, price }, hist, 100, now),
    );
  assert.deepEqual(merge(b).protectionLevels, [{ price: 4.5, qty: 100 }]);
  assert.equal(merge(b).protectionQty, 100);
  const c = { ...b, fill: { ...b.fill, price: "5.20" } };
  assert.equal(merge(c, 4.6).protectionQty, 0);
  assert.equal(merge(c).protectionQty, 100);
  assert.equal(
    merge({ ...b, at: q.at, fill: { ...b.fill, at: q.at } }).protectionQty,
    0,
  );
});
