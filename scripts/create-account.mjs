import { randomBytes, scryptSync } from "node:crypto";
import { db } from "../shared/database.ts";

const user = process.argv[2]?.trim();
try {
  if (!user || user.length > 60 || /[\r\n]/.test(user))
    throw Error("请提供 1 到 60 个字符的用户名");
  const password = randomBytes(24).toString("base64url");
  const salt = randomBytes(16).toString("hex");
  const digest = scryptSync(password, salt, 64).toString("hex");
  const result = db
    .prepare(
      "INSERT INTO kv(k,v) VALUES ('identity',?) ON CONFLICT(k) DO NOTHING",
    )
    .run(JSON.stringify({ user, salt, digest }));
  if (!result.changes) throw Error("本机已有账户");
  process.stdout.write(`用户名：${user}\n密码：${password}\n`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
