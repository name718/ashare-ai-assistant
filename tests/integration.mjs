import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const dir = await mkdtemp(join(tmpdir(), "ashare-test-"));
const port = process.env.ASHARE_TEST_PORT || "49367",
  url = "http://127.0.0.1:" + port;
let child,
  logs = "",
  cookie = "";
async function start() {
  child = spawn(process.execPath, [".output/server/index.mjs"], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: port,
      ASHARE_DATA_DIR: dir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error(logs);
    try {
      if ((await fetch(url + "/api/session")).ok) return;
    } catch {}
    await delay(100);
  }
  throw Error("启动失败 " + logs);
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const stopped = new Promise((r) => child.once("exit", r));
    child.kill();
    await stopped;
  }
}
async function post(action, body, ok = true) {
  const resp = await fetch(url + "/api/" + action, {
    method: "POST",
    headers: {
      Origin: url,
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  if (ok) assert.ok(resp.ok, JSON.stringify(data));
  else assert.ok(!resp.ok);
  if (resp.headers.get("set-cookie"))
    cookie = resp.headers.get("set-cookie").split(";")[0];
  return data;
}
const state = async () =>
  await (
    await fetch(url + "/api/state", { headers: { Cookie: cookie } })
  ).json();
async function payload(data) {
  return {
    ...data,
    revision: (await state()).book.version,
    requestId: crypto.randomUUID(),
  };
}
try {
  await start();
  assert.equal((await fetch(url + "/api/state")).status, 401);
  assert.equal((await fetch(url + "/api/paper")).status, 401);
  const invalid = { user: "tester", password: "test-only-123" };
  await post("login", { ...invalid, register: true }, false);
  await post("login", invalid, false);
  const create = () =>
    spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/create-account.mjs", "tester"],
      { env: { ...process.env, ASHARE_DATA_DIR: dir }, encoding: "utf8" },
    );
  const first = create();
  assert.equal(first.status, 0, first.stderr);
  assert.notEqual(create().status, 0);
  const creds = {
    user: "tester",
    password: first.stdout.match(/密码：(\S+)/)[1],
  };
  await post("login", invalid, false);
  await post("login", creds);
  const paper = await (
    await fetch(url + "/api/paper", { headers: { Cookie: cookie } })
  ).json();
  assert.equal(paper.total, 0);
  assert.equal(paper.values, null);
  await post(
    "account",
    await payload({
      cash: "10000",
      positions: [{ code: "600999", shares: 500, available: 500, cost: "10" }],
    }),
  );
  await post("pool-add", await payload({ code: "600999", name: "招商证券" }));
  for (const path of ["picks", "deliveries"]) {
    const response = await fetch(url + "/api/" + path + "?page=1", {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).total, 0);
  }
  const unchanged = (await state()).account.positions;
  await post("account", await payload({ cash: "9900", positions: unchanged }));
  assert.equal((await state()).book.ledger.at(-1).cashOnly, true);
  await post(
    "confirm-cash",
    await payload({ cash: "10000", cashAction: "入金" }),
  );
  await post(
    "confirm-cash",
    await payload({ cash: "11000", cashAction: "出金" }),
    false,
  );
  const initial = (await state()).notifications;
  const prefs = { ...initial.settings, buy: false, morningTime: "09:18" };
  const n = {
    version: initial.version,
    preferences: prefs,
    webhook: "https://im-dichat.xiaojukeji.com/api/hooks/incoming/test-only",
  };
  await post(
    "notifications",
    { ...n, webhook: "https://example.org/test-only" },
    false,
  );
  await post(
    "notifications",
    { ...n, preferences: { ...prefs, morningTime: "10:50" } },
    false,
  );
  await post("notifications", n);
  await post("notifications", n, false);
  const stored = (await state()).notifications;
  assert.deepEqual(stored.settings, prefs);
  assert.equal(stored.configured, true);
  assert.ok(
    !JSON.stringify(await state()).includes("hooks/incoming/test-only"),
  );
  await post("notifications", { ...n, version: stored.version, webhook: "" });
  const cfg = (await state()).book.settings;
  await post(
    "settings",
    await payload({
      settings: { ...cfg, analyst: "rules", autoPool: true, interval: 5 },
    }),
  );
  await post("start", {});
  let status;
  for (let i = 0; i < 80; i++) {
    status = await state();
    if (status.book.ideas.length && status.monitor.quotes.length) break;
    await delay(100);
  }
  assert.ok(status.book.ideas.length, "缺少规则演示建议");
  assert.ok(
    status.book.pool.some((p) => p.source !== "个人"),
    "缺少自动选股",
  );
  assert.equal(status.account.cash, "10000.00");
  await post("pause", {});
  const f = await payload({
    code: "600999",
    side: "buy",
    qty: 100,
    price: "9.80",
    fee: "0",
    at: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(),
  });
  await post("fill", f);
  await post("fill", f);
  status = await state();
  assert.equal(status.account.cash, "9020.00");
  assert.equal(status.account.positions[0].shares, 600);
  assert.equal(status.account.positions[0].available, 500);
  await post("fill", await payload({ ...f, qty: 601, side: "sell" }), false);
  assert.deepEqual((await post("receipt-alerts", f)).items, []);
  await post("fill", await payload({ ...f, alertId: "unknown" }), false);
  await post(
    "confirm-cash",
    await payload({ cash: "8920", cashAction: "出金" }),
  );
  await post("void", await payload({ id: f.requestId }));
  assert.equal((await state()).account.cash, "9900.00");
  await post(
    "confirm-cash",
    await payload({ cash: "10000", cashAction: "余额核对" }),
  );
  assert.equal((await state()).account.cash, "10000.00");
  await post("logout", {});
  assert.equal(
    (await fetch(url + "/api/state", { headers: { Cookie: cookie } })).status,
    401,
  );
  await stop();
  await start();
  await post("login", creds);
  status = await state();
  assert.deepEqual(status.notifications.settings, prefs);
  assert.equal(status.notifications.configured, true);
  assert.equal(status.monitor.running, false);
  assert.ok(status.book.pool.length);
  await post("start", {});
  await post("logout", {});
  await post("login", creds);
  assert.equal((await state()).monitor.running, true);
  await stop();
  await start();
  await post("login", creds);
  assert.equal((await state()).monitor.running, true);
  await post("pause", {});
  console.log(
    "PASS login, monitor, pool selection, advice/account separation, manual fill, duplicate submission, T+1, correction, restart persistence",
  );
} finally {
  await stop();
  await rm(dir, { force: true, recursive: true });
}
