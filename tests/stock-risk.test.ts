import test from "node:test";
import assert from "node:assert/strict";
import {
  cashAtRisk,
  riskAdjustedShares,
  riskBudget,
  dailyCandles,
  stockBuyGate,
} from "../shared/stock-risk.ts";
const index = { day: "2026-12-09", close: 101, ma: 100, mom20: 0.03 };
test("市场和个股使用同日已收线数据，缺量、缺波幅、追高或跑输指数只观察", () => {
  const check = (
    market = index,
    ma: number | null = 10,
    atr: number | null = 0.5,
    amount?: number,
    close = 10.5,
    stockMom20: number | null = 0.06,
  ) => stockBuyGate(market, index.day, close, ma, atr, amount, stockMom20);
  assert.equal(check(index, 10, 0.5, 1e8), "");
  assert.match(check({ ...index, close: 99 }, 10, 0.5, 1e8), /大盘偏弱/);
  assert.match(check({ ...index, day: "2026-12-08" }), /待更新/);
  assert.match(check(index, 11, 0.5, 1e8), /均线/);
  assert.match(check(index, 10, 0.5, 1e8, 10.9), /偏离20日均线超8%/);
  assert.match(check(index, 10, null, 1e8), /样本不足/);
  assert.match(check(index, 10, 0.5, 1e8 - 1), /不足1亿元/);
  assert.match(check(index, 10, 0.5, 1e8, 10.5, 0.02), /弱于沪深300/);
  assert.match(check(), /成交额待核对/);
  assert.equal(cashAtRisk(5.1, 4.8, 200), 70.5);
  assert.equal(cashAtRisk(5.1, null, 200), null);
});
test("仅汇总完整交易日成交额，缺失不得作为零填充", () => {
  const bars = Array.from({ length: 48 }, (_, i) => {
    const m = i < 24 ? 575 + i * 5 : 785 + (i - 24) * 5;
    return {
      t:
        index.day +
        " " +
        String(Math.floor(m / 60)).padStart(2, "0") +
        ":" +
        String(m % 60).padStart(2, "0") +
        ":00",
      o: 10,
      h: 12,
      l: 9,
      c: 11,
      v: 260,
      amount: 3200,
    };
  });
  assert.equal(dailyCandles(bars)[0]?.amount, 48 * 3200);
  assert.deepEqual(dailyCandles(bars.slice(1)), []);
  assert.equal(
    dailyCandles([{ ...bars[0]!, amount: undefined }, ...bars.slice(1)])[0]
      ?.amount,
    undefined,
  );
});

test("单笔风险包含双边费用，只能减少股数，缺少保护时不生成可买股数", () => {
  const auto = {
    budgetMode: "auto",
    budget: "10000",
  } as import("../shared/types.ts").Settings;
  assert.equal(riskBudget(auto), 100);
  assert.equal(cashAtRisk(5.19, 4.91, 100), 38.26);
  assert.equal(riskAdjustedShares(400, 5.19, 4.91, auto), 300);
  assert.equal(riskAdjustedShares(100, 5.19, 4.91, auto), 100);
  assert.equal(
    riskAdjustedShares(100, 5.19, 4.91, { ...auto, riskLimit: "38.25" }),
    0,
  );
  assert.equal(riskAdjustedShares(100, 5.19, null, auto), 0);
  assert.equal(
    riskAdjustedShares(200, 5.19, null, { ...auto, budgetMode: "simple" }),
    200,
  );
});
