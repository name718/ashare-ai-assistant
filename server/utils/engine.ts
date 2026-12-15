import { observeLab, labCodes } from "./strategy-lab";
import { observePaper, paperCodes } from "#paper-tracking";
import { exchangeOpen } from "./trading-calendar";
import { tradeSignalExpiry, tradingClock } from "#desk/trading-schedule";
import { actionCue, marketOpen } from "../../shared/action-cue";
import {
  claimPoolRetry,
  deferPool,
  PendingQuotes,
  type PoolRun,
} from "./pool-recovery";
import { currentPoolFeedback } from "./pool-feedback";
import { poolDue } from "./pool-refresh";
import { enqueueTradeAlert, notificationPreferences } from "./dichat";
import { riskAdjustedShares, protectionLine } from "../../shared/stock-risk";
import { holdingProtection, sellReferences } from "../../shared/stock-detail";
import { marks } from "./performance-marks";
import { recordPriceAlerts } from "./stock-detail";
import { currentPlan, generatePlan, planKey, reusablePlan } from "./daily-plan";
import { akshareQuotes } from "./akshare";
import { screen } from "./screen";
import { randomUUID } from "node:crypto";
import {
  book,
  update,
  audit,
  expire,
  get,
  put,
  settledDay,
  db,
} from "./storage";
import { analysisProfile } from "#desk/codex";
import { agentLabel, consult, type Choice } from "./agent";
import { market, fresh, continuous } from "./market";
import { capitalSplit, ledgerView, buyCapacity } from "../../shared/ledger";
import { shDay, type Quote, type Book } from "../../shared/types";

