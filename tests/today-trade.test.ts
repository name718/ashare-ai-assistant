import assert from "node:assert/strict";
import test from "node:test";
import { todayTrade } from "../shared/today-trade.ts";
import { deskOverview } from "../shared/desk-overview.ts";
import { defaults, type Candle } from "../shared/types.ts";

const day = "2026-12-14",
  code = "601000";
const time = day + "T10:05:00+08:00",
  now = Date.parse(time);
const basis = { day: "2026-12-11", low: 5.05, high: 5.2, close: 5.07 };
const bar = (clock: string, price: number, volume = 100): Candle => ({
  t: day + " " + clock,
  o: price,
  h: price,
  l: price,
  c: price,
  v: volume,
});
function fixture(): Parameters<typeof todayTrade>[0] {
  const row = { code, name: "唐山港", basis, reason: "测试", stop: 5.03 };
  return {
    book: {
      settings: {
        ...defaults,
        feed: "akshare",
        budget: "10000",
        budgetMode: "auto",
      },
      pool: [],
      ideas: [],
      ledger: [],
      audit: [],
      version: 1,
      cashConfirmed: true,
    },
    account: {
      cash: "10000",
      date: day,
      positions: [{ code, shares: 300, available: 100, cost: "5.19" }],
    },
    monitor: {
      running: true,
      planning: false,
      plan: {
        key: "today",
        analyst: "规则",
        mainboard: 1,
        scanned: 1,
        eligible: 1,
        generated: time,
        marketTrend: { day: basis.day, close: 4001, ma: 4000 },
        buys: [row],
        holdings: [row],
      },
      quotes: [
        {
          code,
          name: "唐山港",
          at: time,
          price: 5.21,
          livePrice: 6,
          basis,
          previousDay: basis.day,
          indicatorDay: day,
          bars: [
            bar("09:35:00", 5.07),
            bar("10:00:00", 5.12),
            bar("10:05:00", 5.21),
          ],
          protectionLevels: [{ price: 4.93, qty: 100 }],
          protectionQty: 0,
          ma: 5,
          atr: 0.1,
          dailyAmount: 2e8,
          warnings: [],
          prev: basis.close,
          relative: null,
          rvol: null,
          industry: "",
          news: [],
        },
      ],
    },
  };
}

test("展示已确认买价和股数，同时显示持仓两种独立卖出条件", () => {
  const d = fixture(),
    active = todayTrade(d, code, now);
  assert.match(active.buy, /已确认 5.21–5.23 元，可考虑买 300 股/);
  assert.match(active.sell, /5.02–5.04 元，可考虑减仓 100 股/);
  assert.match(active.sell, /跌至 4.93 元或更低，可考虑卖 100 股/);
  assert.equal(active.asOf, time);
  d.monitor.quotes[0]!.price = d.monitor.quotes[0]!.bars.at(-1)!.c = 5.03;
  assert.match(
    todayTrade(d, code, now).sell,
    /已确认 5.02–5.04 元，可考虑减仓 100 股/,
  );
  d.monitor.plan!.marketTrend!.close = 3800;
  d.monitor.quotes[0]!.protectionQty = 200;
  d.monitor.quotes[0]!.price = d.monitor.quotes[0]!.bars.at(-1)!.c = 4.91;
  const protectedSale = todayTrade(d, code, now);
  assert.match(protectedSale.buy, /大盘偏弱/);
  assert.match(protectedSale.sell, /已触及保护线 4.93 元，可考虑卖 100 股/);
});

test("交易台汇总每只股票当前有效的机会，减仓优先，行情过期后撤下", () => {
  const view = fixture();
  const second = "600999";
  const q = view.monitor.quotes[0]!;
  view.monitor.quotes.push({ ...q, code: second, name: "招商证券" });
  view.monitor.plan!.buys = [
    { code: second, name: "招商证券", basis, reason: "观察突破", stop: 5.03 },
  ];
  q.price = 5.03;
  q.bars = [bar("10:05:00", q.price)];
  const both = deskOverview(view, true, now);
  assert.deepEqual(
    both.signals.map((s) => [s.code, s.side]),
    [
      [code, "卖出"],
      [second, "买入"],
    ],
  );
  assert.ok(both.signals.every((s) => s.expires === now + 360000));
  assert.equal(deskOverview(view, false, now).signals.length, 0);
  assert.equal(deskOverview(view, true, now + 360000).countKnown, false);
  view.monitor.quotes = [q];
  assert.equal(deskOverview(view, true, now).signals.length, 1);
  assert.match(deskOverview(view, true, now).status, /行情待确认/);
  view.monitor.running = false;
  assert.equal(deskOverview(view, true, now).signals.length, 0);
});

