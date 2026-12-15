import test from "node:test";
import assert from "node:assert/strict";
import {
  analysisProfile,
  baseProfile,
  defaultCodex,
  profileName,
} from "#desk/codex";
import { reviewPlan } from "#svc/plan-review";

const intraday = { model: "gpt-5.6-luna", effort: "low" } as const;
const config = { ...defaultCodex, intraday };
const time = (hm: string) => Date.parse("2026-12-14T" + hm + ":00+08:00");

test("Codex 无覆盖时沿用 Astra Ultra，按北京时间区分盘中、午间和盘后", () => {
  assert.equal(profileName(baseProfile()), "GPT-6.3 Astra Ultra");
  assert.deepEqual(baseProfile(config), defaultCodex);
  for (const hm of ["09:05", "11:30", "12:35", "14:55", "15:15"])
    assert.deepEqual(analysisProfile(config, time(hm)), defaultCodex);
  for (const hm of ["09:30", "10:50", "13:00", "14:54"]) {
    assert.deepEqual(analysisProfile(config, time(hm)), intraday);
    assert.deepEqual(analysisProfile(undefined, time(hm)), defaultCodex);
  }
});

test("分批选股、持仓复核与跨批比较沿用同一模型和强度", async () => {
  const signals = Array.from({ length: 6 }, (_, i) => ({
    code: String(600000 + i),
    side: i === 5 ? ("sell" as const) : ("buy" as const),
    inPool: true,
    affordable: true,
    restriction: "",
  }));
  const calls: unknown[] = [];
  await reviewPlan(
    signals,
    { portfolio: [], limits: {}, allocationRule: "只取一只" },
    () => true,
    () => {},
    async (payload, _signal, _probe, _plan, profile) => {
      calls.push(profile);
      const rows = (payload as { signals: typeof signals }).signals;
      return rows.map((row) => ({
        code: row.code,
        action: row.side,
        reason: "测试",
        condition: "测试",
        review: {
          verdict: "通过",
          factor: 1,
          risk: "测试",
          why: "测试",
          abandon: "测试",
          concentration: "测试",
          evidenceIds: [],
        },
      }));
    },
    intraday,
  );
  assert.deepEqual(calls, [intraday, intraday, intraday]);
});
