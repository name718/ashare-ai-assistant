import assert from "node:assert/strict";
import test from "node:test";
import { runBacktest, type BacktestBar, type IndexBar } from "#desk/backtest";

function makeDays(count: number) {
  const days: string[] = [];
  const start = Date.parse("2025-01-02T00:00:00Z");
  for (let i = 0; days.length < count; i++) {
    const d = new Date(start + i * 86400000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function steadySeries(
  days: string[],
  startPrice: number,
  step: number,
  amount = 300_000_000,
): BacktestBar[] {
  return days.map((day, i) => {
    const c = Number((startPrice + i * step).toFixed(2));
    return {
      day,
      t: day + " 15:00:00",
      o: Number((c - step * 0.4).toFixed(2)),
      h: Number((c + 0.15).toFixed(2)),
      l: Number((c - 0.15).toFixed(2)),
      c,
      v: 1_000_000,
      amount,
    };
  });
}

test("大盘偏弱门禁阻止新增买入，强市突破建仓并按移动保护线 T+1 止损", () => {
  const days = makeDays(35);
  // First 22 days weak index (falling), then strong index
  const weakIndex: IndexBar[] = days.map((day, i) => ({
    day,
    close: Number((4000 - i * 10).toFixed(2)),
  }));
  const stock = steadySeries(days, 10, 0.05);
  const weakRes = runBacktest(weakIndex, { "600519": stock });
  assert.equal(weakRes.closedTrades, 0);
  assert.equal(weakRes.openPositions, 0);
  assert.equal(weakRes.totalReturnPct, 0);

  // Strong index throughout, stock stays below day 19 high on day 20, breaks out on day 21, then gaps down below stop on day 25
  const strongIndex: IndexBar[] = days.map((day, i) => ({
    day,
    close: Number((3500 + i * 15).toFixed(2)),
  }));
  const bars = steadySeries(days, 10, 0.02);
  bars[19] = { ...bars[19]!, h: 11.2 };
  const d20 = bars[20]!;
  bars[21] = {
    ...bars[21]!,
    o: d20.h,
    h: Number((d20.h + 0.08).toFixed(2)),
    l: Number((d20.h - 0.05).toFixed(2)),
    c: Number((d20.h + 0.04).toFixed(2)),
  };
  // Day 25 gaps sharply down below protection line
  bars[25] = {
    ...bars[25]!,
    o: 8.5,
    h: 8.6,
    l: 8.4,
    c: 8.45,
  };
  const res = runBacktest(strongIndex, { "600519": bars }, { atrMultiple: 2 });
  assert.ok(res.closedTrades >= 1);
  const first = res.trades[0]!;
  assert.equal(first.buyDay, days[21]);
  assert.ok(first.sellDay > first.buyDay, "必须严格执行 T+1");
  // Gap-down fill uses open price 8.5 (models real slippage)
  assert.equal(first.sellPrice, 8.5);
  assert.ok(first.fee > 10, "应包含买卖双边费用与印花税");
});

test("高开超过 3% 过滤与不同 ATR 倍数影响回测结果", () => {
  const days = makeDays(30);
  const index: IndexBar[] = days.map((day, i) => ({
    day,
    close: 3500 + i * 10,
  }));
  const bars = steadySeries(days, 20, 0.05);
  // Prevent day 20 from breaking out over day 19 high
  bars[19] = { ...bars[19]!, h: 23.0 };
  // Day 20 has wide range so referenceBand includes a +3.57% gap open on day 21
  bars[20] = { ...bars[20]!, o: 20.0, l: 19.5, h: 21.7, c: 21.0 };
  bars[21] = { ...bars[21]!, o: 21.75, h: 22.0, l: 21.6, c: 21.9 };
  // Keep later days below prev high so no other buy triggers
  for (let i = 22; i < days.length; i++) {
    bars[i] = { ...bars[i]!, o: 21.5, h: 21.6, l: 21.4, c: 21.5 };
  }
  const noGapFilter = runBacktest(
    index,
    { "600036": bars },
    { maxGapPct: null },
  );
  const withGapFilter = runBacktest(
    index,
    { "600036": bars },
    { maxGapPct: 3 },
  );
  assert.equal(noGapFilter.openPositions + noGapFilter.closedTrades, 1);
  assert.equal(withGapFilter.openPositions + withGapFilter.closedTrades, 0);

  // Tighter ATR stop (1.5x) should trigger on moderate pullback while 2.5x survives
  const atrBars = steadySeries(days, 20, 0.02);
  atrBars[19] = { ...atrBars[19]!, h: 22.0 };
  const d20 = atrBars[20]!;
  atrBars[21] = {
    ...atrBars[21]!,
    o: d20.h,
    h: Number((d20.h + 0.08).toFixed(2)),
    l: d20.h - 0.05,
    c: Number((d20.h + 0.05).toFixed(2)),
  };
  // ATR is ~0.30, so 1.5*ATR ≈ 0.45 below entry (~20.15) while 2.5*ATR ≈ 0.75 below entry (~19.85)
  atrBars[23] = { ...atrBars[23]!, o: 20.3, h: 20.35, l: 20.0, c: 20.2 };
  for (let i = 24; i < days.length; i++)
    atrBars[i] = { ...atrBars[i]!, o: 20.2, h: 20.3, l: 20.1, c: 20.25 };
  const tight = runBacktest(index, { "600036": atrBars }, { atrMultiple: 1.5 });
  const wide = runBacktest(index, { "600036": atrBars }, { atrMultiple: 2.5 });
  assert.equal(tight.closedTrades, 1);
  assert.equal(wide.closedTrades, 0);
});

test("日线刚触及参考下沿时，禁止按当日最高价以上的价格成交", () => {
  const days = makeDays(26);
  const index = days.map((day, i) => ({ day, close: 3500 + i * 15 }));
  const bars = steadySeries(days, 10, 0.02);
  bars[19]!.h = 11.2;
  Object.assign(bars[20]!, { h: 10.6, l: 9.8 });
  Object.assign(bars[21]!, { o: 10.4, h: 10.61, l: 10.3, c: 10.5 });
  Object.assign(bars[22]!, { o: 8.5, h: 8.6, l: 8.4, c: 8.45 });
  const first = runBacktest(index, { "601000": bars }).trades[0];
  assert.equal(first?.buyDay, days[21]);
  assert.equal(first?.buyPrice, 10.61);
});
