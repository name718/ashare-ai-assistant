import { todayTrade } from "#desk/today-trade";
import { marketOpen, tradeSignalExpiry } from "#desk/trading-schedule";

type Desk = Parameters<typeof todayTrade>[0];
type ActiveSignal = {
  code: string;
  side: "买入" | "卖出";
  text: string;
  close: number;
  at: number;
  expires: number;
};

/** 只汇总个股详情已经确认的信号，买入仍共用原计划的资金分配。 */
export function deskOverview(
  desk: Desk & { notifications?: { calendar?: string } },
  connected: boolean,
  now: number,
) {
  const { account, book, monitor } = desk;
  const signals: ActiveSignal[] = [];
  const codes = new Set([
    ...account.positions.map((p) => p.code),
    ...book.pool.map((p) => p.code),
    ...(monitor.plan?.buys ?? []).map((p) => p.code),
  ]);
  if (!connected)
    return {
      signals,
      status: "服务连接中断，等待重新连接。",
      countKnown: false,
    };
  if (!monitor.running)
    return {
      signals,
      status: "盯盘已暂停。开启后，后台会检查买卖条件。",
      countKnown: false,
    };
  if (!codes.size)
    return {
      signals,
      status: "还没有跟踪的股票。可以先录入持仓，或去股票池添加。",
      countKnown: false,
    };
  if (desk.notifications?.calendar === "closed")
    return {
      signals,
      status: "今天休市，展示最近一次持仓数据。",
      countKnown: false,
    };
  if (marketOpen(now) && desk.notifications?.calendar === "unknown")
    return {
      signals,
      status: "交易日历待核实，暂不显示可操作信号。",
      countKnown: false,
    };
  if (!marketOpen(now))
    return {
      signals,
      status: "当前不在盯盘时段，可以查看持仓预案。",
      countKnown: false,
    };
  let pending = 0;
  for (const code of codes) {
    const advice = todayTrade(desk, code, now);
    if (!advice.quoteReady) pending++;
    const cue = advice.signal;
    if (!cue?.side || !advice.asOf) continue;
    const at = Date.parse(advice.asOf);
    const expires = tradeSignalExpiry(at, at + 360000);
    const quote = monitor.quotes.find((q) => q.code === code);
    if (quote && expires > now) {
      const text =
        cue.side === "卖出" && quote.protectionQty
          ? quote.name + " · " + advice.sell
          : cue.text;
      signals.push({
        code,
        side: cue.side,
        text,
        close: quote.price,
        at,
        expires,
      });
    }
  }
  // 先展示现有持仓的卖出信号，再看新增买入。
  signals.sort((a, b) => Number(b.side === "卖出") - Number(a.side === "卖出"));
  const pendingText = pending ? pending + " 只股票的行情待确认。" : "";
  if (signals.length) return { signals, status: pendingText, countKnown: true };
  if (pending === codes.size)
    return {
      signals,
      status: "正在等有效的 5 分钟收线，暂时无法确认买卖信号。",
      countKnown: false,
    };
  if (
    !monitor.plan?.marketTrend ||
    monitor.planning ||
    monitor.plan.reviewWarning
  )
    return {
      signals,
      status: "本轮买入计划待确认。持仓保护单独检查。" + pendingText,
      countKnown: false,
    };
  const status =
    monitor.plan.marketTrend.close < monitor.plan.marketTrend.ma
      ? "指数收盘低于均线，暂缓新买。当前没有已确认的卖出信号。"
      : "当前没有已确认的买卖信号，等下一根 5 分钟收线。";
  return { signals, status: status + pendingText, countKnown: !pending };
}
