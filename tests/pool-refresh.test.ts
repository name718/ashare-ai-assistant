import test from "node:test";
import assert from "node:assert/strict";
import {
  nextPoolRetry,
  poolDue,
  rotatePool,
  type PoolAssessment,
} from "#svc/pool-refresh";
import type { PoolItem } from "#desk/types";

function stock(code: string, source: PoolItem["source"] = "Codex"): PoolItem {
  return {
    code,
    source,
    name: code,
    at: "2026-12-09T02:00:00Z",
    price: 8,
    reason: "原始原因",
    watch: "观察",
  };
}
function eligible(
  code: string,
  score: number,
  priority = false,
): PoolAssessment {
  return {
    code,
    decision: "eligible",
    score,
    priority,
    item: stock(code),
    reason: "通过",
  };
}
const remove = (code: string): PoolAssessment => ({
  code,
  decision: "remove",
  reason: "预算不足一手",
});

test("按北京时间跟随盘前设置，晚开机补跑，当天不重复，周末跳过", () => {
  const due = (time: string, day?: string) =>
    poolDue(Date.parse("2026-12-11T" + time + ":00+08:00"), "09:05", day);
  assert.equal(due("09:04"), false);
  for (const time of ["09:05", "10:50", "12:30", "14:54"]) {
    assert.equal(due(time, "2026-12-10"), true);
    assert.equal(due(time, "2026-12-11"), false);
  }
  assert.equal(due("14:55"), false);
  assert.equal(
    poolDue(Date.parse("2026-12-11T09:05:00+08:00"), "09:18"),
    false,
  );
  assert.equal(
    poolDue(Date.parse("2026-12-12T10:50:00+08:00"), "09:05"),
    false,
  );
});

test("满池淘汰超预算与低排名，不动手动和持仓，不重复，不受每轮仅买一只影响", () => {
  const manual = stock("600001", "个人"),
    held = stock("600002");
  const old = [manual, held, stock("600519"), stock("600004")];
  const r = rotatePool(old, [held.code], 2, [
    remove(manual.code),
    remove(held.code),
    remove("600519"),
    eligible("600004", 0.5),
    eligible("600005", 0.8),
    eligible("600006", 0.1, true),
    eligible("600005", 0.8),
  ]);
  assert.deepEqual(
    r.pool.map((p) => p.code),
    ["600001", "600002", "600006", "600005"],
  );
  assert.equal(r.pool[0], manual);
  assert.equal(r.pool[1], held);
  assert.deepEqual(
    r.removed.map((p) => p.code),
    ["600519", "600004"],
  );
  assert.equal(r.added.length, 2);
  assert.equal(r.removed[0]?.reason, "预算不足一手");
});

test("缺行情保留原股，同分保留原加入时间和价格，没有合格候选允许空缺", () => {
  const old = [stock("600002"), stock("600003")];
  const pending = rotatePool(old, [], 2, [
    eligible("600003", 1),
    eligible("600001", 1),
  ]);
  assert.deepEqual(pending.pending, [old[0]]);
  assert.equal(pending.pool[1], old[1]);
  assert.deepEqual(pending.added, []);
  const empty = rotatePool(
    old,
    [],
    5,
    old.map((p) => remove(p.code)),
  );
  assert.deepEqual(empty.pool, []);
});
test("补刷只安排当日，收盘后按整点重试，晚间结束", () => {
  const at = (text: string) => Date.parse("2026-12-11T" + text + ":00+08:00");
  assert.equal(nextPoolRetry(at("09:05")), at("09:20"));
  assert.equal(nextPoolRetry(at("15:37")), at("16:00"));
  assert.equal(nextPoolRetry(at("16:00")), at("17:00"));
  assert.equal(nextPoolRetry(at("21:18")), at("22:00"));
  assert.equal(nextPoolRetry(at("22:00")), null);
  assert.equal(nextPoolRetry(Date.parse("2026-12-12T16:00:00+08:00")), null);
});
