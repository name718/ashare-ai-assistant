import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PaperEvidence } from "#paper-tracking";
import type { Quote } from "#desk/types";
test("真实回执才开账，比较冻结的原持仓，过期、越价、缺行情和T+1均不能成交", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guanshi-paper-test-"));
  process.env.ASHARE_DATA_DIR = dir;
  writeFileSync(
    join(dir, "dichat-webhook"),
    "https://im-dichat.xiaojukeji.com/api/hooks/incoming/test-only",
  );
  const old = new DatabaseSync(join(dir, "assistant.sqlite"));
  old.exec(
    "CREATE TABLE dichat_outbox(id TEXT PRIMARY KEY,text TEXT NOT NULL,expires INTEGER NOT NULL,next INTEGER NOT NULL,attempts INTEGER DEFAULT 0,status TEXT DEFAULT '待发送')",
  );
  old.close();
  const { enqueueTradeAlert, deliverSignals } = await import(
    "../server/utils/dichat.ts"
  );
  const { paperReport, observePaper, paperCodes } = await import(
    "#paper-tracking"
  );
  const { db } = await import("#desk/database");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const stamp = (day: string, time: string) =>
    Date.parse(day + "T" + time + "+08:00");
  const day = "2026-12-10",
    later = "2026-12-11";
  let now = stamp(day, "10:00:02"),
    ok = false;
  t.mock.method(Date, "now", () => now);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ code: ok ? 0 : 10 }), { status: 200 }),
  );
  const evidence: PaperEvidence = {
    name: "测试",
    source: "规则",
    feed: "akshare",
    reason: "突破",
    range: { low: 4.9, high: 5.1 },
    quote: { ma20: 4.8 },
    review: { why: "测试时的判断" },
    account: {
      date: day,
      cash: "1000",
      positions: [{ code: "601000", shares: 100, available: 100, cost: "5" }],
    },
    marks: { "601000": 5 },
  };
  const alert = (side: "买入" | "卖出", code: string, price = 5) => ({
    side,
    code,
    qty: 100,
    price: "测试区间",
    current: price,
    at: new Date(now).toISOString(),
    expires: now + 360000,
  });
  const buy = alert("买入", "600000");
  enqueueTradeAlert(buy, evidence);
  await deliverSignals();
  assert.equal(paperReport(1).total, 0);
  ok = true;
  now += 11000;
  await deliverSignals();
  enqueueTradeAlert(buy, { ...evidence, reason: "重复" });
  await deliverSignals();
  assert.equal(paperReport(1).total, 1);
  assert.equal(paperReport(1).startValue, 1500);
  assert.match(paperReport(1).records[0]!.message, /过期时间/);
  const quote = (code: string, time: string, price: number, date = day) =>
    ({
      code,
      at: new Date(stamp(date, time)).toISOString(),
      price,
      warnings: [],
      bars: [
        {
          t: date + " " + time,
          o: price,
          c: price,
          h: price + 0.1,
          l: price - 0.1,
          v: 1000,
        },
      ],
    }) as Quote;
  observePaper([quote("600000", "10:00:00", 5)], "akshare");
  assert.equal(paperReport(1).fills, 0);
  now = stamp(day, "10:05:03");

  observePaper(
    [quote("600000", "10:05:00", 5), quote("601000", "10:05:00", 5.1)],
    "akshare",
  );
  const r = paperReport(1);
  assert.equal(r.fills, 1);
  assert.equal(r.records[0]!.fillPrice, 5.01);
  assert.equal(r.records[0]!.fee, 5.01);
  assert.equal(r.values!.difference, -6.01);
  assert.equal(r.values!.hold, 10);
  const sell = alert("卖出", "600000");
  enqueueTradeAlert(sell, evidence);
  await deliverSignals();
  now = stamp(day, "10:10:05");
  observePaper([quote("600000", "10:10:00", 5)], "akshare");
  assert.match(paperReport(1).records[0]!.note, /可卖股数不足/);
  const missing = alert("买入", "600111");
  enqueueTradeAlert(missing, evidence);
  await deliverSignals();
  now = stamp(day, "10:15:05");
  observePaper([quote("600111", "10:15:00", 5.2)], "akshare");
  assert.equal(paperReport(1).records[0]!.status, "待观察");
  now += 360001;
  observePaper([], "akshare");
  assert.equal(paperReport(1).records[0]!.status, "未成交");
  now = stamp(later, "10:15:01");
  enqueueTradeAlert(alert("卖出", "600000", 5.5), { ...evidence, range: null });
  await deliverSignals();
  now = stamp(later, "10:20:01");
  observePaper(
    [
      quote("600000", "10:20:00", 5.5, later),
      quote("601000", "10:20:00", 5.2, later),
    ],
    "akshare",
  );
  const end = paperReport(1);
  assert.equal(end.fills, 2);
  assert.equal(end.values!.hold, 20);
  assert.equal(end.values!.difference, 37.71);
  assert.deepEqual(paperCodes(), ["601000"]);
  assert.equal(db.prepare("SELECT 1 FROM kv WHERE k='book'").get(), undefined);
});
