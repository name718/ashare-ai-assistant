import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("保护升级、投递记录与恢复重算使用持久化的回执状态", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guanshi-delivery-"));
  process.env.ASHARE_DATA_DIR = dir;
  const address =
    "https://im-dichat.xiaojukeji.com/api/hooks/incoming/mock-only";
  writeFileSync(join(dir, "dichat-webhook"), address);
  const api = await import("../server/utils/dichat.ts");
  const { db } = await import("#desk/database");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const day = "2026-12-14";
  let now = Date.parse(day + "T10:15:00+08:00");
  t.mock.method(Date, "now", () => now);
  const messages: string[] = [];
  let response = 200;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      messages.push(JSON.parse(String(init.body)).text);
      if (response === 0) throw Error(address);
      return Response.json({ code: 0 }, { status: response });
    },
  );
  const sell = (code: string, protection: boolean) =>
    api.enqueueTradeAlert(
      {
        side: "卖出",
        code,
        qty: 100,
        price: "5.01 元",
        current: 5.01,
        at: new Date(now).toISOString(),
        expires: now + 360000,
        line: 5.02,
      },
      {
        name: "模拟股",
        source: "规则",
        feed: "akshare",
        reason: "模拟",
        range: protection ? null : { low: 5, high: 5.02 },
        quote: {},
        review: null,
        account: { date: day, cash: "1000", positions: [] },
        marks: {},
      },
    );
  sell("601000", false);
  await api.deliverSignals();
  sell("601000", true);
  sell("601000", true);
  sell("601000", false);
  await api.deliverSignals();
  await api.deliverSignals();
  assert.equal(messages.length, 2);
  assert.match(messages[1]!, /持仓保护已触发/);
  sell("600001", false);
  sell("600001", true);
  await api.deliverSignals();
  await api.deliverSignals();
  assert.equal(messages.length, 3);
  assert.match(messages[2]!, /持仓保护已触发/);
  assert.equal(api.deliveryHistory().records[1]!.reason, "已升级为持仓保护");
  // 已经使用上个版本推送过的持仓保护不能再次发送。
  const oldId = "signal/" + day + "/600002/卖出";
  api.enqueueSignal(oldId, messages[1]!, now + 360000);
  await api.deliverSignals();
  sell("600002", true);
  await api.deliverSignals();
  assert.equal(messages.length, 4);
  const first = api.deliveryHistory().records[0]!;
  assert.equal(first.title, "600002 · 持仓保护");
  assert.equal(first.sentAt, now);
  assert.equal(first.attempts, 1);
  const id = "report/" + day + "/intraday";
  assert.equal(api.intradayReportId(day, true, 0), id);
  response = 429;
  api.enqueueSignal(id, "旧简报", now + 20000);
  await api.deliverSignals();
  assert.equal(api.deliveryHistory().records[0]!.nextRetry, now + 5000);
  now += 21000;
  await api.deliverSignals();
  assert.equal(api.intradayReportId(day, true, now - 2000), null);
  assert.equal(api.intradayReportId(day, false, now), id + "/recovery");
  api.enqueueSignal(id + "/recovery", "新简报", now + 300000);
  response = 200;
  await api.deliverSignals();
  assert.equal(api.intradayReportId(day, true, now), null);
  api.enqueueSignal("health/" + day, "异常", now + 360000);
  await api.deliverSignals();
  now += 1000;
  api.recordRecovery(day, now);
  await api.deliverSignals();
  api.recordRecovery(day, now);
  await api.deliverSignals();
  assert.equal(messages.filter((x) => x.includes("行情恢复")).length, 1);
  api.setCalendarStatus(null);
  assert.equal(api.notificationView().calendar, "unknown");
  api.setCalendarStatus(false);
  assert.equal(api.notificationView().calendar, "closed");
  response = 0;
  const attempted = await api.testNotification();
  assert.equal(attempted.status, "投递待确认");
  await assert.rejects(api.testNotification(), /稍后再试/);
  assert.equal(api.deliveryHistory().records[0]!.title, "连接测试");
  assert.ok(!JSON.stringify(api.deliveryHistory()).includes(address));
  response = 200;
  now += 10001;
  assert.equal((await api.testNotification()).status, "已发送");
  assert.equal(messages.filter((x) => x.includes("连接测试")).length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_alert").get()?.n, 3);
});
