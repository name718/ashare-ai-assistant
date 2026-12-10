import { defaults, type Book } from "../../shared/types";
import { db } from "../../shared/database";
export { db };
export const get = (k: string) =>
  db.prepare("SELECT v FROM kv WHERE k=?").get(k)?.v as string | undefined;
export function put(k: string, v: string) {
  db.prepare(
    "INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
  ).run(k, v);
}
export function book(): Book {
  return JSON.parse(
    get("book") ||
      JSON.stringify({
        version: 0,
        ledger: [],
        pool: [],
        ideas: [],
        audit: [],
        settings: defaults,
      }),
  );
}
export function transaction(fn: () => void) {
  db.exec("BEGIN IMMEDIATE");
  try {
    fn();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function update(fn: (b: Book) => void) {
  transaction(() => {
    const b = book();
    fn(b);
    b.version++;
    put("book", JSON.stringify(b));
  });
}
export function audit(b: Book, text: string) {
  b.audit.push({ at: new Date().toISOString(), text });
}
export function expire(b: Book) {
  for (const i of b.ideas) if (i.status === "有效") i.status = "已失效";
}

export const settledDay = () => get("verifiedTradingDay");
