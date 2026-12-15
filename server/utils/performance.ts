import { refreshIndex, indexHistory } from "./index-history";
import { netHistory, closedTradeStats } from "../../shared/account-review";
import { Decimal } from "decimal.js";
import { marks } from "./performance-marks";
import { akshareQuotes } from "./akshare";
import { monitor } from "./engine";
import { tradingClock } from "../../shared/trading-schedule";
import { performance, type History } from "../../shared/performance";
import { ledgerView } from "../../shared/ledger";
import { shDay, type Book } from "../../shared/types";

const retry = new Map<string, number>();
const loading = new Set<string>();
export function accountPerformance(b: Book) {
  const cutoff = shDay(Date.now() - 29 * 86400000);
  const previous = b.ledger.filter((e) => shDay(Date.parse(e.at)) < cutoff);
  const account = ledgerView(b.ledger);
  const codes = new Set(ledgerView(previous).positions.map((p) => p.code));
  for (const e of b.ledger) {
    if (shDay(Date.parse(e.at)) < cutoff) continue;
    if (e.type === "account")
      for (const p of e.account.positions) codes.add(p.code);
    else if (!e.void) codes.add(e.fill.code);
  }
  const inSession = !!tradingClock().session;
  const cooldownMs = inSession
    ? Math.min(1800, Math.max(60, b.settings.interval)) * 1000
    : Math.max(600, b.settings.interval) * 1000;
  const withSpot =
    inSession && b.settings.feed === "akshare" && b.settings.interval < 300;
  const liveByCode = new Map(
    monitor.quotes.filter((q) => !q.warnings.length).map((q) => [q.code, q]),
  );
  const history: History = {};
  const due: string[] = [];
  for (const code of codes) {
    const saved = { ...marks(code) };
    const live = liveByCode.get(code);
    if (live && b.settings.feed !== "demo") {
      const liveTime = live.liveAt || live.at;
      const liveDay = shDay(Date.parse(liveTime));
      const localStamp = new Date(Date.parse(liveTime) + 8 * 3600000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
      const existing = saved[liveDay];
      if (!existing || localStamp >= existing.time) {
        saved[liveDay] = {
          ...existing,
          time: localStamp,
          price: live.livePrice ?? live.price,
          prev: existing?.prev ?? live.prev ?? undefined,
        };
      }
    }
    history[code] = saved;
    if (!loading.has(code) && (retry.get(code) || 0) <= Date.now())
      due.push(code);
  }
  if (b.settings.feed !== "demo" && due.length) {
    for (const code of due) loading.add(code);
    void (async () => {
      for (let i = 0; i < due.length; i += 2) {
        const group = due.slice(i, i + 2);
        try {
          await akshareQuotes(group, withSpot);
        } catch {
          /* Keep previously received prices, with their original timestamps. */
        } finally {
          for (const code of group) {
            loading.delete(code);
            retry.set(code, Date.now() + cooldownMs);
          }
        }
      }
    })();
  }
  const result = performance(b.ledger, history);
  const latest = account.positions.map((p) => {
    const day = Object.keys(history[p.code] || {})
      .sort()
      .at(-1);
    return day ? history[p.code]![day] : undefined;
  });
  const time = latest[0]?.time;
  if (time && latest.every((m) => m?.time === time)) {
    result.asOf = time;
    result.floating = account.positions
      .reduce(
        (sum, p, i) =>
          sum.plus(new Decimal(latest[i]!.price).minus(p.cost).times(p.shares)),
        new Decimal(0),
      )
      .toDecimalPlaces(2)
      .toNumber();
  } else if (!account.positions.length && b.ledger.length) result.floating = 0;
  result.warning =
    b.settings.feed === "demo"
      ? "演示行情不计入账户收益"
      : [...codes].some((c) => loading.has(c))
        ? "正在更新持仓行情"
        : !b.ledger.length
          ? "请先在「我的账户」录入持仓"
          : !result.days.some((d) => d.day === shDay() && d.value !== null)
            ? "今日暂无可核对的盈亏，请查看下方日期和说明"
            : "";
  if (b.settings.feed !== "demo" && b.ledger.length) void refreshIndex();
  return {
    ...result,
    ...netHistory(
      b.ledger,
      history,
      b.settings.feed === "demo" ? [] : indexHistory(),
      cutoff,
    ),
    stats: closedTradeStats(b.ledger, cutoff, shDay()),
  };
}
