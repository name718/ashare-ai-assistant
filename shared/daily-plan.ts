import { Decimal } from "decimal.js";
import { buyCapacity, simpleAmount, estimatedDebit } from "#desk/ledger";
import {
  shDay,
  type Account,
  type Candle,
  type Quote,
  type Settings,
} from "#desk/types";

export type SessionRange = {
  day: string;
  high: number;
  low: number;
  close: number;
};
export type RiskReview = {
  verdict: "通过" | "警惕" | "否决";
  factor: 0 | 0.5 | 1;
  concentration: string;
  why: string;
  risk: string;
  abandon: string;
  sources: {
    id: string;
    day: string;
    title: string;
    url: string;
    source: string;
  }[];
};
export type PlanStock = {
  code: string;
  name: string;
  basis: SessionRange;
  reason: string;
  review?: RiskReview;
  observeOnly?: boolean;
  stop?: number;
};
export type DailyPlan = {
  key: string;
  generated: string;
  scanned: number;
  mainboard: number;
  eligible: number;
  analyst: string;
  buys: PlanStock[];
  holdings: PlanStock[];
  poolReviews?: {
    code: string;
    status: string;
    reason: string;
    review?: RiskReview;
  }[];
  marketWarning?: string;
  reviewWarning?: string;
  marketTrend?: import("./stock-risk").MarketTrend;
  breadth?: { advancers: number; decliners: number; ratio: number };
};
export function completedSession(
  bars: Candle[],
  now = Date.now(),
): SessionRange | undefined {
  const today = shDay(now);
  const last = bars
    .filter((b) => b.t.endsWith("15:00:00") && b.t.slice(0, 10) <= today)
    .at(-1);
  if (!last) return;
  const day = last.t.slice(0, 10);
  const session = bars.filter((b) => b.t.startsWith(day));
  if (session.length !== 48 || !session.some((b) => b.v > 0)) return;
  return {
    day,
    high: Math.max(...session.map((b) => b.h)),
    low: Math.min(...session.map((b) => b.l)),
    close: last.c,
  };
}
export function referenceBand(basis: SessionRange, side: "buy" | "sell") {
  const edge = new Decimal(side === "buy" ? basis.high : basis.low).plus(
    side === "buy" ? 0.01 : -0.01,
  );
  const width = Decimal.max(
    "0.01",
    Decimal.min(
      new Decimal(basis.high).minus(basis.low).mul("0.15"),
      new Decimal(basis.close).mul("0.01"),
    ),
  ).toDP(2);
  return side === "buy"
    ? {
        low: edge.toDP(2).toNumber(),
        high: edge.plus(width).toDP(2).toNumber(),
      }
    : {
        low: Decimal.max("0.01", edge.minus(width)).toDP(2).toNumber(),
        high: Decimal.max("0.01", edge).toDP(2).toNumber(),
      };
}
export function planStatus(
  side: "buy" | "sell",
  basis: SessionRange,
  q: Quote | undefined,
  running: boolean,
  now = Date.now(),
) {
  if (!running) return "监控已暂停";
  if (!q || q.warnings.some((w) => w.includes("刷新失败")))
    return "等待有效行情";
  if (q.indicatorDay === null) return "等待有效行情";
  if (
    q.basis?.day === basis.day &&
    (q.basis.high !== basis.high ||
      q.basis.low !== basis.low ||
      q.basis.close !== basis.close)
  )
    return "参考已过期";
  const last = q.bars.at(-1);
  if (!last || last.t.slice(0, 10) <= basis.day) return "等待下一交易日收线";
  const end = Date.parse(last.t.replace(" ", "T") + "+08:00"),
    d = new Date(now + 28800000),
    m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (
    last.t.slice(0, 10) !== shDay(now) ||
    d.getUTCDay() === 0 ||
    d.getUTCDay() === 6 ||
    !((m >= 570 && m < 690) || (m >= 780 && m < 897)) ||
    now - end < 0 ||
    now - end > 360000 ||
    now - Date.parse(q.at) > 360000
  )
    return "行情过期或已休市";
  if (q.previousDay !== basis.day) return "参考已过期";
  const { low, high } = referenceBand(basis, side);
  if (last.v <= 0) return "等待有效成交";
  if (side === "buy") {
    const todayBars = q.bars.filter((b) => b.t.startsWith(shDay(now)));
    const firstBar = todayBars[0];
    if (firstBar?.o && firstBar.o > basis.close * 1.03) return "高开超3%不追";
    const earlier = todayBars.slice(0, -1).filter((b) => b.v > 0);
    if (
      last.c >= low &&
      last.c <= high &&
      q.price >= low &&
      q.price <= high &&
      earlier.length >= 2
    ) {
      const avgVol = earlier.reduce((s, b) => s + b.v, 0) / earlier.length;
      if (avgVol > 0 && last.v < avgVol * 0.8) return "等待放量确认";
    }
  }
  if (last.c >= low && last.c <= high && q.price >= low && q.price <= high)
    return side === "buy" ? "已触发买入观察" : "已触发减仓观察";
  if (side === "buy" ? last.c > high : last.c < low) return "已越过参考区间";
  return "等待触发";
}
export function buyRows(
  stocks: PlanStock[],
  account: Account,
  settings: Settings,
  marks: Record<string, number>,
) {
  let bookRemaining = new Decimal(settings.budget),
    cash = new Decimal(account.cash),
    actualBudget = new Decimal(settings.budget);
  return stocks.map((s) => {
    const band = referenceBand(s.basis, "buy");
    const qty = (money: Decimal, budget: Decimal) =>
      buyCapacity(
        { ...account, cash: Decimal.max(0, money).toString() },
        s.code,
        band.high,
        marks,
        { ...settings, budget: Decimal.max(0, budget).toString() },
        s.review?.factor,
      );
    const budgetQty =
        settings.budgetMode === "simple"
          ? qty(new Decimal(simpleAmount(settings)), bookRemaining)
          : qty(bookRemaining, bookRemaining),
      actualQty = qty(cash, actualBudget);
    const reserve = (q: number) => estimatedDebit(q, band.high);
    bookRemaining = bookRemaining.minus(reserve(budgetQty));
    cash = cash.minus(reserve(actualQty));
    actualBudget = actualBudget.minus(reserve(actualQty));
    return { ...s, ...band, budgetQty, actualQty };
  });
}
export function reduceQuantity(available: number) {
  return available < 200 ? available : Math.floor(available / 200) * 100;
}
