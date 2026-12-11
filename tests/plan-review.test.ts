import test from "node:test";
import assert from "node:assert/strict";
import { reviewPlan } from "#svc/plan-review";
import type { Choice } from "#svc/agent";
const stocks = Array.from({ length: 6 }, (_, i) => ({
  code: String(600000 + i),
  inPool: true,
  side: i === 5 ? ("sell" as const) : ("buy" as const),
  affordable: i !== 5,
  restriction: i === 5 ? "只观察" : "",
  intel: { block: "", sources: [] },
}));
const context = {
  portfolio: [],
  limits: {},
  allocationRule: "每轮只优先考虑一只",
};
function choice(code: string, action: Choice["action"]): Choice {
  return {
    code,
    action,
    condition: "条件",
    reason: "复核",
    review: {
      verdict: "通过",
      factor: 1,
      why: "原因",
      concentration: "正常",
      risk: "风险",
      abandon: "放弃",
      evidenceIds: [],
    },
  };
}
const subset = (data: unknown) => (data as { signals: typeof stocks }).signals;
test("批次超时保留其他复核及持仓，漏答和重复结论禁止买入", async () => {
  const result = await reviewPlan(
    stocks,
    context,
    () => true,
    () => {},
    async (data, signal) => {
      assert.ok(signal);
      const b = subset(data);
      assert.equal(b.length, 3);
      if (b[0]!.side !== "sell")
        throw new DOMException("deadline", "TimeoutError");
      return [
        choice(b[0]!.code, "sell"),
        choice(b[1]!.code, "buy"),
        choice(b[1]!.code, "buy"),
      ];
    },
  );
  assert.equal(result.choices.length, 6);
  assert.equal(result.choices[0]!.action, "sell");
  assert.ok(
    result.choices
      .slice(1)
      .every((x) => x.action === "hold" && x.review?.factor === 0),
  );
  assert.match(result.warning, /5 只/);
});
test("跨批比较失败只取消新增买入，保留卖出复核", async () => {
  const { choices, warning } = await reviewPlan(
    stocks,
    context,
    () => true,
    () => {},
    async (data) => {
      const b = subset(data);
      if (b.length > 3) throw new DOMException("deadline", "TimeoutError");
      return b.map((e) => choice(e.code, e.side));
    },
  );
  assert.equal(choices.filter((c) => c.action === "buy").length, 0);
  assert.equal(choices.filter((c) => c.action === "sell").length, 1);
  assert.match(warning, /超时/);
});
test("过滤受限新候选，保留持仓与已通过复核的买入", async () => {
  const { choices } = await reviewPlan(
    [
      ...stocks,
      { ...stocks[0]!, code: "601000", inPool: false, affordable: false },
    ],
    context,
    () => true,
    () => {},
    async (d) => {
      const b = subset(d);
      if (b[0]!.side === "sell") throw Error("失联");
      return b.map((s, i) => choice(s.code, i === 0 ? "buy" : "hold"));
    },
  );
  assert.equal(choices.length, 6);
  assert.equal(choices.filter((x) => x.action === "buy").length, 1);
});