test("量能、高开、预算、风控与选股结果均约束今日买入", () => {
  const d = fixture(),
    q = d.monitor.quotes[0]!;
  q.bars.at(-1)!.v = 20;
  assert.match(todayTrade(d, code, now).buy, /成交量不足/);
  q.bars[0]!.o = 5.4;
  assert.match(todayTrade(d, code, now).buy, /高开超过 3%/);
  d.account.cash = "0";
  assert.match(todayTrade(d, code, now).buy, /不足一手/);
  d.account.cash = "10000";
  q.dailyAmount = 100;
  assert.match(todayTrade(d, code, now).buy, /成交额不足/);
  d.monitor.plan!.buys = [];
  assert.doesNotMatch(todayTrade(d, code, now).buy, /5\.21|可考虑买/);
  d.account.positions[0]!.available = 0;
  assert.match(todayTrade(d, code, now).sell, /可卖 0 股/);
  d.account.positions = [];
  assert.match(todayTrade(d, code, now).sell, /没有持仓/);
});

test("过期、休市、暂停或行情缺失时保留观察条件，不标记成交触发", () => {
  const d = fixture(),
    q = d.monitor.quotes[0]!;
  q.protectionQty = 100;
  for (const ms of [now + 360000, Date.parse(day + "T14:55:00+08:00")]) {
    const advice = todayTrade(d, code, ms);
    assert.doesNotMatch(advice.buy + advice.sell, /可考虑|已确认|已触及/);
    assert.match(advice.sell, /减仓观察区/);
  }
  d.monitor.running = false;
  assert.match(todayTrade(d, code, now).sell, /已暂停/);
  d.monitor.quotes = [];
  d.monitor.running = true;
  assert.match(todayTrade(d, code, now).buy, /等待今天的有效收线/);
  d.monitor.plan = null;
  assert.match(todayTrade(d, code, now).buy, /等待本轮买入计划/);
});

test("历史计划、被更正的基准及过期行情中的保护位不能冒充今日价位", () => {
  const d = fixture(),
    q = d.monitor.quotes[0]!;
  d.monitor.plan!.generated = "2026-12-11T10:05:00+08:00";
  assert.doesNotMatch(todayTrade(d, code, now).buy, /5\.21/);
  d.monitor.plan!.generated = time;
  q.basis = { ...basis, low: 4.9 };
  assert.doesNotMatch(todayTrade(d, code, now).sell, /5\.02/);
  q.at = "2026-12-11T15:00:00+08:00";
  assert.doesNotMatch(todayTrade(d, code, now).sell, /4\.93/);
});

test("多批持仓触线后显示各保护价的股数，减仓观察区缺量或缺指标只可回看", () => {
  const d = fixture(),
    q = d.monitor.quotes[0]!;
  d.account.positions[0]!.available = 300;
  q.protectionLevels = [
    { price: 4.96, qty: 100 },
    { price: 4.93, qty: 200 },
  ];
  q.protectionQty = 300;
  q.price = q.bars.at(-1)!.c = 4.92;
  assert.match(
    todayTrade(d, code, now).sell,
    /4.96 元对应 100 股，4.93 元对应 200 股.*可考虑卖 300 股/,
  );
  q.protectionQty = 0;
  q.price = q.bars.at(-1)!.c = 5.03;
  q.bars.at(-1)!.v = 0;
  let result = todayTrade(d, code, now);
  assert.match(result.sell, /等待有效成交.*减仓观察区 5.02–5.04/);
  assert.doesNotMatch(result.buy + result.sell, /可考虑|已确认/);
  q.bars.at(-1)!.v = 100;
  q.indicatorDay = null;
  result = todayTrade(d, code, now);
  assert.doesNotMatch(result.buy + result.sell, /可考虑|已确认/);
  assert.match(result.sell, /等待有效行情/);
  q.bars.at(-1)!.t = basis.day + " 15:00:00";
  assert.doesNotMatch(todayTrade(d, code, now).sell, /可考虑|已确认/);
});
