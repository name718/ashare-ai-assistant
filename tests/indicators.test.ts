import test from "node:test";
import assert from "node:assert/strict";
import {
  wilderAtr,
  relativeStrength,
  relativeVolume,
  trend,
} from "../shared/indicators.ts";
const bar = { t: "2026-12-09 10:00:00", o: 10, h: 11, l: 9, c: 10, v: 300 };
test("Wilder ATR 包含跳空并按周期平滑", () => {
  const bars = [
    bar,
    { ...bar, h: 15, l: 13, c: 14 },
    { ...bar, h: 15, l: 13, c: 14 },
    { ...bar, h: 18, l: 15, c: 16 },
  ];
  assert.equal(wilderAtr(bars, 2), 3.75);
  assert.equal(wilderAtr([bar]), null);
  assert.equal(trend([bar]), null);
});
test("同段相对量排除本日、未来、不同时间及重复日期", () => {
  const sample = [1, 2, 3, 4, 5].map((n) => ({
    ...bar,
    t: "2026-12-0" + n + " 10:00:00",
    v: 100,
  }));
  assert.equal(
    relativeVolume(bar, [
      ...sample,
      sample[0]!,
      bar,
      { ...bar, t: "2026-12-01 10:05:00", v: 3000 },
    ]),
    3,
  );
  assert.equal(relativeVolume(bar, sample.slice(2)), null);
  assert.equal(relativeStrength(110, 100, 110, 100), 0);
  assert.equal(relativeStrength(110, 0, 110, 100), null);
});
