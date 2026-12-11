import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { z } from "zod";
import { latestClosedDay } from "./trading-calendar";
import { shDay } from "../../shared/types";
import type { MarketTrend } from "../../shared/stock-risk";
const run = promisify(execFile);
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
    .then((expected) =>
      run(
        process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python"),
        [
          resolve("scripts/akshare_market.py"),
          "index",
          ...(expected ? [expected] : []),
        ],
        { timeout: 30000, killSignal: "SIGKILL" },
      ),
    )
    .then(({ stdout }) => {
      const parsed = z
        .array(
          z.object({
            day: z.string().date(),
            source: z.string().optional(),
            close: z.number().positive(),
            ma: z.number().positive(),
            mom20: z.number().nullable().optional(),
          }),
        )
        .parse(JSON.parse(stdout));
      const complete = parsed.filter(
        (r) => Date.parse(r.day + "T15:00:00+08:00") <= now,
      );
      if (complete.length) rows = complete;
      if (complete.at(-1)?.day === today) retry = Infinity;
      return complete;
    })
    .catch((): MarketTrend[] => [])
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
