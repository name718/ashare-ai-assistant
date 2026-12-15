import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("按滴聊格式投递，去重、重试、失效与取消均保留在 SQLite", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guanshi-notify-"));
  process.env.ASHARE_DATA_DIR = dir;
  writeFileSync(
    join(dir, "dichat-webhook"),
    "https://im-dichat.xiaojukeji.com/api/hooks/incoming/test-fixture",
    { mode: 0o600 },
  );
  const {
    enqueueSignal,
    deliverSignals,
    notificationState,
    cancelPending,
    enqueueTradeAlert,
    notificationView,
    saveNotificationSettings,
  } = await import("../server/utils/dichat.ts");
  const { db } = await import("../shared/database.ts");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let status = 429;
  const messages: string[] = [];
  const sent = t.mock.method(
    globalThis,
    "fetch",
    async (_url: URL, init: RequestInit) => {
      assert.equal(init.method, "POST");
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.markdown, true);
      messages.push(payload.text);
      return new Response(JSON.stringify({ code: 0 }), { status });
    },
  );
  const now = Date.now(),
    message = "测试通知";
  enqueueSignal("old", message, now - 1);
  enqueueSignal("one", message, now + 60000);
  enqueueSignal("one", message, now + 60000);
  await deliverSignals();
  assert.equal(notificationState().last, "待发送");
  await deliverSignals();
  assert.equal(sent.mock.callCount(), 1);
  db.exec("UPDATE dichat_outbox SET next=0");
  status = 200;
  await deliverSignals();
  await deliverSignals();
  assert.equal(sent.mock.callCount(), 2);
  assert.equal(notificationState().last, "已发送");
  enqueueSignal("two", message, now + 60000);
  cancelPending();
  await deliverSignals();
  assert.equal(sent.mock.callCount(), 2);
  assert.equal(notificationState().last, "已失效");
  assert.equal(messages[0], message);
  const time = "2026-12-11T09:40:00+08:00",
    quoteTime = Date.parse(time);
  let clock = quoteTime + 1000;
  t.mock.method(Date, "now", () => clock);
  const alert = {
    code: "600001",
    price: "5.10 元",
    qty: 100,
    at: time,
    current: 5.1,
    expires: quoteTime + 360000,
  };
  for (const side of ["买入", "买入", "卖出", "卖出"] as const)
    enqueueTradeAlert({ ...alert, side });
  await deliverSignals();
  await deliverSignals();
  await deliverSignals();
  assert.equal(messages.length, 4);
  for (const [i, side] of ["买入", "卖出"].entries()) {
    assert.ok(messages[i + 2]?.includes(side + "提醒"));
    assert.match(messages[i + 2]!, /行情时间 [^\n]*09:40:00/);
    assert.match(messages[i + 2]!, /过期时间 [^\n]*09:46:00/);
  }
  const legacy = "**观市 · 买入提醒**\n行情时间 09:40:00（北京时间）";
  enqueueSignal("signal/2026-12-11/600002", legacy, quoteTime + 305000);
  for (const side of ["买入", "卖出"] as const)
    enqueueTradeAlert({
      ...alert,
      code: "600002",
      side,
      expires: quoteTime + 305000,
    });
  await deliverSignals();
  await deliverSignals();
  await deliverSignals();
  assert.equal(messages.length, 6);
  assert.match(messages[4]!, /买入提醒/);
  assert.match(messages[5]!, /卖出提醒/);
  for (const text of messages.slice(4))
    assert.match(text, /过期时间 [^\n]*09:45:05/);
  const prefs = { ...notificationView().settings, buy: false };
  enqueueTradeAlert({ ...alert, code: "600003", side: "买入" });
  saveNotificationSettings(0, prefs);
  enqueueTradeAlert({ ...alert, code: "600004", side: "买入" });
  enqueueTradeAlert({ ...alert, code: "600003", side: "卖出" });
  await deliverSignals();
  await deliverSignals();
  assert.equal(messages.length, 7);
  assert.match(messages.at(-1)!, /卖出提醒/);
  const beforeLunch = "2026-12-11T11:25:00+08:00";
  clock = Date.parse(beforeLunch) + 1000;
  enqueueTradeAlert({
    ...alert,
    side: "卖出",
    code: "601000",
    at: beforeLunch,
    expires: Date.parse(beforeLunch) + 360000,
  });
  await deliverSignals();
  assert.match(messages.at(-1)!, /唐山港 601000/);
  assert.match(messages.at(-1)!, /过期时间 [^\n]*11:30:00/);
  // 旧版待发送的11:25提醒即使数据库写的是11:31，也不能在午休投递。
  enqueueSignal(
    "signal/2026-12-11/600005/卖出",
    legacy,
    Date.parse(beforeLunch) + 360000,
  );
  clock = Date.parse("2026-12-11T11:30:01+08:00");
  await deliverSignals();
  assert.equal(messages.length, 8);
  assert.equal(notificationState().last, "已失效");
  const afternoon = "2026-12-11T14:54:42+08:00";
  clock = Date.parse(afternoon) + 1000;
  const evidence = {
    name: "唐山港",
    source: "测试",
    feed: "live" as const,
    reason: "回归",
    range: { low: 5.09, high: 5.11 },
    quote: {},
    review: null,
    account: { positions: [], cash: "1000", date: "2026-12-11" },
    marks: {},
  };
  const live = {
    ...alert,
    at: afternoon,
    side: "卖出" as const,
    code: "600006",
    expires: clock + 300000,
  };
  enqueueTradeAlert(live, evidence);
  const queued = db
    .prepare("SELECT expires,paperSnapshot FROM dichat_outbox WHERE id=?")
    .get("signal/2026-12-11/600006/卖出")!;
  assert.equal(queued.expires, Date.parse("2026-12-11T14:55:00+08:00"));
  assert.equal(
    JSON.parse(String(queued.paperSnapshot)).expires,
    queued.expires,
  );
  const early = "2026-12-11T14:45:37+08:00";
  clock = Date.parse(early) + 5000;
  enqueueTradeAlert({ ...live, at: early, code: "600007" }, evidence);
  assert.equal(
    db
      .prepare("SELECT expires FROM dichat_outbox WHERE id=?")
      .get("signal/2026-12-11/600007/卖出")?.expires,
    Date.parse(early) + 60000,
  );
});
