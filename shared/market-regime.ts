import { Decimal } from "decimal.js";
import type { MarketTrend } from "#desk/stock-risk";

export type MarketFactor = 0 | 0.5 | 1;
type Regime = {
  label: "强势" | "震荡" | "弱势" | "极弱" | "待核对";
  deviation: number | null;
  factor: MarketFactor;
  labFactor: MarketFactor | 0.25;
};

// 只使用已收盘的指数和同期 MA20。分档是待检验的规则参数。
export function marketRegime(trend?: MarketTrend): Regime {
  if (
    !trend ||
    ![trend.close, trend.ma].every((n) => Number.isFinite(n) && n > 0)
  )
    return { label: "待核对", deviation: null, factor: 0, labFactor: 0 };
  const delta = new Decimal(trend.close).minus(trend.ma).mul(100).div(trend.ma);
  const deviation = delta.toNumber();
  if (delta.gte(1))
    return { label: "强势", deviation, factor: 1, labFactor: 1 };
  if (delta.gte(-1))
    return {
      label: "震荡",
      deviation,
      factor: delta.isNegative() ? 0 : 0.5,
      labFactor: 0.5,
    };
  if (delta.gt(-3))
    return { label: "弱势", deviation, factor: 0, labFactor: 0.25 };
  return { label: "极弱", deviation, factor: 0, labFactor: 0 };
}
export function marketSummary(trend?: MarketTrend) {
  const { label, factor, deviation } = marketRegime(trend);
  if (deviation === null) return "大盘数据待核对，暂停新增买入";
  const pct = (deviation > 0 ? "+" : "") + deviation.toFixed(2) + "%";
  return (
    label +
    " · 距20日均线 " +
    pct +
    " · " +
    (factor === 0
      ? "只观察，暂停买入"
      : factor === 0.5
        ? "单笔上限减半"
        : "沿用单笔上限")
  );
}
export function cappedFactor(
  a: MarketFactor = 1,
  b: MarketFactor = 1,
): MarketFactor {
  return a < b ? a : b;
}
