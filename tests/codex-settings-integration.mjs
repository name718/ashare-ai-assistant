// 在独立账本中启动构建产物。PATH 只包含测试程序，不允许回退到真实 Codex。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dir = await mkdtemp(join(tmpdir(), "ashare-codex-test-"));
const port = process.env.ASHARE_CODEX_TEST_PORT || "49373";
const url = "http://127.0.0.1:" + port;
const env = {
  HOME: dir,
  TMPDIR: dir,
  PATH: join(dir, "bin"),
  CODEX_HOME: join(dir, "codex-home"),
  ASHARE_AGENT_DRIVER: "cli",
  ASHARE_DATA_DIR: join(dir, "db"),
  HOST: "127.0.0.1",
  PORT: port,
};
const astra = { model: "gpt-6.3-astra", effort: "ultra" };
const luna = { model: "gpt-5.6-luna", effort: "low" };
const calls = join(dir, "calls.jsonl");
let child, cookie;

async function start() {
  cookie = "";
  child = spawn(process.execPath, [".output/server/index.mjs"], {
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("测试服务提前退出");
    try {
      if ((await fetch(url + "/api/session")).ok) return;
    } catch {}
    await delay(100);
  }
  throw Error("测试服务启动超时");
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
}

async function api(action, body, expected = 200) {
  const res = await fetch(url + "/api/" + action, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: url,
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, expected, action + " " + JSON.stringify(data));
  const session = res.headers.get("set-cookie");
  if (session) cookie = session.split(";")[0];
  return data;
}

async function payload(data) {
  const revision = (await api("state")).book.version;
  return { requestId: crypto.randomUUID(), revision, ...data };
}

let count = 0;
async function probe(body, expected) {
  assert.equal((await api("agent-test", body)).ok, true);
  const lines = (await readFile(calls, "utf8")).trim().split("\n");
  assert.equal(lines.length, ++count);
  const args = JSON.parse(lines.at(-1));
  assert.equal(args[0], "exec");
  assert.ok(args.includes("--ignore-user-config"));
  assert.equal(args[args.indexOf("-s") + 1], "read-only");
  assert.equal(args[args.indexOf("--model") + 1], expected.model);
  const effort = 'model_reasoning_effort="' + expected.effort + '"';
  assert.deepEqual(
    args.filter((arg) => arg.startsWith("model_reasoning_effort=")),
    [effort],
  );
  assert.equal(args[args.indexOf(effort) - 1], "-c");
}

try {
  await mkdir(env.PATH);
  await mkdir(env.CODEX_HOME);
  await writeFile(
    join(env.PATH, "codex"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
fs.writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify({choices: []}));
`,
    { mode: 0o700 },
  );
  const create = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/create-account.mjs", "tester"],
    { env, encoding: "utf8" },
  );
  assert.equal(create.status, 0, create.stderr);
  const creds = {
    user: "tester",
    password: create.stdout.match(/密码：(\S+)/)[1],
  };
  await start();
  await api("agent-test", {}, 401);
  await api("codex-settings", {}, 401);
  await api("login", creds);
  const initial = await api("state");
  assert.deepEqual(initial.codex.config, astra);
  for (const { model, effort } of [astra, luna]) {
    const option = initial.codex.models.find((item) => item.model === model);
    assert.ok(option?.label && option.efforts.includes(effort));
  }
  await probe({}, astra);
  await probe({ profile: luna }, luna);
  const afterProbe = await api("state");
  assert.deepEqual(afterProbe.codex.config, astra);
  assert.equal(afterProbe.book.version, initial.book.version);

  const invalid = { ...luna, effort: "ultra" };
  for (const profile of [invalid, { ...astra, model: "--help" }]) {
    await api("agent-test", { profile }, 400);
    await api("codex-settings", await payload({ codex: profile }), 400);
  }
  await api(
    "codex-settings",
    await payload({ codex: { ...astra, intraday: invalid } }),
    400,
  );
  assert.deepEqual((await api("state")).codex.config, astra);

  const codex = { ...luna, intraday: astra };
  const save = await payload({ codex });
  await api("codex-settings", save);
  await api("codex-settings", save);
  await api("codex-settings", { ...save, requestId: crypto.randomUUID() }, 400);
  assert.deepEqual((await api("state")).codex.config, codex);
  await probe({}, luna);

  // 模拟旧页面保存其他设置，不覆盖独立保存的模型及盘中配置。
  await api(
    "settings",
    await payload({ settings: { ...initial.book.settings, interval: 60 } }),
  );
  await stop();
  await start();
  await api("login", creds);
  const restored = await api("state");
  assert.equal(restored.book.settings.interval, 60);
  assert.deepEqual(restored.codex.config, codex);
  await probe({}, luna);
  await api("codex-settings", await payload({ codex: astra }));
  assert.deepEqual((await api("state")).codex.config, astra);
  await probe({}, astra);
  console.log("PASS Codex 模型、推理强度、试用隔离、保存校验和重启持久化");
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}
