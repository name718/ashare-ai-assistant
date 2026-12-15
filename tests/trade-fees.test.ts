import test from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { estimateSellBreakEven, tradeFee } from "../shared/trade-fees.ts";

test("唐山港 100 股成本 519.01 元，5.24 元仍亏，5.25 元可覆盖费用", () => {
  assert.equal(estimateSellBreakEven("5.1901", 100), 5.25);
  for (const [gross, net] of [
    ["524", "518.73"],
    ["525", "519.73"],
  ] as const) {
    const amount = new Decimal(gross);
    assert.equal(amount.minus(tradeFee(amount, true)).toFixed(2), net);
  }
  assert.equal(estimateSellBreakEven("5.1901", 200), 5.22);
  assert.equal(estimateSellBreakEven("5.1901", 1000), 5.2);
});

test("在最低佣金、佣金分界和比例佣金下，保本价均取最低可覆盖成本的一分", () => {
  for (const [cost, shares, expected] of [
    ["5.197349", 100, 5.25], // 按分记账后，净额恰好等于成本。
    ["5.197350", 100, 5.26],
    ["199.848", 100, 200], // 成交金额恰好两万元。
    ["1233.6217", 100, 1234.56],
    ["0.000001", 1, 5],
  ] as const) {
    const price = estimateSellBreakEven(cost, shares);
    assert.equal(price, expected);
    const basis = new Decimal(cost).times(shares).toDP(2);
    const net = (p: Decimal) => {
      const gross = p.times(shares);
      return gross.minus(tradeFee(gross, true));
    };
    assert.ok(net(new Decimal(price)).gte(basis));
    assert.ok(net(new Decimal(price).minus("0.01")).lt(basis));
  }
});

test("缺少有效成本或实际持股数时不估算", () => {
  for (const cost of ["", "0", "-3", "NaN", "Infinity", "待核对"])
    assert.equal(estimateSellBreakEven(cost, 100), null);
  for (const qty of [0, -1, 0.5, NaN, Infinity])
    assert.equal(estimateSellBreakEven("5.1901", qty), null);
});
