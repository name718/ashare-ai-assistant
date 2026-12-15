import { book } from "./storage";
import { remainingLots } from "../../shared/stock-detail";
import { trend, wilderAtr } from "../../shared/indicators";
import { saveDailyMarks } from "./performance-marks";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import {
  catalog,
  dailySources,
  type DailySource,
  type Candle,
  type Quote,
} from "../../shared/types";
import { closedSessionBars } from "../../shared/akshare";
const run = promisify(execFile);
const cache = new Map<string, Quote>();
const dailyRequests = new Map<
  string,
  {
    through: string;
    retry: number;
    job: Promise<{ raw: Candle[]; adjusted: Candle[]; source?: DailySource }>;
  }
>();
export function loadDaily(
  code: string,
  through: string,
  asOf: string,
  firstDay: string,
  expected?: string,
  retryIncomplete = false,
) {
  const key = [through, asOf, firstDay, expected].join("/");
  const old = dailyRequests.get(code);
  if (
    old?.through === key &&
    Date.now() < old.retry &&
    (!retryIncomplete || old.retry === Infinity)
  )
    return old.job;
  const entry = {
    through: key,
    retry: Date.now() + 300000,
    job: run(
      process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python"),
      [
        resolve("scripts/akshare_bars.py"),
        code,
        "--daily",
        through,
        firstDay,
        expected || through,
        asOf,
      ],
      { timeout: 35000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 },
    )
      .then(({ stdout }) => {
        const raw = JSON.parse(stdout);
        const clean = (rows: unknown): Candle[] =>
          Array.isArray(rows)
            ? closedSessionBars(rows).filter(
                (b) => b.t.endsWith("15:00:00") && b.t.slice(0, 10) <= through,
              )
            : [];
        const result = {
          raw: clean(raw.raw),
          adjusted: clean(raw.adjusted),
          source: dailySources.find((s) => s === raw.source) ?? "腾讯日线",
        };
        if (
          expected &&
          result.raw.some(
            (b) => b.t.startsWith(expected) && b.amount != null,
          ) &&
          result.adjusted.length >= 21 &&
          result.adjusted.at(-1)?.t.startsWith(expected) &&
          (through !== asOf ||
            Math.abs(result.adjusted.at(-1)!.c - result.raw.at(-1)!.c) < 0.005)
        )
          entry.retry = Infinity;
        return result;
      })
      .catch(() => ({
        raw: [] as Candle[],
        adjusted: [] as Candle[],
        source: undefined,
      })),
  };
  if (dailyRequests.size >= 180 && !old)
    dailyRequests.delete(dailyRequests.keys().next().value!);
  dailyRequests.set(code, entry);
  return entry.job;
}
export async function akshareQuotes(
  codes: string[],
  withSpot = false,
  retryIncomplete = false,
): Promise<Quote[]> {
  const found: Quote[] = [];
  async function load(code: string) {
    try {
      const { stdout } = await run(
        process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python"),
        [
          resolve("scripts/akshare_bars.py"),
          code,
          ...(withSpot ? ["--spot"] : []),
        ],
        { timeout: 35000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024 },
      );
      const raw = JSON.parse(stdout) as {
        bars: Candle[];
        provider: string;
        delayed?: boolean;
        spot?: { t: string; price: number; provider?: string };
      };
      const history = closedSessionBars(raw.bars);
      const last = history.at(-1);
      if (!last) throw new Error("missing candles");
      const quoteDay = last.t.slice(0, 10);
      const closed = last.t.endsWith("15:00:00");
      const through = closed
        ? quoteDay
        : new Date(Date.parse(quoteDay + "T00:00:00Z") - 86400000)
            .toISOString()
            .slice(0, 10);
      const minutePrior = history
        .findLast((b) => b.t.slice(0, 10) < quoteDay)
        ?.t.slice(0, 10);
      const expected = closed ? quoteDay : minutePrior;
      const firstDay = remainingLots(book().ledger, code)[0]?.day || through;
      const official = await loadDaily(
        code,
        through,
        quoteDay,
        firstDay,
        expected,
        retryIncomplete,
      );
      const saved = saveDailyMarks(
        code,
        history,
        official.raw,
        official.adjusted,
        quoteDay,
        official.source,
      );
      const daily = Object.entries(saved)
        .filter(([day, m]) => day <= through && m.daily)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, m]) => m.daily!);
      const end = daily.at(-1),
        day = end?.t.slice(0, 10);
      const adjusted = daily
        .map((b) => saved[b.t.slice(0, 10)]!)
        .filter((m) => m.adjustedAsOf === quoteDay && m.adjusted)
        .map((m) => m.adjusted!);
      const aligned =
        !!end &&
        adjusted.at(-1)?.t === end.t &&
        (!closed || Math.abs(end.c - adjusted.at(-1)!.c) < 0.005);
      const edge = aligned ? adjusted.at(-1)! : end;
      const basis =
        day && edge && (!expected || day >= expected)
          ? { day, high: edge.h, low: edge.l, close: edge.c }
          : undefined;
      const bars = history.filter(
        (b) => b.t.slice(0, 10) === last.t.slice(0, 10),
      );
      const at = new Date(last.t.replace(" ", "T") + "+08:00").toISOString();
      const spotTime =
        raw.spot &&
        Number.isFinite(raw.spot.price) &&
        raw.spot.price > 0 &&
        typeof raw.spot.t === "string"
          ? Date.parse(raw.spot.t.replace(" ", "T") + "+08:00")
          : NaN;
      const spotAt = Number.isFinite(spotTime)
        ? new Date(spotTime).toISOString()
        : undefined;
      const useSpot =
        !!spotAt &&
        spotAt >= at &&
        spotTime <= Date.now() &&
        Date.now() - spotTime <= 90000 &&
        raw.spot!.t.slice(0, 10) === quoteDay;
      const q: Quote = {
        code,
        name: catalog[code] || code,
        at,
        price: last.c,
        livePrice: useSpot ? raw.spot!.price : last.c,
        liveAt: useSpot ? spotAt : at,
        spotSource: useSpot ? raw.spot?.provider : undefined,
        prev: null,
        bars,
        indicatorDay: aligned ? quoteDay : null,
        ma: aligned ? trend(adjusted) : null,
        atr: aligned ? wilderAtr(adjusted) : null,
        mom20:
          aligned && adjusted.length >= 21 && adjusted.at(-21)!.c > 0
            ? adjusted.at(-1)!.c / adjusted.at(-21)!.c - 1
            : null,
        dailyAmount: basis ? saved[basis.day]?.daily?.amount : undefined,
        rvol: null,
        relative: null,
        industry: "",
        news: [],
        warnings: raw.delayed
          ? ["5 分钟收线延迟或无成交，已暂停这只股票的买卖提醒"]
          : [],
        barSource: raw.provider,
        basis,
        dailySource: basis ? saved[basis.day]?.dailySource : undefined,
        previousDay: [
          minutePrior,
          daily.findLast((b) => b.t.slice(0, 10) < quoteDay)?.t.slice(0, 10),
        ]
          .filter((d): d is string => !!d)
          .sort()
          .at(-1),
      };
      if (!raw.delayed) {
        if (cache.size >= 180 && !cache.has(code))
          cache.delete(cache.keys().next().value!);
        cache.set(code, q);
      }
      return q;
    } catch {
      const old = cache.get(code);
      if (old)
        return { ...old, warnings: ["刷新失败，显示上次成功取得的 K 线"] };
    }
  }
  for (let i = 0; i < codes.length; i += 2) {
    const group = await Promise.all(codes.slice(i, i + 2).map(load));
    for (const q of group) if (q) found.push(q);
  }
  if (!found.length)
    throw new Error(
      "AKShare 未取得已收盘的 5 分钟 K 线，请检查网络、上游服务或 Python 环境。",
    );
  return found;
}
