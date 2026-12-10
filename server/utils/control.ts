import { randomBytes, timingSafeEqual } from "node:crypto";
import { get, put, book, update, expire } from "./storage";
import { monitor } from "./engine";
import { notificationState, cancelPending } from "./dichat";
import { marketOpen } from "../../shared/action-cue";
let token = get("cliAccess");
if (!token) {
  token = randomBytes(32).toString("hex");
  put("cliAccess", token);
}
export function validCli(value: string) {
  return (
    /^[0-9a-f]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token!))
  );
}
export function enableMonitoring() {
  const b = book();
  if (!b.ledger.some((e) => e.type === "account"))
    throw Error("请先在我的账户中保存资金和持仓");
  if (b.settings.feed === "live" && !get("token"))
    throw Error("请先设置行情令牌");
  put("monitorEnabled", "1");
  monitor.start();
}
export function pauseMonitoring() {
  update((b) => {
    put("monitorEnabled", "0");
    expire(b);
    cancelPending();
  });
  monitor.reset(true);
}
export function runtimeStatus() {
  const feed = book().settings.feed;
  const quotes = monitor.quotes.filter(
    (q) => !q.warnings.length && Number.isFinite(Date.parse(q.at)),
  );
  const at = quotes
    .map((q) => q.at)
    .sort()
    .at(-1);
  const age = at ? Date.now() - Date.parse(at) : Infinity;
  return {
    running: monitor.running,
    desired: get("monitorEnabled") === "1",
    lastPoll: monitor.lastPoll,
    quoteAt: at,
    freshness: !monitor.running
      ? "已暂停"
      : feed === "demo"
        ? "合成行情"
        : !marketOpen(Date.now())
          ? "休市回看"
          : !at
            ? "暂无有效行情"
            : age >= 0 && age <= (feed === "akshare" ? 360000 : 60000)
              ? "有近期行情"
              : "行情已过期",
    message: monitor.message,
    schedule: get("jobStatus") || "等待下个交易日任务",
    notification: notificationState(),
  };
}
