import type { DailyPlan } from "#desk/daily-plan";
import type { PoolRefreshFeedback } from "#desk/pool-feedback";
import type { PoolAssessment } from "./pool-refresh";
import { book, get, put, transaction } from "./storage";

const key = "poolRefreshFeedback";

export function newCandidateFeedback(
  codes: string[],
  assessments: PoolAssessment[],
  admitted: Set<string>,
  reviewed?: Set<string>,
) {
  const assessed = new Map(assessments.map((entry) => [entry.code, entry]));
  const counts = new Map<string, number>();
  let qualifiedNew = 0;
  for (const code of codes) {
    const item = assessed.get(code);
    if (item?.decision === "eligible") qualifiedNew++;
    if (admitted.has(code)) continue;
    const reason =
      item?.decision === "eligible"
        ? "按名额和排名，本轮未入选"
        : item?.reason || "个股行情待核对";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return {
    newCandidates: codes.length,
    aiReviewedNew:
      reviewed && codes.filter((code) => reviewed.has(code)).length,
    qualifiedNew,
    reasons: [...counts]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
  };
}

export function savePoolFeedback(status: string, result: PoolRefreshFeedback) {
  put(key, JSON.stringify({ status, result }));
}

export function currentPoolFeedback(
  status?: string,
): PoolRefreshFeedback | null {
  const saved = JSON.parse(get(key) || "null");
  return saved && saved.status === status ? saved.result : null;
}

export function poolStatusTime(at: Date) {
  return at.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}

// 旧版只保留最近一份预案，启动调度前核对同一秒的成功状态和审计记录。
// 池内分析生成的预案不可用来回填上一次全市场刷新。
export function restorePoolFeedback() {
  if (get(key) !== undefined) return;
  transaction(() => {
    if (get(key) !== undefined) return;
    const status = get("poolRefreshStatus");
    const match = status?.match(
      /^(.+) · ((手动刷新|自动刷新|补刷) · 新增 (\d+) 只，移出 (\d+) 只(?:，待核对 (\d+) 只)?)$/,
    );
    if (!status || !match) return;
    const plan = JSON.parse(get("dailyPlan") || "null") as DailyPlan | null;
    if (!plan?.scanned || plan.marketWarning || plan.reviewWarning) return;
    const at = new Date(plan.generated);
    if (!Number.isFinite(at.getTime()) || poolStatusTime(at) !== match[1])
      return;
    const records = book().audit;
    const index = records.findLastIndex(
      (entry) =>
        entry.text === "股票池 · " + match[2] &&
        poolStatusTime(new Date(entry.at)) === match[1],
    );
    const scan = records[index + 1];
    if (
      index < 0 ||
      !scan ||
      !scan.text.startsWith("每日预案 · 扫描 " + plan.scanned + " 条，") ||
      poolStatusTime(new Date(scan.at)) !== match[1]
    )
      return;
    const trend = plan.marketTrend;
    savePoolFeedback(status, {
      run:
        match[3] === "补刷"
          ? "补刷"
          : match[3] === "自动刷新"
            ? "自动"
            : "手动",
      at: records[index]!.at,
      scanned: plan.scanned,
      mainboard: plan.mainboard,
      screened: plan.eligible,
      added: Number(match[4]),
      removed: Number(match[5]),
      pendingExisting: Number(match[6] ?? 0),
      market: trend && { day: trend.day, close: trend.close, ma: trend.ma },
    });
  });
}
