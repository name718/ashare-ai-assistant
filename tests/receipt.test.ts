import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReceipt, cashAfterChange, samePositions } from "#desk/receipt";
import { closedTradeStats } from "#desk/account-review";
import type { Fill, Entry } from "#desk/types";

test("成交短信与单行交割单只预填可识别字段，不用佣金代替税费合计", () => {
  const sms =
    "【招商证券】2026年12月14日10:00:09，买入唐山港（601000）100股，成交价5.16元，费用合计5.01元。";
  assert.deepEqual(parseReceipt(sms), {
    code: "601000",
    side: "buy",
    qty: "100",
    price: "5.16",
    fee: "5.01",
    at: "2026-12-14T10:00:09",
  });
  const tab =
    "证券代码\t成交日期\t成交时间\t买卖标志\t成交数量\t成交价格\t税费合计\n601000\t20261214\t100504\t证券卖出\t1,000\t5.18\t6.50";
  assert.deepEqual(parseReceipt(tab), {
    code: "601000",
    side: "sell",
    qty: "1000",
    price: "5.18",
    fee: "6.50",
    at: "2026-12-14T10:05:04",
  });
  assert.deepEqual(parseReceipt("601000 买入100股，成交均价5.1800，佣金5元"), {
    code: "601000",
    side: "buy",
    qty: "100",
    price: "5.1800",
    fee: "",
    at: "",
  });
  assert.throws(() => parseReceipt(sms + "\n" + sms), /一条/);
  assert.throws(() => parseReceipt(tab + "\n" + tab), /一条/);
  assert.throws(() => parseReceipt("601000 买入100股，委托成功，未成交"));
  assert.throws(() => parseReceipt(sms.replace("12月14", "02月30")), /时间/);
  const partial = parseReceipt(
    "601000 买入 委托时间09:42:00 委托数量500 委托单价5.20 成交日期20261214 成交时间09:47:00 成交数量100 成交价5.15",
  );
  assert.equal(partial.at, "2026-12-14T09:47:00");
  assert.equal(partial.qty, "100");
  assert.equal(partial.price, "5.15");
  assert.throws(
    () => parseReceipt("601000 买入 委托数量500 委托单价5.20"),
    /实际成交/,
  );
});

test("出入金按分预览，持仓匹配容忍成本格式变化", () => {
  assert.equal(cashAfterChange("0.1", "入金", "0.20"), "0.30");
  assert.equal(cashAfterChange("0.1", "出金", "0.11"), null);
  assert.equal(cashAfterChange("1", "出金", "1"), "0.00");
  assert.equal(cashAfterChange("0", "余额核对", "0"), "0.00");
  assert.equal(cashAfterChange("1000", "余额核对", "211.235"), null);
  const stock = {
    code: "601000",
    shares: 100,
    available: 100,
    cost: "5.190100",
  };
  assert.equal(samePositions([stock], [{ ...stock, cost: "5.1901" }]), true);
  assert.equal(samePositions([stock], [{ ...stock, available: 0 }]), false);
});

test("按正式提醒回执、代码、方向、有效时间和未撤销股数核对成交", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guanshi-receipt-"));
  process.env.ASHARE_DATA_DIR = dir;
  const { db } = await import("#desk/database");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { archiveTrade } = await import("#paper-tracking");
  const { receiptAlerts, validateReceiptAlert } = await import(
    "../server/utils/receipt.ts"
  );
  const sent = Date.parse("2026-12-14T02:00:01.912Z"),
    code = "601000";
  const at = "2026-12-14T02:00:01.000Z";
  const id = "signal/2026-12-14/601000/买入";
  const snap = {
    code,
    side: "买入",
    price: "5.1–5.3 元",
    current: 5.2,
    qty: 100,
    at,
    expires: sent + 60000,
    evidence: {
      feed: "akshare",
      account: { positions: [], cash: "5000" },
      marks: {},
    },
  };
  archiveTrade(id, JSON.stringify(snap), "test", sent);
  const fill: Fill = {
    code,
    side: "buy",
    price: "5.20",
    qty: 40,
    at,
    fee: "0",
    alertId: id,
  };
  const partial: Entry = { id: "1", type: "fill", at, fill };
  assert.equal(receiptAlerts([], code, "buy", at)[0]!.remaining, 100);
  assert.equal(receiptAlerts([partial], code, "buy", at)[0]!.remaining, 60);
  assert.equal(
    receiptAlerts([{ ...partial, void: true }], code, "buy", at)[0]!.remaining,
    100,
  );
  assert.doesNotThrow(() =>
    validateReceiptAlert([partial], { ...fill, qty: 60 }),
  );
  assert.throws(
    () => validateReceiptAlert([partial], { ...fill, qty: 61 }),
    /60 股/,
  );
  for (const payload of [
    { code: "600000" },
    { side: "sell" as const },
    { at: new Date(snap.expires).toISOString() },
    { at: new Date(sent - 2000).toISOString() },
    { idea: "manual-id" },
    { alertId: "unknown" },
  ])
    assert.throws(() => validateReceiptAlert([], { ...fill, ...payload }));
  const saleTime = "2026-12-15T02:01:00.000Z";
  const sale: Entry = {
    type: "fill",
    id: "2",
    at: saleTime,
    fill: {
      ...fill,
      side: "sell",
      price: "5.3",
      at: saleTime,
      alertId: undefined,
    },
  };
  assert.equal(closedTradeStats([partial, sale]).linked.count, 1);
  const ordinary = "signal/2026-12-14/601000/卖出",
    protection = ordinary + "/protection";
  for (const key of [ordinary, protection]) {
    archiveTrade(key, JSON.stringify({ ...snap, side: "卖出" }), "test", sent);
  }
  const matched = receiptAlerts([], code, "sell", at);
  assert.deepEqual(matched.map((m) => m.id).sort(), [ordinary, protection]);
  assert.doesNotThrow(() =>
    validateReceiptAlert([], { ...fill, side: "sell", alertId: protection }),
  );
  assert.throws(() =>
    validateReceiptAlert([], { ...fill, side: "buy", alertId: ordinary }),
  );
});
