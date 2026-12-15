import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { z } from "zod";
import { latestClosedDay } from "./trading-calendar";
import { get, put } from "./storage";
import { shDay } from "../../shared/types";
import type { MarketTrend } from "../../shared/stock-risk";
const run = promisify(execFile);
const historyKey = "confirmedIndex/000300";
const series = z
  .array(
    z.object({
      day: z.string().date(),
      source: z.string().optional(),
      close: z.number().positive(),
      ma: z.number().positive(),
      mom20: z.number().nullable().optional(),
    }),
  )
  .refine((items) =>
    items.every((r, i) => i === 0 || r.day > items[i - 1]!.day),
  );

// 只允许复用交易所日历确认的同一收盘日。跨日缺数据继续等待，禁止向前填充。
function confirmedHistory(day: string): MarketTrend[] {
  try {
    const cached = series.parse(JSON.parse(get(historyKey) || "[]"));
    const latest = cached.at(-1);
    if (!latest || latest.day !== day) return [];
    latest.source = (latest.source || "沪深 300") + "（同日缓存）";
    return cached;
  } catch {
    return [];
  }
}
let rows: MarketTrend[] = [],
  key = "",
  retry = 0,
  pending: Promise<MarketTrend[]> | undefined;
export function indexHistory() {
  return rows;
}
export function refreshIndex(force = false) {
  const now = Date.now(),
    today = shDay(now);
  const session =
    today + (now >= Date.parse(today + "T15:00:00+08:00") ? "close" : "day");
  if (pending) return pending;
  if (key === session && now < retry && (!force || retry === Infinity))
    return Promise.resolve(rows);
  key = session;
  retry = now + 300000;
  pending = latestClosedDay(now)
    .then(async (expected) => {
      const complete = await run(
        process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python"),
        [
          resolve("scripts/akshare_market.py"),
          "index",
          ...(expected ? [expected] : []),
        ],
        { timeout: 30000, killSignal: "SIGKILL" },
      )
        .then(({ stdout }) =>
          series
            .parse(JSON.parse(stdout))
            .filter(
              (r) =>
                Date.parse(r.day + "T15:00:00+08:00") <= now &&
                (!expected || r.day <= expected),
            ),
        )
        .catch((): MarketTrend[] => []);
      if (expected && complete.at(-1)?.day !== expected) {
        const saved = confirmedHistory(expected);
        if (saved.length) return (rows = saved);
      }
      if (expected && complete.at(-1)?.day === expected) {
        const value = JSON.stringify(complete);
        if (get(historyKey) !== value) put(historyKey, value);
      }
      // 跨过收盘后若当轮失败，重试等待期也不能把上一轮盘前缓存当作当日行情。
      rows = complete;
      if (expected === today && complete.at(-1)?.day === today)
        retry = Infinity;
      return complete;
    })
    .catch((): MarketTrend[] => (rows = []))
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
