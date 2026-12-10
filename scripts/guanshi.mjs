#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const port = process.env.PORT || "3000";
if (!/^\d+$/.test(port)) throw Error("端口无效");
const url = "http://127.0.0.1:" + port;
const [cmd = "status", sub] = process.argv.slice(2);
const label = "com.guanshi.assistant",
  domain = "gui/" + process.getuid(),
  job = domain + "/" + label;
const plist = join(homedir(), "Library", "LaunchAgents", label + ".plist");
const launch = (...args) =>
  execFileSync("/bin/launchctl", args, { stdio: "pipe" });
function loaded() {
  try {
    launch("print", job);
    return true;
  } catch {
    return false;
  }
}
function service(action) {
  if (action === "start") {
    if (!loaded()) launch("bootstrap", domain, plist);
  } else if (action === "stop") {
    if (loaded()) launch("bootout", job);
  } else if (action === "restart") {
    if (loaded()) launch("kickstart", "-k", job);
    else service("start");
  } else throw Error("用法：guanshi service start|stop|restart");
}
async function request(action) {
  const file = join(
    resolve(process.env.ASHARE_DATA_DIR || join(root, ".data")),
    "assistant.sqlite",
  );
  const db = new DatabaseSync(file, { readOnly: true });
  let key;
  try {
    key = db.prepare("SELECT v FROM kv WHERE k='cliAccess'").get()?.v;
  } finally {
    db.close();
  }
  if (!key) throw Error("服务尚未初始化");
  const change = action !== "status";
  const res = await fetch(url + "/api/" + action, {
    method: change ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      "x-guanshi-cli": key,
      Origin: url,
      "Content-Type": "application/json",
    },
    body: change ? "{}" : undefined,
  });
  const body = await res.json();
  if (!res.ok) throw Error(body.message || "服务请求失败");
  return body;
}
try {
  if (cmd === "service") {
    service(sub);
    console.log("后台服务 · " + (loaded() ? "已加载" : "已停止"));
  } else if (cmd === "open") {
    execFileSync("/usr/bin/open", [url]);
  } else if (cmd === "start" || cmd === "stop" || cmd === "pause") {
    await request(cmd === "start" ? "start" : "pause");
    console.log(
      "盯盘" + (cmd === "start" ? "已开启" : "已暂停") + "，已记住此次选择。",
    );
  } else if (cmd === "status") {
    const s = await request("status");
    const time = (t) =>
      t
        ? new Date(t).toLocaleString("zh-CN", {
            timeZone: "Asia/Shanghai",
            hour12: false,
          })
        : "尚无记录";
    console.log(
      [
        "后台服务 · 在线",
        "盯盘 · " +
          (s.running ? "已开启" : "已暂停") +
          "（重启后" +
          (s.desired ? "开启" : "暂停") +
          "）",
        "交易日调度 · " + s.schedule,
        "行情 · " + s.freshness,
        "最近轮询 · " + time(s.lastPoll),
        "行情时间 · " + time(s.quoteAt),
        "滴聊 · " +
          (s.notification.configured
            ? "已配置，" + s.notification.last
            : "未配置"),
      ].join("\n"),
    );
  } else if (["help", "-h", "--help"].includes(cmd)) {
    console.log(
      "guanshi status | start | stop | open\nguanshi service start | stop | restart",
    );
  } else throw Error("未知命令，请使用 guanshi help");
} catch (e) {
  console.error(
    e.message === "fetch failed"
      ? "后台服务未连接，可运行 guanshi service start"
      : e.message,
  );
  process.exitCode = 1;
}
