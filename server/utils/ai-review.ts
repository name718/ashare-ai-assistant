import { z } from "zod";
import { paperReport } from "#paper-tracking";
import { agentLabel, runAgent } from "#svc/agent";
import { closedTradeStats } from "#desk/account-review";
import { db } from "#desk/database";
import { ledgerView } from "#desk/ledger";
import type { Book } from "#desk/types";

export const coachReportSchema = z
  .object({
    headline: z.string().min(1).max(120),
    discipline: z.string().min(1).max(260),
    weaknesses: z.array(z.string().min(1).max(160)).min(1).max(3),
    nextActions: z.array(z.string().min(1).max(160)).min(1).max(3),
    sampleWarning: z.string().min(1).max(160),
  })
  .strict();

export type CoachReport = z.infer<typeof coachReportSchema>;
export type StoredAiReview = {
  generatedAt: string;
  source: string;
  sampleCount: number;
  report: CoachReport;
};

type PerfInput = {
  curve: { day: string; account: number; index: number }[];
  drawdown: number | null;
  stats: ReturnType<typeof closedTradeStats>;
};

export function latestAiReview(): StoredAiReview | null {
  const row = db.prepare("SELECT v FROM kv WHERE k=?").get("aiReview") as
    | { v?: string }
    | undefined;
  if (!row?.v) return null;
  try {
    return JSON.parse(row.v) as StoredAiReview;
  } catch {
    return null;
  }
}

export function buildReviewSnapshot(b: Book, perf?: PerfInput) {
  const stats = perf?.stats ?? closedTradeStats(b.ledger);
  const curve = perf?.curve ?? [];
  const drawdown = perf?.drawdown ?? null;
  const paper = paperReport(1);
  const account = ledgerView(b.ledger);
  const accountReturnPct =
    curve.length >= 2
      ? Number(((curve.at(-1)!.account - 1) * 100).toFixed(2))
      : null;
  const indexReturnPct =
    curve.length >= 2
      ? Number(((curve.at(-1)!.index - 1) * 100).toFixed(2))
      : null;
  const closedTotal = stats.linked.count + stats.manual.count;
  const recentFills = b.ledger
    .flatMap((e) => (e.type === "fill" && !e.void ? [e] : []))
    .slice(-12)
    .map((e) => ({
      day: e.at.slice(0, 10),
      code: e.fill.code,
      side: e.fill.side,
      qty: e.fill.qty,
      linked: !!e.fill.idea,
    }));
  return {
    positionsCount: account.positions.length,
    periodDays: curve.length,
    accountReturnPct,
    indexReturnPct,
    maxDrawdownPct: drawdown == null ? null : Number(drawdown.toFixed(2)),
    linkedStats: stats.linked,
    manualStats: stats.manual,
    closedTotal,
    paperTracking: {
      totalAlerts: paper.total,
      simulatedFills: paper.fills,
      vsHoldDifference: paper.values?.difference ?? null,
    },
    recentFills,
  };
}

export function ruleBasedReview(
  snap: ReturnType<typeof buildReviewSnapshot>,
): CoachReport {
  const total = snap.closedTotal + snap.paperTracking.simulatedFills;
  const lowSample = total < 10;
  const headline =
    total === 0
      ? "当前尚无已平仓样本，先保持轻仓纪律积累记录"
      : snap.accountReturnPct != null &&
          snap.indexReturnPct != null &&
          snap.accountReturnPct >= snap.indexReturnPct
        ? `近 ${snap.periodDays} 个收盘日跑赢沪深 300，继续守住仓位与保护线`
        : "当前样本表现偏弱或波动较大，先严格减少计划外操作";

  const disciplineParts: string[] = [];
  if (snap.linkedStats.count > 0 || snap.manualStats.count > 0) {
    disciplineParts.push(
      `关联建议已平 ${snap.linkedStats.count} 笔（胜率 ${snap.linkedStats.winRate == null ? "—" : snap.linkedStats.winRate.toFixed(1) + "%"}），自主买入已平 ${snap.manualStats.count} 笔（胜率 ${snap.manualStats.winRate == null ? "—" : snap.manualStats.winRate.toFixed(1) + "%"}）。`,
    );
  } else {
    disciplineParts.push("目前还没有完整闭环的实盘平仓交易。");
  }
  if (snap.paperTracking.simulatedFills > 0) {
    disciplineParts.push(
      `影子模拟盘已成交 ${snap.paperTracking.simulatedFills} 笔，相对冻结原持仓差额 ${snap.paperTracking.vsHoldDifference == null ? "待收盘核算" : snap.paperTracking.vsHoldDifference + " 元"}。`,
    );
  }

  const weaknesses: string[] = [];
  if (snap.manualStats.count > snap.linkedStats.count)
    weaknesses.push("自主交易笔数多于关联建议，容易引入情绪化追单。");
  if (snap.maxDrawdownPct != null && snap.maxDrawdownPct > 8)
    weaknesses.push(
      `近 30 天收盘最大回撤达 ${snap.maxDrawdownPct}%，需检查是否按保护线及时减仓。`,
    );
  if (!weaknesses.length)
    weaknesses.push("有效闭环样本仍偏少，尚无法判断策略在不同市场下的稳定性。");

  const nextActions: string[] = [
    "继续按自动分配分五份执行，弱市保持空仓或轻仓观察。",
    "每次在券商实际成交后及时回填，确保保护线和复盘口径准确。",
  ];
  if (lowSample)
    nextActions.push(
      "先通过影子模拟盘或小资金跑满 15–20 笔闭环，再评估是否调整资金规模。",
    );

  return {
    headline,
    discipline: disciplineParts.join(" "),
    weaknesses: weaknesses.slice(0, 3),
    nextActions: nextActions.slice(0, 3),
    sampleWarning: lowSample
      ? `当前实盘与模拟闭环合计仅 ${total} 笔，样本量不足 10 笔，统计结论仅供纪律参考。`
      : `基于 ${snap.closedTotal} 笔实盘平仓与 ${snap.paperTracking.simulatedFills} 笔模拟成交生成，仍需结合大盘周期持续观察。`,
  };
}

export async function generateAiReview(
  b: Book,
  perf?: PerfInput,
): Promise<StoredAiReview> {
  const snap = buildReviewSnapshot(b, perf);
  let report: CoachReport;
  let source: string;
  if (b.settings.analyst === "codex") {
    const prompt =
      "你是个人 A 股新手交易复盘教练。仅根据所附实盘统计、净值回撤与影子模拟盘数据作答，不得编造未出现的成交、收益率或个股行情。用简洁大白话输出诊断：1) headline 一句话总评；2) discipline 对比关联建议与自主买入及模拟盘执行纪律；3) weaknesses 列出 1–3 个最具体失分点或风险；4) nextActions 给出 1–3 条下周可直接执行的动作；5) sampleWarning 明确说明样本是否充足（实盘+模拟不足 10 笔必须提示样本偏小）。不得承诺收益。\n" +
      JSON.stringify(snap);
    report = await runAgent(prompt, coachReportSchema);
    source = agentLabel();
  } else {
    report = ruleBasedReview(snap);
    source = "规则复盘";
  }
  const stored: StoredAiReview = {
    generatedAt: new Date().toISOString(),
    source,
    sampleCount: snap.closedTotal + snap.paperTracking.simulatedFills,
    report,
  };
  db.prepare(
    "INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
  ).run("aiReview", JSON.stringify(stored));
  return stored;
}
