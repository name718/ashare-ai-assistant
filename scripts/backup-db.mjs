import { DatabaseSync } from "node:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
let keep = 14;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--keep" && args[i + 1]) {
    const n = Number(args[++i]);
    if (Number.isInteger(n) && n >= 1) keep = n;
  }
}

const dataDir = resolve(process.env.ASHARE_DATA_DIR || ".data");
const source = join(dataDir, "assistant.sqlite");
if (!existsSync(source)) {
  console.error("未找到数据库文件：" + source);
  process.exit(1);
}

const backupDir = join(dataDir, "backups");
mkdirSync(backupDir, { recursive: true, mode: 0o700 });

const now = new Date(Date.now() + 8 * 3600000);
const stamp = now
  .toISOString()
  .replace(/[-:]/g, "")
  .replace("T", "-")
  .slice(0, 15);
const target = join(backupDir, `assistant-${stamp}.sqlite`);
if (existsSync(target)) unlinkSync(target);

const db = new DatabaseSync(source);
try {
  db.exec("PRAGMA busy_timeout=5000;");
  db.prepare("VACUUM INTO ?").run(target);
} finally {
  db.close();
}

chmodSync(target, 0o600);

const verify = new DatabaseSync(target, { readOnly: true });
try {
  const row = verify.prepare("PRAGMA integrity_check").get();
  if (row?.integrity_check !== "ok") {
    throw new Error("备份完整性校验失败：" + JSON.stringify(row));
  }
} finally {
  verify.close();
}

const files = readdirSync(backupDir)
  .filter((f) => /^assistant-\d{8}-\d{6}\.sqlite$/.test(f))
  .sort();
let pruned = 0;
while (files.length > keep) {
  const oldest = files.shift();
  if (oldest) {
    unlinkSync(join(backupDir, oldest));
    pruned++;
  }
}

console.log(
  `备份完成并校验通过：${target}` +
    (pruned ? `（已清理 ${pruned} 份旧备份，保留最新 ${keep} 份）` : ""),
);
