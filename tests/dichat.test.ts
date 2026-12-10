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
    signalText,
  } = await import("../server/utils/dichat.ts");
  const { db } = await import("../shared/database.ts");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let status = 429;
  const sent = t.mock.method(
    globalThis,
    "fetch",
    async (_url: URL, init: RequestInit) => {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), {
        text: message,
        markdown: true,
      });
      return new Response(JSON.stringify({ code: 0 }), { status });
    },
  );
  const now = Date.now(),
    message = signalText(
      "买入",
      "600001",
      "5.10 元",
      100,
      new Date(now).toISOString(),
    );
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
});
