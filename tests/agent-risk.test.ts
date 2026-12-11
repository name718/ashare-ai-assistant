import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { consult, macLoopbackProxy } from "../server/utils/agent.ts";
import { reviewInputs } from "../server/utils/intelligence.ts";
import { buyCapacity } from "../shared/ledger.ts";
import { defaults } from "../shared/types.ts";

test("组合行业重叠、公告缺失与重大事件限制新增买入", () => {
  const code = "601000";
  const info = {
    code,
    industry: "水运",
    pe: 14,
    pb: 1,
    cap: 300000000,
    ann: [],
    news: [],
  };
  const data = new Map([
    [code, info],
    ["600001", info],
  ]);
  assert.equal(reviewInputs(code, data, []).cap, 1);
  assert.equal(reviewInputs(code, data, [code]).cap, 0.5);
  assert.equal(reviewInputs(code, data, [code, "600001"]).cap, 0);
  assert.equal(reviewInputs(code, new Map(), []).cap, 0);
  assert.equal(
    reviewInputs(
      code,
      new Map([
        [
          code,
          {
            ...info,
            ann: [
              {
                source: "巨潮公告",
                day: "2026-12-10",
                title: "关于公司收到立案告知书的公告",
                url: "https://www.cninfo.com.cn/",
              },
            ],
          },
        ],
      ]),
      [],
    ).cap,
    0,
  );
});
test("半份预算先缩金额再取整，现金上限仍有效", () => {
  const ac = { cash: "10000", date: "2026-12-10", positions: [] };
  const s = { ...defaults, budget: "10000", budgetMode: "auto" as const };
  assert.equal(buyCapacity(ac, "601000", 9, {}, s, 0.5), 100);
  assert.equal(buyCapacity(ac, "601000", 11, {}, s, 0.5), 0);
  assert.equal(buyCapacity({ ...ac, cash: "850" }, "601000", 9, {}, s, 1), 0);
});
test("兼容 HTTP 请求与 CLI 共用结构校验", async () => {
  let content = { choices: [] } as unknown;
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const b = JSON.parse(data);
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(b.model, "test");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(content) } }],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const old = { ...process.env };
  try {
    process.env.ASHARE_AGENT_DRIVER = "http";
    process.env.ASHARE_AGENT_BASE_URL = "http://127.0.0.1:" + addr.port + "/v1";
    process.env.ASHARE_AGENT_MODEL = "test";
    assert.deepEqual(await consult({ task: "probe" }), []);
    content = {
      choices: [
        { code: "601000", action: "buy", reason: "测试", condition: "测试" },
      ],
    };
    await assert.rejects(consult({}, undefined, false, true));
    const review = {
      verdict: "警惕",
      factor: 0.5,
      concentration: "同业",
      why: "等收线",
      risk: "公告",
      abandon: "跌破",
      evidenceIds: [],
    };
    content = {
      choices: [
        {
          code: "601000",
          action: "hold",
          reason: "测试",
          condition: "测试",
          review,
        },
      ],
    };
    assert.equal(
      (await consult({}, undefined, false, true))[0]?.review?.factor,
      0.5,
    );
  } finally {
    for (const k of [
      "ASHARE_AGENT_DRIVER",
      "ASHARE_AGENT_BASE_URL",
      "ASHARE_AGENT_MODEL",
    ]) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("后台仅采用 macOS 已开启且端口有效的回环代理", () => {
  const settings =
    "  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 7890\n";
  assert.equal(macLoopbackProxy(settings), "http://127.0.0.1:7890");
  assert.equal(
    macLoopbackProxy(settings.replace("Enable : 1", "Enable : 0")),
    undefined,
  );
  assert.equal(
    macLoopbackProxy(settings.replace("127.0.0.1", "127.0.0.1.example.org")),
    undefined,
  );
  assert.equal(macLoopbackProxy(settings.replace("7890", "65536")), undefined);
  assert.equal(macLoopbackProxy(""), undefined);
});
