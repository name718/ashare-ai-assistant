// 用临时账本、固定时钟和模拟行情运行构建产物，不连接真实行情或通知服务。
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { scryptSync } from "node:crypto";
const dir = mkdtempSync(join(tmpdir(), "watch-pool-"));
const db = new DatabaseSync(join(dir, "assistant.sqlite"));
db.exec("CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
const get = (k) =>
  JSON.parse(db.prepare("SELECT v FROM kv WHERE k=?").get(k)?.v ?? "null");
const put = (k, v) =>
  db
    .prepare("INSERT OR REPLACE INTO kv VALUES (?,?)")
    .run(k, JSON.stringify(v));
const row = (code, source = "Codex") => ({
  code,
  name: code,
  source,
  at: "2026-12-09T03:00:00Z",
  price: 8,
  reason: "原股",
  watch: "观察",
});
put("book", {
  version: 0,
  ideas: [],
  audit: [],
  pool: [
    row("601000", "个人"),
    row("600002"),
    row("600519"),
    row("600003"),
    row("600004"),
  ],
  ledger: [
    {
      id: "1",
      type: "account",
      at: "2026-12-09T01:00:00Z",
      account: {
        cash: "10000",
        date: "2026-12-09",
        positions: [
          { code: "600002", shares: 100, available: 100, cost: "10" },
          { code: "600010", shares: 100, available: 100, cost: "8" },
        ],
      },
    },
  ],
  settings: {
    feed: "akshare",
    analyst: "codex",
    budgetMode: "auto",
    budget: "10000",
    single: "2000",
    perStock: "2000",
    poolCap: 3,
    autoPool: true,
    interval: 60,
    universe: [],
  },
});
put("identity", {
  user: "tester",
  salt: "test",
  digest: scryptSync("test-only", "test", 64).toString("hex"),
});
put("monitorEnabled", 1);
const mock = join(dir, "mock.mjs"),
  python = join(dir, "fixture"),
  mode = join(dir, "mode");
const clock = join(dir, "clock");
const at = (time) => Date.parse("2026-12-11T" + time + ":00+08:00");
const setTime = (time) => writeFileSync(clock, String(at(time)));
setTime("10:50");
writeFileSync(mode, "normal");
writeFileSync(
  mock,
  `import {readFileSync} from "node:fs";
Date.now=()=>Number(readFileSync(${JSON.stringify(clock)},"utf8"));
globalThis.fetch=async (input,opts)=>{
 const url=new URL(input);
 if(url.hostname==="www.szse.cn")return Response.json({data:Array.from({length:31},(_,i)=>({jyrq:"2026-12-"+String(i+1).padStart(2,"0"),jybz:"1"}))});
 if(url.pathname==="/api/hooks/incoming/mock-only")return Response.json({code:0});
 if(url.hostname!=="mock.invalid") throw Error("unexpected network");
 if(readFileSync(${JSON.stringify(mode)},"utf8")==="ai-failure")return new Response(null,{status:503});
 const payload=JSON.parse(JSON.parse(opts.body).messages[1].content.split("\\n").at(-1));
 const choices=payload.signals.map(({code})=>({code,action:code==="600006"?"buy":"hold",reason:"模拟审核",condition:"待收线",review:{verdict:"通过",factor:code==="600007"?0.5:1,why:"模拟",risk:"风险",abandon:"放弃",concentration:"正常",evidenceIds:[]}}));
 return Response.json({choices:[{message:{content:JSON.stringify({choices})}}]});
};`,
);
writeFileSync(
  python,
  `#!/usr/bin/env python3
import sys,json,datetime
script,code,*args=sys.argv[1:]
mode=open(${JSON.stringify(mode)}).read()
if script.endswith("market.py"):
 if code=="index": out=[dict(day="2026-12-11" if mode in ("lag","ready") else "2026-12-10",ma=3900,close=4000,source="新浪日线")]
 else:
  if mode=="no-market": sys.exit(1)
  picks=["600005","600006","600007","600008"] if mode=="normal" else ["600009"]
  out=dict(scanned=5200,mainboard=3100,eligible=100,excluded={"600003":"未通过量价初筛"},scores={c:0.1 for c in args},shortlist=[dict(code=c,name=c,price=8,change=1,five=2,twenty=3,score=1-i/10) for i,c in enumerate(picks)])
elif script.endswith("intel.py"):
 out=[dict(code=c,industry=c,cap=100,pe=10,pb=1,ann=[],news=[]) for c in [code]+args]
else:
 rows=[]
 for i in range(22):
  d=datetime.date(2026,12,11 if mode=="ready" else 10)-datetime.timedelta(days=21-i)
  price=(1500 if code=="600519" else 12 if code=="600007" else 8)+i/100
  rows.append(dict(t=str(d)+" 15:00:00",o=price,h=price+0.1,l=price-0.1,c=price,v=500,amount=500000000))
 out=dict(raw=rows,adjusted=rows,source="新浪日线") if "--daily" in args else dict(bars=rows,provider="fixture")
print(json.dumps(out))`,
  { mode: 0o700 },
);
let child;
const port = process.env.ASHARE_POOL_TEST_PORT || "49369",
  url = "http://127.0.0.1:" + port;
async function stop() {
  if (child && child.exitCode === null) {
    const done = once(child, "exit");
    child.kill();
    await done;
  }
}
async function wait(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await sleep(100);
  }
  throw Error("等待超时 " + JSON.stringify(get("book").audit));
}
async function start() {
  child = spawn(
    process.execPath,
    ["--import", mock, ".output/server/index.mjs"],
    {
      env: {
        ...process.env,
        PORT: port,
        HOST: "127.0.0.1",
        AKSHARE_PYTHON: python,
        ASHARE_DATA_DIR: dir,
        ASHARE_AGENT_DRIVER: "http",
        ASHARE_AGENT_MODEL: "fixture",
        ASHARE_AGENT_API_KEY: "",
        ASHARE_AGENT_BASE_URL: "https://mock.invalid",
      },
      stdio: "inherit",
    },
  );
  await wait(() =>
    fetch(url + "/api/session")
      .then((r) => r.ok)
      .catch(() => false),
  );
}
const codes = () => get("book").pool.map((p) => p.code);
const rotations = () =>
  get("book").audit.filter((r) => r.text.startsWith("股票池 ·")).length;
