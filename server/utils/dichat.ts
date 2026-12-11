import {
  archiveTrade,
  type PaperEvidence,
  type TradeSnapshot,
} from "#paper-tracking";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { shDay } from "#desk/types";
import { db } from "#desk/database";

import {
  notificationDefaults,
  type NotificationSettings,
  type NotificationView,
} from "#desk/notification-settings";
db.exec(`CREATE TABLE IF NOT EXISTS notification_config(
  id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, prefs TEXT NOT NULL, webhook TEXT
)`);
function config() {
  return db
    .prepare("SELECT version,prefs,webhook FROM notification_config WHERE id=1")
    .get();
}
export function notificationPreferences(): NotificationSettings {
  const row = config();
  return row
    ? { ...notificationDefaults, ...JSON.parse(String(row.prefs)) }
    : { ...notificationDefaults };
}
export function validWebhook(value: string) {
  return /^https:\/\/im-dichat\.xiaojukeji\.com\/api\/hooks\/incoming\/[a-zA-Z0-9-]+$/.test(
    value,
  );
}
function fileWebhook() {
  try {
    const file = resolve(
      process.env.ASHARE_DATA_DIR || ".data",
      "dichat-webhook",
    );
    const value = readFileSync(file, "utf8").trim();
    if (validWebhook(value)) return value;
  } catch {}
}
const originalWebhook = fileWebhook();
function webhook() {
  const value = config()?.webhook ?? originalWebhook;
  return typeof value === "string" && validWebhook(value) ? value : undefined;
}
export function notificationView(): NotificationView {
  return {
    settings: notificationPreferences(),
    version: Number(config()?.version ?? 0),
    configured: !!webhook(),
  };
}
function allowed(id: string, text: string, prefs: NotificationSettings) {
  const [kind, , report, direction] = id.split("/");
  if (kind === "health") return prefs.health;
  if (
    kind === "report" &&
    (report === "morning" ||
      report === "intraday" ||
      report === "poolRetry" ||
      report === "close" ||
      report === "week")
  )
    return prefs[report];
  if (kind === "signal") {
    const buy = direction
      ? direction === "买入"
      : text.startsWith("**观市 · 买入提醒");
    return buy ? prefs.buy : prefs.sell;
  }
  return true;
}
// Caller holds a transaction so an invalid edit cannot partially change delivery.
export function saveNotificationSettings(
  version: number,
  prefs: NotificationSettings,
  replacement?: string,
) {
  const old = config();
  if (version !== Number(old?.version ?? 0))
    throw Error("通知设置已更新，请重新打开设置页");
  if (replacement && !validWebhook(replacement))
    throw Error("请填写有效的滴聊机器人地址");
  const previous = notificationPreferences();
  const changedDestination = !!replacement && replacement !== webhook();
  db.prepare(
    "INSERT OR REPLACE INTO notification_config(id,version,prefs,webhook) VALUES(1,?,?,?)",
  ).run(
    version + 1,
    JSON.stringify(prefs),
    replacement || old?.webhook || null,
  );
  const pending = db
    .prepare("SELECT id,text FROM dichat_outbox WHERE status='待发送'")
    .all();
  for (const row of pending) {
    const kind = String(row.id).startsWith("report/")
      ? String(row.id).split("/")[2]
      : undefined;
    const timeChanged =
      (kind === "morning" || kind === "week" || kind === "close") &&
      previous[`${kind}Time`] !== prefs[`${kind}Time`];
    if (
      changedDestination ||
      !allowed(String(row.id), String(row.text), prefs) ||
      timeChanged
    ) {
      // A rescheduled, undelivered report can be regenerated in its new window.
      db.prepare(
        "DELETE FROM dichat_outbox WHERE id=? AND status='待发送'",
      ).run(row.id!);
    }
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS dichat_outbox(
  id TEXT PRIMARY KEY, text TEXT NOT NULL, expires INTEGER NOT NULL,
  next INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '待发送'
)`);
if (
  !db
    .prepare("PRAGMA table_info(dichat_outbox)")
    .all()
    .some((r) => r.name === "paperSnapshot")
)
  db.exec("ALTER TABLE dichat_outbox ADD COLUMN paperSnapshot TEXT");
export function enqueueSignal(
  id: string,
  text: string,
  expires: number,
  paperSnapshot: string | null = null,
) {
  if (
    !webhook() ||
    expires <= Date.now() ||
    !allowed(id, text, notificationPreferences())
  )
    return;
  db.prepare(
    "INSERT OR IGNORE INTO dichat_outbox(id,text,expires,next,paperSnapshot) VALUES(?,?,?,?,?)",
  ).run(id, text, expires, Date.now(), paperSnapshot);
}
export function alreadyQueued(id: string) {
  return !!db.prepare("SELECT 1 FROM dichat_outbox WHERE id=?").get(id);
}
export function cancelPending() {
  db.prepare(
    "UPDATE dichat_outbox SET status='已失效' WHERE status='待发送' AND (id NOT LIKE 'report/%' OR id LIKE 'report/%/intraday')",
  ).run();
}
export function notificationState() {
  const last = db
    .prepare(
      "SELECT status,next FROM dichat_outbox ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  return { configured: !!webhook(), last: last?.status || "暂无信号" };
}
let busy = false;
export async function deliverSignals(includeTrades = true, poolOnly = false) {
  const url = webhook();
  if (busy || !url) return;
  busy = true;
  try {
    const now = Date.now();
    db.prepare("DELETE FROM dichat_outbox WHERE expires<?").run(
      now - 30 * 86400000,
    );
    db.prepare(
      "UPDATE dichat_outbox SET status='已失效' WHERE status='待发送' AND expires<=?",
    ).run(now);
    const row = db
      .prepare(
        "SELECT id,text,attempts,expires,paperSnapshot FROM dichat_outbox WHERE status='待发送' AND next<=? AND (?=0 OR id LIKE 'report/%/poolRetry/%') AND (?=1 OR id LIKE 'report/%' OR id LIKE 'health/%') ORDER BY rowid LIMIT 1",
      )
      .get(now, poolOnly ? 1 : 0, includeTrades ? 1 : 0);
    if (!row) return;
    // Claim before network I/O. A restart or lost acknowledgement must not resend.
    const claim = db
      .prepare(
        "UPDATE dichat_outbox SET status='投递待确认' WHERE id=? AND status='待发送'",
      )
      .run(String(row.id));
    if (!claim.changes) return;
    let ok = false,
      retryable = false;
    let text = String(row.text);
    try {
      // Read the deadline from the queue so retries and pre-upgrade pending alerts
      // display the same deadline the sender actually enforces.
      if (/^\*\*观市 · (买入|卖出)提醒\*\*\n/.test(text)) {
        const expiry = beijingTime(Number(row.expires));
        text = text.replace(
          /(\n行情时间 [^\n]*)/,
          (_, line) => line + "\n过期时间 " + expiry + "（北京时间）",
        );
      }
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, markdown: true }),
      });
      if (res.ok) {
        const data = await res.json();
        ok = data?.code === 0;
        retryable = typeof data?.code === "number" && !ok;
      } else retryable = res.status === 429;
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause?.code || "";
      retryable = [
        "ENOTFOUND",
        "EAI_AGAIN",
        "ECONNREFUSED",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "UND_ERR_CONNECT_TIMEOUT",
      ].includes(cause);
    }
    const attempts = Number(row.attempts) + 1;
    db.exec("SAVEPOINT paper_receipt");
    try {
      if (ok && row.paperSnapshot)
        archiveTrade(
          String(row.id),
          String(row.paperSnapshot),
          text,
          Date.now(),
        );
      db.prepare(
        "UPDATE dichat_outbox SET status=?,attempts=?,next=? WHERE id=? AND status='投递待确认'",
      ).run(
        ok
          ? "已发送"
          : !retryable
            ? "投递待确认"
            : now + 5000 * 2 ** Math.min(attempts, 5) >= Number(row.expires)
              ? "投递失败"
              : "待发送",
        attempts,
        now + 5000 * 2 ** Math.min(attempts - 1, 5),
        String(row.id),
      );
      db.exec("RELEASE paper_receipt");
    } catch (e) {
      db.exec("ROLLBACK TO paper_receipt; RELEASE paper_receipt");
      throw e;
    }
  } finally {
    busy = false;
  }
}
function beijingTime(time: number) {
  return new Date(time).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}
export function enqueueTradeAlert(
  alert: TradeSnapshot,
  evidence?: PaperEvidence,
) {
  const { side, code, price, qty, at, current, line, expires } = alert;
  const id = ["signal", shDay(Date.parse(at)), code].join("/");
  // An unsuffixed key created by the previous version already consumed one direction.
  const legacy = db
    .prepare("SELECT text FROM dichat_outbox WHERE id=?")
    .get(id);
  if (String(legacy?.text || "").startsWith("**观市 · " + side + "提醒**"))
    return;
  const time = beijingTime(Date.parse(at));
  const text = `**观市 · ${side}提醒**\n股票 ${code}\n现价 ${current.toFixed(2)} 元 · 保护线 ${line?.toFixed(2) ?? "待核对"}
参考价 ${price} · ${qty} 股\n行情时间 ${time}（北京时间）\n请在券商核对现价后手动决定。`;
  enqueueSignal(
    id + "/" + side,
    text,
    expires,
    evidence ? JSON.stringify({ ...alert, evidence }) : null,
  );
}
