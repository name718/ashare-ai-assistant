import { Decimal } from "decimal.js";

export function tradeFee(gross: Decimal, sell: boolean) {
  return Decimal.max(5, gross.mul("0.00025"))
    .plus(gross.mul("0.00001"))
    .plus(sell ? gross.mul("0.0005") : 0)
    .toDP(2, Decimal.ROUND_HALF_UP);
}

/** 按剩余持仓一次成交，求卖出净额能覆盖账面成本的最低每股报价。 */
export function estimateSellBreakEven(
  cost: string,
  shares: number,
): number | null {
  if (
    !Number.isSafeInteger(shares) ||
    shares <= 0 ||
    !/^\d+(\.\d+)?$/.test(cost)
  )
    return null;
  const unitCost = new Decimal(cost);
  if (unitCost.lte(0)) return null;
  const basis = unitCost.times(shares).toDP(2, Decimal.ROUND_HALF_UP);
  let price = Decimal.max(
    "0.01",
    basis.div(shares).toDP(2, Decimal.ROUND_CEIL),
  );
  while (Number.isSafeInteger(price.times(100).toNumber())) {
    const gross = price.times(shares);
    const required = basis.plus(tradeFee(gross, true));
    if (gross.gte(required)) return price.toNumber();
    // 费用随成交额单调递增，低于此报价的任何价格均无法回本。
    price = required.div(shares).toDP(2, Decimal.ROUND_CEIL);
  }
  return null;
}
