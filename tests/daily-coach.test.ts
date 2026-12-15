import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyCoach, executionReview, morningRisk } from "#svc/daily-coach";
import { defaults, type Entry, type Fill, type Idea } from "#desk/types";
import type { History } from "#desk/performance";

const day = "2026-12-11",
  code = "601000",
  time = day + " 15:00:00";
function fill(changes: Partial<Fill> = {}, cancelled = false): Entry {
  const f: Fill = {
    side: "buy",
    code,
    price: "5.15",
    qty: 100,
    fee: "5.00",
    at: day + "T02:00:00Z",
    ...changes,
  };
  return { type: "fill", id: "e", at: f.at, fill: f, void: cancelled };
}
const alertRange = (id: string) =>
  id === "a" ? { low: 5.1, high: 5.2 } : null;
const ledger = [
  fill({ alertId: "a", price: "5.21" }),
  fill({ alertId: "a", price: "5.20" }),
  fill({ idea: "idea", price: "5.09" }),
  fill({ alertId: "missing" }),
  fill({ side: "sell" }),
  fill({ side: "sell", at: day + "T07:00:00Z" }),
  fill({ side: "sell", at: "2026-12-10T02:00:00Z" }),
  fill({}, true),
];
const ideas = [{ id: "idea", low: 5.1, high: 5.2, side: "buy", code } as Idea];
const history: History = {
  [code]: {
    [day]: {
      time,
      price: 5.17,
      dailySource: "腾讯日线",
      daily: { t: time, o: 5.1, h: 5.18, l: 5.08, c: 5.17, v: 100 },
    },
  },
};

test("收盘按真实成交日复盘，比较原提醒与关联建议上下限，剔除撤销和无可比收盘价的样本", () => {
  const review = executionReview(
    { ledger, ideas },
    history,
    day,
    day,
    alertRange,
  );
  assert.match(review.summary, /买入 4 笔、卖出 2 笔，关联 4 笔、自主 2 笔/);
  assert.match(review.summary, /3 笔关联买入中，高于上限 1 笔、低于下限 1 笔/);
  assert.match(review.summary, /1 笔关联买入缺少原区间/);
  assert.match(review.summary, /1 笔可比卖出中，当日收盘高于卖价 1 笔/);
  assert.match(review.summary, /1 笔卖出缺少后续可比收盘价/);
  assert.match(review.tips[0]!, /停止追价/);
  assert.doesNotMatch(JSON.stringify(review), /601000|5\.21|元/);
  const week = executionReview(
    { ledger, ideas },
    history,
    "2026-12-07",
    day,
    alertRange,
  );
  assert.match(week.summary, /卖出 3 笔/);
  assert.match(week.summary, /2 笔卖出缺少后续可比收盘价/);
  assert.match(
    executionReview(
      { ledger, ideas },
      {},
      "2026-12-12",
      "2026-12-12",
      alertRange,
    ).summary,
    /暂无执行样本/,
  );
});

test("收盘教练仅接受候选句，超时、非法结果和错误均回退，不阻塞报告", async () => {
  const review = executionReview(
    { ledger, ideas },
    history,
    day,
    day,
    alertRange,
  );
  const normal = await dailyCoach(day, review, "rules", async () => {
    throw Error("规则模式不可调用模型");
  });
  assert.equal(normal.source, "本地规则");
  const picked = await dailyCoach(day, review, "codex", async (prompt) => {
    assert.doesNotMatch(prompt, /601000|5\.21|元/);
    return { tip: review.tips.at(-1) };
  });
  assert.equal(picked.tip, review.tips.at(-1));
  assert.notEqual(picked.source, "本地规则");
  assert.deepEqual(
    await dailyCoach(day, review, "codex", async () => ({
      tip: "建议明日买入",
    })),
    normal,
  );
  assert.deepEqual(
    await dailyCoach(day, review, "codex", async () => {
      throw Error("服务不可用");
    }),
    normal,
  );
  let stopped = false;
  assert.deepEqual(
    await dailyCoach(
      day,
      review,
      "codex",
      async (_prompt, _schema, signal) => {
        signal.addEventListener("abort", () => (stopped = true));
        return new Promise(() => {});
      },
      10,
    ),
    normal,
  );
  assert.equal(stopped, true);
});

test("盘前风险按参考上沿、实际股数及双边费用计算，默认隐藏风险金额", () => {
  const pick = { high: 5, stop: 4.9, actualQty: 100 };
  const settings = { ...defaults, budget: "10000" };
  assert.match(morningRisk(pick, settings), /0\.20%$/);
  assert.match(
    morningRisk(pick, { ...settings, hideReportAmounts: false }),
    /20\.26 元/,
  );
  assert.match(morningRisk({ ...pick, actualQty: 0 }, settings), /仅观察/);
  assert.match(morningRisk({ ...pick, stop: undefined }, settings), /待核对/);
});
