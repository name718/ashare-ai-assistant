import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluatePick, type PickSnapshot } from "#desk/pick-tracking";

const sample: PickSnapshot = {
  at: "2026-12-11T07:01:00Z",
  quoteAt: "2026-12-11T07:00:00Z",
  code: "600011",
  name: "模拟股",
  group: "弱市观察",
  signal: "未见突破",
  decision: "潜力观察",
  price: 5,
  reason: "等待大盘恢复",
  analyst: "研究规则",
};
const sessions = [14, 15, 16, 17, 18, 21, 22, 23, 24, 25].map(
  (day) => "2026-12-" + day,
);
const candle = (day: string, c: number) => ({
  t: day + " 15:00:00",
  o: c,
  h: c + 0.25,
  l: c - 0.25,
  c,
  v: 500,
});
const raw = [candle("2026-12-11", 5)];
const adjusted = [
  candle("2026-12-11", 2.5),
  ...sessions.map((d, i) => candle(d, i === 4 ? 2.75 : 2.5)),
];
const end = Date.parse("2026-12-25T07:00:00Z");

test("同一批前复权行情消除除权跳空，按记录原价一手扣费", () => {
  const p = evaluatePick(sample, sessions, raw, adjusted, end);
  assert.equal(p.observed, 10);
  assert.equal(p.adverse, -10);
  assert.deepEqual(p.results[1], { day: "2026-12-14", change: 0, net: -2.03 });
  assert.deepEqual(p.results[3], { day: "2026-12-16", change: 0, net: -2.03 });
  assert.equal(p.results[5]?.change, 10);
  assert.equal(p.results[5]?.net, 7.86);
  assert.equal(p.results[10]?.change, 0);
});

test("盘中不能使用当天日线，行情或记录来自未来时不出结果", () => {
  const p = evaluatePick(sample, sessions, raw, adjusted, end - 1);
  assert.equal(p.observed, 9);
  assert.ok(p.results[5]);
  assert.equal(p.results[10], undefined);
  for (const copy of [
    { ...sample, quoteAt: "2026-12-11T07:05:00Z" },
    { ...sample, at: "2026-12-30T07:01:00Z" },
  ])
    assert.equal(evaluatePick(copy, sessions, raw, adjusted, end).observed, 0);
});

test("缺日、停牌或缺少前复权锚点时不能跳日", () => {
  for (const rows of [
    adjusted.filter((_, i) => i !== 3),
    adjusted.map((r, i) => (i === 3 ? { ...r, v: 0 } : r)),
  ]) {
    const p = evaluatePick(sample, sessions, raw, rows, end);
    assert.equal(p.observed, 2);
    assert.equal(p.missing, "2026-12-16");
    assert.ok(p.results[1]);
    assert.equal(p.results[3], undefined);
    assert.equal(p.results[5], undefined);
  }
  const p = evaluatePick(sample, sessions, [], adjusted, end);
  assert.equal(p.missing, "2026-12-11");
  assert.equal(p.observed, 0);
});

test("第 3 日收盘前不使用收盘价，异常复权锚点或无效成交量不出结果", () => {
  const time = Date.parse("2026-12-16T07:00:00Z");
  assert.equal(
    evaluatePick(sample, sessions, raw, adjusted, time - 1).results[3],
    undefined,
  );
  assert.equal(
    evaluatePick(sample, sessions, raw, adjusted, time).results[3]?.change,
    0,
  );
  for (const base of [
    { ...raw[0]!, v: 0 },
    { ...raw[0]!, c: Infinity },
  ])
    assert.equal(
      evaluatePick(sample, sessions, [base], adjusted, end).observed,
      0,
    );
});

test("旧库补算第 3 日，失败仍保留结果，拦截按首条原因汇总并剔除待验证样本", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guanshi-picks-"));
  process.env.ASHARE_DATA_DIR = dir;
  const { db } = await import("#desk/database");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let now = end;
  t.mock.method(Date, "now", () => now);
  db.exec(`CREATE TABLE pick_tracking (
  day TEXT NOT NULL, code TEXT NOT NULL, category TEXT NOT NULL, signal TEXT NOT NULL,
  snapshot TEXT NOT NULL, progress TEXT, nextCheck INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, code, category))`);
  const old = evaluatePick(sample, sessions, raw, adjusted, end);
  delete old.results[3];
  db.prepare("INSERT INTO pick_tracking VALUES (?,?,?,?,?,?,?,1)").run(
    "2026-12-11",
    sample.code,
    sample.group,
    sample.signal,
    JSON.stringify(sample),
    JSON.stringify(old),
    end + 1e9,
  );
  // 在临时库中只替换历史行情和交易日历，走完整的刷新、重试和分页查询。
  const fixture = `
 export const latestClosedDay=async()=>"2026-12-25";
 export const exchangeOpen=async at=>${JSON.stringify(sessions)}.includes(new Date(at).toISOString().slice(0,10));
 export async function loadDaily(code){
   if (code==="${sample.code}"&&Date.now()===${end}) throw Error("网络中断");
   return ${JSON.stringify({ raw, adjusted })};
 }`;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        context.parentURL?.endsWith("/server/utils/pick-tracking.ts") &&
        ["./akshare", "./trading-calendar"].includes(specifier)
      )
        return {
          url: "data:text/javascript," + encodeURIComponent(fixture),
          shortCircuit: true,
        };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { archivePicks, refreshPickResults, pickReport } = await import(
    "#svc/pick-tracking"
  );
  const blocked: PickSnapshot = {
    ...sample,
    code: "600012",
    decision: "防守观察",
    blockedBy: "大盘偏弱",
  };
  const pending = {
    ...blocked,
    code: "600013",
    at: new Date(now).toISOString(),
  };
  archivePicks([
    blocked,
    { ...blocked, price: 9, blockedBy: "新原因" },
    pending,
    {
      ...pending,
      group: "AI 通过",
      decision: "买入预案",
      blockedBy: undefined,
    },
  ]);
  await refreshPickResults();
  const all = pickReport(),
    only = pickReport(1, true);
  assert.equal(all.total, 4);
  assert.equal(only.total, 3);
  assert.equal(all.blocked, 3);
  assert.equal(
    only.groups.some((g) => g.label === "AI 通过"),
    false,
  );
  assert.equal(only.records.find((r) => r.code === blocked.code)?.price, 5);
  const group = only.reasons.find((g) => g.label === "大盘偏弱")!;
  assert.equal(group.total, 2);
  assert.deepEqual(group.periods[3], { count: 1, mean: -2.03, positive: 0 });
  assert.deepEqual(group.periods[5], { count: 1, mean: 7.86, positive: 1 });
  const legacy = () =>
    pickReport(1, true).records.find((r) => r.code === sample.code)!;
  assert.match(legacy().blocker!, /旧记录/);
  assert.equal(legacy().progress?.results[3], undefined);
  assert.equal(legacy().progress?.results[10]?.change, 0);
  assert.ok(legacy().progress?.missing);
  now += 31 * 60000;
  await refreshPickResults();
  assert.equal(legacy().progress?.results[3]?.day, "2026-12-16");
  assert.equal(legacy().progress?.missing, undefined);
  assert.equal(
    db.prepare("SELECT done FROM pick_tracking WHERE code=?").get(sample.code)
      ?.done,
    1,
  );
  archivePicks(
    Array.from({ length: 12 }, (_, i) => ({
      ...pending,
      code: String(600021 + i),
    })),
  );
  assert.equal(pickReport(2, true).records.length, 3);
  assert.equal(pickReport(2, true).blocked, 15);
});
