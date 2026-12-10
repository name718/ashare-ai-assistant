import { book, settledDay } from "./storage";
import { monitor } from "./engine";
import { akshareQuotes } from "./akshare";
import { refreshIndex } from "./index-history";
import { marks } from "./performance-marks";
import { currentPlan, planKey } from "./daily-plan";
import { buyRows } from "#desk/daily-plan";
import { ledgerView } from "#desk/ledger";
import { closedTradeStats, netHistory } from "#desk/account-review";
import { performance, type History } from "#desk/performance";
import { sellReferences } from "#desk/stock-detail";
import { catalog, shDay, type Quote } from "#desk/types";
import { exchangeOpen } from "./trading-calendar";
import type { ReportKind } from "#desk/trading-schedule";

const val = (n: number | null | undefined) =>
  n != null && Number.isFinite(n) ? n.toFixed(2) : "待核对";
async function priorTradingDay(day: string) {
  const noon = Date.parse(day + "T12:00:00+08:00");
  for (let n = 1; n <= 20; n++) {
    const time = noon - n * 86400000,
      open = await exchangeOpen(time);
    if (open == null) return null;
    if (open) return shDay(time);
  }
  return null;
}
export async function scheduledReport(
  kind: ReportKind,
  day: string,
  allowPartial: boolean,
) {
  if (kind === "morning") await monitor.requestPlan(true);
  const b = book(),
    ac = ledgerView(b.ledger, kind === "morning" ? day : settledDay());
  const cutoff = shDay(Date.parse(day + "T12:00:00+08:00") - 10 * 86400000);
  const recent = b.ledger.filter((e) => shDay(Date.parse(e.at)) >= cutoff);
  const codes = new Set(ac.positions.map((p) => p.code));
  if (kind !== "morning") {
    for (const p of ledgerView(
      b.ledger.filter((e) => shDay(Date.parse(e.at)) < cutoff),
    ).positions)
      codes.add(p.code);
    for (const e of recent) {
      if (e.type === "account")
        for (const p of e.account.positions) codes.add(p.code);
      else if (!e.void) codes.add(e.fill.code);
    }
  }
  const [index, quotes] = await Promise.all([
    refreshIndex(),
    codes.size
      ? akshareQuotes([...codes]).catch((): Quote[] => [])
      : Promise.resolve([] as Quote[]),
  ]);
  const basis = kind === "morning" ? await priorTradingDay(day) : day;
  const benchmark = index.find((row) => row.day === basis);
  const history: History = Object.fromEntries(
    [...codes].map((c) => [c, marks(c)]),
  );
  const positions = ac.positions.map((p) => {
    const q = quotes.find(
      (q) =>
        q.code === p.code &&
        q.basis?.day === basis &&
        q.indicatorDay === basis &&
        !q.warnings.length,
    );
    const exits = q
      ? sellReferences(b.ledger, q, history[p.code] || {}, p.available)
      : [];
    const lines = exits
      .map((e) => e.nextLine)
      .filter((x): x is number => x != null);
    const raised = exits.some(
      (e) => e.target != null && e.nextLine != null && e.nextLine > e.target,
    );
    return {
      ...p,
      line: lines.length ? Math.max(...lines) : null,
      raised,
      name:
        b.pool.find((x) => x.code === p.code)?.name ||
        catalog[p.code] ||
        p.code,
    };
  });
  if (kind === "morning") {
    const plan = currentPlan(),
      valid =
        plan?.key === planKey(b) &&
        plan.marketTrend?.day === basis &&
        monitor.planMessage === "预案已更新";
    const prices = Object.fromEntries(quotes.map((q) => [q.code, q.price]));
    const picks = valid ? buyRows(plan!.buys, ac, b.settings, prices) : [];
    const trend = !benchmark
      ? "大盘资料待核对，只观察"
      : benchmark.close < benchmark.ma
        ? "大盘偏弱，只观察"
        : "大盘达到均线条件，仍须等盘中确认";
    return [
      `**观市 · ${day} 盘前简报**`,
      trend,
      ...(picks.length
        ? picks.map(
            (p) =>
              `${p.name} ${p.code} · 参考 ${val(p.low)}–${val(p.high)} 元 · 按可用现金 ${p.actualQty} 股`,
          )
        : [valid ? "本轮没有买入候选" : "选股资料尚未核实，暂只观察"]),
      ...positions.map(
        (p) => `${p.name} · 今日保护线 ${val(p.line)} · 可卖 ${p.available} 股`,
      ),
      "盘中监控已开启。",
    ].join("\n");
  }
  const isClosed = (code: string) =>
    history[code]?.[day]?.time.endsWith("15:00:00");
  const complete =
    !!benchmark &&
    ac.positions.every(
      (p) =>
        isClosed(p.code) &&
        history[p.code]?.[day]?.dailySource === "腾讯日线" &&
        history[p.code]?.[day]?.daily?.t.startsWith(day),
    );
  if (!complete && !allowPartial) throw Error("等待收盘数据");
  if (kind === "close") {
    const pnl = performance(b.ledger, history).days.find((r) => r.day === day);
    const floating = positions.reduce(
      (sum, p) =>
        sum +
        ((history[p.code]?.[day]?.price || 0) - Number(p.cost)) * p.shares,
      0,
    );
    const equity = positions.reduce(
      (sum, p) => sum + (history[p.code]?.[day]?.price || 0) * p.shares,
      Number(ac.cash),
    );
    const nav = netHistory(
      b.ledger,
      history,
      index,
      shDay(Date.parse(day + "T12:00:00+08:00") - 29 * 86400000),
    ).curve.at(-1);
    const money = (n: number | null | undefined) =>
      n == null
        ? "待核对"
        : b.settings.hideReportAmounts !== false
          ? "已隐藏"
          : val(n) + " 元";
    return [
      `**观市 · ${day} 盘后小结**`,
      `沪深300收盘 ${val(benchmark?.close)} 点`,
      `今日盈亏 ${money(complete ? pnl?.value : null)} · 持仓浮盈亏 ${money(complete ? floating : null)}`,
      `账户总资产 ${money(complete ? equity : null)} · 归一化净值 ${complete && nav?.day === day ? nav.account.toFixed(4) : "待核对"}`,
      ...positions.map(
        (p) =>
          `${p.name} · 下个交易日保护线 ${val(p.line)}${p.line != null ? (p.raised ? "（已上移）" : "（未上移）") : ""}`,
      ),
      "今天若有券商成交，记得回网页登记。",
    ].join("\n");
  }
  const monday = shDay(Date.parse(day + "T12:00:00+08:00") - 4 * 86400000);
  const base = await priorTradingDay(monday);
  const net = netHistory(b.ledger, history, index, base || monday),
    last = net.curve.at(-1);
  const full =
    complete && !!base && net.curve[0]?.day === base && last?.day === day;
  const stats = closedTradeStats(b.ledger, monday, day);
  const rate = (s: typeof stats.manual) =>
    s.count ? val(s.winRate) + "%（" + s.count + " 笔）" : "本周无已平仓样本";
  return [
    `**观市 · ${day} 周度复盘**`,
    full
      ? `本周账户 ${val((last!.account - 1) * 100)}% · 沪深300 ${val((last!.index - 1) * 100)}% · 最大回撤 ${val(net.drawdown)}%`
      : "本周净值对比和回撤待核对（缺完整基准、收盘价或期间有账户校正）",
    `关联建议胜率 · ${rate(stats.linked)}`,
    `自主买入胜率 · ${rate(stats.manual)}`,
  ].join("\n");
}
