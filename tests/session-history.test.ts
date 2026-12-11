import assert from "node:assert/strict";
import test from "node:test";
import { mergeSessions } from "../shared/session-history.ts";
import { chartLevels } from "../shared/chart-levels.ts";
import type { Candle } from "../shared/types.ts";

const bar = (t: string, c = 5): Candle => ({
  t,
  c,
  h: c + 0.01,
  l: c - 0.01,
  o: c,
  v: 120,
});
test("分钟无成交额或历史太短时仍使用独立收盘日线，重复刷新不覆盖完整日线", () => {
  const daily = Array.from({ length: 24 }, (_, i) => ({
    ...bar("2026-11-" + String(i + 1).padStart(2, "0") + " 15:00:00"),
    amount: 110000000,
  }));
  const minutes = [bar("2026-11-24 15:00:00"), bar("2026-11-25 10:00:00", 5.2)];
  const saved = mergeSessions({}, minutes, daily);
  assert.equal(Object.values(saved).filter((m) => m.daily).length, 24);
  assert.equal(saved["2026-11-24"]!.daily?.amount, 110000000);
  assert.equal(saved["2026-11-25"]!.prev, 5);
  assert.equal(saved["2026-11-25"]!.daily, undefined);
  assert.deepEqual(mergeSessions(saved, minutes, []), saved);
});
test("远端买入区与持仓线显示标签，近端线参与轴范围，横盘也保留刻度", () => {
  const levels = [
    { name: "持仓保护线", price: 4.6, color: "" },
    { name: "持仓成本", price: 5.01, color: "" },
  ];
  const a = chartLevels([bar("2026-12-10 10:00:00")], levels, {
    low: 5.5,
    high: 5.6,
  });
  assert.equal(a.outside[0]?.name, "持仓保护线");
  assert.equal(a.lines[0]?.name, "持仓成本");
  assert.ok(a.min! > 4.6 && a.max! < 5.5);
  assert.ok(a.offBand);
  assert.equal(chartLevels([], levels).min, undefined);
});
test("备用日线优于分钟汇总，切源后不拼接不同复权序列", () => {
  const day = "2026-12-11",
    daily = [bar("2026-12-10 15:00:00"), bar(day + " 15:00:00")];
  const old = mergeSessions({}, [], daily, daily, day);
  const current = mergeSessions(
    old,
    [],
    daily,
    daily.slice(1),
    day,
    "新浪日线",
  );
  assert.equal(current["2026-12-10"]?.adjusted, undefined);
  assert.equal(current[day]?.dailySource, "新浪日线");
  assert.equal(
    mergeSessions(current, [bar(day + " 15:00:00", 7)], [])[day]?.price,
    5,
  );
});
