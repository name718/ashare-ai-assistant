import { db } from "#desk/database";
import type { Entry, Fill, Side } from "#desk/types";
import type { TradeSnapshot, PaperEvidence } from "#paper-tracking";
import type { ReceiptAlert } from "#desk/receipt";

// 已获滴聊回执的提醒才可归因。按成交时间核对，即使隔天补登也可关联。
export function receiptAlerts(
  ledger: Entry[],
  code: string,
  side: Side,
  at: string,
): ReceiptAlert[] {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return [];
  const rows = db
    .prepare(
      "SELECT id,sent,expires,snapshot FROM paper_alert WHERE code=? AND sent<? AND expires>? ORDER BY sent DESC",
    )
    .all(code, Math.floor(time / 1000) * 1000 + 1000, time);
  return rows.flatMap((row) => {
    const alert = JSON.parse(String(row.snapshot)) as TradeSnapshot & {
      evidence: PaperEvidence;
    };
    if (
      alert.code !== code ||
      alert.side !== (side === "buy" ? "买入" : "卖出") ||
      alert.evidence.feed !== "akshare" ||
      Number(row.sent) >= Number(row.expires)
    )
      return [];
    const used = ledger.reduce(
      (sum, entry) =>
        entry.type === "fill" && !entry.void && entry.fill.alertId === row.id
          ? sum + entry.fill.qty
          : sum,
      0,
    );
    const remaining = alert.qty - used;
    if (remaining <= 0) return [];
    return [
      {
        id: String(row.id),
        sent: Number(row.sent),
        expires: Number(row.expires),
        price: alert.price,
        current: alert.current,
        qty: alert.qty,
        remaining,
      },
    ];
  });
}

export function validateReceiptAlert(ledger: Entry[], fill: Fill) {
  if (!fill.alertId) return;
  if (fill.idea) throw Error("每笔成交只能关联一条建议或提醒");
  const match = receiptAlerts(ledger, fill.code, fill.side, fill.at).find(
    (item) => item.id === fill.alertId,
  );
  if (!match)
    throw Error("提醒与本次成交不匹配，请检查股票、方向、时间和已关联股数");
  if (fill.qty > match.remaining)
    throw Error("这条提醒最多还能关联 " + match.remaining + " 股，请分笔登记");
}
