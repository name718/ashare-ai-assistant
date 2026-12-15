import { z } from "zod";
import { paperReport } from "#paper-tracking";
import { baseProfile } from "#desk/codex";
import { agentLabel, runAgent } from "#svc/agent";
import { closedTradeStats } from "#desk/account-review";
import { db } from "#desk/database";
import { ledgerView } from "#desk/ledger";
import { shDay, type Book } from "#desk/types";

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

// 旧版报告将模拟成交并入实盘样本，不再作为当前报告展示。
const reviewKey = "aiReview:actual-closed-30d";

export function latestAiReview(): StoredAiReview | null {
  const row = db.prepare("SELECT v FROM kv WHERE k=?").get(reviewKey) as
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
  const now = Date.now();
  const since = shDay(now - 29 * 86400000),
    through = shDay(now);
  const stats = perf?.stats ?? closedTradeStats(b.ledger, since, through);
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
    .filter((e) => {
      const day = shDay(Date.parse(e.at));
      return day >= since && day <= through;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-12)
    .map((e) => ({
      day: shDay(Date.parse(e.at)),
      code: e.fill.code,
      side: e.fill.side,
      qty: e.fill.qty,
      linked: !!(e.fill.idea || e.fill.alertId),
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

function sampleNote(count: number) {
  return `近 30 天的实盘平仓样本为 ${count} 笔。${count < 10 ? "样本偏少，暂难判断策略效果。" : "胜率仅反映这些已平仓交易。"}`;
}

export function ruleBasedReview(
  snap: ReturnType<typeof buildReviewSnapshot>,
): CoachReport {
  const n = snap.closedTotal;
  let headline = n
    ? `近 30 天实盘已平仓 ${n} 笔，等待同期净值与指数数据。`
    : "近 30 天尚无已平仓的实盘买入记录。";
  if (n && snap.accountReturnPct != null && snap.indexReturnPct != null)
    headline = `近 ${snap.periodDays} 个收盘日账户收益 ${snap.accountReturnPct}%，同期沪深 300 为 ${snap.indexReturnPct}%。`;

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
      `模拟账户累计成交 ${snap.paperTracking.simulatedFills} 笔，相对原持仓差额${snap.paperTracking.vsHoldDifference == null ? "待估值" : " " + snap.paperTracking.vsHoldDifference + " 元"}。`,
    );
  }

  const weaknesses: string[] = [];
  if (snap.manualStats.count > snap.linkedStats.count)
    weaknesses.push("自主买入的平仓笔数更多，比较两组胜率时留意样本数。");
  if (snap.maxDrawdownPct != null && snap.maxDrawdownPct > 8)
    weaknesses.push(
      `近 30 天收盘最大回撤达 ${snap.maxDrawdownPct}%，需检查是否按保护线及时减仓。`,
    );
  if (!weaknesses.length)
    weaknesses.push(
      n < 10
        ? "实盘平仓记录较少，单笔盈亏对胜率的影响很大。"
        : "近 30 天的胜率只反映这段行情。",
    );

  const nextActions: string[] = [
    "对照券商交割单，核实已登记的价格、股数和费用。",
  ];

  return {
    headline,
    discipline: disciplineParts.join(" "),
    weaknesses: weaknesses.slice(0, 3),
    nextActions: nextActions.slice(0, 3),
    sampleWarning: sampleNote(n),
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
      "你是个人 A 股新手交易复盘教练，仅根据所附记录总结纪律。closedTotal 是近 30 天实盘已平仓的买入批数。paperTracking 是单独的累计模拟结果，其中一次买入或卖出均可计为一次模拟成交。请分开评价。实盘样本少于 10 笔时说明局限。净值或指数缺失时不能判断跑赢跑输。避免给出未经记录支持的评价，也不要建议通过增加交易来积累样本。用简洁中文输出 headline、discipline、weaknesses、nextActions 和 sampleWarning。\n" +
      JSON.stringify(snap);
    const profile = baseProfile(b.settings.codex);
    report = await runAgent(
      prompt,
      coachReportSchema,
      undefined,
      false,
      profile,
    );
    report.sampleWarning = sampleNote(snap.closedTotal);
    source = agentLabel(profile);
  } else {
    report = ruleBasedReview(snap);
    source = "规则复盘";
  }
  const stored: StoredAiReview = {
    generatedAt: new Date().toISOString(),
    source,
    sampleCount: snap.closedTotal,
    report,
  };
  db.prepare(
    "INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
  ).run(reviewKey, JSON.stringify(stored));
  return stored;
}
