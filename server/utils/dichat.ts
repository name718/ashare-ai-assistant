import {
  archiveTrade,
  type PaperEvidence,
  type TradeSnapshot,
} from "#paper-tracking";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { catalog, shDay } from "#desk/types";
import { db } from "#desk/database";
import { tradeSignalExpiry } from "#desk/trading-schedule";
import { cashAtRisk } from "#desk/stock-risk";

import {
  notificationDefaults,
  type DeliveryHistory,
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
    calendar,
  };
}
let calendar: NotificationView["calendar"];
export function setCalendarStatus(open: boolean | null | undefined) {
  calendar =
    open === undefined
      ? undefined
      : open === null
        ? "unknown"
        : open
          ? "open"
          : "closed";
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
      // 保留取消记录，同时释放原去重键，让改过时间的简报能重新排队。
      db.prepare(
        "UPDATE dichat_outbox SET id=id||'/cancel/'||rowid, status='已失效', reason=? WHERE id=? AND status='待发送'",
      ).run(
        changedDestination
          ? "机器人地址已更换"
          : timeChanged
            ? "发送时间已调整"
            : "通知已关闭",
        row.id!,
      );
    }
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS dichat_outbox(
  id TEXT PRIMARY KEY, text TEXT NOT NULL, expires INTEGER NOT NULL,
  next INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '待发送'
)`);
const columns = new Set(
  db
    .prepare("PRAGMA table_info(dichat_outbox)")
    .all()
    .map((r) => r.name),
);
for (const [column, type] of Object.entries({
  paperSnapshot: "TEXT",
  queuedAt: "INTEGER",
  attemptedAt: "INTEGER",
  sentAt: "INTEGER",
  reason: "TEXT",
})) {
  if (!columns.has(column))
    db.exec("ALTER TABLE dichat_outbox ADD COLUMN " + column + " " + type);
}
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
    "INSERT OR IGNORE INTO dichat_outbox(id,text,expires,next,paperSnapshot,queuedAt) VALUES(?,?,?,?,?,?)",
  ).run(id, text, expires, Date.now(), paperSnapshot, Date.now());
}
export function alreadyQueued(id: string) {
  return !!db.prepare("SELECT 1 FROM dichat_outbox WHERE id=?").get(id);
}
export function cancelPending() {
  db.prepare(
    "UPDATE dichat_outbox SET status='已失效', reason='监控已暂停或配置已更新' WHERE status='待发送' AND (id NOT LIKE 'report/%' OR id LIKE 'report/%/intraday%')",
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
function isProtection(text: string) {
  return /持仓保护已触发|持仓保护线触发/.test(text);
}
function notificationTitle(id: string, text: string) {
  const [kind, , key, side, sub] = id.split("/");
  if (kind === "signal") {
    const direction =
      side && side !== "cancel"
        ? side
        : text.startsWith("**观市 · 买入提醒")
          ? "买入"
          : "卖出";
    return (
      key +
      " · " +
      (sub === "protection" || isProtection(text)
        ? "持仓保护"
        : direction + "提醒")
    );
  }
  if (kind === "health") {
    if (key === "restored") return "行情恢复";
    if (key === "calendar") return "交易日历待确认";
    return "行情中断";
  }
  if (kind === "test") return "连接测试";
  const reports: Record<string, string> = {
    morning: "盘前简报",
    intraday: side === "recovery" ? "恢复后重新分析" : "盘中开机简报",
    close: "盘后小结",
    week: "周度复盘",
    poolRetry: "股票池补刷",
  };
  return reports[key ?? ""] ?? "工作台通知";
}
export function deliveryHistory(page = 1): DeliveryHistory {
  const pageSize = 15;
  const now = Date.now();
  const since = now - 30 * 86400000;
  const rows = db
    .prepare(
      "SELECT id,substr(text,1,140) AS heading,status,queuedAt,attemptedAt,sentAt,expires,next,attempts,reason FROM dichat_outbox WHERE expires>=? ORDER BY rowid DESC LIMIT ? OFFSET ?",
    )
    .all(since, pageSize, (page - 1) * pageSize);
  return {
    total: Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM dichat_outbox WHERE expires>=?")
        .get(since)!.n,
    ),
    pageSize,
    records: rows.map((row) => {
      const expires = Number(row.expires);
      const expired = row.status === "待发送" && expires <= now;
      const status = expired ? "已失效" : String(row.status);
      return {
        id: String(row.id),
        title: notificationTitle(String(row.id), String(row.heading)),
        status,
        queuedAt: row.queuedAt == null ? null : Number(row.queuedAt),
        attemptedAt: row.attemptedAt == null ? null : Number(row.attemptedAt),
        sentAt: row.sentAt == null ? null : Number(row.sentAt),
        attempts: Number(row.attempts),
        nextRetry:
          status === "待发送" && Number(row.attempts) > 0
            ? Number(row.next)
            : null,
        expires,
        reason: String(row.reason || (expired ? "超过发送时限" : "")),
      };
    }),
  };
}
type Receipt = {
  status: "已发送" | "投递失败" | "投递待确认";
  reason: string;
  retryable?: boolean;
};
// 只存分类原因，避免将机器人地址、网络错误原文及响应体展示到页面。
async function postMarkdown(
  url: string,
  text: string,
  deadline: number,
): Promise<Receipt> {
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(
        Math.min(5000, Math.max(1, deadline - Date.now())),
      ),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, markdown: true }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.code === 0) return { status: "已发送", reason: "" };
      if (Number.isSafeInteger(data?.code))
        return {
          status: "投递失败",
          reason: "机器人拒绝消息，错误码 " + data.code,
          retryable: true,
        };
      return { status: "投递待确认", reason: "未取得有效回执" };
    }
    if (res.status === 429)
      return {
        status: "投递失败",
        reason: "机器人请求过于频繁",
        retryable: true,
      };
    if ([400, 401, 403, 404, 410, 413, 422].includes(res.status))
      return {
        status: "投递失败",
        reason: "机器人拒绝请求（HTTP " + res.status + "），请核对地址及权限",
      };
    return {
      status: "投递待确认",
      reason: "服务未确认接收（HTTP " + res.status + "）",
    };
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code || "";
    if (
      [
        "ENOTFOUND",
        "EAI_AGAIN",
        "ECONNREFUSED",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "UND_ERR_CONNECT_TIMEOUT",
      ].includes(cause)
    ) {
      return {
        status: "投递失败",
        reason: "无法连接滴聊，请检查本机网络",
        retryable: true,
      };
    }
    return { status: "投递待确认", reason: "未收到明确回执，请在滴聊核对" };
  }
}
export async function testNotification() {
  const url = webhook();
  if (!url) throw Error("请先保存滴聊机器人地址");
  const now = Date.now();
  if (
    db
      .prepare(
        "SELECT 1 FROM dichat_outbox WHERE id LIKE 'test/%' AND queuedAt>?",
      )
      .get(now - 10000)
  )
    throw Error("刚刚测试过，请稍后再试");
  const id = "test/" + now;
  const text =
    "**观市 · 连接测试**\n" +
    beijingTime(now) +
    "（北京时间）\n这是一条测试消息。";
  // 与交易提醒隔离，测试仅发送一次，盯盘暂停时也可验证。
  db.prepare(
    "INSERT INTO dichat_outbox(id,text,expires,next,attempts,status,queuedAt,attemptedAt) VALUES(?,?,?,?,1,'投递待确认',?,?)",
  ).run(id, text, now + 5000, now, now, now);
  const result = await postMarkdown(url, text, now + 5000);
  db.prepare(
    "UPDATE dichat_outbox SET status=?,reason=?,sentAt=? WHERE id=?",
  ).run(
    result.status,
    result.reason,
    result.status === "已发送" ? Date.now() : null,
    id,
  );
  return { status: result.status, reason: result.reason };
}

// 只有确认未送达的旧简报才允许生成新的快照。原报告保留，补发每天最多一次。
export function intradayReportId(
  day: string,
  onWake: boolean,
  lastGoodPoll: number,
) {
  const id = "report/" + day + "/intraday";
  const query = db.prepare(
    "SELECT status, expires, attemptedAt FROM dichat_outbox WHERE id=?",
  );
  const prior = query.get(id);
  const failed = (row: typeof prior) =>
    row?.status === "已失效" || row?.status === "投递失败";
  if (!prior) {
    const morning = query.get("report/" + day + "/morning");
    return onWake || failed(morning) ? id : null;
  }
  if (!failed(prior) || alreadyQueued(id + "/recovery")) return null;
  const cutoff =
    prior.status === "已失效"
      ? Number(prior.expires)
      : Number(prior.attemptedAt ?? prior.expires);
  if (lastGoodPoll <= cutoff || Date.now() - lastGoodPoll > 360000) return null;
  return id + "/recovery";
}
export function recordRecovery(day: string, lastGoodPoll: number) {
  const id = "health/" + day;
  const row = db
    .prepare("SELECT queuedAt,status FROM dichat_outbox WHERE id=?")
    .get(id);
  if (
    !row?.queuedAt ||
    Number(row.queuedAt) >= lastGoodPoll ||
    alreadyQueued(id + "/restored") ||
    !["待发送", "投递待确认", "已发送", "投递失败"].includes(String(row.status))
  )
    return;
  if (row.status === "待发送")
    db.prepare(
      "UPDATE dichat_outbox SET status='已失效',reason='行情已恢复' WHERE id=? AND status='待发送'",
    ).run(id);
  enqueueSignal(
    id + "/restored",
    "**观市 · 行情恢复**\n" +
      beijingTime(lastGoodPoll) +
      " 已重新取得完整行情，后台继续检查买卖条件。",
    Math.min(Date.parse(day + "T16:00:00+08:00"), Date.now() + 360000),
  );
}
let busy = false;
export async function deliverSignals(
  includeTrades = true,
  poolOnly = false,
  calendarOnly = false,
) {
  const url = webhook();
  if (busy || !url) return;
  busy = true;
  try {
    const now = Date.now();
    db.prepare("DELETE FROM dichat_outbox WHERE expires<?").run(
      now - 30 * 86400000,
    );
    db.prepare(
      "UPDATE dichat_outbox SET status='已失效',reason=COALESCE(NULLIF(reason,''),'超过发送时限') WHERE status='待发送' AND expires<=?",
    ).run(now);
    const row = db
      .prepare(
        `SELECT id,text,attempts,expires,paperSnapshot FROM dichat_outbox
          WHERE status='待发送' AND next<=?
            AND (?=0 OR id LIKE 'report/%/poolRetry/%')
            AND (?=1 OR id LIKE 'report/%' OR id LIKE 'health/%')
            AND (?=0 OR id LIKE 'health/%/calendar')
          ORDER BY CASE WHEN id LIKE 'signal/%/卖出/protection' THEN 0 ELSE 1 END, rowid LIMIT 1`,
      )
      .get(now, poolOnly ? 1 : 0, includeTrades ? 1 : 0, calendarOnly ? 1 : 0);
    if (!row) return;
    let deadline = Number(row.expires);
    let paperSnapshot = row.paperSnapshot ? String(row.paperSnapshot) : null;
    // 旧版本的待发提醒可能跨午休或收盘，重试和模拟成交也沿用校正后的截止时间。
    if (String(row.id).startsWith("signal/")) {
      deadline = tradeSignalExpiry(now, deadline);
      if (paperSnapshot) {
        const snap = JSON.parse(paperSnapshot) as TradeSnapshot & {
          evidence: PaperEvidence;
        };
        deadline = Math.min(deadline, snapshotExpiry(snap, snap.evidence));
        if (snap.expires !== deadline)
          paperSnapshot = JSON.stringify({ ...snap, expires: deadline });
      }
      if (deadline <= now) {
        db.prepare(
          "UPDATE dichat_outbox SET status='已失效',reason='盯盘时段已结束或行情已过期' WHERE id=? AND status='待发送'",
        ).run(row.id!);
        return;
      }
    }
    // Claim before network I/O. A restart or lost acknowledgement must not resend.
    const claim = db
      .prepare(
        "UPDATE dichat_outbox SET status='投递待确认',expires=?,paperSnapshot=?,attemptedAt=?,attempts=attempts+1,reason=NULL WHERE id=? AND status='待发送'",
      )
      .run(deadline, paperSnapshot, now, String(row.id));
    if (!claim.changes) return;
    let text = String(row.text);
    if (/^\*\*观市 · (买入|卖出)提醒\*\*\n/.test(text)) {
      const expiry = beijingTime(deadline);
      text = text.replace(
        /(\n行情时间 [^\n]*)/,
        (_, line) => line + "\n过期时间 " + expiry + "（北京时间）",
      );
    }
    const receipt = await postMarkdown(url, text, deadline);
    const next = Date.now() + 5000 * 2 ** Math.min(Number(row.attempts), 5);
    const retry =
      receipt.retryable &&
      !(
        String(row.id).endsWith("/卖出") &&
        alreadyQueued(String(row.id) + "/protection")
      ) &&
      next < deadline &&
      url === webhook() &&
      allowed(String(row.id), text, notificationPreferences());
    db.exec("SAVEPOINT paper_receipt");
    try {
      const sentAt = receipt.status === "已发送" ? Date.now() : null;
      if (sentAt && paperSnapshot)
        archiveTrade(String(row.id), paperSnapshot, text, sentAt);
      db.prepare(
        "UPDATE dichat_outbox SET status=?,next=?,reason=?,sentAt=? WHERE id=? AND status='投递待确认'",
      ).run(
        retry ? "待发送" : receipt.status,
        next,
        receipt.reason,
        sentAt,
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
function snapshotExpiry(alert: TradeSnapshot, evidence?: PaperEvidence) {
  const at = Date.parse(alert.at);
  const maxAge = evidence?.feed === "live" ? 60000 : 360000;
  return tradeSignalExpiry(at, Math.min(alert.expires, at + maxAge));
}
export function enqueueTradeAlert(
  alert: TradeSnapshot,
  evidence?: PaperEvidence,
) {
  const { side, code, price, qty, at, current, line } = alert;
  const expires = snapshotExpiry(alert, evidence);
  if (expires <= Date.now()) return;
  const id = ["signal", shDay(Date.parse(at)), code].join("/");
  const protection =
    side === "卖出" && evidence?.feed === "akshare" && evidence.range === null;
  const directionId = id + "/" + side;
  const protectionId = id + "/卖出/protection";
  // 旧提醒可能没有方向后缀。保护触发可以升级普通减仓，反向不得降级或重复。
  const prior = db
    .prepare("SELECT id,text FROM dichat_outbox WHERE id IN (?,?,?)")
    .all(id, directionId, protectionId)
    .filter((r) =>
      r.id !== id
        ? r.id !== protectionId || side === "卖出"
        : String(r.text).startsWith("**观市 · " + side + "提醒**"),
    );
  if (
    prior.some(
      (r) =>
        !protection || r.id === protectionId || isProtection(String(r.text)),
    )
  )
    return;
  if (protection) {
    for (const row of prior)
      db.prepare(
        "UPDATE dichat_outbox SET status='已失效',reason='已升级为持仓保护' WHERE id=? AND status='待发送'",
      ).run(row.id!);
  }
  const time = beijingTime(Date.parse(at));
  const name =
    evidence?.name && evidence.name !== code ? evidence.name : catalog[code];
  const risk =
    side === "买入" &&
    evidence?.range &&
    line &&
    db
      .prepare(
        "SELECT json_extract(v,'$.settings.hideReportAmounts') AS hidden FROM kv WHERE k='book'",
      )
      .get()?.hidden === 0
      ? cashAtRisk(evidence.range.high, line, qty)
      : null;
  const text = [
    `**观市 · ${side}提醒**`,
    `${name ? name + " " : ""}${code} · ${protection ? "持仓保护已触发" : "已触发" + side + "条件"}`,
    `${evidence?.feed === "akshare" ? "5 分钟收盘价" : "触发时行情价"} ${current.toFixed(2)} 元`,
    protection
      ? `保护线 ${line == null ? "待核对" : line.toFixed(2) + " 元"} · 参考卖出 ${qty} 股`
      : `参考${side}价 ${price} · ${qty} 股`,
    !protection && line != null ? `持仓保护参考 ${line.toFixed(2)} 元` : "",
    risk != null ? `到保护线含费约亏 ${risk.toFixed(2)} 元，跳空可能更多` : "",
    `行情时间 ${time}（北京时间）`,
    protection
      ? "先核对券商现价。过期后回交易台查看最新条件。"
      : "先核对券商现价。价格已离开参考区间或提醒已过期，请回交易台查看最新条件。",
  ]
    .filter(Boolean)
    .join("\n");
  enqueueSignal(
    protection ? protectionId : directionId,
    text,
    expires,
    evidence ? JSON.stringify({ ...alert, expires, evidence }) : null,
  );
}
