import { actionCue } from "#desk/action-cue";
import { shDay } from "#desk/types";
import { tradeSignalExpiry, tradingClock } from "#desk/trading-schedule";

type Desk = Parameters<typeof actionCue>[0];
const clock = (ms: number) =>
  new Date(ms + 8 * 3600000).toISOString().slice(11, 19);

// Use the same actionable quantities and gates as the trading desk. Each
// quoted opportunity limits how long the entire queued snapshot can be sent.
export function formatIntradayBrief(view: Desk, now = Date.now()) {
  const { book, account, monitor } = view,
    { day } = tradingClock(now);
  const live = book.settings.feed === "live",
    ttl = live ? 60000 : 360000;
  let expires = tradeSignalExpiry(now, now + ttl);
  if (!expires) return { expires: 0, text: "当前不在盯盘时段，等待下次开盘。" };
  const lines: string[] = [],
    waiting: string[] = [],
    limits: string[] = [];
  const plan = monitor.plan;
  const codes = new Set([
    ...book.pool.map((p) => p.code),
    ...account.positions.map((p) => p.code),
    ...(plan?.buys || []).map((p) => p.code),
  ]);
  if (live)
    for (const i of book.ideas)
      if (i.status === "有效" && i.until > now) codes.add(i.code);
  for (const code of codes) {
    const q = monitor.quotes.find((x) => x.code === code);
    const at = Date.parse(q?.at || "");
    if (
      !q ||
      q.warnings.length ||
      !Number.isFinite(at) ||
      shDay(at) !== day ||
      now < at ||
      tradeSignalExpiry(at, at + ttl) <= now
    ) {
      limits.push(code + " 行情待更新");
      continue;
    }
    const name = book.pool.find((p) => p.code === code)?.name || q.name || code;
    if (live) {
      for (const i of book.ideas.filter(
        (i) =>
          i.code === code &&
          i.status === "有效" &&
          i.until > now &&
          i.side !== "watch" &&
          i.qty > 0 &&
          q.price >= i.low &&
          q.price <= i.high,
      )) {
        expires = Math.min(expires, i.until, at + ttl);
        lines.push(
          `${i.side === "buy" ? "买入" : "卖出"}观察 · ${name} ${code} · ${i.low.toFixed(2)}–${i.high.toFixed(2)} 元 · ${i.qty} 股（行情 ${clock(at)}）`,
        );
      }
      continue;
    }
    const cue = actionCue(
      view,
      code,
      now,
      book.settings.hideReportAmounts === false,
    );
    if (cue.ready && cue.qty && cue.side) {
      expires = Math.min(expires, at + ttl);
      lines.push(
        `${cue.side}观察 · ${code} · ${cue.text}（现价 ${q.price.toFixed(2)} 元，行情 ${clock(at)}）`,
      );
    } else if (
      plan?.buys.some((x) => x.code === code) ||
      account.positions.some((p) => p.code === code)
    ) {
      expires = Math.min(expires, at + ttl);
      waiting.push(`${code} · ${cue.text}（行情 ${clock(at)}）`);
    }
  }
  const missing = monitor.quotes.every(
    (q) => q.warnings.length || Date.parse(q.at) + ttl <= now,
  );
  const incomplete =
    (!live && (!plan || !plan.marketTrend || plan.reviewWarning)) ||
    ((book.pool.length > 0 || codes.size > 0) && missing);
  const headline = lines.length
    ? "当前已触发"
    : incomplete || limits.length
      ? "行情或复核资料不全，暂未确认可操作机会。"
      : "目前没有已确认的买卖机会。";
  return {
    expires,
    text: [
      `**观市 · 盘中开机简报**`,
      `${day} ${clock(now)}（北京时间）`,
      headline,
      ...lines,
      ...waiting,
      ...limits,
      plan?.marketWarning,
      plan?.reviewWarning,
      ...(lines.length || waiting.length
        ? [`本次快照过期时间 ${clock(expires)}，下单前核对券商现价。`]
        : []),
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
