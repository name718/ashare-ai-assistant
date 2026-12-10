import { strict as assert } from "node:assert";
import test from "node:test";
import { closedSessionBars, researchSignals } from "../shared/akshare.ts";
import type { Candle } from "../shared/types.ts";

function candle(time: string, close = 5.2, v = 300): Candle {
  return {
    t: "2026-12-09 " + time + ":00",
    o: 5.2,
    h: Math.max(5.21, close),
    l: Math.min(5.19, close),
    c: close,
    v,
  };
}

test("研究 K 线按北京时间收线、排序和去重，排除午休、未来和坏数据", () => {
  const bars = closedSessionBars(
    [
      candle("09:35"),
      candle("09:30"),
      candle("12:00"),
      candle("13:05"),
      candle("11:30"),
      candle("09:35", 5.22),
      candle("10:00", NaN),
    ],
    Date.parse("2026-12-09T13:04:59+08:00"),
  );
  assert.deepEqual(
    bars.map((x) => x.t.slice(11, 16)),
    ["09:35", "11:30"],
  );
  assert.equal(bars[0]?.c, 5.22);
});

test("收盘突破和跌破仅使用本交易日已结束的前五根，零量与相等不触发", () => {
  const prior = ["09:35", "09:40", "09:45", "09:50", "09:55"].map((t) =>
    candle(t),
  );
  assert.deepEqual(researchSignals([...prior, candle("10:00", 5.21)]), []);
  assert.deepEqual(researchSignals([...prior, candle("10:00", 5.22, 0)]), []);
  const signals = researchSignals([
    ...prior,
    candle("10:00", 5.22),
    candle("10:05", 5.17),
  ]);
  assert.deepEqual(
    signals.map((s) => s.level),
    [5.19, 5.21],
  );
  assert.equal(
    researchSignals([
      ...prior,
      { ...candle("09:35", 5.25), t: "2026-12-10 09:35:00" },
    ]).length,
    0,
  );
});
