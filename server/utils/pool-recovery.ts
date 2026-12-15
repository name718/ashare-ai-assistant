import { nextPoolRetry } from "./pool-refresh";
import { tradingClock } from "#desk/trading-schedule";
import { get, put, book, update, audit, transaction } from "./storage";
import { enqueueSignal } from "./dichat";

import type { PoolRun } from "#desk/pool-feedback";
export type { PoolRun } from "#desk/pool-feedback";
export class PendingQuotes extends Error {}
type Retry = {
  day: string;
  next: number;
  origin: "手动" | "自动";
  started: number;
  reason: string;
};
const key = "poolRetry";
function read(): Retry | null {
  return JSON.parse(get(key) || "null");
}
function time(at: number) {
  return new Date(at + 8 * 3600000).toISOString().slice(11, 16);
}
function save(
  origin: Retry["origin"],
  started: number,
  reason: string,
  now: number,
) {
  const next = nextPoolRetry(now);
  const day = tradingClock(started).day;
  const scheduled = next && day === tradingClock(now).day;
  put(
    key,
    scheduled ? JSON.stringify({ day, next, origin, started, reason }) : "null",
  );
  put(
    "poolRefreshStatus",
    day +
      " " +
      time(now) +
      " · " +
      reason +
      "，保留原名单。" +
      (scheduled ? time(next) + " 自动重试" : "本日补刷已结束"),
  );
}

export function deferPool(run: PoolRun, reason: string) {
  update((state) => {
    const now = Date.now();
    const previous = run === "补刷" ? read() : null;
    save(
      previous?.origin ?? (run === "自动" ? "自动" : "手动"),
      previous?.started ?? now,
      reason,
      now,
    );
    audit(state, "股票池 · " + get("poolRefreshStatus"));
  });
}

// 在保存股票池和预案的同一 SQLite 事务中结束任务、登记通知。
export function finishPool(run: PoolRun, summary: string, at: number) {
  const pending = read();
  put(key, "null");
  if (run !== "补刷" || !pending || pending.day !== tradingClock(at).day)
    return;
  enqueueSignal(
    "report/" + pending.day + "/poolRetry/" + pending.started,
    "**观市 · 股票池补刷完成**\n" +
      pending.day +
      " " +
      time(at) +
      " · " +
      summary +
      "。\n可在「股票池」查看名单，在「交易台」查看买卖参考。",
    Date.parse(pending.day + "T23:59:59+08:00"),
  );
}

// 升级时仅恢复当天最后一次明确因收盘数据不足而被拦截的刷新。
function restoreLegacy(now: number) {
  if (get(key) !== undefined) return;
  put(key, "null");
  const status = get("poolRefreshStatus") || "";
  const m = status.match(/(手动|自动)刷新未完成，收盘数据待核对，保留原名单$/);
  if (!m) return;
  const recent = book()
    .audit.slice(-2)
    .find((x) => x.text.includes(m[0]));
  if (!recent) return;
  const at = Date.parse(recent.at);
  if (!Number.isFinite(at) || tradingClock(at).day !== tradingClock(now).day)
    return;
  save(m[1] === "自动" ? "自动" : "手动", at, "等待收盘数据", at);
}

export function claimPoolRetry(now: number, autoPool: boolean) {
  if (get(key) === undefined) transaction(() => restoreLegacy(now));
  const job = read();
  if (!job) return false;
  const { day, minute } = tradingClock(now);
  if (
    job.day !== day ||
    minute >= 1380 ||
    (job.origin === "自动" && !autoPool)
  ) {
    put(key, "null");
    put("poolRefreshStatus", job.day + " · 补刷已结束，保留原名单");
    return false;
  }
  if (now < job.next) return false;
  let claimed = false;
  transaction(() => {
    const fresh = read();
    if (!fresh || fresh.next > now || fresh.started !== job.started) return;
    // 进程异常退出后可继续，正常失败则按下一次检查时间重排。
    put(key, JSON.stringify({ ...fresh, next: now + 15 * 60000 }));
    claimed = true;
  });
  return claimed;
}
