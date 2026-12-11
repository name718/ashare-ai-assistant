import { finishPool, PendingQuotes, type PoolRun } from "./pool-recovery";
import { rotatePool, type PoolAssessment } from "./pool-refresh";
import { latestClosedDay } from "./trading-calendar";
import { refreshIndex } from "./index-history";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { z } from "zod";
import { protectionLine, stockBuyGate } from "../../shared/stock-risk";
import { researchSignals } from "../../shared/akshare";
import { akshareQuotes } from "./akshare";
import { enrichSourceExcerpts, loadIntel, reviewInputs } from "./intelligence";
import { reviewPlan } from "#svc/plan-review";
import { agentLabel, type Choice } from "./agent";
import { audit, book, get, put, update, settledDay } from "./storage";
import {
  buyCapacity,
  capitalSplit,
  ledgerView,
  simpleAmount,
} from "../../shared/ledger";
import { shDay, type Book } from "../../shared/types";
import {
  referenceBand,
  type PlanStock,
  type RiskReview,
  type DailyPlan,
} from "../../shared/daily-plan";
const run = promisify(execFile);
const snapshot = z.object({
  excluded: z.record(z.string(), z.string()),
  scores: z.record(z.string(), z.number()),
  scanned: z.number().int().positive(),
  mainboard: z.number().int().nonnegative(),
  eligible: z.number().int().nonnegative(),
  breadth: z
    .object({
      advancers: z.number().int().nonnegative(),
      decliners: z.number().int().nonnegative(),
      ratio: z.number().min(0).max(1),
    })
    .optional(),
  shortlist: z
    .array(
      z.object({
        code: z.string().regex(/^\d{6}$/),
        name: z.string(),
        price: z.number().positive(),
        change: z.number(),
        five: z.number(),
        twenty: z.number(),
        score: z.number(),
      }),
    )
    .max(12),
});
let cached: DailyPlan | null | undefined;
export function currentPlan() {
  if (cached === undefined)
    cached = JSON.parse(get("dailyPlan") || "null") as DailyPlan | null;
  if (
    cached?.analyst !== "研究规则" &&
    cached &&
    Date.now() - Date.parse(cached.generated) > 3600000
  )
    return null;
  return cached;
}
export function reusablePlan(b: Book) {
  const plan = currentPlan();
  return (
    plan?.key === planKey(b) &&
    (plan.reviewWarning
      ? Date.now() - Date.parse(plan.generated) < 300000
      : plan.marketTrend ||
        Date.now() - Date.parse(plan.generated) < 15 * 60000)
  );
}
export function planKey(b: Book, now = Date.now()) {
  const d = new Date(now + 28800000);
  return JSON.stringify([
    "review-v6",
    agentLabel(),
    process.env.ASHARE_AGENT_MODEL,
    shDay(now),
    d.getUTCHours() >= 15 ? "close" : "day",
    b.settings.feed,
    b.settings.analyst,
    b.settings.autoPool,
    ...(b.settings.budgetMode === "auto"
      ? [
          "auto-pool",
          b.settings.budget,
          ledgerView(b.ledger).cash,
          ...ledgerView(b.ledger).positions.map((p) => p.cost),
        ]
      : b.settings.budgetMode === "simple"
        ? ["simple", simpleAmount(b.settings)]
        : [b.settings.budget, b.settings.single, b.settings.perStock]),
    b.settings.poolCap,
    b.pool.map((p) => p.code + "/" + p.source).sort(),
    ledgerView(b.ledger)
      .positions.map((x) => x.code + "@" + x.shares)
      .sort(),
  ]);
}
export async function generatePlan(
  current: () => boolean,
  progress: (message: string) => void,
  force = false,
  refresh?: PoolRun,
) {
  const b = book(),
    s = b.settings,
    key = planKey(b);
  if (!force && reusablePlan(b)) return;
  const account = ledgerView(b.ledger, settledDay());
  const holdings = account.positions.map((p) => p.code);
  progress(refresh ? "正在扫描沪深主板" : "正在读取大盘指数");
  const allocation = capitalSplit(account, s.budget);
  const planningAccount = {
    ...account,
    cash:
      s.budgetMode === "auto" && (Number(account.cash) > 0 || b.cashConfirmed)
        ? account.cash
        : s.budgetMode === "simple"
          ? simpleAmount(s)
          : s.budget,
  };
  const ceiling =
    s.budgetMode === "auto"
      ? Number(allocation.allowance)
      : s.budgetMode === "simple"
        ? Number(simpleAmount(s))
        : Math.min(+s.budget, +s.single, +s.perStock);
  const pool = new Map(b.pool.map((p) => [p.code, p]));
  let market: z.infer<typeof snapshot> = {
    excluded: {},
    scores: {},
    scanned: 0,
    mainboard: 0,
    eligible: 0,
    shortlist: [],
  };
  let marketWarning = "";
  const python =
    process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python");
  const script = resolve("scripts/akshare_market.py");
  const trends = refreshIndex(!!refresh);
  const expectedDay = await latestClosedDay();
  if (refresh) {
    // 先检查指数，收盘数据尚未发布时无需重复扫描数千只股票、调用 AI。
    const index = (await trends).at(-1);
    if (!current()) return;
    if (!expectedDay || !index || index.day !== expectedDay)
      throw new PendingQuotes(
        index && expectedDay
          ? "沪深 300 仅更新至 " +
            index.day +
            "，等待 " +
            expectedDay +
            " 收盘数据"
          : "等待沪深 300 收盘数据和交易日历",
      );
    try {
      const tracked = b.pool
        .filter((p) => p.source !== "个人" && !holdings.includes(p.code))
        .map((p) => p.code);
      const { stdout } = await run(
        python,
        [
          script,
          String(Math.min(ceiling, Number(planningAccount.cash))),
          ...tracked,
        ],
        {
          timeout: 180000,
          maxBuffer: 512000,
          killSignal: "SIGKILL",
        },
      );
      market = snapshot.parse(JSON.parse(stdout));
    } catch {
      if (!pool.size && !holdings.length)
        throw new PendingQuotes("全市场行情暂不可用");
      marketWarning = "全市场扫描暂不可用，本轮仅分析股票池和持仓。";
    }
  }
  if (!current()) return;
  // 即使名额已满，也要先让新候选与原名单同场复核。
  const shortlist = market.shortlist.filter((x) => !holdings.includes(x.code));
  const codes = [
    ...new Set([...pool.keys(), ...holdings, ...shortlist.map((x) => x.code)]),
  ];
  progress(
    refresh ? "正在核对股票池、持仓及新候选的行情" : "正在核对股票池和持仓行情",
  );
  const quotes = codes.length
    ? await akshareQuotes(codes, false, !!refresh).catch((err) => {
        if (refresh) throw new PendingQuotes("个股行情暂不可用");
        throw err;
      })
    : [];
  if (!current()) return;
  if (refresh) {
    const ready = quotes.filter(
      (q) =>
        q.basis?.day === expectedDay &&
        q.indicatorDay &&
        q.dailySource &&
        q.dailySource !== "分钟汇总" &&
        !q.warnings.some((w) => w.includes("刷新失败")),
    );
    if (ready.length !== codes.length)
      throw new PendingQuotes(
        "等待 " + (codes.length - ready.length) + " 只股票的完整日线",
      );
  }
  const marks = Object.fromEntries(
    quotes
      .filter((q) => !q.warnings.some((w) => w.includes("刷新失败")))
      .map((q) => [q.code, q.price]),
  );
  const latestBasis = quotes
    .map((q) => q.basis?.day || "")
    .sort()
    .at(-1);
  const indexRows = await trends;
  const latestIndex = indexRows
    .filter((r) => Date.parse(r.day + "T15:00:00+08:00") <= Date.now())
    .at(-1);
  const marketTrend =
    latestIndex &&
    latestIndex.day === expectedDay &&
    (!latestBasis || latestIndex.day === latestBasis)
      ? latestIndex
      : undefined;
  const evidence = quotes.flatMap((q) => {
    const basis = q.basis,
      owned = holdings.includes(q.code);
    if (
      !basis ||
      basis.day !== latestBasis ||
      q.warnings.some((w) => w.includes("刷新失败")) ||
      Date.now() - Date.parse(basis.day + "T15:00:00+08:00") > 10 * 86400000
    )
      return [];
    const candidate = shortlist.find((x) => x.code === q.code);
    if (!owned && !candidate && !pool.has(q.code)) return [];
    const signal = researchSignals(q.bars)[0];
    const breakout =
      !!signal &&
      signal.time === q.bars.at(-1)?.t &&
      signal.price > signal.level;
    const buyRange = referenceBand(basis, "buy");
    const protection = q.atr ? protectionLine(buyRange.high, q.atr) : null;
    const restriction =
      market.excluded[q.code] ||
      stockBuyGate(
        marketTrend,
        basis.day,
        basis.close,
        q.ma,
        q.atr,
        q.dailyAmount,
        q.mom20,
      ) ||
      (protection == null ? "保护价不可用" : "");
    const budgetKnown =
      s.budgetMode === "auto" ||
      s.budgetMode === "simple" ||
      holdings.every((c) => (marks[c] ?? 0) > 0);
    const affordable = budgetKnown
      ? buyCapacity(planningAccount, q.code, buyRange.high, marks, s) > 0
      : null;
    return [
      {
        code: q.code,
        name: pool.get(q.code)?.name ?? candidate?.name ?? q.name,
        inPool: pool.has(q.code),
        breakout,
        restriction,
        protection,
        buyRange,
        affordable,
        basis,
        side: owned ? ("sell" as const) : ("buy" as const),
        range: referenceBand(basis, owned ? "sell" : "buy"),
        snapshot: candidate,
        position: account.positions.find((x) => x.code === q.code),
      },
    ];
  });
  if (codes.length && !evidence.length)
    throw Error("行情不足以生成预案，请稍后重试");
  let choices: Pick<Choice, "code" | "reason" | "action" | "review">[];
  const cards = new Map<string, RiskReview>();
  const intelCodes = [
    ...new Set([...holdings, ...evidence.map((e) => e.code)]),
  ];
  if (s.analyst === "codex") progress("正在核对近期公告、行业与估值");
  const intel = s.analyst === "codex" ? await loadIntel(intelCodes) : new Map();
  const inputs = new Map(
    evidence.map((e) => [e.code, reviewInputs(e.code, intel, holdings)]),
  );
  if (s.analyst === "codex") {
    const deepTargets = evidence
      .filter(
        (e) => !e.restriction && e.affordable && !inputs.get(e.code)?.block,
      )
      .slice(0, 6);
    if (deepTargets.length) {
      progress("正在读取重点公告摘要");
      await Promise.all(
        deepTargets.map((e) =>
          enrichSourceExcerpts(inputs.get(e.code)!.sources, 2),
        ),
      );
      if (!current()) return;
    }
  }
  const portfolio = account.positions.map((p) => ({
    code: p.code,
    name:
      quotes.find((q) => q.code === p.code)?.name ||
      pool.get(p.code)?.name ||
      p.code,
    industry: intel.get(p.code)?.industry || "未知",
    value: p.shares * (marks[p.code] || Number(p.cost)),
  }));
  let reviewWarning = "";
  if (s.analyst === "codex" && evidence.length) {
    const signals = evidence.map((e) => {
      const intel = inputs.get(e.code)!;
      // 模型引用来源编号，原始链接保留在本地供核对。
      return {
        ...e,
        intel: {
          ...intel,
          sources: intel.sources.map(({ id, source, day, title, excerpt }) => ({
            id,
            source,
            day,
            title,
            excerpt,
          })),
        },
      };
    });
    const reviewed = await reviewPlan(
      signals,
      {
        portfolio,
        allocationRule:
          s.budgetMode === "auto"
            ? "分五份，每轮只优先考虑一只，没有符合触发条件的机会可全部hold。"
            : undefined,
        limits:
          s.budgetMode === "auto"
            ? { total: s.budget, single: allocation.allowance }
            : s.budgetMode === "simple"
              ? { single: simpleAmount(s) }
              : { single: s.single, total: s.budget, perStock: s.perStock },
      },
      current,
      progress,
    );
    choices = reviewed.choices;
    reviewWarning = reviewed.warning;
  } else
    choices = evidence.map((e) => ({
      code: e.code,
      action:
        e.side === "buy" &&
        (e.restriction || !e.affordable || (!e.snapshot && !e.breakout))
          ? "hold"
          : e.side,
      reason:
        e.side === "buy" && e.breakout
          ? "5 分钟收盘突破前五根高点。"
          : e.side === "buy" && !e.snapshot
            ? "继续观察前一交易日高点。"
            : e.side === "buy"
              ? "价量初筛通过，等待收盘突破前一交易日高点"
              : "观察前一交易日低点是否失守",
    }));
  if (!current() || planKey(book()) !== key) return;
  const buys: PlanStock[] = [],
    held: PlanStock[] = [];
  const reservedIndustries: string[] = [];
  for (const ch of choices) {
    const input = inputs.get(ch.code);
    let review: RiskReview | undefined;
    if (s.analyst === "codex" && input && ch.review) {
      const raw = ch.review,
        cited = input.sources.filter((x) => raw.evidenceIds.includes(x.id));
      const count =
        input.same +
        reservedIndustries.filter((i) => i === input.industry).length;
      const sectorValue = portfolio
        .filter((p) => p.industry === input.industry)
        .reduce((v, p) => v + p.value, 0);
      const sectorRoom = Number(s.budget) * 0.4 - sectorValue;
      const weightCap =
        s.budgetMode !== "auto"
          ? 1
          : sectorRoom >= ceiling
            ? 1
            : sectorRoom >= ceiling * 0.5
              ? 0.5
              : 0;
      const block =
        input.block ||
        (count >= 2
          ? "同一行业已有两只持仓或候选"
          : weightCap === 0
            ? "该行业剩余额度不足半份"
            : "");
      const badCitation = raw.evidenceIds.some(
        (id) => !input.sources.some((x) => x.id === id),
      );
      const factor = Math.min(
        input.cap,
        weightCap,
        raw.factor,
        raw.verdict === "否决" || block || badCitation
          ? 0
          : raw.verdict === "警惕" || count
            ? 0.5
            : 1,
      ) as 0 | 0.5 | 1;
      review = {
        verdict:
          factor === 0
            ? raw.verdict === "否决" ||
              (input.block &&
                input.sources.some((x) => x.title === input.block))
              ? "否决"
              : "警惕"
            : factor === 0.5
              ? "警惕"
              : "通过",
        factor,
        concentration:
          input.industry +
          " · 同行业已有 " +
          count +
          " 只。" +
          raw.concentration,
        why: block || raw.why,
        risk: block || (badCitation ? "证据编号未核实" : raw.risk),
        abandon: raw.abandon,
        sources: [
          ...new Set([
            ...input.sources.filter((x) => x.title === block),
            ...cited,
          ]),
        ],
      };
      cards.set(ch.code, review);
    }
    const e = evidence.find((e) => e.code === ch.code);
    if (
      e &&
      (e.side === "buy" || e.inPool) &&
      e.affordable &&
      !e.restriction &&
      e.protection != null &&
      ch.action === "buy" &&
      (s.analyst !== "codex" ||
        (review &&
          review.factor > 0 &&
          buyCapacity(
            planningAccount,
            e.code,
            e.buyRange.high,
            marks,
            s,
            review.factor,
          ) > 0)) &&
      buys.length < (s.budgetMode === "auto" ? 1 : 3) &&
      !buys.some((p) => p.code === e.code)
    ) {
      if (input) reservedIndustries.push(input.industry);
      buys.push({
        review,
        code: e.code,
        name: e.name,
        basis: e.basis,
        reason: ch.reason,
        stop: e.protection,
      });
    }
  }
  for (const e of evidence.filter((x) => x.side === "sell")) {
    const ch = choices.find(
      (x) =>
        x.code === e.code &&
        (x.action === "hold" || x.action === "sell" || x.action === "buy"),
    );
    held.push({
      code: e.code,
      name: e.name,
      basis: e.basis,
      review: cards.get(e.code),
      reason: ch?.reason || "观察支撑位，收线确认后复核。",
      ...(ch?.action !== "sell" ? { observeOnly: true } : {}),
    });
  }
  const plan = {
    key,
    generated: new Date(Date.now()).toISOString(),
    analyst: s.analyst === "codex" ? agentLabel() : "研究规则",
    scanned: market.scanned,
    mainboard: market.mainboard,
    eligible: market.eligible,
    buys,
    holdings: held,
    marketWarning,
    reviewWarning,
    marketTrend,
    breadth: market.breadth,
    poolReviews: codes.map((code) => {
      const e = evidence.find((v) => v.code === code),
        choice = choices.find((v) => v.code === code);
      const status = !e
        ? "缺少行情"
        : e.side === "sell" && choice?.action === "sell"
          ? "关注减仓"
          : e.restriction
            ? e.restriction
            : e.affordable === false
              ? "预算不足一手"
              : e.affordable === null
                ? "待核对预算"
                : buys.some((p) => p.code === code)
                  ? "关注买点"
                  : choice
                    ? "继续观察"
                    : "暂无判断";
      return {
        code,
        status:
          cards.get(code)?.factor === 0 && status !== "关注减仓"
            ? cards.get(code)!.risk
            : status,
        review: cards.get(code),
        reason:
          e?.restriction && status === e.restriction
            ? "暂停新增买入"
            : choice?.reason || "",
      };
    }),
  };
  if (refresh && (marketWarning || (refresh === "补刷" && reviewWarning)))
    throw new PendingQuotes(
      marketWarning ? "全市场行情暂不可用" : "AI 复核未完成",
    );
  const assessments: PoolAssessment[] = [];
  const unavailable =
    marketWarning ||
    reviewWarning ||
    (!marketTrend || marketTrend.day !== expectedDay ? "收盘数据待核对" : "");
  if (refresh && !unavailable) {
    for (const e of evidence) {
      if (e.side !== "buy" || pool.get(e.code)?.source === "个人") continue;
      const review = cards.get(e.code);
      const input = inputs.get(e.code);
      const choice = choices.find((c) => c.code === e.code);
      const code = e.code;
      const score = e.snapshot?.score ?? market.scores[code];
      // 未核实的数据不能作为淘汰依据，也不允许新股绕过复核。
      if (e.affordable === false) {
        assessments.push({ code, decision: "remove", reason: "预算不足一手" });
        continue;
      }
      if (
        e.affordable == null ||
        ["日线样本不足", "成交额待核对", "大盘数据待更新"].includes(
          e.restriction,
        )
      )
        continue;
      if (e.restriction) {
        assessments.push({ code, decision: "remove", reason: e.restriction });
        continue;
      }
      if (
        score == null ||
        !choice ||
        (s.analyst === "codex" &&
          (!review ||
            !input?.annAvailable ||
            !input.industry ||
            input.industry === "未知" ||
            portfolio.some((p) => p.industry === "未知")))
      )
        continue;
      if (review?.factor === 0) {
        assessments.push({ code, decision: "remove", reason: review.risk });
        continue;
      }
      if (
        !buyCapacity(
          planningAccount,
          code,
          e.buyRange.high,
          marks,
          s,
          review?.factor ?? 1,
        )
      ) {
        assessments.push({
          code,
          decision: "remove",
          reason: "调整仓位后不足一手",
        });
        continue;
      }
      const priority = buys.some((p) => p.code === code);
      assessments.push({
        code,
        decision: "eligible",
        priority,
        score,
        reason: choice.reason,
        item: {
          code,
          name: e.name,
          price: e.basis.close,
          source: s.analyst === "codex" ? "Codex" : "研究规则",
          at: plan.generated,
          reason: choice.reason,
          watch: "等待五分钟收线确认买入观察区间",
        },
      });
    }
  }
  update((state) => {
    if (planKey(state) !== key) throw Error("账户或股票池已更新，请重试");
    if (refresh) {
      let summary =
        refresh +
        "刷新未完成，" +
        (marketWarning
          ? "全市场行情不可用"
          : reviewWarning
            ? "AI 复核不完整"
            : "收盘数据待核对") +
        "，保留原名单";
      if (!unavailable) {
        const result = rotatePool(state.pool, holdings, s.poolCap, assessments);
        state.pool = result.pool;
        summary =
          (refresh === "补刷" ? "补刷" : refresh + "刷新") +
          " · 新增 " +
          result.added.length +
          " 只，移出 " +
          result.removed.length +
          " 只" +
          (result.pending.length
            ? "，待核对 " + result.pending.length + " 只"
            : "");
        finishPool(refresh, summary, Date.now());
        for (const p of result.removed)
          audit(
            state,
            "自动移出 · " + p.name + " " + p.code + " · " + p.reason,
          );
        for (const p of result.added)
          audit(
            state,
            "候选入池 · " + p.name + " " + p.code + " · " + p.reason,
          );
      }
      if (unavailable) put("poolRetry", "null");
      // 被淘汰或未入池的新候选不能继续作为优先买点发布。
      const tracked = new Set([...state.pool.map((p) => p.code), ...holdings]);
      plan.buys = buys.filter((p) => tracked.has(p.code));
      plan.poolReviews = plan.poolReviews.filter((p) => tracked.has(p.code));
      put(
        "poolRefreshStatus",
        new Date(Date.now()).toLocaleString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
        }) +
          " · " +
          summary,
      );
      audit(
        state,
        "股票池 · " + summary + (unavailable ? " · " + unavailable : ""),
      );
    }
    plan.key = planKey(state);
    put("dailyPlan", JSON.stringify(plan));
    audit(
      state,
      (refresh
        ? "每日预案 · 扫描 " + market.scanned + " 条，"
        : "池内复核 · ") +
        "买入观察 " +
        plan.buys.length +
        " 只，持仓复核 " +
        held.length +
        " 只",
    );
  });
  cached = plan;
}
