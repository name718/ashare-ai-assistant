import assert from "node:assert/strict";
import test from "node:test";
import { formatIntradayBrief } from "../shared/intraday-brief.ts";
import { actionCue, holdingDiscipline } from "../shared/action-cue.ts";
import { defaults, type Quote } from "../shared/types.ts";
import { riskSessions } from "../shared/stock-risk.ts";
import { mergeSessions } from "../shared/session-history.ts";
const basis = { day: "2026-12-09", low: 4.9, high: 5, close: 4.95 },
  time = "2026-12-10T10:05:00+08:00",
  now = Date.parse(time),
  code = "601000";
function fixture(): Parameters<typeof actionCue>[0] {
  const q = {
    code,
    at: time,
    basis,
    previousDay: basis.day,
    price: 5.01,
    ma: 4.9,
    atr: 0.1,
    dailyAmount: 200_000_000,
    warnings: [],
    bars: [{ t: "2026-12-10 10:05:00", v: 100, c: 5.01 }],
    indicatorDay: "2026-12-10",
  } as Quote;
  return {
    account: { positions: [], cash: "10000", date: basis.day },
    book: {
      version: 1,
      settings: { ...defaults, budget: "10000" },
      ledger: [],
      audit: [],
      ideas: [],
      pool: [],
    },
    monitor: {
      running: true,
      planning: false,
      quotes: [q],
      plan: {
        key: "k",
        generated: time,
        analyst: "规则",
        scanned: 1,
        eligible: 1,
        mainboard: 1,
        buys: [{ code, name: "唐山港", basis, reason: "测试", stop: 4.9 }],
        holdings: [],
        marketTrend: { day: basis.day, ma: 4000, close: 4001 },
      },
    },
  };
}
test("速抄股数按现金和整手，暂停、延迟及除权基准变化不能显示已触发", () => {
  const desk = fixture(),
    q = desk.monitor.quotes[0]!;
  assert.equal(actionCue(desk, code, now).qty, 300);
  assert.equal(actionCue(desk, code, now).ready, true);
  assert.equal(actionCue(desk, code, now + 7 * 60000).side, undefined);
  assert.equal(
    actionCue(desk, code, Date.parse("2026-12-10T18:00:00+08:00")).ready,
    false,
  );
  q.basis = { ...basis, high: 4.9 };
  assert.equal(actionCue(desk, code, now).side, undefined);
  desk.monitor.running = false;
  assert.equal(actionCue(desk, code, now).side, undefined);
});
test("持仓触线优先，股数不超过可卖数量，弱市仍可减仓", () => {
  const desk = fixture();
  desk.account.positions = [{ code, shares: 300, available: 100, cost: "5" }];
  desk.monitor.quotes[0]!.protectionQty = 200;
  desk.monitor.plan!.marketTrend!.close = 3999;
  assert.equal(actionCue(desk, code, now).qty, 100);
  assert.equal(actionCue(desk, code, now).side, "卖出");
  desk.account.positions[0]!.available = 0;
  assert.equal(actionCue(desk, code, now).side, undefined);
  assert.match(holdingDiscipline(5.12, 4.93, 100), /3.9%/);
});
test("当日指标不再达标、行情到期或监控时段结束均不提示已确认买入", () => {
  const desk = fixture();
  const q = desk.monitor.quotes[0]!;
  q.dailyAmount = 42;
  assert.match(actionCue(desk, code, now).text, /日成交额不足/);
  q.dailyAmount = 200_000_000;
  assert.ok(!actionCue(desk, code, now + 360000).ready);
  q.at = "2026-12-10T14:55:00+08:00";
  q.bars[0]!.t = "2026-12-10 14:55:00";
  assert.ok(!actionCue(desk, code, Date.parse(q.at)).ready);
});
test("除权缺口只在真实估值中保留，ATR仅使用同一复权基准", () => {
  const bar = (i: number, c: number) => ({
    t: "2026-11-" + String(i + 1).padStart(2, "0") + " 15:00:00",
    o: c,
    h: c + 0.1,
    l: c - 0.1,
    c,
    v: 100,
  });
  const raw = Array.from({ length: 20 }, (_, i) => bar(i, i < 16 ? 10 : 5));
  const adj = raw.map((_, i) => bar(i, 5));
  const hist = mergeSessions({}, [], raw, adj, "2026-11-20");
  assert.equal(hist["2026-11-02"]!.price, 10);
  assert.equal(hist["2026-11-17"]!.prev, 10);
  assert.ok(
    Math.abs(
      riskSessions(hist, "2026-11-20", "2026-11-20").at(-1)!.atr! - 0.2,
    ) < 1e-8,
  );
  assert.equal(riskSessions(hist, "2026-11-20", "2026-11-21").length, 0);
});

test("盘中简报只列仍满足条件的机会，沿用当前预算和行情截止时间", () => {
  const d = fixture(),
    q = d.monitor.quotes[0]!;
  const active = formatIntradayBrief(d, now + 60000);
  assert.match(active.text, /当前已触发/);
  assert.match(active.text, /300 股/);
  assert.equal(active.expires, now + 360000);
  assert.match(active.text, /10:11:00/);
  q.price = 6;
  q.bars[0]!.c = 6;
  const missed = formatIntradayBrief(d, now + 60000);
  assert.doesNotMatch(missed.text, /当前已触发/);
  assert.match(missed.text, /越过|等待|等 5 分钟/);
  const stale = formatIntradayBrief(d, now + 370000);
  assert.match(stale.text, /行情待更新/);
  assert.doesNotMatch(stale.text, /买入观察/);
  d.account.cash = "0";
  q.price = 5.01;
  q.bars[0]!.c = 5.01;
  assert.doesNotMatch(formatIntradayBrief(d, now).text, /当前已触发/);
});
