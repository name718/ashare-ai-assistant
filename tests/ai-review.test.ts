import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Entry } from "#desk/types";

const dir = mkdtempSync(join(tmpdir(), "ashare-ai-review-"));
process.env.ASHARE_DATA_DIR = dir;

const { cninfoPdfUrl, reviewInputs } = await import(
  "../server/utils/intelligence.ts"
);
const {
  buildReviewSnapshot,
  generateAiReview,
  latestAiReview,
  ruleBasedReview,
} = await import("../server/utils/ai-review.ts");
const { defaults } = await import("#desk/types");

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("巨潮详情页链接正确转换为白名单官方 PDF 链接，reviewInputs 透传业绩摘要", () => {
  assert.equal(
    cninfoPdfUrl(
      "http://www.cninfo.com.cn/new/disclosure/detail?stockCode=600519&announcementId=1225692814&orgId=gssh0600519&announcementTime=2026-11-28",
    ),
    "https://static.cninfo.com.cn/finalpage/2026-11-28/1225692814.PDF",
  );
  assert.equal(
    cninfoPdfUrl("https://evil.example.com/detail?announcementId=1234567"),
    "",
  );

  const data = new Map([
    [
      "600519",
      {
        code: "600519",
        industry: "酿酒行业",
        cap: 1900000000000,
        pe: 22.5,
        pb: 8.1,
        ann: [],
        news: [],
        earnings: {
          period: "2026-09-30",
          revenue: 133283652508.95,
          revYoy: 12.4,
          profit: 64467425981.95,
          profitYoy: 11.2,
          deductedYoy: 11.0,
        },
      },
    ],
  ]);
  const out = reviewInputs("600519", data, []);
  assert.equal(out.block, "");
  assert.equal(out.earnings?.period, "2026-09-30");
  assert.equal(out.earnings?.profitYoy, 11.2);
});

test("AI 复盘教练支持规则降级与兼容 HTTP 模型，并持久化到 SQLite", async () => {
  const b = {
    version: 1,
    ledger: [],
    pool: [],
    ideas: [],
    audit: [],
    settings: { ...defaults, analyst: "rules" as const },
  };
  const ruleRes = await generateAiReview(b);
  assert.equal(ruleRes.source, "规则复盘");
  assert.ok(ruleRes.report.sampleWarning.includes("样本"));
  assert.equal(latestAiReview()?.generatedAt, ruleRes.generatedAt);

  const srv = createServer((_, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                headline: "样本偏小，先坚持分五份纪律",
                discipline: "尚未形成足够实盘平仓，建议继续按计划执行。",
                weaknesses: ["闭环样本不足"],
                nextActions: ["先跑满 15 笔影子模拟盘再评估"],
                sampleWarning: "当前样本不足 10 笔，结论仅供参考。",
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const oldDriver = process.env.ASHARE_AGENT_DRIVER;
  const oldBase = process.env.ASHARE_AGENT_BASE_URL;
  const oldModel = process.env.ASHARE_AGENT_MODEL;
  try {
    process.env.ASHARE_AGENT_DRIVER = "http";
    process.env.ASHARE_AGENT_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.ASHARE_AGENT_MODEL = "mock-coach";
    b.settings.analyst = "codex";
    const aiRes = await generateAiReview(b);
    assert.equal(aiRes.source, "兼容 HTTP API");
    assert.equal(aiRes.report.headline, "样本偏小，先坚持分五份纪律");
    assert.match(aiRes.report.sampleWarning, /实盘平仓样本为 0 笔/);
    assert.equal(latestAiReview()?.source, "兼容 HTTP API");
  } finally {
    process.env.ASHARE_AGENT_DRIVER = oldDriver;
    process.env.ASHARE_AGENT_BASE_URL = oldBase;
    process.env.ASHARE_AGENT_MODEL = oldModel;
    srv.close();
  }
});

test("模拟成交不会补足实盘样本，缺少指数时不评价跑输，同期持平时显示真实数字", () => {
  const snap = buildReviewSnapshot({
    version: 1,
    ledger: [],
    pool: [],
    ideas: [],
    audit: [],
    settings: { ...defaults, analyst: "rules" },
  });
  snap.paperTracking.simulatedFills = 16;
  const paperOnly = ruleBasedReview(snap);
  assert.match(paperOnly.headline, /尚无已平仓的实盘/);
  assert.match(paperOnly.sampleWarning, /实盘平仓样本为 0 笔/);
  assert.match(paperOnly.discipline, /模拟账户累计成交 16 笔/);
  snap.linkedStats = { count: 1, winRate: 100, ratio: null };
  snap.closedTotal = 1;
  assert.match(ruleBasedReview(snap).headline, /等待同期净值与指数/);
  snap.accountReturnPct = snap.indexReturnPct = 0;
  snap.periodDays = 2;
  assert.match(
    ruleBasedReview(snap).headline,
    /账户收益 0%，同期沪深 300 为 0%/,
  );
  assert.doesNotMatch(ruleBasedReview(snap).headline, /跑赢|跑输/);
});

test("30 天实盘样本按卖完日期计，保留更早买入的成本", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-14T07:00:00Z"));
  const fill = (day: string, side: "buy" | "sell"): Entry => {
    const at = day + "T02:00:00Z";
    return {
      type: "fill",
      id: at,
      at,
      fill: {
        at,
        side,
        code: "601000",
        qty: 100,
        price: side === "buy" ? "5" : "6",
        fee: "5",
      },
    };
  };
  const snap = buildReviewSnapshot({
    version: 1,
    pool: [],
    ideas: [],
    audit: [],
    settings: defaults,
    ledger: [
      {
        type: "account",
        id: "start",
        at: "2026-10-28T02:00:00Z",
        account: { date: "2026-10-28", cash: "10000", positions: [] },
      },
      fill("2026-11-02", "buy"),
      fill("2026-11-03", "sell"),
      fill("2026-11-04", "buy"),
      fill("2026-11-16", "sell"),
    ],
  });
  assert.equal(snap.closedTotal, 1);
  assert.equal(snap.manualStats.winRate, 100);
  assert.deepEqual(
    snap.recentFills.map((f) => f.day),
    ["2026-11-16"],
  );
});
