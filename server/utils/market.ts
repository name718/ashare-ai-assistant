import { disclosureExcerpt } from "./disclosure";
import {
  catalog,
  shDay,
  type Candle,
  type Quote,
  type Settings,
} from "../../shared/types";
import {
  relativeStrength,
  relativeVolume,
  trend,
  wilderAtr,
} from "../../shared/indicators";
type Cell = string | number | null;
type Row = Record<string, Cell>;
export const tsCode = (s: string) => s + (s[0] === "6" ? ".SH" : ".SZ");
const round = (x: number) => Math.round(x * 100) / 100;
const memo = new Map<string, { until: number; value: Row[] }>();
let tokenId = "";
export async function query(
  token: string,
  api: string,
  params: Record<string, string>,
  fields: string,
  ttl = 0,
): Promise<Row[]> {
  if (tokenId !== token) {
    memo.clear();
    tokenId = token;
  }
  const key = api + JSON.stringify(params) + fields;
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const response = await fetch("https://api.tushare.pro", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_name: api, token, params, fields }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(api + " 行情服务 HTTP " + response.status);
  const body = (await response.json()) as {
    code: number;
    data?: { fields: string[]; items: Cell[][] };
  };
  if (body.code !== 0 || !body.data)
    throw new Error(api + " 不可用，请检查数据权限、令牌及调用额度");
  const keys = body.data.fields;
  const rows = body.data.items.map((r) =>
    Object.fromEntries(keys.map((k, i) => [k, r[i] ?? null])),
  );
  if (ttl) {
    if (memo.size > 1000) memo.clear();
    memo.set(key, { value: rows, until: Date.now() + ttl });
  }
  return rows;
}
const dayAgo = (n: number) => shDay(Date.now() - n * 86400000);
export function continuous(now = Date.now()) {
  const d = new Date(now + 8 * 3600000),
    m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (
    d.getUTCDay() > 0 &&
    d.getUTCDay() < 6 &&
    ((m >= 570 && m < 690) || (m >= 780 && m < 897))
  );
}
export function fresh(q: Quote, demo: boolean, now = Date.now()) {
  const t = Date.parse(q.at);
  return (
    Number.isFinite(t) &&
    now - t >= -3000 &&
    now - t <= 60000 &&
    (demo || continuous(now))
  );
}
function parseTime(raw: Cell | undefined) {
  const s = String(raw || "")
    .trim()
    .replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return "";
  const ms = Date.parse(s + (/(Z|[+-]\d\d:\d\d)$/.test(s) ? "" : "+08:00"));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}
