import { Decimal } from "decimal.js";
import { db } from "#desk/database";
import { shDay, type Account, type Entry, type Quote } from "#desk/types";
import { ledgerView } from "#desk/ledger";
import { tradingClock } from "#desk/trading-schedule";

export type TradeSnapshot = {
  side: "买入" | "卖出";
  code: string;
  price: string;
  qty: number;
  at: string;
  current: number;
  line?: number | null;
  expires: number;
};
export type PaperEvidence = {
  name: string;
  source: string;
  feed: "live" | "akshare";
  reason: string;
  range: { low: number; high: number } | null;
  quote: Record<string, unknown>;
  review: unknown;
  account: Account;
  marks: Record<string, number>;
};
type Recorded = TradeSnapshot & { evidence: PaperEvidence };
type Seed = { account: Account; at: number; startValue: number | null };
db.exec(`CREATE TABLE IF NOT EXISTS paper_seed (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS paper_alert (
 id TEXT PRIMARY KEY, code TEXT NOT NULL, sent INTEGER NOT NULL, expires INTEGER NOT NULL,
 snapshot TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT '待观察',
 fillAt INTEGER, fillPrice REAL, fillQuote TEXT, fee REAL, note TEXT NOT NULL DEFAULT ''
 );
 CREATE INDEX IF NOT EXISTS paper_status ON paper_alert(status,sent);
 CREATE TABLE IF NOT EXISTS paper_mark(code TEXT PRIMARY KEY, at INTEGER NOT NULL, price REAL NOT NULL);`);
