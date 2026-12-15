import { actionCue } from "#desk/action-cue";
import type { Cue } from "#desk/action-cue";
import {
  buyRows,
  planStatus,
  reduceQuantity,
  referenceBand,
  type PlanStock,
} from "#desk/daily-plan";
import { trancheUsed } from "#desk/ledger";
import { planBuyRestriction } from "#desk/stock-risk";
import { tradingClock } from "#desk/trading-schedule";
import { shDay, type Quote } from "#desk/types";

type Desk = Parameters<typeof actionCue>[0] & {
  notifications?: { calendar?: string };
};
type TodayTrade = {
  buy: string;
  sell: string;
  asOf?: string;
  quoteReady: boolean;
  signal?: Cue;
};

function currentBasis(row: PlanStock, quote: Quote | undefined, day: string) {
  if (row.basis.day >= day) return false;
  if (!quote) return true;
  const actual = quote.basis;
  if (
    actual &&
    (actual.day !== row.basis.day ||
      actual.high !== row.basis.high ||
      actual.low !== row.basis.low ||
      actual.close !== row.basis.close)
  )
    return false;
  const at = Date.parse(quote.at);
  return (
    Number.isFinite(at) &&
    (shDay(at) !== day || quote.previousDay === row.basis.day)
  );
}

const bandPrice = (range: { low: number; high: number }) =>
  range.low.toFixed(2) + "–" + range.high.toFixed(2) + " 元";
const waitingStatuses = new Set<string>([
  "等待有效行情",
  "等待有效成交",
  "等待下一交易日收线",
  "行情过期或已休市",
]);

