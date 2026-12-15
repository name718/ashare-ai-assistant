import { Decimal } from "decimal.js";
import { referenceBand } from "#desk/daily-plan";
import { wilderAtrSeries } from "#desk/indicators";
import { affordableShares } from "#desk/ledger";
import { tradeFee } from "#desk/trade-fees";
import type { Candle } from "#desk/types";

export type BacktestBar = Candle & { day: string };
export type IndexBar = { day: string; close: number };

export type BacktestConfig = {
  initialCash?: number;
  atrMultiple?: number;
  maxGapPct?: number | null;
  maxMaDeviationPct?: number | null;
  requireOutperformIndex?: boolean;
  riskAdjustedRank?: boolean;
  profitTighten?: boolean;
  timeStopDays?: number | null;
  minDailyAmount?: number;
  tranches?: number;
  maxNewBuysPerDay?: number;
};

export type BacktestTrade = {
  code: string;
  buyDay: string;
  sellDay: string;
  qty: number;
  buyPrice: number;
  sellPrice: number;
  fee: number;
  pnl: number;
  returnPct: number;
  holdDays: number;
};

export type BacktestSummary = {
  startDay: string;
  endDay: string;
  tradingDays: number;
  strongDays: number;
  weakDays: number;
  finalEquity: number;
  totalReturnPct: number;
  annualizedReturnPct: number | null;
  benchmarkReturnPct: number;
  excessReturnPct: number;
  maxDrawdownPct: number;
  benchmarkDrawdownPct: number;
  closedTrades: number;
  openPositions: number;
  winRatePct: number | null;
  profitLossRatio: number | null;
  avgReturnPct: number | null;
  maxConsecutiveLosses: number;
  totalFees: number;
  trades: BacktestTrade[];
};

function stopLevel(price: number, atr: number, multiple: number) {
  if (!(price > 0 && atr > 0 && multiple > 0)) return null;
  const level = new Decimal(price)
    .minus(new Decimal(atr).times(multiple))
    .toDP(2, Decimal.ROUND_FLOOR);
  return level.gt(0) ? level.toNumber() : null;
}

type PreparedStock = {
  code: string;
  byDay: Map<
    string,
    {
      index: number;
      bar: BacktestBar;
      ma20: number | null;
      atr14: number | null;
      mom20: number | null;
    }
  >;
  bars: BacktestBar[];
};

function prepareStock(code: string, raw: BacktestBar[]): PreparedStock {
  const bars = [...raw]
    .filter(
      (b) =>
        b.day &&
        b.o > 0 &&
        b.h > 0 &&
        b.l > 0 &&
        b.c > 0 &&
        Number.isFinite(b.v),
    )
    .sort((a, b) => a.day.localeCompare(b.day));
  const atr = wilderAtrSeries(bars, 14);
  const byDay = new Map<
    string,
    {
      index: number;
      bar: BacktestBar;
      ma20: number | null;
      atr14: number | null;
      mom20: number | null;
    }
  >();
  let sum20 = 0;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    sum20 += bar.c;
    if (i >= 20) sum20 -= bars[i - 20]!.c;
    const ma20 = i >= 19 ? sum20 / 20 : null;
    const prev20 = i >= 20 ? bars[i - 20]!.c : null;
    const mom20 = prev20 && prev20 > 0 ? bar.c / prev20 - 1 : null;
    byDay.set(bar.day, { index: i, bar, ma20, atr14: atr[i] ?? null, mom20 });
  }
  return { code, byDay, bars };
}

type Position = {
  code: string;
  buyDay: string;
  buyIndex: number;
  qty: number;
  buyPrice: number;
  buyFee: Decimal;
  stop: number;
  timeStopDue?: boolean;
};

