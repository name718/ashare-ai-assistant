import { z } from "zod";
import { shDay, type Book, type Settings } from "#desk/types";
import type { History } from "#desk/performance";
import { cashAtRisk } from "#desk/stock-risk";
import { baseProfile, type CodexProfile } from "#desk/codex";
import { agentLabel, runAgent } from "#svc/agent";

export function morningRisk(
  pick: { high: number; stop?: number; actualQty: number },
  settings: Settings,
) {
  if (!pick.actualQty) return "仅观察";
  const budget = Number(settings.budget);
  if (!pick.stop || pick.stop >= pick.high || !(budget > 0))
    return "风险待核对";
  const loss = cashAtRisk(pick.high, pick.stop, pick.actualQty);
  if (loss == null || !(loss > 0)) return "风险待核对";
  const amount =
    settings.hideReportAmounts === false
      ? "（约 " + loss.toFixed(2) + " 元）"
      : "";
  return (
    "若从上沿跌至保护线，估亏占总预算 " +
    ((loss * 100) / budget).toFixed(2) +
    "%" +
    amount
  );
}

type Range = { low: number; high: number };
export function executionReview(
  book: Pick<Book, "ledger" | "ideas">,
  history: History,
  since: string,
  through: string,
  alertRange: (id: string, code: string) => Range | null | undefined,
) {
  let buys = 0,
    sells = 0,
    linked = 0,
    compared = 0,
    above = 0,
    below = 0,
    noBand = 0,
    closed = 0,
    higher = 0;
  // 只按真实成交时间归属，撤销记录和模拟交易不计入。
  for (const entry of book.ledger) {
    if (entry.type !== "fill" || entry.void) continue;
    const f = entry.fill,
      at = Date.parse(f.at);
    if (!Number.isFinite(at)) continue;
    const day = shDay(at);
    if (day < since || day > through) continue;
    if (f.idea || f.alertId) linked++;
    if (f.side === "buy") {
      buys++;
      if (!f.idea && !f.alertId) continue;
      const range = f.alertId
        ? alertRange(f.alertId, f.code)
        : book.ideas.find(
            (i) => i.id === f.idea && i.code === f.code && i.side === "buy",
          );
      if (
        !range ||
        !Number.isFinite(range.low) ||
        !Number.isFinite(range.high) ||
        range.low <= 0 ||
        range.low > range.high
      ) {
        noBand++;
        continue;
      }
      compared++;
      if (Number(f.price) > range.high) above++;
      if (Number(f.price) < range.low) below++;
    } else {
      sells++;
      // 只比较卖出后同日的原始收盘价，不将复权、收盘同时成交或盘中价格混入。
      const mark = history[f.code]?.[day];
      if (
        at >= Date.parse(day + "T15:00:00+08:00") ||
        !mark?.dailySource ||
        mark.dailySource === "分钟汇总" ||
        !mark.time.startsWith(day) ||
        !mark.time.endsWith("15:00:00") ||
        mark.daily?.t !== mark.time ||
        !(mark.daily.c > 0)
      )
        continue;
      closed++;
      if (mark.daily.c > Number(f.price)) higher++;
    }
  }
  const total = buys + sells,
    manual = total - linked;
  if (!total)
    return {
      summary: "未登记成交，暂无执行样本。",
      tips: ["核对券商成交明细，有遗漏再补登。"],
    };
  const parts = [
    `买入 ${buys} 笔、卖出 ${sells} 笔，关联 ${linked} 笔、自主 ${manual} 笔。`,
  ];
  const tips: string[] = [];
  if (compared)
    parts.push(
      `${compared} 笔关联买入中，高于上限 ${above} 笔、低于下限 ${below} 笔。`,
    );
  if (above) tips.push("下单前复核价格上限，越过买入区间就停止追价。");
  if (below) tips.push("低于买入区间时，先核对原来的触发条件是否仍成立。");
  if (noBand) {
    parts.push(`${noBand} 笔关联买入缺少原区间，未作比较。`);
    tips.push("核对原提醒，缺少区间的成交先别算作按计划执行。");
  }
  if (closed) {
    parts.push(`${closed} 笔可比卖出中，当日收盘高于卖价 ${higher} 笔。`);
    tips.push("对照卖出时的理由复盘，单看收盘价无法判断卖得对不对。");
  }
  if (sells > closed)
    parts.push(`${sells - closed} 笔卖出缺少后续可比收盘价。`);
  if (manual) tips.push("复盘自主成交时，记下当时的理由和放弃条件。");
  if (!tips.length)
    tips.push(
      buys
        ? "下次下单前继续核对价格区间和提醒有效期。"
        : "核对卖出后剩余股数和可卖数量。",
    );
  return { summary: parts.join(""), tips };
}

// 只传不含金额、代码和用户输入的汇总。模型只能从有事实支持的句子里选择一句。
type SelectTip = (
  prompt: string,
  format: z.ZodType<{ tip: string }>,
  signal: AbortSignal,
) => Promise<unknown>;
export async function dailyCoach(
  day: string,
  review: ReturnType<typeof executionReview>,
  analyst: Settings["analyst"],
  select?: SelectTip,
  timeoutMs = 6000,
  profile: CodexProfile = baseProfile(),
) {
  const { summary, tips } = review;
  const fallback = { day, source: "本地规则", summary, tip: tips[0]! };
  if (analyst !== "codex") return fallback;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const schema = z.object({ tip: z.enum(tips) }).strict();
    const prompt =
      "选出最值得优先落实的一条执行纪律，原样返回 JSON。只使用给定统计和候选句，不调用工具。" +
      JSON.stringify(review);
    const output = await Promise.race([
      select
        ? select(prompt, schema, abort.signal)
        : runAgent(prompt, schema, abort.signal, false, profile),
      new Promise<null>((resolve) =>
        abort.signal.addEventListener("abort", () => resolve(null), {
          once: true,
        }),
      ),
    ]);
    const { tip } = schema.parse(output);
    return { day, source: agentLabel(profile), summary, tip };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}