export function todayTrade(
  view: Desk,
  code: string,
  now = Date.now(),
): TodayTrade {
  const { account, book, monitor } = view;
  const { day, session, weekday } = tradingClock(now);
  const generated = Date.parse(monitor.plan?.generated ?? "");
  const plan =
    Number.isFinite(generated) && shDay(generated) === day
      ? monitor.plan
      : null;
  const quote = monitor.quotes.find((q) => q.code === code);
  const position = account.positions.find((p) => p.code === code);
  const last = quote?.bars.at(-1);
  const quoteTime = Date.parse(quote?.at ?? "");
  const todayQuote = Number.isFinite(quoteTime) && shDay(quoteTime) === day;
  const lastTime = last ? Date.parse(last.t.replace(" ", "T") + "+08:00") : NaN;
  const waiting = !monitor.running
    ? "监控已暂停"
    : view.notifications?.calendar === "unknown"
      ? "交易日历待核对"
      : view.notifications?.calendar === "closed" ||
          !session ||
          weekday === 0 ||
          weekday === 6
        ? "当前不在盯盘时段"
        : !quote ||
            !todayQuote ||
            quote.warnings.length ||
            quoteTime > now ||
            now - quoteTime >= 360000 ||
            !last ||
            !Number.isFinite(lastTime) ||
            lastTime > now ||
            now - lastTime >= 360000
          ? "等待今天的有效收线"
          : last.v <= 0
            ? "等待有效成交"
            : quote.indicatorDay == null
              ? "等待有效行情"
              : "";
  const cue = waiting ? undefined : actionCue(view, code, now);
  const prefix = waiting ? waiting + "。" : "";
  let signal: Cue | undefined;

  function buy(): string {
    if (!plan)
      return (
        prefix + (monitor.planning ? "正在分析买点。" : "等待本轮买入计划。")
      );
    if (!plan.marketTrend) return "大盘数据待更新，暂缓买入。";
    if (plan.marketTrend.close < plan.marketTrend.ma)
      return "大盘偏弱，指数收盘低于均线，暂缓买入。";
    const row = buyRows(
      plan.buys,
      account,
      book.settings,
      Object.fromEntries(monitor.quotes.map((q) => [q.code, q.price])),
    ).find((p) => p.code === code);
    if (!row) {
      const verdict = plan.poolReviews?.find((p) => p.code === code)?.status;
      return verdict &&
        !["关注减仓", "关注买点", "继续观察", "暂无判断"].includes(verdict)
        ? "本轮暂无买点。" + verdict
        : "本轮没有入选买入计划。";
    }
    if (
      !currentBasis(row, quote, day) ||
      plan.marketTrend.day !== row.basis.day
    )
      return "买入参考待更新。";
    if (todayQuote && quote && !quote.warnings.length) {
      const blocked = planBuyRestriction(plan.marketTrend, quote);
      if (blocked) return blocked + "，暂缓买入。";
    }
    if (
      book.settings.budgetMode === "auto" &&
      trancheUsed(book.ledger, row.basis.day)
    )
      return "本轮已登记买入，等待下一轮。";
    if (!row.actualQty && row.fundedQty)
      return "保护线待核实或一手风险已超额度，暂缓买入。";
    if (!row.actualQty)
      return book.cashConfirmed || Number(account.cash) > 0
        ? "当前可用额度不足一手。"
        : "先核对券商可用现金。";
    const status = planStatus("buy", row.basis, quote, monitor.running, now);
    if (status === "参考已过期") return "买入参考已过期，等待新计划。";
    const band = bandPrice(row);
    if (waiting)
      return (
        prefix + "买入观察区 " + band + "，计划 " + row.actualQty + " 股。"
      );
    if (cue?.ready && cue.side === "买入") {
      signal = cue;
      return "5 分钟收线已确认 " + band + "，可考虑买 " + cue.qty + " 股。";
    }
    if (cue?.ready && cue.side === "卖出")
      return "先核对已触发的卖出提醒，暂缓买入。";
    if (status === "高开超3%不追") return "今天高开超过 3%，不追买。";
    if (status === "已越过参考区间") return "已越过 " + band + "，这轮不追买。";
    if (status === "等待放量确认")
      return "已进入 " + band + "，成交量不足，继续等。";
    if (waitingStatuses.has(status))
      return status + "，买入观察区 " + band + "。";
    return (
      "等 5 分钟收线在 " +
      band +
      " 内并满足量价条件，可考虑买 " +
      row.actualQty +
      " 股。"
    );
  }

  function sell(): string {
    if (!position) return "当前没有持仓。";
    if (position.available <= 0) return "当前可卖 0 股，等持仓解锁。";
    const row = plan?.holdings.find((p) => p.code === code && !p.observeOnly);
    const parts: string[] = [];
    const levels =
      todayQuote && !quote?.warnings.length
        ? (quote?.protectionLevels?.filter(
            (level) => level.price > 0 && level.qty > 0,
          ) ?? [])
        : [];
    const protectionTriggered =
      cue?.ready && cue.side === "卖出" && (quote?.protectionQty ?? 0) > 0;
    if (protectionTriggered) {
      signal = cue;
      const hit = levels.filter((level) => quote!.price <= level.price);
      const priceText =
        hit.length > 1
          ? "（" +
            hit
              .map(
                (level) =>
                  level.price.toFixed(2) + " 元对应 " + level.qty + " 股",
              )
              .join("，") +
            "）"
          : hit.length
            ? " " + hit[0]!.price.toFixed(2) + " 元"
            : "";
      parts.push(
        "已触及保护线" +
          priceText +
          "，可考虑卖 " +
          cue.qty +
          " 股，先核对券商现价。",
      );
    } else if (levels.length) {
      const first = levels[0]!;
      const price = first.price.toFixed(2) + " 元";
      const qty = Math.min(first.qty, position.available);
      parts.push(
        waiting
          ? "保护位 " + price + "，对应 " + qty + " 股。"
          : "5 分钟收线跌至 " + price + "或更低，可考虑卖 " + qty + " 股。",
      );
    }
    if (row && currentBasis(row, quote, day)) {
      const band = bandPrice(referenceBand(row.basis, "sell"));
      const status = planStatus("sell", row.basis, quote, monitor.running, now);
      if (status === "参考已过期") parts.push("减仓区间待更新。");
      else if (waiting)
        parts.unshift(
          "减仓观察区 " +
            band +
            "，计划 " +
            reduceQuantity(position.available) +
            " 股。",
        );
      else if (waitingStatuses.has(status))
        parts.unshift(status + "，减仓观察区 " + band + "。");
      else if (status === "已越过参考区间")
        parts.push("已跌出减仓区间 " + band + "。");
      else if (cue?.ready && cue.side === "卖出" && !protectionTriggered) {
        signal = cue;
        parts.unshift(
          "5 分钟收线已确认 " + band + "，可考虑减仓 " + cue.qty + " 股。",
        );
      } else if (!protectionTriggered)
        parts.unshift(
          "5 分钟收线进入 " +
            band +
            "，可考虑减仓 " +
            reduceQuantity(position.available) +
            " 股。",
        );
    }
    if (!parts.length)
      parts.push(row ? "减仓参考待更新。" : "暂无已确认的卖出价。");
    return prefix + parts.join("");
  }
  const buyText = buy();
  const sellText = sell();
  return {
    buy: buyText,
    sell: sellText,
    asOf: Number.isFinite(quoteTime) ? quote?.at : undefined,
    quoteReady: !waiting,
    signal,
  };
}
