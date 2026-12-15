import { Decimal } from "decimal.js";
import type { Position, Side } from "./types.ts";

export type ReceiptAlert = {
  id: string;
  sent: number;
  expires: number;
  price: string;
  current: number;
  qty: number;
  remaining: number;
};

export type CashAction = "入金" | "出金" | "余额核对";

export function cashAfterChange(
  balance: string,
  action: CashAction,
  input: string,
) {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(input)) return null;
  const value = new Decimal(input);
  if (action !== "余额核对" && value.isZero()) return null;
  const next =
    action === "余额核对"
      ? value
      : new Decimal(balance).plus(action === "入金" ? value : value.negated());
  return next.isNegative() || next.gte("10000000000") ? null : next.toFixed(2);
}

export function samePositions(before: Position[], after: Position[]) {
  return (
    before.length === after.length &&
    before.every((p) =>
      after.some(
        (q) =>
          p.code === q.code &&
          p.shares === q.shares &&
          p.available === q.available &&
          /^\d{1,7}(\.\d{1,6})?$/.test(q.cost) &&
          new Decimal(p.cost).equals(q.cost),
      ),
    )
  );
}

const codePattern = /(?<!\d)(?:60[0135]|00[0-3])\d{3}(?!\d)/g;

// 只拼接一条有表头的交割单，避免把多行成交合成一笔。
function receiptText(input: string) {
  const lines = input
    .normalize("NFKC")
    .trim()
    .split(/\r?\n/)
    .filter((s) => s.trim());
  if (
    lines.length >= 2 &&
    /证券代码|股票代码/.test(lines[0]!) &&
    !/\d/.test(lines[0]!)
  ) {
    const sep = lines[0]!.includes("\t")
      ? /\t/
      : lines[0]!.includes(",")
        ? /,/
        : /\s+/;
    const header = lines[0]!.trim().split(sep);
    if (header.length >= 3) {
      if (lines.length > 2) throw Error("请一次粘贴一条成交记录");
      const row = lines[1]!.trim().split(sep);
      if (row.length !== header.length)
        throw Error("表头与成交数据列数不一致，请复制完整的一行");
      return header
        .map((key, i) => key.trim() + ":" + row[i]!.trim())
        .join(" ");
    }
  }
  return lines.join(" ");
}

function readTime(text: string) {
  // 委托时间和实际成交时间可能相差数分钟，不能拿委托字段去匹配提醒。
  const hasOrder = /委托时间|委托日期/.test(text);
  const dateText =
    text.match(/成交日期\s*:?\s*([0-9年/月日.\-]+)/)?.[1] ??
    (hasOrder ? "" : text);
  const date =
    dateText.match(
      /(?<!\d)(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?!\d)/,
    ) ?? dateText.match(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/);
  const clock =
    text.match(/成交时间\s*:?\s*(\d{2}):?(\d{2}):?(\d{2})(?!\d)/) ??
    (hasOrder ? null : text.match(/(?<!\d)(\d{1,2}):(\d{2}):(\d{2})(?!\d)/));
  if (!date || !clock) return "";
  const local =
    date
      .slice(1)
      .map((v) => v.padStart(2, "0"))
      .join("-") +
    "T" +
    clock
      .slice(1)
      .map((v) => v.padStart(2, "0"))
      .join(":");
  const parsed = Date.parse(local + "Z");
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 19) !== local
  )
    throw Error("成交时间无效，请核对日期和时间");
  return local;
}

export function parseReceipt(input: string) {
  const text = receiptText(input)
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "")
    .replace(/[¥￥]/g, "");
  const named = text.match(
    /(?:证券|股票)代码\s*:?\s*(?:SH|SZ)?((?:60[0135]|00[0-3])\d{3})(?!\d)/i,
  );
  const codes = text.match(codePattern) ?? [];
  const actions = text.match(/买入|卖出/g) ?? [];
  if (
    actions.length > 1 ||
    (codes.length > 1 && !named) ||
    (text.match(/(?:证券|股票)代码/g) ?? []).length > 1
  )
    throw Error("请一次粘贴一条成交记录");
  if (
    /未成交|已撤单|委托成功|已申报|待成交/.test(text) ||
    (/委托/.test(text) && !/成交/.test(text))
  )
    throw Error("请粘贴实际成交明细，核对已成交的股数");
  const code = named?.[1] ?? codes[0] ?? "";
  const direction =
    actions[0] ?? text.match(/(?:买卖标志|交易方向|方向)\s*:?\s*([买卖])/)?.[1];
  const side: Side | "" = !direction
    ? ""
    : direction.startsWith("买")
      ? "buy"
      : "sell";
  const qty =
    text.match(/成交(?:数量|股数|量)\s*:?\s*(\d+)(?![\d.])/)?.[1] ??
    (/委托/.test(text)
      ? ""
      : (text.match(/(?:数量|股数)\s*:?\s*(\d+)(?![\d.])/)?.[1] ??
        text.match(/(?<![\d.])(\d+)\s*股(?!票)/)?.[1] ??
        ""));
  const price =
    text.match(/(?:成交均价|成交价格|成交价)\s*:?\s*(\d+(?:\.\d+)?)/)?.[1] ??
    (/委托/.test(text)
      ? ""
      : (text.match(/(?:均价|单价|以)\s*:?\s*(\d+(?:\.\d+)?)/)?.[1] ??
        text.match(/(?<![\d.])(\d+(?:\.\d+)?)\s*元\/股/)?.[1] ??
        ""));
  // 佣金单项不等于全部税费，未写明的合计由用户补录。
  const fee =
    text.match(
      /(?:总费用|合计费用|税费合计|费用合计|手续费合计|交易费合计|总税费|总手续费|税费)\s*:?\s*(\d+(?:\.\d+)?)/,
    )?.[1] ?? "";
  const at = readTime(text);
  if (!code || !side || (!qty && !price))
    throw Error("请提供含股票代码、买卖方向和实际成交数量或价格的单条明细");
  return { code, side, qty, price, fee, at };
}