export function runBacktest(
  indexBars: IndexBar[],
  stockSeries: Record<string, BacktestBar[]>,
  config: BacktestConfig = {},
): BacktestSummary {
  const initialCash = config.initialCash ?? 100000;
  const atrMultiple = config.atrMultiple ?? 2;
  const maxGapPct = config.maxGapPct ?? null;
  const maxMaDeviationPct = config.maxMaDeviationPct ?? null;
  const requireOutperformIndex = config.requireOutperformIndex ?? false;
  const riskAdjustedRank = config.riskAdjustedRank ?? false;
  const profitTighten = config.profitTighten ?? false;
  const timeStopDays = config.timeStopDays ?? null;
  const minDailyAmount = config.minDailyAmount ?? 100_000_000;
  const tranches = Math.max(1, config.tranches ?? 5);
  const maxNewBuysPerDay = Math.max(1, config.maxNewBuysPerDay ?? 1);

  const index = [...indexBars]
    .filter((b) => b.day && b.close > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (index.length < 22)
    throw new Error("指数样本不足（至少需要 22 个交易日）");

  const indexMa20: (number | null)[] = [];
  const indexMom20: (number | null)[] = [];
  let idxSum = 0;
  for (let i = 0; i < index.length; i++) {
    idxSum += index[i]!.close;
    if (i >= 20) idxSum -= index[i - 20]!.close;
    indexMa20.push(i >= 19 ? idxSum / 20 : null);
    indexMom20.push(
      i >= 20 ? index[i]!.close / index[i - 20]!.close - 1 : null,
    );
  }

  const stocks = Object.entries(stockSeries).map(([code, bars]) =>
    prepareStock(code, bars),
  );
  const lastPrices = new Map<string, number>();
  let cash = new Decimal(initialCash);
  const positions = new Map<string, Position>();
  const trades: BacktestTrade[] = [];
  let totalFees = new Decimal(0);

  const startIdx = 20;
  const baseIndex = index[startIdx]!.close;
  let peakNav = 1,
    maxDd = 0,
    benchPeak = 1,
    benchMaxDd = 0,
    strongDays = 0,
    weakDays = 0;

  for (let dayIdx = startIdx; dayIdx < index.length; dayIdx++) {
    const today = index[dayIdx]!;
    const prevIdx = index[dayIdx - 1]!;
    const prevIdxMa = indexMa20[dayIdx - 1];
    const marketStrong = prevIdxMa != null && prevIdx.close >= prevIdxMa;
    if (marketStrong) strongDays++;
    else weakDays++;

    // 1. Check exits first (strict T+1: only positions bought before today).
    for (const [code, pos] of [...positions]) {
      const prepared = stocks.find((s) => s.code === code);
      const row = prepared?.byDay.get(today.day);
      if (!row || pos.buyDay >= today.day) continue;
      const bar = row.bar;
      if (bar.v <= 0 || bar.l >= bar.h) continue;
      let fillPrice: number | null = null;
      if (pos.timeStopDue || bar.o <= pos.stop) fillPrice = bar.o;
      else if (bar.l <= pos.stop) fillPrice = pos.stop;
      if (fillPrice == null) continue;

      const gross = new Decimal(fillPrice).times(pos.qty);
      const sellFee = tradeFee(gross, true);
      cash = cash.plus(gross).minus(sellFee);
      totalFees = totalFees.plus(sellFee);
      const buyCost = new Decimal(pos.buyPrice).times(pos.qty).plus(pos.buyFee);
      const netProceeds = gross.minus(sellFee);
      const pnl = netProceeds.minus(buyCost);
      trades.push({
        code,
        buyDay: pos.buyDay,
        sellDay: today.day,
        qty: pos.qty,
        buyPrice: pos.buyPrice,
        sellPrice: fillPrice,
        fee: pos.buyFee.plus(sellFee).toDP(2).toNumber(),
        pnl: pnl.toDP(2).toNumber(),
        returnPct: pnl.div(buyCost).times(100).toDP(2).toNumber(),
        holdDays: dayIdx - pos.buyIndex,
      });
      positions.delete(code);
    }

    // 2. Evaluate new buys only when prior-day market regime is strong.
    if (marketStrong) {
      const candidates: {
        code: string;
        bar: BacktestBar;
        prevBar: BacktestBar;
        prevAtr: number;
        band: { low: number; high: number };
        mom20: number;
      }[] = [];

      for (const s of stocks) {
        if (positions.has(s.code)) continue;
        const row = s.byDay.get(today.day);
        if (!row || row.index < 1) continue;
        const prevBar = s.bars[row.index - 1]!;
        const prevRow = s.byDay.get(prevBar.day)!;
        if (prevBar.day !== prevIdx.day) continue;
        if (
          prevRow.ma20 == null ||
          prevRow.atr14 == null ||
          prevRow.atr14 <= 0 ||
          prevBar.c <= prevRow.ma20
        )
          continue;
        if (
          maxMaDeviationPct != null &&
          prevBar.c > prevRow.ma20 * (1 + maxMaDeviationPct / 100)
        )
          continue;
        if (
          requireOutperformIndex &&
          (prevRow.mom20 == null ||
            indexMom20[dayIdx - 1] == null ||
            prevRow.mom20 <= indexMom20[dayIdx - 1]!)
        )
          continue;
        if (prevBar.amount == null || prevBar.amount < minDailyAmount) continue;

        const band = referenceBand(
          {
            day: prevBar.day,
            high: prevBar.h,
            low: prevBar.l,
            close: prevBar.c,
          },
          "buy",
        );
        if (maxGapPct != null && row.bar.o > prevBar.c * (1 + maxGapPct / 100))
          continue;
        // Must actually trade inside the buy reference band (no chasing gap above band.high).
        if (row.bar.v <= 0 || row.bar.l >= row.bar.h) continue;
        const triggered =
          (row.bar.o >= band.low && row.bar.o <= band.high) ||
          (row.bar.o < band.low && row.bar.h >= band.low);
        if (!triggered) continue;
        const atrPct = prevRow.atr14 / prevBar.c;
        const score = riskAdjustedRank
          ? (prevRow.mom20 ?? 0) / Math.max(0.005, atrPct)
          : (prevRow.mom20 ?? 0);
        candidates.push({
          code: s.code,
          bar: row.bar,
          prevBar,
          prevAtr: prevRow.atr14,
          band,
          mom20: score,
        });
      }

      candidates.sort(
        (a, b) => b.mom20 - a.mom20 || a.code.localeCompare(b.code),
      );
      let boughtToday = 0;
      for (const c of candidates) {
        if (boughtToday >= maxNewBuysPerDay) break;
        // 只使用当天实际覆盖的参考区间，盘中刚触及下沿时不能假定更高价成交。
        const upper = Math.min(c.bar.h, c.band.high);
        const fillPrice =
          c.bar.o >= c.band.low && c.bar.o <= c.band.high
            ? c.bar.o
            : new Decimal(c.band.low)
                .plus(new Decimal(upper).minus(c.band.low).times("0.5"))
                .toDP(2, Decimal.ROUND_DOWN)
                .toNumber();
        if (fillPrice < c.bar.l || fillPrice > c.bar.h) continue;
        const stop = stopLevel(fillPrice, c.prevAtr, atrMultiple);
        if (stop == null || stop >= fillPrice) continue;

        // Calculate tranche budget matching capitalSplit (total budget / tranches, capped by cash & remaining).
        let invested = new Decimal(0);
        for (const p of positions.values())
          invested = invested.plus(new Decimal(p.buyPrice).times(p.qty));
        const tranche = new Decimal(initialCash)
          .div(tranches)
          .toDP(2, Decimal.ROUND_DOWN);
        const remaining = Decimal.max(
          0,
          new Decimal(initialCash).minus(invested),
        );
        const allowance = Decimal.min(cash, tranche, remaining);
        const qty = affordableShares(allowance, c.band.high);
        if (qty <= 0) continue;

        const gross = new Decimal(fillPrice).times(qty);
        const buyFee = tradeFee(gross, false);
        const debit = gross.plus(buyFee);
        if (cash.lt(debit)) continue;

        cash = cash.minus(debit);
        totalFees = totalFees.plus(buyFee);
        positions.set(c.code, {
          code: c.code,
          buyDay: today.day,
          buyIndex: dayIdx,
          qty,
          buyPrice: fillPrice,
          buyFee,
          stop,
        });
        boughtToday++;
      }
    }

    // 3. End-of-day mark-to-market & ratchet trailing protection line for next day.
    for (const s of stocks) {
      const row = s.byDay.get(today.day);
      if (row) lastPrices.set(s.code, row.bar.c);
      const pos = positions.get(s.code);
      if (pos && row && row.atr14 != null && row.atr14 > 0) {
        const ratio = row.bar.c / pos.buyPrice;
        const mult = !profitTighten
          ? atrMultiple
          : ratio >= 1.2 - 1e-9
            ? Math.min(atrMultiple, 1.2)
            : ratio >= 1.1 - 1e-9
              ? Math.min(atrMultiple, 1.5)
              : atrMultiple;
        const trailing = stopLevel(row.bar.c, row.atr14, mult);
        if (trailing != null && trailing > pos.stop) pos.stop = trailing;
        if (
          timeStopDays != null &&
          dayIdx - pos.buyIndex >= timeStopDays &&
          row.bar.c <= pos.buyPrice
        )
          pos.timeStopDue = true;
      }
    }

    let equity = cash;
    for (const p of positions.values()) {
      const mark = lastPrices.get(p.code) ?? p.buyPrice;
      equity = equity.plus(new Decimal(mark).times(p.qty));
    }
    const nav = equity.div(initialCash).toNumber();
    peakNav = Math.max(peakNav, nav);
    maxDd = Math.max(maxDd, 100 * (1 - nav / peakNav));

    const benchNav = today.close / baseIndex;
    benchPeak = Math.max(benchPeak, benchNav);
    benchMaxDd = Math.max(benchMaxDd, 100 * (1 - benchNav / benchPeak));
  }

  let finalEquityDec = cash;
  for (const p of positions.values()) {
    const mark = lastPrices.get(p.code) ?? p.buyPrice;
    finalEquityDec = finalEquityDec.plus(new Decimal(mark).times(p.qty));
  }
  const finalEquity = finalEquityDec.toDP(2).toNumber();
  const totalReturnPct = (finalEquity / initialCash - 1) * 100;
  const tradingDays = index.length - startIdx;
  const annualizedReturnPct =
    tradingDays >= 60
      ? (Math.pow(finalEquity / initialCash, 242 / tradingDays) - 1) * 100
      : null;
  const benchmarkReturnPct = (index.at(-1)!.close / baseIndex - 1) * 100;

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  let streak = 0,
    maxConsecutiveLosses = 0;
  for (const t of trades) {
    if (t.pnl < 0) {
      streak++;
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, streak);
    } else streak = 0;
  }

  return {
    startDay: index[startIdx]!.day,
    endDay: index.at(-1)!.day,
    tradingDays,
    strongDays,
    weakDays,
    finalEquity,
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    annualizedReturnPct:
      annualizedReturnPct == null
        ? null
        : Number(annualizedReturnPct.toFixed(2)),
    benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(2)),
    excessReturnPct: Number((totalReturnPct - benchmarkReturnPct).toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    benchmarkDrawdownPct: Number(benchMaxDd.toFixed(2)),
    closedTrades: trades.length,
    openPositions: positions.size,
    winRatePct: trades.length
      ? Number(((100 * wins.length) / trades.length).toFixed(2))
      : null,
    profitLossRatio:
      wins.length && losses.length
        ? Number(
            (
              avg(wins.map((t) => t.pnl)) / -avg(losses.map((t) => t.pnl))
            ).toFixed(2),
          )
        : null,
    avgReturnPct: trades.length
      ? Number(avg(trades.map((t) => t.returnPct)).toFixed(2))
      : null,
    maxConsecutiveLosses,
    totalFees: totalFees.toDP(2).toNumber(),
    trades,
  };
}
