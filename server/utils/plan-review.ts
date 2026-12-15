import type { CodexProfile } from "#desk/codex";
import { agentLabel, consult, type Choice } from "#svc/agent";

type Signal = {
  code: string;
  side: "buy" | "sell";
  inPool: boolean;
  affordable: boolean | null;
  restriction: string;
  observationOnly?: boolean;
  intel?: { block: string; sources: { id: string }[] };
};
type Decision = Pick<Choice, "code" | "reason" | "action" | "review">;
const batchSize = 3;
function describeFailure(error: unknown, signal: AbortSignal) {
  if (
    signal.aborted ||
    (error instanceof Error && error.name === "TimeoutError")
  )
    return "复核超时";
  if (
    error instanceof Error &&
    /登录已失效|使用额度或请求频率已达上限|无法启动本机|CLI 不支持|缺少服务地址|模型服务请求失败/.test(
      error.message,
    )
  )
    return error.message;
  return "复核未完成";
}
export async function reviewPlan<T extends Signal>(
  signals: T[],
  context: { portfolio: unknown; allocationRule?: string; limits: unknown },
  current: () => boolean,
  progress: (message: string) => void,
  run = consult,
  profile?: CodexProfile,
) {
  // 持仓即使不能加仓，也必须复核卖出。硬条件未过的新候选无需交给模型。
  const targets = signals
    .filter(
      (e) =>
        e.side === "sell" ||
        e.inPool ||
        (e.affordable &&
          (!e.restriction ||
            (e.observationOnly && e.restriction === "大盘偏弱")) &&
          !e.intel?.block),
    )
    .sort((a, b) => Number(b.side === "sell") - Number(a.side === "sell"));
  const batches: T[][] = [];
  for (let i = 0; i < targets.length; i += batchSize)
    batches.push(targets.slice(i, i + batchSize));
  const results: Decision[][] = batches.map(() => []);
  const deadline = AbortSignal.timeout(90000);
  let next = 0,
    complete = 0,
    missing = 0,
    problem = "";
  const label = agentLabel(profile);
  const task =
    "按优先级逐只返回一个条件预案。池内及新候选评估买入，持仓评估卖出，池内持仓可加仓。buy 用 buyRange，sell 用 range，均待收线确认。restriction 非空或 affordable 不为 true 时不得买入。observationOnly 为 true 时只允许 hold，独立判断个股事件、行业和持仓风险，factor 表示大盘恢复后仍需遵守的上限，不因大盘偏弱这一项单独否决观察。每个文字字段用一句短话，勿自创数字。";
  async function worker() {
    while (next < batches.length && current()) {
      const index = next++,
        batch = batches[index]!;
      let reviewed: Choice[] = [],
        failure = "";
      if (deadline.aborted) failure = "复核超时";
      else {
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(55000)]);
        try {
          reviewed = await run(
            { ...context, task, signals: batch },
            signal,
            false,
            true,
            profile,
          );
        } catch (e) {
          failure = describeFailure(e, signal);
        }
      }
      if (!current()) return;
      for (const e of batch) {
        const found = reviewed.filter((c) => c.code === e.code);
        if (found.length === 1 && found[0]!.review) {
          results[index]!.push(found[0]!);
          continue;
        }
        missing++;
        const reason =
          failure || (found.length ? "复核结论不唯一" : "缺少该股复核结果");
        problem ||= reason;
        results[index]!.push({
          code: e.code,
          action: "hold",
          reason,
          review: {
            verdict: "警惕",
            factor: 0,
            concentration: "待复核",
            why: reason,
            risk: reason,
            abandon: "等待重新复核",
            evidenceIds: [],
          },
        });
      }
      complete++;
      progress(label + " 复核进度 " + complete + "/" + batches.length + " 批");
    }
  }
  progress(label + " 正在复核 " + targets.length + " 只股票");
  await Promise.all([worker(), worker()]);
  let choices = results.flat();
  const warnings: string[] = [];
  if (missing)
    warnings.push(label + " " + problem + "，" + missing + " 只暂列观察。");
  if (context.allocationRule && batches.length > 1 && current()) {
    const finalists = targets.filter(
      (e) =>
        e.affordable &&
        !e.restriction &&
        !e.intel?.block &&
        choices.some(
          (c) =>
            c.code === e.code &&
            c.action === "buy" &&
            c.review?.verdict !== "否决" &&
            (c.review?.factor ?? 0) > 0,
        ),
    );
    if (finalists.length > 1) {
      progress(label + " 正在比较入选股票");
      let top: Choice | undefined;
      try {
        deadline.throwIfAborted();
        const ranked = await run(
          {
            ...context,
            task: "跨批比较；只给最优先的一只 buy，都不合适可全部 hold。",
            signals: finalists,
          },
          deadline,
          false,
          true,
          profile,
        );
        const buys = ranked.filter((c) => c.action === "buy");
        if (buys.length === 1) {
          const candidate = buys[0]!;
          const entry = finalists.find((e) => e.code === candidate.code);
          if (
            entry &&
            candidate.review &&
            candidate.review.verdict !== "否决" &&
            candidate.review.factor > 0 &&
            candidate.review.evidenceIds.every((id) =>
              entry.intel?.sources.some((x) => x.id === id),
            )
          )
            top = candidate;
        }
      } catch (error) {
        warnings.push(
          label +
            " " +
            describeFailure(error, deadline) +
            "，候选比较未完成，本轮暂停新增买入。",
        );
      }
      choices = choices.map((c) => {
        if (c.action !== "buy") return c;
        if (!top?.review || top.code !== c.code || !c.review)
          return {
            ...c,
            action: "hold",
            reason: "本轮未确认优先买入机会，暂列观察。",
          };
        return {
          ...top,
          review: {
            ...top.review,
            factor: Math.min(c.review.factor, top.review.factor) as 0 | 0.5 | 1,
            verdict: c.review.verdict === "警惕" ? "警惕" : top.review.verdict,
          },
        };
      });
    }
  }
  return { choices, warning: warnings.join(" ") };
}