function snapshotMarks(quotes: Quote[], maxAge: number) {
  const now = Date.now();
  return Object.fromEntries(
    quotes
      .filter(
        (q) =>
          !q.warnings.length &&
          q.price > 0 &&
          now >= Date.parse(q.at) &&
          now - Date.parse(q.at) <= maxAge,
      )
      .map((q) => [q.code, q.price]),
  );
}
function quoteEvidence(q: Quote) {
  return {
    provider: q.barSource || "Tushare",
    lastBar: q.bars.at(-1),
    basis: q.basis,
    ma20: q.ma,
    atr14: q.atr,
    relative: q.relative,
    rvol: q.rvol,
    industry: q.industry,
    dailyAmount: q.dailyAmount,
    news: q.news,
  };
}
function assessment(q: Quote, b: Book) {
  const p = ledgerView(b.ledger, settledDay()).positions.find(
    (x) => x.code === q.code,
  );
  const breakout =
    q.ma !== null &&
    q.price > q.ma &&
    q.relative !== null &&
    q.relative > 0 &&
    q.rvol !== null &&
    q.rvol >= 1.3;
  const risk = !!p && q.atr !== null && q.price <= Number(p.cost) - 2 * q.atr;
  const concentrated =
    b.settings.budgetMode !== "auto" &&
    b.settings.budgetMode !== "simple" &&
    !!p &&
    q.price * p.shares > Number(b.settings.perStock);
  const weak =
    !!p &&
    q.ma !== null &&
    q.price < q.ma &&
    q.relative !== null &&
    q.relative < 0;
  const sell = risk || weak || concentrated;
  return {
    buy: breakout && !sell,
    sell,
    risk,
    reason: risk
      ? "现价低于持仓成本减两倍 ATR"
      : concentrated
        ? "单股市值超出已设上限"
        : weak
          ? "价格低于均线且弱于行业"
          : breakout
            ? "日线趋势向上、强于行业且同段放量"
            : "等待趋势与量价确认",
  };
}
export class Monitor {
  running = false;
  quotes: Quote[] = [];
  message = "未启动";
  lastPoll = "";
  lastAnalysis = "";
  scanMessage = "";
  private timer?: ReturnType<typeof setInterval>;
  private epoch = 0;
  private screenedDay = "";
  private screening = false;
  private next = 0;
  private polling = false;
  private pricingPaper = false;
  private pricingLab = false;
  private labWarning = "";
  // 真实盯盘优先。已退出观察池的模拟持仓单独取价，不进入真实行情或通知。
  private async trackLab(received: Quote[], epoch: number) {
    if (this.pricingLab || !marketOpen(Date.now())) return;
    this.pricingLab = true;
    try {
      const codes = new Set(received.map((q) => q.code));
      const extra = labCodes().filter((code) => !codes.has(code));
      const other = extra.length
        ? await akshareQuotes(extra, false).catch(() => [])
        : [];
      const now = Date.now();
      if (!this.running || this.epoch !== epoch || !marketOpen(now)) return;
      const state = book(),
        current = currentPlan();
      if (state.settings.feed !== "akshare") return;
      const plan =
        current?.key === planKey(state, now) &&
        !current.reviewWarning &&
        !current.marketWarning
          ? current
          : null;
      observeLab({
        quotes: [...received, ...other],
        book: state,
        account: ledgerView(state.ledger, settledDay()),
        plan,
        now,
      });
      this.labWarning = extra.length > other.length ? "部分模拟行情暂缺" : "";
    } catch {
      this.labWarning = "模拟对照本轮未完成，等待下次行情";
    } finally {
      this.pricingLab = false;
    }
  }
  private calendarPending = false;
  private replayed = "";
  lastGoodPoll = 0;
  private analyzing = false;
  private abort?: AbortController;
  private seen = new Map<string, string>();
  planning = false;
  private refreshingPool = false;
  planMessage = "";
  private retryPlanAt = 0;
  private planJob?: Promise<void>;
  // 只在交易日历已确认开市后调用。与简报开关解耦，进程重启也不重复执行。
  requestDailyPool() {
    if (!this.running || this.planning) return;
    const s = book().settings;
    if (s.feed !== "akshare" || !s.autoPool) return;
    const now = Date.now();
    if (
      !poolDue(
        now,
        notificationPreferences().morningTime,
        get("poolRefreshDay"),
      )
    )
      return;
    const claim = db
      .prepare(
        "INSERT INTO kv(k,v) VALUES('poolRefreshDay',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE kv.v<>excluded.v",
      )
      .run(shDay(now));
    if (claim.changes) return this.requestPlan(true, "自动");
  }
  requestPendingPool(now: number) {
    if (!this.running || this.planning) return;
    const s = book().settings;
    if (s.feed === "akshare" && claimPoolRetry(now, s.autoPool))
      return this.requestPlan(true, "补刷");
  }
  requestPlan(force = false, refresh?: PoolRun) {
    const b = book();
    if (b.settings.feed !== "akshare") return;
    if (this.planning) return this.planJob;
    if (!force && (Date.now() < this.retryPlanAt || reusablePlan(b))) return;
    const epoch = this.epoch;
    if (refresh && refresh !== "补刷")
      put(
        "poolRefreshStatus",
        shDay() + " " + refresh + "刷新未完成，原名单已保留，可手动重试",
      );
    this.planning = true;
    this.refreshingPool = !!refresh;
    this.planMessage = "正在准备预案";
    return (this.planJob = generatePlan(
      () => epoch === this.epoch,
      (msg) => {
        if (epoch === this.epoch) this.planMessage = msg;
      },
      force,
      refresh,
    )
      .then(() => {
        if (epoch !== this.epoch) return;
        this.planMessage = "预案已更新";
        if (refresh) {
          // 盘前/盘后也要为换入的新股更新一次图表行情。
          this.replayed = "";
          this.next = 0;
        }
      })
      .catch((err) => {
        if (epoch === this.epoch) {
          this.retryPlanAt = Date.now() + 300000;
          if (refresh && err instanceof PendingQuotes) {
            deferPool(refresh, err.message);
            this.planMessage = get("poolRefreshStatus") || err.message;
            return;
          }
          this.planMessage =
            err instanceof Error && !err.message.includes("Command failed")
              ? err.message
              : "全市场行情暂时不可用，请稍后重新生成";
        }
      })
      .finally(() => {
        this.planning = false;
        this.refreshingPool = false;
      }));
  }
  reset(stop = false) {
    this.epoch++;
    this.planMessage = "";
    this.retryPlanAt = 0;
    this.abort?.abort();
    this.seen.clear();
    this.next = 0;
    this.screenedDay = "";
    if (stop) {
      this.running = false;
      clearInterval(this.timer);
      this.timer = undefined;
      this.message = "已暂停";
      this.lastAnalysis = "";
      this.scanMessage = "";
    }
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.next = 0;
    this.message = "等待行情";
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
    this.timer.unref();
    void this.tick();
  }
  async tick() {
    if (!this.running || this.polling || Date.now() < this.next) return;
    const b = book(),
      s = b.settings,
      epoch = this.epoch;
    const clock = tradingClock();
    if (s.feed !== "demo") {
      if (this.calendarPending) return;
      this.calendarPending = true;
      let open;
      try {
        open = await exchangeOpen();
      } finally {
        this.calendarPending = false;
      }
      if (epoch !== this.epoch || !this.running) return;
      // 按交易日区分盘前、午休和盘后缓存，避免次日仍停留在上一轮行情。
      const phase =
        clock.day +
        (clock.minute >= 910
          ? "/close"
          : clock.minute >= 690
            ? "/lunch"
            : "/before");
      if (
        !open ||
        (!clock.session && (this.replayed === phase || s.feed !== "akshare"))
      ) {
        this.next = Date.now() + 15000;
        return;
      }
      if (!clock.session) this.replayed = phase;
    }
    if (s.feed === "akshare" && clock.session) {
      this.requestDailyPool();
      this.requestPlan();
    }
    const screenKey = shDay();
    if (
      s.feed !== "akshare" &&
      !this.screening &&
      s.autoPool &&
      s.universe.length &&
      this.screenedDay !== screenKey &&
      (s.feed === "demo" ||
        new Date(Date.now() + 8 * 3600000).getUTCHours() >= 8)
    ) {
      this.screenedDay = screenKey;
      this.screening = true;
      this.scanMessage = "正在筛选候选股票";
      void screen(() => this.running && epoch === this.epoch)
        .then((n) => {
          if (epoch === this.epoch)
            this.scanMessage = "最近初选新增 " + n + " 只";
        })
        .catch((e) => {
          if (epoch === this.epoch) this.scanMessage = e.message;
        })
        .finally(() => {
          this.screening = false;
        });
    }
    if (s.feed === "live" && !continuous()) {
      this.message = "非连续竞价时段，等待开盘";
      this.next = Date.now() + 10000;
      return;
    }
    const codes = [
      ...new Set([
        ...ledgerView(b.ledger, settledDay()).positions.map((p) => p.code),
        ...(s.feed === "akshare"
          ? (currentPlan()?.buys || []).map((p) => p.code)
          : []),
        ...b.pool.map((p) => p.code),
        ...(s.autoPool && s.feed !== "akshare" ? s.universe : []),
      ]),
    ];
    const tracked = s.feed === "demo" ? [] : paperCodes();
    const extra = tracked.filter((code) => !codes.includes(code));
    if (!codes.length && s.feed === "akshare" && clock.session)
      void this.trackLab([], epoch);
    if (!codes.length && !extra.length) {
      this.message = "请先添加股票或开启自动选股";
      return;
    }
    this.polling = true;
    const research = s.feed === "akshare";
    const researchSec = Math.min(1800, Math.max(60, s.interval));
    this.next =
      Date.now() +
      (research ? (clock.session ? researchSec : 15) : s.interval) * 1000;
    try {
      const withSpot = research && !!clock.session && s.interval < 300;
      const fetchQuotes = (list: string[]) =>
        research
          ? akshareQuotes(list, withSpot)
          : market(list, s, get("token") || "");
      const feed = s.feed;
      if (extra.length && feed !== "demo" && !this.pricingPaper) {
        this.pricingPaper = true;
        void fetchQuotes(extra)
          .then((q) => {
            if (epoch === this.epoch) observePaper(q, feed);
          })
          .catch(() => {})
          .finally(() => {
            this.pricingPaper = false;
          });
      }
      if (!codes.length) return;
      const received = await fetchQuotes(codes);
      if (epoch !== this.epoch) return;
      if (s.feed !== "demo") observePaper(received, s.feed);
      this.quotes = received;
      this.lastPoll = new Date().toISOString();
      if (
        received.length === codes.length &&
        received.every(
          (q) =>
            !q.warnings.length &&
            (!research || q.indicatorDay != null) &&
            Date.now() - Date.parse(q.at) >= 0 &&
            Date.now() - Date.parse(q.at) <= (research ? 360000 : 60000),
        )
      )
        this.lastGoodPoll = Date.now();
      if (research) {
        if (
          received.some(
            (q) => q.bars.at(-1)?.t.startsWith(shDay()) && !q.warnings.length,
          )
        )
          put("verifiedTradingDay", shDay());
        const plan = currentPlan();
        recordPriceAlerts(
          received,
          plan?.key === planKey(book()) ? plan?.buys[0] : undefined,
        );
        if (marketOpen(Date.now())) {
          const state = book(),
            account = ledgerView(state.ledger, settledDay());
          const view = this.view(state, account);
          for (const q of view.quotes) {
            const cue = actionCue(
              { book: state, account, monitor: view },
              q.code,
            );
            if (!cue.ready || !cue.qty || !cue.side) continue;
            const price =
              cue.price === "在券商核对现价"
                ? q.price.toFixed(2) + " 元（持仓保护线触发）"
                : cue.price!;
            const line =
              cue.side === "买入"
                ? plan?.buys.find((x) => x.code === q.code)?.stop
                : q.protectionQty
                  ? q.protectionLevels?.find(
                      (level) => level.qty > 0 && q.price <= level.price,
                    )?.price
                  : q.holdingStops?.[0];
            enqueueTradeAlert(
              {
                side: cue.side,
                code: q.code,
                price,
                qty: cue.qty,
                at: q.at,
                current: q.price,
                line,
                expires: Date.parse(q.at) + 360000,
              },
              {
                name: q.name,
                source: view.plan?.analyst ?? "持仓保护规则",
                feed: "akshare",
                reason: cue.text,
                range: cue.range ?? null,
                quote: quoteEvidence(q),
                review: {
                  generated: view.plan?.generated,
                  market: view.plan?.marketTrend,
                  stock: [
                    ...(view.plan?.buys ?? []),
                    ...(view.plan?.holdings ?? []),
                  ].find((x) => x.code === q.code),
                  pool: view.plan?.poolReviews?.find((x) => x.code === q.code),
                },
                account,
                marks: snapshotMarks(view.quotes, 360000),
              },
            );
          }
        }
        if (clock.session) void this.trackLab(received, epoch);
        this.message = continuous()
          ? "盘中研究 · 等待已收盘的 5 分钟 K 线"
          : "非连续竞价时段 · 最近交易日回看";
        return;
      }
      const valid = received.filter((q) => fresh(q, s.feed === "demo"));
      if (s.feed === "live" && valid.length) put("verifiedTradingDay", shDay());
      const stale = (i: Book["ideas"][number]) => {
        const q = valid.find((x) => x.code === i.code);
        return (
          i.status === "有效" &&
          (!q || q.price < i.low || q.price > i.high || Date.now() > i.until)
        );
      };
      if (book().ideas.some(stale))
        update((b) => {
          for (const i of b.ideas) if (stale(i)) i.status = "已失效";
        });
      this.message = valid.length ? "行情监控中" : "当前行情已过期";
      if (!this.analyzing && valid.length) void this.evaluate(valid, epoch);
    } catch (e) {
      if (epoch === this.epoch) {
        this.message = e instanceof Error ? e.message : "行情连接失败";
        this.quotes = [];
        if (!clock.session && research) {
          this.replayed = "";
          this.next = Date.now() + 300000;
        }
        if (book().ideas.some((i) => i.status === "有效")) update(expire);
      }
    } finally {
      this.polling = false;
    }
  }
  async evaluate(valid: Quote[], epoch: number) {
    const b = book(),
      s = b.settings,
      ac = ledgerView(b.ledger, settledDay());
    const signal = valid.map((q) => {
      const a = assessment(q, b),
        inPool = b.pool.some((p) => p.code === q.code),
        owned = ac.positions.some((p) => p.code === q.code);
      const action = a.sell
        ? "sell"
        : a.buy && inPool
          ? "buy"
          : a.buy && !owned && s.autoPool
            ? "add"
            : "hold";
      const key = [q.bars.at(-1)?.t, action, q.news[0]?.title].join("|");
      return { q, a, action, key, inPool, owned };
    });
    const changed = signal.filter((x) => this.seen.get(x.q.code) !== x.key);
    if (!changed.length) return;
    for (const x of changed) this.seen.set(x.q.code, x.key);
    const actionable = changed.filter(
      (x) => x.action !== "hold" || x.q.news.length,
    );
    if (!actionable.length) return;
    this.analyzing = true;
    const profile = analysisProfile(s.codex);
    this.abort = new AbortController();
    try {
      const choices: Choice[] =
        s.analyst === "codex"
          ? await consult(
              {
                account: ac,
                limits:
                  s.budgetMode === "auto"
                    ? {
                        total: s.budget,
                        single: capitalSplit(ac, s.budget).allowance,
                      }
                    : s.budgetMode === "simple"
                      ? { single: s.tradeAmount ?? s.single }
                      : s,
                stocks: actionable.map(({ q, a, action }) => ({
                  code: q.code,
                  price: q.price,
                  at: q.at,
                  ma20: q.ma,
                  atr14: q.atr,
                  relativeVolume: q.rvol,
                  industryStrength: q.relative,
                  news: q.news,
                  signal: a,
                  allowedAction: action,
                })),
              },
              this.abort.signal,
              false,
              false,
              profile,
            )
          : actionable.map((x) => ({
              code: x.q.code,
              action: x.action as Choice["action"],
              reason: x.a.reason,
              condition: x.a.sell
                ? "复核持仓风险和可卖股数"
                : "等待下一根已完成 K 线确认趋势与量能",
            }));
      if (epoch !== this.epoch || !this.running) return;
      this.lastAnalysis = new Date().toISOString();
      update((state) => {
        const account = ledgerView(state.ledger, settledDay()),
          now = Date.now(),
          at = new Date(now).toISOString();
        const quotes = this.quotes.filter((q) =>
          fresh(q, s.feed === "demo", now),
        );
        const marks = Object.fromEntries(quotes.map((q) => [q.code, q.price]));
        const visited = new Set<string>();
        for (const ch of choices) {
          const original = actionable.find((x) => x.q.code === ch.code),
            q = quotes.find((v) => v.code === ch.code);
          if (
            !original ||
            !q ||
            visited.has(ch.code) ||
            !fresh(original.q, s.feed === "demo", now)
          )
            continue;
          if (original.q.news[0]?.url !== q.news[0]?.url) continue;
          const eventWatch =
            ch.action === "hold" &&
            q.news.length > 0 &&
            (original.owned || original.inPool);
          if (ch.action !== original.action && !eventWatch) continue;
          if (ch.action === "hold" && !eventWatch) continue;
          visited.add(ch.code);
          const a = assessment(q, state);
          if (
            (ch.action === "sell" && !a.sell) ||
            ((ch.action === "buy" || ch.action === "add") && !a.buy)
          )
            continue;
          const origin =
            s.analyst === "codex" ? agentLabel(profile) : "规则演示";
          if (ch.action === "add") {
            if (
              state.pool.some((x) => x.code === q.code) ||
              state.pool.filter((x) => x.source !== "个人").length >= s.poolCap
            )
              continue;
            state.pool.push({
              code: q.code,
              name: q.name,
              source: s.analyst === "codex" ? "Codex" : "规则演示",
              at,
              price: q.price,
              reason: ch.reason,
              watch: ch.condition,
            });
            audit(state, "加入观察 · " + q.code + " · " + ch.reason);
            continue;
          }
          if (
            state.ideas.some(
              (i) =>
                i.code === q.code &&
                (i.side === ch.action || i.side === "watch") &&
                i.status === "有效",
            )
          )
            continue;
          const width = Math.max(
            0.01,
            Math.min(q.price * 0.01, (q.atr ?? q.price * 0.01) * 0.2),
          );
          const low = +(original.q.price - width).toFixed(2),
            high = +(original.q.price + width).toFixed(2);
          if (q.price < low || q.price > high) continue;
          const pos = account.positions.find((p) => p.code === q.code);
          if (
            s.budgetMode === "auto" &&
            ch.action === "buy" &&
            (state.ideas.some(
              (i) => i.side === "buy" && shDay(Date.parse(i.at)) === shDay(now),
            ) ||
              state.ledger.some(
                (e) =>
                  e.type === "fill" &&
                  !e.void &&
                  e.fill.side === "buy" &&
                  shDay(Date.parse(e.at)) === shDay(now),
              ))
          )
            continue;
          const reserved = state.ideas
            .filter(
              (i) => i.status === "有效" && i.side === "buy" && i.until > now,
            )
            .reduce((sum, i) => sum + i.qty * i.high * 1.001 + 5, 0);
          const remaining = {
            ...account,
            cash: Math.max(0, Number(account.cash) - reserved).toFixed(2),
          };
          const limits = {
            ...s,
            budget: Math.max(0, Number(s.budget) - reserved).toFixed(2),
          };
          let qty = eventWatch
            ? 0
            : ch.action === "buy"
              ? buyCapacity(remaining, q.code, high, marks, limits)
              : (pos?.available ?? 0);
          const stop = q.atr
            ? protectionLine(
                ch.action === "buy" ? high : Number(pos?.cost || 0),
                q.atr,
              )
            : null;
          if (ch.action === "buy") qty = riskAdjustedShares(qty, high, stop, s);
          if (ch.action === "buy" && !qty) continue;
          if (ch.action === "sell" && qty >= 200)
            qty = Math.floor(qty / 200) * 100;
          const ideaId = randomUUID();
          const expires =
            s.feed === "live"
              ? tradeSignalExpiry(Date.parse(q.at), now + 300000)
              : now + 300000;
          if (expires <= now) continue;
          state.ideas.push({
            id: ideaId,
            code: q.code,
            side: qty ? (ch.action === "sell" ? "sell" : "buy") : "watch",
            qty,
            reason: ch.reason,
            trigger: a.reason,
            at,
            quoteAt: q.at,
            low,
            high,
            until: expires,
            status: "有效",
            source:
              origin + " / " + (s.feed === "demo" ? "合成行情" : "Tushare"),
            evidence: JSON.stringify({
              ma20: q.ma,
              atr14: q.atr,
              rvol: q.rvol,
              relative: q.relative,
              industry: q.industry,
              news: q.news,
              condition: ch.condition,
            }),
          });
          if (
            s.feed === "live" &&
            qty > 0 &&
            (ch.action === "buy" || ch.action === "sell")
          ) {
            enqueueTradeAlert(
              {
                side: ch.action === "buy" ? "买入" : "卖出",
                code: q.code,
                price: low.toFixed(2) + "–" + high.toFixed(2) + " 元",
                qty,
                at: q.at,
                current: q.price,
                line: stop,
                expires,
              },
              {
                name: q.name,
                source: origin,
                feed: "live",
                reason: a.reason,
                range: { low, high },
                quote: quoteEvidence(q),
                review: {
                  decision: ch,
                  inputQuote: {
                    at: original.q.at,
                    price: original.q.price,
                    ...quoteEvidence(original.q),
                  },
                },
                account,
                marks: snapshotMarks(this.quotes, 60000),
              },
            );
          }
        }
      });
    } catch (e) {
      if (this.epoch === epoch) {
        this.message = e instanceof Error ? e.message : "分析失败";
        this.lastAnalysis = this.message;
      }
    } finally {
      this.analyzing = false;
    }
  }
  async refreshLiveBrief() {
    this.next = 0;
    const deadline = performance.now() + 95000;
    while (
      this.running &&
      (this.polling || this.calendarPending || this.analyzing) &&
      performance.now() < deadline
    )
      await new Promise((r) => setTimeout(r, 250));
    if (!this.running || performance.now() >= deadline)
      throw Error("等待有效行情与复核");
    await this.tick();
    while (this.running && this.analyzing && performance.now() < deadline)
      await new Promise((r) => setTimeout(r, 250));
    if (this.analyzing) throw Error("分析尚未完成");
  }
  view(
    b: Book,
    account: ReturnType<typeof ledgerView>,
    received = this.quotes,
  ) {
    const watch = new Set([
      ...b.pool.map((p) => p.code),
      ...account.positions.map((p) => p.code),
    ]);
    const visible =
      b.settings.feed === "akshare"
        ? received.filter((q) => watch.has(q.code))
        : received;
    const quotes = visible.map((q) => {
      const held = account.positions.find((p) => p.code === q.code);
      if (b.settings.feed !== "akshare" || !held) return q;
      const exits = sellReferences(b.ledger, q, marks(q.code), held.available);
      return { ...q, ...holdingProtection(exits) };
    });
    const poolRefreshStatus = get("poolRefreshStatus");
    return {
      poolRefreshStatus,
      poolRefreshFeedback: this.refreshingPool
        ? null
        : currentPoolFeedback(poolRefreshStatus),
      scanMessage: this.scanMessage,
      plan: currentPlan()?.key === planKey(b) ? currentPlan() : null,
      planning: this.planning,
      refreshingPool: this.refreshingPool,
      planMessage: this.planMessage,
      labWarning: this.labWarning,
      running: this.running,
      analyzing: this.analyzing,
      quotes,
      message: this.message,
      lastGoodPoll: this.lastGoodPoll,
      lastPoll: this.lastPoll,
      missingCodes: [...watch].filter(
        (code) => !quotes.some((q) => q.code === code && !q.warnings.length),
      ),
      lastAnalysis: this.lastAnalysis,
    };
  }
}
const runtime = globalThis as typeof globalThis & { ashareMonitor?: Monitor };
export const monitor = (runtime.ashareMonitor ??= new Monitor());