function candles(rows: Row[]): Candle[] {
  return rows
    .map((r) => ({
      t: String(r.time ?? r.trade_time ?? r.trade_date),
      o: Number(r.open),
      h: Number(r.high),
      l: Number(r.low),
      c: Number(r.close),
      v: Number(r.vol),
    }))
    .filter(
      (b) =>
        [b.o, b.h, b.l, b.c].every((v) => Number.isFinite(v) && v > 0) &&
        b.l <= Math.min(b.o, b.c) &&
        b.h >= Math.max(b.o, b.c) &&
        Number.isFinite(b.v) &&
        b.v >= 0,
    )
    .sort((a, b) => a.t.localeCompare(b.t));
}
export function demoQuote(code: string, now = Date.now()): Quote {
  const seed = Number(code) % 29,
    base = 10 + seed / 2,
    period = Math.floor(now / 300000) * 300000;
  const bars = Array.from({ length: 40 }, (_, i) => {
    const t = new Date(period - (39 - i) * 300000 + 8 * 3600000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    const c = round(base + i * 0.028 + Math.sin(i * 0.8 + seed) * 0.14);
    return {
      t,
      o: round(c - 0.04),
      h: round(c + 0.11),
      l: round(c - 0.12),
      c,
      v: 12000 + (i % 5) * 1250,
    };
  });
  const bar = bars.at(-1)!,
    price = round(bar.c + Math.sin(now / 45000) * 0.02);
  const hist = Array.from({ length: 8 }, (_, i) => ({
    ...bar,
    t: dayAgo(i + 1) + bar.t.slice(10),
    v: 9000 + i * 120,
  }));
  const daily = bars.map((b, i) => ({
    ...b,
    c: base + i * 0.012,
    h: base + i * 0.012 + 0.15,
    l: base + i * 0.012 - 0.15,
  }));
  return {
    code,
    name: catalog[code] || code,
    at: new Date(now).toISOString(),
    price,
    prev: base,
    bars,
    ma: trend(daily),
    atr: wilderAtr(daily),
    rvol: relativeVolume(bar, hist),
    relative: relativeStrength(price, base, 102, 100),
    industry: "合成行业指数",
    news: [],
    warnings: [],
  };
}
async function enrich(q: Quote, token: string) {
  if (q.prev === null) return q;
  const sym = tsCode(q.code),
    day = shDay(),
    end = dayAgo(1).replaceAll("-", "");
  async function optional(
    api: string,
    p: Record<string, string>,
    f: string,
    ttl: number,
  ) {
    try {
      return await query(token, api, p, f, ttl);
    } catch {
      q.warnings.push(api + " 数据缺失");
      return [];
    }
  }
  const [daily, bars, history, member, news] = await Promise.all([
    optional(
      "daily",
      {
        ts_code: sym,
        start_date: dayAgo(100).replaceAll("-", ""),
        end_date: end,
      },
      "trade_date,open,high,low,close,pre_close,vol",
      3600000,
    ),
    optional(
      "rt_min_daily",
      { ts_code: sym, freq: "5MIN" },
      "ts_code,time,open,high,low,close,vol",
      30000,
    ),
    optional(
      "stk_mins",
      {
        ts_code: sym,
        freq: "5min",
        start_date: dayAgo(32) + " 09:30:00",
        end_date: dayAgo(1) + " 15:00:00",
      },
      "trade_time,open,high,low,close,vol",
      3600000,
    ),
    optional(
      "index_member_all",
      { ts_code: sym, is_new: "Y" },
      "l1_code,l1_name",
      86400000,
    ),
    optional(
      "anns_d",
      {
        ts_code: sym,
        start_date: dayAgo(3).replaceAll("-", ""),
        end_date: day.replaceAll("-", ""),
      },
      "title,url,rec_time,ann_date",
      120000,
    ),
  ]);
  const dailyBars = candles(daily);
  // Chain past OHLC to the current previous-close basis across corporate actions.
  const prevs = new Map(
    daily.map((r) => [String(r.trade_date), Number(r.pre_close)]),
  );
  let anchor = q.prev;
  for (let i = dailyBars.length - 1; i >= 0; i--) {
    const b = dailyBars[i]!,
      factor = anchor / b.c;
    anchor = (prevs.get(b.t) || b.c) * factor;
    b.o *= factor;
    b.h *= factor;
    b.l *= factor;
    b.c *= factor;
  }
  q.ma = trend(dailyBars);
  q.atr = wilderAtr(dailyBars);
  q.bars = candles(bars).filter(
    (b) =>
      b.t.startsWith(day) && Date.parse(parseTime(b.t)) <= Date.parse(q.at),
  );
  const last = q.bars.at(-1);
  if (last && Date.parse(q.at) - Date.parse(parseTime(last.t)) < 6 * 60000)
    q.rvol = relativeVolume(last, candles(history));
  const memberRow = member[0];
  if (memberRow?.l1_code) {
    const raw = String(memberRow.l1_code),
      idx = raw.includes(".") ? raw : raw + ".SI";
    const [bench] = await optional(
      "rt_sw_k",
      { ts_code: idx },
      "ts_code,trade_time,close,pre_close",
      15000,
    );
    q.industry = String(memberRow.l1_name);
    if (
      bench &&
      Math.abs(Date.parse(parseTime(bench.trade_time)) - Date.parse(q.at)) <=
        60000
    )
      q.relative = relativeStrength(
        q.price,
        q.prev,
        Number(bench.close),
        Number(bench.pre_close),
      );
  }
  q.news = news
    .filter((r) => /^https?:\/\//.test(String(r.url)) && r.title)
    .slice(0, 5)
    .map((r) => ({
      title: String(r.title),
      at: String(r.rec_time || r.ann_date),
      url: String(r.url),
    }));
  if (q.news[0]) q.news[0].excerpt = await disclosureExcerpt(q.news[0].url);
  return q;
}
export async function market(
  codes: string[],
  cfg: Settings,
  token: string,
): Promise<Quote[]> {
  if (cfg.feed === "demo") return codes.map((code) => demoQuote(code));
  if (!token) throw new Error("请在系统设置中保存 Tushare 令牌");
  const rows = await query(
    token,
    "rt_k",
    { ts_code: codes.map(tsCode).join(",") },
    "ts_code,name,trade_time,close,pre_close",
  );
  const found: Quote[] = [];
  for (const r of rows) {
    const code = String(r.ts_code).slice(0, 6),
      at = parseTime(r.trade_time),
      price = Number(r.close),
      prev = Number(r.pre_close);
    if (
      !codes.includes(code) ||
      !at ||
      !(price > 0 && prev > 0) ||
      /ST|退/i.test(String(r.name))
    )
      continue;
    found.push({
      code,
      name: String(r.name),
      at,
      price,
      prev,
      bars: [],
      ma: null,
      atr: null,
      rvol: null,
      relative: null,
      industry: "",
      news: [],
      warnings: [],
    });
  }
  if (!found.length)
    throw new Error("未收到有效的带完整日期时间的主板普通股报价");
  // Bound simultaneous provider calls.
  for (let i = 0; i < found.length; i += 2)
    await Promise.all(found.slice(i, i + 2).map((q) => enrich(q, token)));
  return found;
}
