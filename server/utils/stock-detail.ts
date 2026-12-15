import { cappedFactor, marketRegime } from "#desk/market-regime";
import { currentPlan, planKey } from "./daily-plan";
import {
  cashAtRisk,
  riskBudget,
  riskAdjustedShares,
  protectionLine,
  planBuyRestriction,
} from "../../shared/stock-risk";
import { akshareQuotes } from "./akshare";
import { marks } from "./performance-marks";
import { book, get, put, settledDay } from "./storage";
import {
  estimate,
  holdingProtection,
  sellReferences,
} from "../../shared/stock-detail";
import {
  planStatus,
  buyRows,
  referenceBand,
  type PlanStock,
} from "../../shared/daily-plan";
import {
  buyCapacity,
  buyingPower,
  trancheUsed,
  ledgerView,
  simpleAmount,
  estimatedDebit,
} from "../../shared/ledger";
import { shDay, type Quote } from "../../shared/types";
import { tradingClock } from "../../shared/trading-schedule";

const recent = new Map<string, { ts: number; q: Quote }>();
const pending = new Map<string, Promise<Quote>>();
async function load(code: string, ttlMs: number, withSpot: boolean) {
  const old = recent.get(code);
  if (old && Date.now() - old.ts < ttlMs) return old.q;
  const existing = pending.get(code);
  if (existing) return existing;
  const job = akshareQuotes([code], withSpot)
    .then(([q]) => {
      if (!q) throw Error("暂时无法取得行情");
      if (recent.size >= 180) recent.delete(recent.keys().next().value!);
      recent.set(code, { q, ts: Date.now() });
      return q;
    })
    .finally(() => pending.delete(code));
  pending.set(code, job);
  return job;
}
export async function stockDetail(code: string) {
  const b = book();
  const inSession = !!tradingClock().session;
  const ttlMs = inSession
    ? Math.min(300_000, Math.max(30_000, b.settings.interval * 1000))
    : Math.max(300_000, b.settings.interval * 1000);
  const q = await load(code, ttlMs, inSession && b.settings.interval < 300),
    account = ledgerView(b.ledger, settledDay()),
    prices: Record<string, number> = {};
  const held = account.positions.find((p) => p.code === code);
  const day = shDay(Date.parse(q.at)),
    history = marks(code);
  for (const p of account.positions) {
    const m = marks(p.code)[day];
    if (m) prices[p.code] = m.price;
  }
  prices[code] = q.price;
  const basis = q.basis,
    band = basis ? referenceBand(basis, "buy") : null;
  const valued =
    b.settings.budgetMode === "auto" ||
    b.settings.budgetMode === "simple" ||
    account.positions.every((p) => (prices[p.code] ?? 0) > 0);
  const plan = currentPlan();
  const verified = plan?.key === planKey(b) ? plan : null;
  const review = verified?.poolReviews?.find((x) => x.code === code)?.review;
  const reviewedMode =
    b.settings.analyst === "codex" && b.settings.feed === "akshare";
  const selected = verified?.buys.find((x) => x.code === code);
  const marketFactor = marketRegime(verified?.marketTrend).factor;
  const factor = cappedFactor(
    marketFactor,
    reviewedMode ? (selected?.review?.factor ?? 0) : 1,
  );
  const fundedQty =
    band && valued
      ? buyCapacity(account, code, band.high, prices, b.settings, factor)
      : null;
  const budgetCapacity =
    band && valued
      ? buyCapacity(
          {
            ...account,
            cash:
              b.settings.budgetMode === "simple"
                ? simpleAmount(b.settings)
                : b.settings.budget,
          },
          code,
          band.high,
          prices,
          b.settings,
          factor,
        )
      : null;
  const used =
    b.settings.budgetMode === "auto" &&
    !!basis &&
    trancheUsed(b.ledger, basis.day);

  const stop = band && q.atr ? protectionLine(band.high, q.atr) : null;
  const limitQty = (n: number | null) =>
    n != null && band
      ? riskAdjustedShares(n, band.high, stop, b.settings)
      : null;
  const actual = used ? 0 : limitQty(fundedQty);
  const budgetQty = limitQty(budgetCapacity);
  const riskAmount =
    band && actual ? cashAtRisk(band.high, stop, actual) : null;
  // 买入未通过复核时，按原仓位上限说明一手的资金缺口，不把否决解释为现金不足。
  const oneLot =
    band && valued && !used ? estimatedDebit(100, band.high) : null;
  const power = buyingPower(
    account,
    code,
    prices,
    b.settings,
    factor || 1,
  ).toDP(2, 1);
  const shortfall =
    oneLot && oneLot.gt(power) && (b.cashConfirmed || Number(account.cash) > 0)
      ? {
          required: oneLot.toNumber(),
          difference: oneLot.minus(power).toNumber(),
          reason: power.eq(account.cash) ? "可用现金" : "单笔可用额度",
        }
      : null;
  const restriction = planBuyRestriction(verified?.marketTrend, q);
  const exits = sellReferences(b.ledger, q, history, held?.available || 0);
  return {
    quote: { ...q, ...holdingProtection(exits) },
    code,
    review,
    effectiveFactor: factor,
    buyAllowed: factor > 0 && !restriction,
    buyRestriction:
      restriction ||
      (reviewedMode && !factor ? review?.risk || "等待本轮买入复核" : ""),
    dailySource: q.dailySource,
    dailyAmount: q.dailyAmount,
    ma: q.ma,
    stop,
    riskAmount,
    shortfall,
    fundedQty,
    riskLimit: riskBudget(b.settings),
    riskPct:
      riskAmount != null && Number(b.settings.budget) > 0
        ? (riskAmount / Number(b.settings.budget)) * 100
        : null,
    day,
    at: q.at,
    price: q.price,
    spotSource: q.spotSource,
    livePrice: q.livePrice ?? q.price,
    liveAt: q.liveAt ?? q.at,
    basis,
    band,
    qty: actual,
    budgetQty,
    used,
    estimatedCost:
      actual !== null && band
        ? estimatedDebit(actual, band.high).toNumber()
        : null,
    holdingReturn:
      held && Number(held.cost) > 0
        ? ((q.livePrice ?? q.price) / Number(held.cost) - 1) * 100
        : null,
    cash: account.cash,
    distribution: estimate(history, day),
    warnings: q.warnings,
    position: held,
    exits,
  };
}
export type StockDetail = Awaited<ReturnType<typeof stockDetail>>;
export type StockAlert = {
  side?: "buy" | "sell";
  kind?: "protection";
  id: string;
  code: string;
  time: string;
  price: number;
  qty: number;
  target: number;
};
export function stockAlerts(): StockAlert[] {
  return JSON.parse(get("stockSellAlerts") || "[]");
}
export function recordPriceAlerts(quotes: Quote[], priority?: PlanStock) {
  const b = book(),
    ac = ledgerView(b.ledger, settledDay()),
    alerts = stockAlerts();
  let changed = false;
  for (const p of ac.positions) {
    const q = quotes.find((q) => q.code === p.code);
    if (!q) continue;
    const { protectionLevels, protectionQty } = holdingProtection(
      sellReferences(b.ledger, q, marks(p.code), p.available),
    );
    const line = protectionLevels.find(
      (level) => level.qty > 0 && q.price <= level.price,
    );
    if (protectionQty > 0 && line) {
      const id = ["protection", q.code, shDay(Date.parse(q.at))].join("/");
      if (alerts.some((a) => a.id === id)) continue;
      alerts.unshift({
        id,
        kind: "protection",
        side: "sell",
        code: q.code,
        time: q.at,
        price: q.price,
        qty: protectionQty,
        target: line.price,
      });
      changed = true;
    }
  }
  if (
    b.settings.budgetMode === "auto" &&
    priority &&
    !trancheUsed(b.ledger, priority.basis.day)
  ) {
    const q = quotes.find((q) => q.code === priority.code);
    if (
      q &&
      !q.warnings.length &&
      !planBuyRestriction(currentPlan()?.marketTrend, q) &&
      planStatus("buy", priority.basis, q, true) === "已触发买入观察"
    ) {
      const band = referenceBand(priority.basis, "buy"),
        qty = buyRows([priority], ac, b.settings, {})[0]!.actualQty;
      const id = "auto-buy/" + shDay(Date.parse(q.at));
      if (qty > 0 && !alerts.some((a) => a.id === id)) {
        alerts.unshift({
          id,
          side: "buy",
          code: q.code,
          time: q.at,
          price: q.price,
          qty,
          target: band.low,
        });
        changed = true;
      }
    }
  }
  if (changed) put("stockSellAlerts", JSON.stringify(alerts.slice(0, 500)));
}
