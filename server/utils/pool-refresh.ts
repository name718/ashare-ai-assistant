import type { PoolItem } from "#desk/types";
import { minutesAt } from "#desk/notification-settings";
import { tradingClock } from "#desk/trading-schedule";

// 交易日历和监控开关由调度器验证。午间开机也可以补跑。
export function poolDue(now: number, morningTime: string, lastDay?: string) {
  const { day, weekday, minute } = tradingClock(now);
  return (
    weekday > 0 &&
    weekday < 6 &&
    day !== lastDay &&
    minute >= minutesAt(morningTime) &&
    minute < 895
  );
}

export type PoolAssessment = {
  code: string;
  // 无法核对的旧股保留原位，缺数据的新股不得入池。
  decision: "pending" | "remove" | "eligible";
  reason: string;
  item?: PoolItem;
  priority?: boolean;
  score?: number;
};

export function rotatePool(
  previous: PoolItem[],
  holdings: string[],
  cap: number,
  assessments: PoolAssessment[],
) {
  const old = new Map(previous.map((p) => [p.code, p]));
  const fixed = new Set([
    ...holdings,
    ...previous.filter((p) => p.source === "个人").map((p) => p.code),
  ]);
  const checked = new Map(assessments.map((a) => [a.code, a]));
  const pending = previous.filter(
    (p) =>
      !fixed.has(p.code) &&
      (!checked.has(p.code) || checked.get(p.code)?.decision === "pending"),
  );
  const ranked = [...checked.values()]
    .filter((a) => !fixed.has(a.code) && a.decision === "eligible" && a.item)
    .sort(
      (a, b) =>
        Number(!!b.priority) - Number(!!a.priority) ||
        (b.score ?? -1) - (a.score ?? -1) ||
        Number(old.has(b.code)) - Number(old.has(a.code)) ||
        a.code.localeCompare(b.code),
    )
    .slice(0, Math.max(0, cap - pending.length));
  // 留池股票保留最初的入池时间、价格，更新本轮观察状态。
  const selected = ranked.map((a) => {
    const previous = old.get(a.code);
    if (!previous) return a.item!;
    if (!a.item!.defensive && !previous.defensive) return previous;
    return { ...a.item!, at: previous.at, price: previous.price };
  });
  const pool = [
    ...previous.filter((p) => fixed.has(p.code)),
    ...pending,
    ...selected,
  ];
  const kept = new Set(pool.map((p) => p.code));
  const removed = previous
    .filter((p) => !kept.has(p.code))
    .map((p) => {
      const assessment = checked.get(p.code);
      return {
        ...p,
        reason:
          assessment?.decision === "remove"
            ? assessment.reason
            : "已有排名更高的候选或名额减少",
      };
    });
  const added = selected.filter((p) => !old.has(p.code));
  return { pool, removed, added, pending };
}

// 仅补本交易日未完成的那次刷新。盘前/盘中每 15 分钟一次，收盘后按整点退避。
export function nextPoolRetry(now: number) {
  const { day, minute, weekday } = tradingClock(now);
  if (!weekday || weekday === 6 || minute >= 1320) return null;
  const next =
    minute < 900
      ? Math.min(minute + 15, 900)
      : (Math.floor(minute / 60) + 1) * 60;
  return Date.parse(day + "T00:00:00+08:00") + next * 60000;
}
