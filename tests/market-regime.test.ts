import test from "node:test";
import { strict as assert } from "node:assert";
import { marketRegime, marketSummary, cappedFactor } from "#desk/market-regime";
import { buyRows, type PlanStock } from "#desk/daily-plan";
import { stockBuyGate } from "#desk/stock-risk";
import { defaults } from "#desk/types";
import { rotatePool } from "#svc/pool-refresh";

const day = "2026-12-11";
const index = (close: number, ma = 100) => ({ day, close, ma });

test("大盘四档按收盘日判定，均线下方只可模拟，缺数据两组都暂停", () => {
  for (const [price, label, real, lab] of [
    [101, "强势", 1, 1],
    [100.99, "震荡", 0.5, 0.5],
    [100, "震荡", 0.5, 0.5],
    [99.99, "震荡", 0, 0.5],
    [99, "震荡", 0, 0.5],
    [98.99, "弱势", 0, 0.25],
    [97, "极弱", 0, 0],
    [0, "待核对", 0, 0],
  ] as const) {
    const m = marketRegime(index(price));
    assert.deepEqual([m.label, m.factor, m.labFactor], [label, real, lab]);
  }
  assert.equal(marketRegime().factor, 0);
  assert.equal(marketRegime(index(NaN)).labFactor, 0);
  assert.match(
    marketSummary(index(3998.25, 4001.5375)),
    /震荡.*-0.08%.*暂停买入/,
  );
  assert.equal(
    stockBuyGate(index(101), "2026-12-10", 5, 4.9, 0.1, 1e9),
    "大盘数据待更新",
  );
  assert.equal(
    stockBuyGate(index(101, 0), day, 5, 4.9, 0.1, 1e9),
    "大盘数据待更新",
  );
});

test("市场和 AI 限额取较低者，实际现金和含费风险必须同时满足", () => {
  const item: PlanStock = {
    code: "600001",
    name: "测试",
    basis: { day, high: 4.8, low: 4.7, close: 4.78 },
    reason: "模拟",
    stop: 4.7,
  };
  const qty = (factor: 0 | 0.5 | 1, cash = "10000", riskLimit = "100") =>
    buyRows(
      [{ ...item, marketFactor: factor }],
      { cash, date: day, positions: [] },
      { ...defaults, budget: "10000", riskLimit },
      {},
    )[0]!.actualQty;
  assert.equal(qty(1), 400);
  assert.equal(qty(0.5), 200);
  assert.equal(qty(0.5, "500"), 100);
  assert.equal(qty(0.5, "400"), 0);
  assert.equal(qty(0.5, "10000", "10"), 0);
  assert.equal(qty(0), 0);
  assert.equal(cappedFactor(0.5, 0.5), 0.5);
  assert.equal(cappedFactor(1, 0), 0);
});

test("防守观察转回普通观察时保留首次入池时间和入池价", () => {
  const initial = {
    code: "600001",
    source: "Codex" as const,
    name: "测试",
    at: day,
    price: 4.8,
    reason: "初选",
    watch: "等收线",
  };
  const newer = { ...initial, at: "2026-12-14", price: 5 };
  const defensive = rotatePool([initial], [], 1, [
    {
      code: initial.code,
      decision: "eligible",
      reason: "观察",
      item: { ...newer, defensive: true },
    },
  ]);
  assert.deepEqual(defensive.pool, [{ ...initial, defensive: true }]);
  const recovered = rotatePool(defensive.pool, [], 1, [
    { code: initial.code, decision: "eligible", reason: "恢复", item: newer },
  ]);
  assert.deepEqual(recovered.pool, [initial]);
  assert.deepEqual(recovered.added, []);
});