function seed(): Seed | null {
  const row = db.prepare("SELECT data FROM paper_seed WHERE id=1").get();
  return row ? JSON.parse(String(row.data)) : null;
}
function equity(ac: Account, prices: Record<string, number>) {
  let total = new Decimal(ac.cash);
  for (const p of ac.positions) {
    const mark = prices[p.code];
    if (!(mark && mark > 0)) return null;
    total = total.plus(new Decimal(mark).times(p.shares));
  }
  return total.toDecimalPlaces(2).toNumber();
}
// Called within the same savepoint as the confirmed delivery receipt.
export function archiveTrade(
  id: string,
  json: string,
  message: string,
  sent: number,
) {
  const snap = JSON.parse(json) as Recorded;
  const { account, marks } = snap.evidence;
  db.prepare("INSERT OR IGNORE INTO paper_seed(id,data) VALUES(1,?)").run(
    JSON.stringify({ account, at: sent, startValue: equity(account, marks) }),
  );
  db.prepare(
    "INSERT OR IGNORE INTO paper_alert(id,code,sent,expires,snapshot,message) VALUES(?,?,?,?,?,?)",
  ).run(id, snap.code, sent, snap.expires, json, message);
}
function portfolio(s: Seed, day: string) {
  const ledger: Entry[] = [
    {
      id: "seed",
      at: new Date(s.at).toISOString(),
      type: "account",
      account: s.account,
    },
  ];
  const fills = db
    .prepare(
      "SELECT id,snapshot,fillAt,fillPrice,fee FROM paper_alert WHERE status='已模拟成交' ORDER BY fillAt,rowid",
    )
    .all();
  for (const r of fills) {
    const a = JSON.parse(String(r.snapshot)) as Recorded,
      at = new Date(Number(r.fillAt)).toISOString();
    ledger.push({
      type: "fill",
      id: String(r.id),
      at,
      fill: {
        code: a.code,
        side: a.side === "买入" ? "buy" : "sell",
        qty: a.qty,
        price: String(r.fillPrice),
        fee: String(r.fee),
        at,
      },
    });
  }
  return ledgerView(ledger, day);
}
export function paperCodes() {
  const s = seed();
  if (!s) return [];
  return [
    ...new Set(
      [...s.account.positions, ...portfolio(s, shDay()).positions]
        .map((p) => p.code)
        .concat(
          db
            .prepare(
              "SELECT DISTINCT code FROM paper_alert WHERE status='待观察' AND expires>?",
            )
            .all(Date.now())
            .map((r) => String(r.code)),
        ),
    ),
  ];
}
export function paperFee(gross: Decimal, sell: boolean) {
  return Decimal.max(5, gross.mul("0.00025"))
    .plus(gross.mul("0.00001"))
    .plus(sell ? gross.mul("0.0005") : 0)
    .toDecimalPlaces(2);
}
function match(s: Seed, r: Record<string, unknown>, q: Quote, now: number) {
  const a = JSON.parse(String(r.snapshot)) as Recorded,
    bar = q.bars.at(-1);
  if (!bar || !(bar.v > 0) || !(bar.c > 0) || !(bar.h > bar.l)) return;
  const at = Date.parse(bar.t.replace(" ", "T") + "+08:00");
  if (
    !Number.isFinite(at) ||
    at <= Number(r.sent) ||
    at >= a.expires ||
    at > Date.parse(q.at) ||
    at > now ||
    shDay(at) !== shDay(now)
  )
    return;
  // First observation of a later, completed candle. Never trade an earlier intrabar high/low.
  const sell = a.side === "卖出",
    price = new Decimal(bar.c).plus(sell ? "-0.01" : "0.01").toDecimalPlaces(2);
  if (price.lt(bar.l) || price.gt(bar.h) || price.lte(0)) return;
  const range = a.evidence.range;
  if (
    range &&
    (bar.c < range.low ||
      bar.c > range.high ||
      price.lt(range.low) ||
      price.gt(range.high))
  )
    return;
  const ac = portfolio(s, shDay(at)),
    gross = price.times(a.qty),
    fee = paperFee(gross, sell);
  let reason = "";
  if (
    sell &&
    (ac.positions.find((p) => p.code === a.code)?.available ?? 0) < a.qty
  )
    reason = "模拟账户可卖股数不足";
  if (!sell && (a.qty % 100 || gross.plus(fee).gt(ac.cash)))
    reason = "模拟资金或整手条件不足";
  if (sell && gross.plus(ac.cash).lt(fee)) reason = "模拟费用超过可用资金";
  if (reason) {
    db.prepare("UPDATE paper_alert SET status='未成交',note=? WHERE id=?").run(
      reason,
      String(r.id),
    );
    return;
  }
  db.prepare(
    "UPDATE paper_alert SET status='已模拟成交',fillAt=?,fillPrice=?,fee=?,fillQuote=? WHERE id=?",
  ).run(
    now,
    price.toNumber(),
    fee.toNumber(),
    JSON.stringify({ source: q.barSource || a.evidence.feed, bar }),
    String(r.id),
  );
}
export function observePaper(
  quotes: Quote[],
  feed: "akshare" | "live",
  now = Date.now(),
) {
  const s = seed();
  if (!s) return;
  db.exec("SAVEPOINT paper_poll");
  try {
    db.prepare(
      "UPDATE paper_alert SET status='未成交',note='有效期内未观察到可模拟成交行情' WHERE status='待观察' AND expires<=?",
    ).run(now);
    const valid = new Map<string, Quote>();
    for (const q of quotes) {
      const at = Date.parse(q.at);
      if (
        q.warnings.length ||
        !Number.isFinite(at) ||
        at < s.at ||
        at > now ||
        !Number.isFinite(q.price) ||
        q.price <= 0
      )
        continue;
      const saved = db
        .prepare(
          "INSERT INTO paper_mark VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET at=excluded.at,price=excluded.price WHERE excluded.at>paper_mark.at",
        )
        .run(q.code, at, q.price);
      if (saved.changes && now - at <= (feed === "akshare" ? 360000 : 60000))
        valid.set(q.code, q);
    }
    if (tradingClock(now).session) {
      const pending = db
        .prepare(
          "SELECT id,sent,snapshot,code FROM paper_alert WHERE status='待观察' AND sent<? ORDER BY sent,rowid",
        )
        .all(now);
      for (const r of pending) {
        const q = valid.get(String(r.code));
        if (q && JSON.parse(String(r.snapshot)).evidence.feed === feed)
          match(s, r, q, now);
      }
    }
    db.exec("RELEASE paper_poll");
  } catch (e) {
    db.exec("ROLLBACK TO paper_poll; RELEASE paper_poll");
    throw e;
  }
}
export function paperReport(page: number, now = Date.now()) {
  const s = seed(),
    counts = db
      .prepare(
        "SELECT MAX(fillAt) AS lastFill,COUNT(*) AS total,COUNT(fillAt) AS fills,COALESCE(SUM(fee),0) AS fees FROM paper_alert",
      )
      .get()!;
  const rows = db
    .prepare(
      "SELECT * FROM paper_alert ORDER BY sent DESC,rowid DESC LIMIT 15 OFFSET ?",
    )
    .all((page - 1) * 15);
  const records = rows.map((r) => {
    const a = JSON.parse(String(r.snapshot)) as Recorded,
      expired = r.status === "待观察" && Number(r.expires) <= now;
    return {
      id: String(r.id),
      sent: Number(r.sent),
      expires: a.expires,
      name: a.evidence.name,
      code: a.code,
      side: a.side,
      qty: a.qty,
      price: a.price,
      quoteAt: a.at,
      current: a.current,
      source: a.evidence.source,
      reason: a.evidence.reason,
      quote: a.evidence.quote,
      review: a.evidence.review,
      line: a.line,
      message: String(r.message),
      status: expired ? "未成交" : String(r.status),
      note: expired ? "有效期已过" : String(r.note),
      fillAt: r.fillAt == null ? null : Number(r.fillAt),
      fillQuote: r.fillQuote ? JSON.parse(String(r.fillQuote)) : null,
      fillPrice: r.fillPrice == null ? null : Number(r.fillPrice),
      fee: r.fee == null ? null : Number(r.fee),
    };
  });
  let values: {
    strategy: number | null;
    hold: number | null;
    difference: number;
    asOf: number;
  } | null = null;
  if (s) {
    const account = portfolio(s, shDay(now)),
      codes = [
        ...new Set(
          [...account.positions, ...s.account.positions].map((p) => p.code),
        ),
      ];
    const all = db.prepare("SELECT * FROM paper_mark").all(),
      prices: Record<string, number> = {},
      times: number[] = [];
    for (const code of codes) {
      const mark = all.find((r) => r.code === code);
      if (mark) {
        prices[code] = Number(mark.price);
        times.push(Number(mark.at));
      }
    }
    const current = equity(account, prices),
      hold = equity(s.account, prices);
    const asOf = times.length
      ? Math.min(...times)
      : Number(
          db.prepare("SELECT MAX(fillAt) AS t FROM paper_alert").get()?.t ??
            s.at,
        );
    if (
      current != null &&
      hold != null &&
      shDay(asOf) >= shDay(Number(counts.lastFill ?? s.at)) &&
      times.every((t) => shDay(t) === shDay(asOf))
    ) {
      values = {
        strategy:
          s.startValue == null ? null : +(current - s.startValue).toFixed(2),
        hold: s.startValue == null ? null : +(hold - s.startValue).toFixed(2),
        difference: +(current - hold).toFixed(2),
        asOf,
      };
    }
  }
  return {
    start: s?.at ?? null,
    startValue: s?.startValue ?? null,
    total: Number(counts.total),
    fills: Number(counts.fills),
    fees: Number(Number(counts.fees).toFixed(2)),
    values,
    records,
  };
}
