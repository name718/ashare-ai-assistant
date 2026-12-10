import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { db } from "#desk/database";

function webhook() {
  try {
    const file = resolve(
      process.env.ASHARE_DATA_DIR || ".data",
      "dichat-webhook",
    );
    const u = new URL(readFileSync(file, "utf8").trim());
    if (
      u.origin === "https://im-dichat.xiaojukeji.com" &&
      /^\/api\/hooks\/incoming\/[a-zA-Z0-9-]+$/.test(u.pathname) &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password
    )
      return u;
  } catch {}
}
const url = webhook();
db.exec(`CREATE TABLE IF NOT EXISTS dichat_outbox(
  id TEXT PRIMARY KEY, text TEXT NOT NULL, expires INTEGER NOT NULL,
  next INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '待发送'
)`);
export function enqueueSignal(id: string, text: string, expires: number) {
  if (!url || expires <= Date.now()) return;
  db.prepare(
    "INSERT OR IGNORE INTO dichat_outbox(id,text,expires,next) VALUES(?,?,?,?)",
  ).run(id, text, expires, Date.now());
}
export function alreadyQueued(id: string) {
  return !!db.prepare("SELECT 1 FROM dichat_outbox WHERE id=?").get(id);
}
export function cancelPending() {
  db.prepare(
    "UPDATE dichat_outbox SET status='已失效' WHERE status='待发送' AND id NOT LIKE 'report/%'",
  ).run();
}
export function notificationState() {
  const last = db
    .prepare(
      "SELECT status,next FROM dichat_outbox ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  return { configured: !!url, last: last?.status || "暂无信号" };
}
let busy = false;
export async function deliverSignals(includeTrades = true) {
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
        "SELECT id,text,attempts,expires FROM dichat_outbox WHERE status='待发送' AND next<=? AND (?=1 OR id LIKE 'report/%' OR id LIKE 'health/%') ORDER BY rowid LIMIT 1",
      )
      .get(now, includeTrades ? 1 : 0);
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
    try {
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: row.text, markdown: true }),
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
  } finally {
    busy = false;
  }
}
export function signalText(
  side: string,
  code: string,
  price: string,
  qty: number,
  at: string,
  current?: number,
  line?: number | null,
) {
  const time = new Date(at).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  return `**观市 · ${side}提醒**\n股票 ${code}\n现价 ${current?.toFixed(2) ?? "待核对"} 元 · 保护线 ${line?.toFixed(2) ?? "待核对"}
参考价 ${price} · ${qty} 股\n行情时间 ${time}（北京时间）\n请在券商核对现价后手动决定。`;
}
