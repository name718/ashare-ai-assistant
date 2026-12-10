import test from "node:test";
import assert from "node:assert/strict";
import {
  ledgerView,
  buyCapacity,
  capitalSplit,
  trancheUsed,
  estimatedDebit,
  affordableShares,
} from "../shared/ledger.ts";
import { defaults, type Entry } from "../shared/types.ts";
const initial: Entry = {
  id: "a",
  at: "2026-12-08T01:30:00Z",
  type: "account",
  account: {
    date: "2026-12-08",
    cash: "10000",
    positions: [{ code: "600999", shares: 500, available: 500, cost: "10" }],
  },
};
function fill(
  side: "buy" | "sell",
  qty: number,
  price: string,
  at = "2026-12-08T02:00:00Z",
): Entry {
  return {
    id: side,
    at,
    type: "fill",
    fill: { side, qty, price, at, fee: "1.23", code: "600999" },
  };
}
test("登记部分成交只影响实际数量，均价与费用按十进制入账", () => {
  const ac = ledgerView([initial, fill("buy", 100, "9.80125")]);
  assert.equal(ac.cash, "9018.64");
  assert.deepEqual(ac.positions[0], {
    code: "600999",
    shares: 600,
    available: 500,
    cost: "9.968933",
  });
});
test("未收到下一交易日依据时保留可卖限制", () => {
  const rows = [initial, fill("buy", 100, "9.80")];
  assert.equal(ledgerView(rows).positions[0]!.available, 500);
  assert.equal(ledgerView(rows, "2026-12-09").positions[0]!.available, 600);
  assert.throws(() => ledgerView([...rows, fill("sell", 600, "10")]), /可卖/);
});
test("卖出及更正按事件重算，保留剩余成本", () => {
  const sale = fill("sell", 200, "10.05");
  const ac = ledgerView([initial, sale]);
  assert.equal(ac.cash, "12008.77");
  assert.equal(ac.positions[0]!.cost, "10.000000");
  if (sale.type === "fill") sale.void = true;
  assert.equal(ledgerView([initial, sale]).cash, "10000.00");
});
test("预算同时考虑整手、手续费、已有仓位及缺失报价", () => {
  const ac = ledgerView([initial]);
  assert.equal(
    buyCapacity(
      ac,
      "600999",
      10,
      { "600999": 10 },
      { ...defaults, budgetMode: "custom", single: "3000", perStock: "6100" },
    ),
    100,
  );
  assert.equal(
    buyCapacity(ac, "600999", 10, {}, { ...defaults, budgetMode: "custom" }),
    0,
  );
  assert.equal(
    buyCapacity(
      ac,
      "600999",
      10,
      { "600999": 10 },
      { ...defaults, budgetMode: "custom", budget: "5000" },
    ),
    0,
  );
});

test("简易预算按单笔和现金算整手，保留旧自定义配置", () => {
  const ac = ledgerView([initial]),
    cfg = {
      ...defaults,
      budgetMode: "simple" as const,
      budget: "1000",
      perStock: "100",
      single: "700",
      tradeAmount: "700",
    };
  assert.equal(buyCapacity(ac, "600999", 5.19, {}, cfg), 100);
  assert.equal(buyCapacity({ ...ac, cash: "0" }, "600999", 5.19, {}, cfg), 0);
  assert.equal(
    buyCapacity(
      ac,
      "600999",
      5.19,
      { "600999": 5.19 },
      { ...cfg, budgetMode: undefined },
    ),
    0,
  );
  assert.equal(affordableShares("524.51", 5.19), 0);
  assert.equal(affordableShares("524.52", 5.19), 100);
  assert.equal(estimatedDebit(100, 5.19).toNumber(), 524.52);
});

test("总投入按持仓成本占用，每次最多五分之一，还受实际现金和可用本金限制", () => {
  const s = {
    ...defaults,
    budgetMode: "auto" as const,
    budget: "10000",
    single: "700",
    perStock: "100",
  };
  const a = {
    date: "",
    cash: "9480.99",
    positions: [
      { code: "601000", shares: 100, available: 100, cost: "5.1901" },
    ],
  };
  assert.deepEqual(capitalSplit(a, s.budget), {
    invested: "519.01",
    remaining: "9480.99",
    tranche: "2000.00",
    allowance: "2000.00",
  });
  assert.equal(buyCapacity(a, "600999", 15.77, {}, s), 100);
  assert.equal(buyCapacity({ ...a, cash: "500" }, "600999", 15.77, {}, s), 0);
  assert.equal(buyCapacity(a, "600999", 25, {}, s), 0);
  assert.equal(
    buyCapacity(
      { ...a, positions: [{ ...a.positions[0]!, shares: 1900 }] },
      "600999",
      15.77,
      {},
      s,
    ),
    0,
  );
  const f = fill("buy", 100, "10");
  assert.equal(trancheUsed([f], "2026-12-07"), true);
  assert.equal(trancheUsed([f], "2026-12-08"), false);
  if (f.type === "fill") f.void = true;
  assert.equal(trancheUsed([f], "2026-12-07"), false);
});