try {
  await start();
  await wait(() => rotations() === 1);
  assert.deepEqual(codes(), ["601000", "600002", "600006", "600005", "600008"]);
  assert.equal(get("dailyPlan").buys.length, 1);
  assert.ok(
    get("book").audit.some(
      (x) => x.text.includes("600519") && x.text.includes("预算不足"),
    ),
  );
  await stop();
  await start();
  await sleep(800);
  assert.equal(rotations(), 1);
  let cookie = "";
  async function post(action, body = {}) {
    const r = await fetch(url + "/api/" + action, {
      method: "POST",
      headers: {
        Origin: url,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
    assert.ok(r.ok, await r.text());
    cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  }
  await post("login", { user: "tester", password: "test-only" });
  // 自动选股开启且市场出现更优的 600009 时，连续分析仍不得触发换股。
  writeFileSync(mode, "manual");
  const before = get("book").pool;
  const status = db.prepare("SELECT v FROM kv WHERE k='poolRefreshStatus'");
  const original = status.get().v;
  for (let i = 0; i < 2; i++) {
    const version = get("book").version;
    await post("plan");
    await wait(() => get("book").version > version);
    assert.deepEqual(get("book").pool, before);
    assert.equal(rotations(), 1);
    assert.equal(status.get().v, original);
    const plan = get("dailyPlan");
    assert.equal(plan.scanned, 0);
    assert.deepEqual(plan.holdings.map((p) => p.code).sort(), [
      "600002",
      "600010",
    ]);
    assert.deepEqual(
      plan.poolReviews.map((p) => p.code).sort(),
      [...codes(), "600010"].sort(),
    );
    assert.ok(get("book").audit.at(-1).text.startsWith("池内复核"));
  }
  for (const scenario of ["no-market", "ai-failure", "manual"]) {
    const previous = codes(),
      n = rotations();
    writeFileSync(mode, scenario);
    await post("pool-refresh");
    await wait(() => rotations() === n + 1);
    if (scenario === "manual") assert.ok(codes().includes("600009"));
    else assert.deepEqual(codes(), previous);
  }
  const savedPool = get("book").pool;
  setTime("15:37");
  await post("pool-refresh");
  await wait(() => get("poolRetry")?.next === at("16:00"));
  assert.deepEqual(get("book").pool, savedPool);
  assert.match(status.get().v, /沪深 300.*16:00/);
  await stop();
  // 重启后从旧版本遗留的同日失败记录恢复，不创建新的每日刷新。
  db.exec("DELETE FROM kv WHERE k='poolRetry'");
  const legacy = "手动刷新未完成，收盘数据待核对，保留原名单";
  db.prepare("UPDATE kv SET v=? WHERE k='poolRefreshStatus'").run(
    "2026/12/11 15:37:00 · " + legacy,
  );
  const b = get("book");
  b.audit.push({
    at: new Date(at("15:37")).toISOString(),
    text: "股票池 · " + legacy,
  });
  put("book", b);
  writeFileSync(
    join(dir, "dichat-webhook"),
    "https://im-dichat.xiaojukeji.com/api/hooks/incoming/mock-only",
  );
  writeFileSync(mode, "lag");
  setTime("16:00");
  await start();
  await wait(() => get("poolRetry")?.next === at("17:00"));
  assert.match(status.get().v, /完整日线.*17:00/);
  assert.deepEqual(get("book").pool, savedPool);
  const notices = () =>
    db
      .prepare(
        "SELECT status,text FROM dichat_outbox WHERE id LIKE 'report/%/poolRetry/%'",
      )
      .all();
  assert.equal(notices().length, 0);
  await stop();
  writeFileSync(mode, "ready");
  setTime("17:00");
  await start();
  await wait(() => notices()[0]?.status === "已发送");
  assert.equal(get("poolRetry"), null);
  assert.equal(get("dailyPlan").marketTrend.source, "新浪日线");
  assert.match(notices()[0].text, /股票池补刷完成/);
  const done = rotations();
  await stop();
  setTime("18:00");
  await start();
  await sleep(1200);
  assert.equal(notices().length, 1);
  assert.equal(rotations(), done);
  assert.equal(get("book").ledger.length, 1);
  console.log(
    "PASS 晚开机、满池换股、持仓与手动保护、半仓预算、重启去重、连续分析不换股、池外持仓复核、断网与 AI 失败保留、手动刷新、旧任务恢复、跨时段自动补刷与通知去重",
  );
} finally {
  await stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
