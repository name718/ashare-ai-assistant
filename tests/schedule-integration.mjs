// Exercise the built daemon with a disposable SQLite account and an in-process
// mock webhook. The child never contacts the real exchange or notification bot.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
const dir = mkdtempSync(join(tmpdir(), "guanshi-schedule-test-")),
  clock = join(dir, "time"),
  log = join(dir, "delivered");
const setTime = (time) =>
  writeFileSync(clock, String(Date.parse(time + "+08:00")));
const captured = () =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trimEnd()
        .split("\n")
        .map((s) => JSON.parse(s))
    : [];
const index = ["04", "07", "08", "09", "10", "11"].map((d) => ({
  day: "2026-12-" + d,
  close: 4000 + Number(d),
  ma: 3900,
}));
const python = join(dir, "fake-python"),
  preload = join(dir, "mock.mjs");
writeFileSync(
  python,
  "#!/bin/sh\necho " + "'" + JSON.stringify(index) + "'" + "\n",
  { mode: 0o700 },
);
writeFileSync(
  preload,
  `import {appendFileSync,readFileSync} from "node:fs";
Date.now=()=>Number(readFileSync(${JSON.stringify(clock)},"utf8"));
globalThis.fetch=async(input,opts)=>{
 const url=new URL(input);
 if(url.hostname==="www.szse.cn"){
   const month=url.searchParams.get("month");
   const len=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
   return Response.json({data:Array.from({length:len},(_,i)=>{const jyrq=month+"-"+String(i+1).padStart(2,"0");return {jyrq,jybz:new Date(jyrq+"T12:00:00Z").getUTCDay()%6 && jyrq!=="2026-12-14"?"1":"0"}})});
 }
 if(url.pathname==="/api/hooks/incoming/mock-only"){
  appendFileSync(${JSON.stringify(log)},JSON.stringify(JSON.parse(opts.body).text)+"\\n");
  return Response.json({code:0});
 }
 throw Error("Unmocked network request");
};`,
);
writeFileSync(
  join(dir, "dichat-webhook"),
  "https://im-dichat.xiaojukeji.com/api/hooks/incoming/mock-only",
);
const db = new DatabaseSync(join(dir, "assistant.sqlite"));
db.exec("CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
const put = db.prepare("INSERT INTO kv VALUES(?,?)");
put.run("monitorEnabled", "1");
put.run(
  "book",
  JSON.stringify({
    version: 1,
    ledger: [
      {
        type: "account",
        id: "snapshot",
        at: "2026-12-01T01:00:00Z",
        account: { date: "2026-12-01", cash: "10000", positions: [] },
      },
    ],
    settings: {
      budget: "10000",
      single: "2000",
      perStock: "2000",
      budgetMode: "auto",
      interval: 60,
      poolCap: 12,
      autoPool: false,
      feed: "akshare",
      analyst: "rules",
      universe: [],
    },
    pool: [],
    audit: [],
    ideas: [],
  }),
);
let child;
function start() {
  child = spawn(
    process.execPath,
    ["--import", preload, ".output/server/index.mjs"],
    {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        NITRO_UNIX_SOCKET: join(dir, "http.sock"),
        ASHARE_DATA_DIR: dir,
        AKSHARE_PYTHON: python,
      },
      stdio: "ignore",
    },
  );
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const finished = once(child, "exit");
    child.kill();
    await finished;
  }
}
async function waitFor(n) {
  for (let i = 0; i < 100; i++) {
    if (captured().length >= n) return;
    await delay(250);
  }
  throw Error("未收到预期的模拟报告 " + n);
}
try {
  setTime("2026-12-11T09:05");
  start();
  await waitFor(1);
  assert.match(captured()[0], /盘前简报/);
  await stop();
  start();
  await delay(5500);
  assert.equal(captured().length, 1);
  setTime("2026-12-11T15:15");
  await waitFor(2);
  assert.match(captured()[1], /盘后小结/);
  assert.match(captured()[1], /账户总资产 已隐藏/);
  assert.match(captured()[1], /收盘复盘 · 未登记成交/);
  const coach = JSON.parse(
    db.prepare("SELECT v FROM kv WHERE k='dailyCoach'").get().v,
  );
  assert.equal(coach.day, "2026-12-11");
  assert.equal(coach.source, "本地规则");
  assert.ok(captured()[1].includes(coach.tip));
  setTime("2026-12-11T15:30");
  await waitFor(3);
  assert.match(captured()[2], /周度复盘/);
  assert.match(captured()[2], /本周执行 · 未登记成交/);
  setTime("2026-12-14T09:05");
  await delay(6000);
  assert.equal(captured().length, 3);
  const fixture = JSON.parse(
    db.prepare("SELECT v FROM kv WHERE k='book'").get().v,
  );
  fixture.pool.push({ code: "601000", name: "模拟观察" });
  db.prepare("UPDATE kv SET v=? WHERE k='book'").run(JSON.stringify(fixture));
  // A cold start at 10:50 must report even when today's feed is unavailable.
  await stop();
  setTime("2026-12-15T10:50");
  start();
  await waitFor(4);
  assert.match(captured()[3], /盘中开机简报/);
  assert.match(captured()[3], /资料不全/);
  assert.doesNotMatch(captured()[3], /当前已触发/);
  await stop();
  start();
  await delay(6000);
  assert.equal(captured().length, 4);
  setTime("2026-12-15T10:55");
  await waitFor(5);
  assert.match(captured()[4], /行情监控异常/);
  setTime("2026-12-15T11:00");
  await delay(5500);
  assert.equal(captured().length, 5);
  // Simulate the daemon continuing after system sleep, including a day with a morning report.
  setTime("2026-12-16T09:05");
  await waitFor(6);
  setTime("2026-12-16T10:50");
  await waitFor(7);
  assert.match(captured()[6], /盘中开机简报/);
  // A sleep gap ending at lunch must be remembered even if the morning report was sent.
  setTime("2026-12-17T09:05");
  await waitFor(8);
  setTime("2026-12-17T12:59");
  await delay(5500);
  assert.equal(captured().length, 8);
  setTime("2026-12-17T13:00");
  await waitFor(9);
  assert.match(captured()[8], /盘中开机简报/);
  console.log(
    "PASS 连续缺行情告警去重、模拟交易日盘前、盘后、周报，金额隐藏，重启去重与工作日休市静默",
  );
} finally {
  await stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
