import { strict as assert } from "node:assert";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceLab, detectFormation, type LabInput } from "#desk/strategy-lab";
import { defaults, type Candle, type Quote } from "#desk/types";

const basis = { day: "2026-12-11", close: 4.2, high: 4.25, low: 4.05 };
const iso = (day: number, clock: string) =>
  "2026-12-" + day + "T" + clock + ":00+08:00";
const candle = (day: number, clock: string, c: number): Candle => ({
  t: "2026-12-" + day + " " + clock + ":00",
  o: 4.2,
  h: Math.max(4.22, c + 0.02),
  l: Math.min(4.18, c - 0.02),
  c,
  v: 10000,
});
const item = {
  code: "600098",
  name: "测试",
  stop: 4.06,
  reason: "模拟候选",
  basis,
};
function frame(clock = "10:00", price = 4.27, day = 14): LabInput {
  const at = iso(day, clock);
  const q: Quote = {
    code: item.code,
    name: item.name,
    at,
    price,
    prev: null,
    indicatorDay: at.slice(0, 10),
    basis,
    previousDay: basis.day,
    bars: [candle(day, clock, price)],
    ma: 4.05,
    atr: 0.12,
    rvol: null,
    relative: null,
    industry: "",
    news: [],
    warnings: [],
    dailyAmount: 200_000_000,
  };
  return {
    now: Date.parse(at) + 60000,
    book: {
      version: 1,
      settings: {
        ...defaults,
        budget: "10000",
        feed: "akshare",
        analyst: "rules",
      },
      pool: [],
      ledger: [],
      ideas: [],
      audit: [],
    },
    account: { date: at.slice(0, 10), positions: [], cash: "5000" },
    quotes: [q],
    plan:
      day === 14
        ? {
            key: "x",
            generated: iso(14, "09:40"),
            analyst: "研究规则",
            scanned: 1,
            mainboard: 1,
            eligible: 1,
            buys: [item],
            holdings: [],
            marketTrend: { day: basis.day, ma: 4000, close: 4001 },
          }
        : null,
  };
}
test("三种形态仅用最新已收线数据，回调与支撑要求连续三根，不追高开", () => {
  const f = frame(),
    q = f.quotes[0]!;
  assert.equal(detectFormation(q, f.now), "突破");
  q.bars[0]!.o = 4.35;
  q.bars[0]!.h = 4.4;
  assert.equal(detectFormation(q, f.now), undefined);
  q.price = 4.24;
  q.bars = [
    { ...candle(14, "09:50", 4.25), h: 4.27 },
    candle(14, "09:55", 4.19),
    candle(14, "10:00", 4.24),
  ];
  assert.equal(detectFormation(q, f.now), "趋势回调");
  assert.equal(detectFormation(q, f.now - 120000), undefined);
  q.price = 4.12;
  q.bars = [
    { ...candle(14, "09:50", 4.07), o: 4.08, h: 4.1, l: 4.05 },
    { ...candle(14, "09:55", 4.08), o: 4.07, h: 4.09, l: 4.06 },
    { ...candle(14, "10:00", 4.12), o: 4.09, h: 4.13, l: 4.07 },
  ];
  assert.equal(detectFormation(q, f.now), "支撑企稳");
  const result = advanceLab(undefined, f)!;
  assert.deepEqual(
    result.events.map((e) => e.group),
    ["多策略"],
  );
  q.bars[1]!.t = "2026-12-14 09:45:00";
  assert.equal(detectFormation(q, f.now), undefined);
});
test("两组使用各自的准入列表，缺 AI 复核或下一根跨午休、收盘时禁止建仓", () => {
  const f = frame();
  f.plan!.baselineBuys = [item];
  f.plan!.buys = [];
  assert.deepEqual(
    advanceLab(undefined, f)!.events.map((e) => e.group),
    ["原突破"],
  );
  f.plan!.buys = [item];
  f.plan!.baselineBuys = [];
  assert.deepEqual(
    advanceLab(undefined, f)!.events.map((e) => e.group),
    ["多策略"],
  );
  f.book.settings.analyst = "codex";
  assert.deepEqual(advanceLab(undefined, f)!.events, []);
  for (const clock of ["11:25", "14:50"])
    assert.deepEqual(advanceLab(undefined, frame(clock))!.events, []);
  const demo = frame();
  demo.book.settings.feed = "demo";
  assert.equal(advanceLab(undefined, demo), undefined);
});
test("相同起点和风险约束，震荡时多策略半份，跳过缺口、撤销的候选和过期信号", () => {
  const first = advanceLab(undefined, frame())!;
  assert.deepEqual(
    first.events.map((e) => [e.action, e.qty]),
    [
      ["待买", 300],
      ["待买", 200],
    ],
  );
  assert.ok(
    first.state.wallets.every((w) => w.cash === 5000 && !w.positions.length),
  );
  assert.equal(advanceLab(first.state, frame()), undefined);
  const gap = advanceLab(first.state, frame("10:10"))!;
  assert.equal(gap.events.filter((e) => e.action === "未成交").length, 2);
  assert.equal(
    gap.events.some((e) => e.action === "买入"),
    false,
  );
  for (const cause of ["cash", "review", "stale", "flat", "future", "lost"]) {
    const next = frame("10:05");
    if (cause === "cash") next.account.cash = "60";
    if (cause === "review") next.plan!.reviewWarning = "待核实";
    if (cause === "stale") next.now += 300000;
    if (cause === "flat")
      Object.assign(next.quotes[0]!.bars[0]!, { l: 4.27, o: 4.27, h: 4.27 });
    if (cause === "future") next.plan!.generated = iso(14, "10:06");
    if (cause === "lost") next.plan = null;
    assert.equal(
      advanceLab(first.state, next)?.events.some((e) => e.action === "买入") ??
        false,
      false,
      cause,
    );
  }
});
test("弱势仅模拟合格观察股的四分之一份，极弱、无大盘、无可用现金不模拟建仓", () => {
  const f = frame();
  f.plan!.buys = [];
  f.plan!.labCandidates = [item];
  f.plan!.marketTrend!.close = 3950;
  const next = advanceLab(undefined, f)!;
  assert.deepEqual(
    next.events.map((e) => [e.group, e.qty]),
    [["多策略", 100]],
  );
  f.plan!.marketTrend!.close = 3800;
  assert.equal(advanceLab(undefined, f)!.events.length, 0);
  delete f.plan!.marketTrend;
  assert.equal(advanceLab(undefined, f)!.events.length, 0);
  f.account.cash = "0";
  assert.equal(advanceLab(undefined, f), undefined);
});
test("不得回填同根，双边费用和滑点计入净值，T+1 后才可触发保护线，缺行情两组不更新净值", () => {
  const first = advanceLab(undefined, frame())!;
  const buy = advanceLab(first.state, frame("10:05"))!;
  assert.equal(buy.events[0]?.price, 4.28);
  assert.equal(buy.events[0]?.fee, 5.01);
  assert.equal(buy.state.wallets[0]!.cash, 3710.99);
  assert.equal(buy.state.wallets[0]!.equity, 4991.99);
  const down = advanceLab(buy.state, frame("10:10", 4))!;
  assert.equal(down.events.length, 0);
  const stale = frame("10:15");
  stale.quotes[0]!.code = "600099";
  const frozen = advanceLab(down.state, stale)!.state;
  assert.equal(frozen.valuedAt, down.state.valuedAt);
  const stop = advanceLab(frozen, frame("10:00", 4, 15))!;
  assert.equal(stop.events[0]?.action, "待卖");
  const sell = advanceLab(stop.state, frame("10:05", 3.98, 15))!;
  assert.equal(sell.events[0]?.price, 3.97);
  assert.ok(sell.events[0]!.net! < 0);
  assert.equal(sell.state.wallets[0]!.positions.length, 0);
  assert.ok(sell.state.wallets[0]!.drawdown < -2);
});
test("同日重复报价不增加天数，满 5 个后续有报价交易日才退出", () => {
  const signal = advanceLab(undefined, frame())!;
  let s = advanceLab(signal.state, frame("10:05"))!.state;
  for (const day of [15, 16, 17, 18, 21]) {
    const result = advanceLab(s, frame("10:00", 4.4, day))!;
    assert.equal(result.events[0]?.reason, day === 21 ? "观察期满" : undefined);
    s = result.state;
    if (day !== 21) s = advanceLab(s, frame("10:05", 4.4, day))!.state;
  }
  const finish = advanceLab(s, frame("10:05", 4.4, 21))!;
  assert.ok(finish.events[0]!.net! > 0);
  assert.equal(finish.state.sessions, 6);
});
test("隔离 SQLite 按收线去重，观察、成交和业绩可重读，不触碰账户表", async () => {
  const root = mkdtempSync(join(tmpdir(), "guanshi-lab-"));
  const previous = process.env.ASHARE_DATA_DIR;
  process.env.ASHARE_DATA_DIR = root;
  try {
    const { observeLab, labCodes, labReport } = await import(
      "#svc/strategy-lab"
    );
    const { db } = await import("#desk/database");
    try {
      assert.equal(labReport(), null);
      for (const x of [
        frame(),
        frame("10:05"),
        frame("10:00", 4, 15),
        frame("10:05", 3.98, 15),
      ]) {
        observeLab(x);
        observeLab(x);
        if (x.plan) assert.deepEqual(labCodes(), ["600098"]);
      }
      const report = labReport()!;
      assert.equal(report.events.length, 8);
      assert.equal(report.groups[0]?.stats[0]?.closed, 1);
      assert.equal(report.groups[0]?.orders, 2);
      assert.deepEqual(labCodes(), []);
      // 新进程从同一临时库恢复，重复收到最后一根行情也不能增加成交。
      const recovered = execFileSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "--input-type=module",
          "-e",
          'import {observeLab,labReport} from "#svc/strategy-lab"; observeLab(' +
            JSON.stringify(frame("10:05", 3.98, 15)) +
            "); console.log(JSON.stringify(labReport()));",
        ],
        { encoding: "utf8", env: { ...process.env, ASHARE_DATA_DIR: root } },
      );
      assert.deepEqual(
        JSON.parse(recovered),
        JSON.parse(JSON.stringify(report)),
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kv").get()!.n, 0);
    } finally {
      db.close();
    }
  } finally {
    if (previous === undefined) delete process.env.ASHARE_DATA_DIR;
    else process.env.ASHARE_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
