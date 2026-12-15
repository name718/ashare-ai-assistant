import {
  buyRows,
  planStatus,
  reduceQuantity,
  referenceBand,
  type DailyPlan,
} from "#desk/daily-plan";
import { cashAtRisk, planBuyRestriction } from "#desk/stock-risk";
import { trancheUsed } from "#desk/ledger";
import { marketOpen } from "#desk/trading-schedule";
export { marketOpen };
import {
  shDay,
  catalog,
  type Account,
  type Book,
  type Quote,
} from "#desk/types";

type Desk = {
  account: Account;
  book: Book;
  monitor: {
    running: boolean;
    planning: boolean;
    plan: DailyPlan | null;
    quotes: Quote[];
  };
};
export type Cue = {
  code?: string;
  text: string;
  side?: "买入" | "卖出";
  price?: string;
  qty?: number;
  ready?: boolean;
  range?: { low: number; high: number };
};
const bandText = (b: { low: number; high: number }) =>
  b.low.toFixed(2) + "–" + b.high.toFixed(2) + " 元";
function fresh(q: Quote, now: number) {
  const age = now - Date.parse(q.at);
  return (
    !q.warnings.length &&
    shDay(now) === shDay(Date.parse(q.at)) &&
    age >= 0 &&
    age < 360000
  );
}
export function holdingDiscipline(
  price: number,
  line: number,
  tradable: number,
) {
  const pct = (price / line - 1) * 100;
  if (pct > 0) return "最近收线高于保护线 " + pct.toFixed(1) + "%，继续观察。";
  return tradable
    ? "最近收线已到保护线，核对最新卖出提醒。"
    : "最近收线已到保护线，当前可卖 0 股。";
}
export function actionCue(
  view: Desk,
  only?: string,
  now = Date.now(),
  showRiskAmount = true,
): Cue {
  const { monitor: m, account, book } = view;
  if (!m.running) return { text: "监控已暂停，开启后再看买卖提醒。" };
  const live = marketOpen(now);
  const selected = (code: string) => !only || only === code;
  const priceMap = Object.fromEntries(m.quotes.map((q) => [q.code, q.price]));
  const positions = account.positions.filter((p) => selected(p.code));
  for (const p of positions) {
    const q = m.quotes.find((q) => q.code === p.code);
    if (!q || !live || !fresh(q, now)) continue;
    const name =
      book.pool.find((x) => x.code === p.code)?.name ||
      catalog[p.code] ||
      p.code;
    if ((q.protectionQty ?? 0) > 0 && p.available > 0) {
      const qty = Math.min(q.protectionQty!, p.available);
      return {
        code: p.code,
        side: "卖出",
        price: "在券商核对现价",
        qty,
        ready: true,
        text:
          name + " 已触及保护线，先核对券商现价，可考虑卖出 " + qty + " 股。",
      };
    }
    const h = m.plan?.holdings.find((x) => x.code === p.code && !x.observeOnly);
    if (
      h &&
      p.available > 0 &&
      planStatus("sell", h.basis, q, true, now) === "已触发减仓观察"
    ) {
      const qty = reduceQuantity(p.available),
        price = bandText(referenceBand(h.basis, "sell"));
      return {
        code: p.code,
        side: "卖出",
        range: referenceBand(h.basis, "sell"),
        price,
        qty,
        ready: true,
        text:
          name + " 已到减仓参考区 " + price + "，可考虑卖出 " + qty + " 股。",
      };
    }
  }
  if (!m.plan)
    return {
      text: m.planning
        ? "正在分析，等这轮结果再决定。"
        : "还没有本轮计划，点「重新分析」生成。",
    };
  const prefix = live ? "" : "休市回看。";
  if (!m.plan.marketTrend) return { text: prefix + "大盘行情待更新，先观察。" };
  if (m.plan.marketTrend.close < m.plan.marketTrend.ma)
    return {
      text:
        prefix +
        (account.positions.length
          ? "大盘偏弱，先看持仓保护线。"
          : "大盘偏弱，暂缓买入。"),
    };
  for (const row of buyRows(
    m.plan.buys,
    account,
    book.settings,
    priceMap,
  ).filter((p) => selected(p.code))) {
    const q = m.quotes.find((q) => q.code === row.code);
    if (
      book.settings.budgetMode === "auto" &&
      trancheUsed(book.ledger, row.basis.day)
    )
      return { text: "本轮已登记买入，等待下一轮。" };
    if (!row.actualQty)
      return {
        code: row.code,
        text: row.fundedQty
          ? "单笔风险额度不足或保护线待核对，先观察。"
          : book.cashConfirmed
            ? "当前可用额度不足一手，先观察。"
            : "先在交易台核对券商可用现金。",
      };
    const price = bandText(row),
      qty = row.actualQty;
    if (
      !q ||
      q.warnings.length ||
      q.indicatorDay === null ||
      (live && !fresh(q, now))
    )
      return { code: row.code, text: row.name + " 行情待更新，先观察。" };
    const status = planStatus("buy", row.basis, q, true, now);
    const restriction = planBuyRestriction(m.plan.marketTrend, q);
    if (restriction)
      return {
        code: row.code,
        text: row.name + " · " + restriction + "，先观察。",
      };
    if (status === "等待有效行情")
      return { code: row.code, text: row.name + " 行情待更新，先观察。" };
    if (status === "参考已过期" || status === "已越过参考区间")
      return {
        code: row.code,
        text: row.name + " " + status + "，等待新机会。",
      };
    if (live && status !== "等待触发" && status !== "已触发买入观察")
      return { code: row.code, text: row.name + " · " + status + "。" };
    const ready = live && status === "已触发买入观察";
    const risk = cashAtRisk(row.high, row.stop, qty);
    const riskText =
      risk != null && showRiskAmount
        ? "（跌至保护线含费约亏 " +
          risk.toFixed(2) +
          " 元" +
          (Number(book.settings.budget) > 0
            ? "，占预算 " +
              ((risk / Number(book.settings.budget)) * 100).toFixed(2) +
              "%"
            : "") +
          "）"
        : "";

    return {
      code: row.code,
      side: "买入",
      range: { low: row.low, high: row.high },
      price,
      qty,
      ready,
      text: ready
        ? row.name +
          " 已到参考区 " +
          price +
          "，按当前资金可考虑买 " +
          qty +
          " 股" +
          riskText +
          "。"
        : prefix +
          "关注" +
          row.name +
          "，等 5 分钟收线确认 " +
          price +
          " 后再考虑买 " +
          qty +
          " 股" +
          riskText +
          "。",
    };
  }
  if (positions.length) {
    const p = positions[0]!,
      q = m.quotes.find((q) => q.code === p.code),
      stop = q?.holdingStops?.[0];
    const name =
      book.pool.find((s) => s.code === p.code)?.name ||
      catalog[p.code] ||
      p.code;
    if (q && !q.warnings.length && (!live || fresh(q, now)) && stop) {
      return {
        code: p.code,
        text:
          prefix +
          "先看" +
          name +
          "的 " +
          stop.toFixed(2) +
          " 元保护线，" +
          (q.price > stop
            ? "最近收线仍在上方。"
            : p.available
              ? "最近收线已到线，留意卖出提醒。"
              : "当前可卖 0 股。"),
      };
    }
    return {
      code: p.code,
      text: prefix + name + " 暂无可确认的买卖动作，等待有效收线。",
    };
  }
  return { text: prefix + "本轮没有符合条件的买点，继续观察。" };
}
