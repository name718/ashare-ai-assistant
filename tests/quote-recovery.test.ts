import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("指数仅回退到已核对的同一交易日，分时延迟和错误参考价分别处理", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quote-recovery-"));
  const fixture = join(dir, "fixture");
  writeFileSync(fixture, '#!/bin/sh\ncat "$ASHARE_DATA_DIR/response"\n', {
    mode: 0o700,
  });
  const reply = (input: unknown) =>
    writeFileSync(join(dir, "response"), JSON.stringify(input));
  const env = { ...process.env };
  process.env.ASHARE_DATA_DIR = dir;
  process.env.AKSHARE_PYTHON = fixture;
  t.after(() => {
    for (const name of ["ASHARE_DATA_DIR", "AKSHARE_PYTHON"]) {
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  let now = Date.parse("2026-12-14T10:50:02+08:00");
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      data: Array.from({ length: 31 }, (_, i) => ({
        jyrq: "2026-12-" + String(i + 1).padStart(2, "0"),
        jybz: i === 11 || i === 12 ? "0" : "1",
      })),
    }),
  );
  // 与 Nuxt 一样解析服务端的无扩展名相对导入。测试数据库只在临时目录创建。
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(
        /^(?:\.\.?\/)+[\w/-]+$/.test(specifier) &&
          context.parentURL?.endsWith(".ts")
          ? specifier + ".ts"
          : specifier,
        context,
      );
    },
  });
  const { refreshIndex } = await import("#svc/index-history");
  const { akshareQuotes } = await import("#svc/akshare");
  const { db } = await import("#desk/database");
  hooks.deregister();
  try {
    const row = (day: string) => ({
      day,
      source: "腾讯日线",
      close: 4000,
      ma: 3990,
    });
    reply([row("2026-12-11"), row("2026-12-14")]);
    assert.deepEqual(await refreshIndex(true), [row("2026-12-11")]);
    for (const upstream of [[], [row("2026-12-10")], { bad: true }]) {
      reply(upstream);
      const observed = await refreshIndex(true);
      assert.equal(observed.at(-1)?.day, "2026-12-11");
      assert.equal(observed.at(-1)?.source, "腾讯日线（同日缓存）");
    }
    const bars = [
      { t: "2026-12-14 10:50:00", o: 5, h: 5.1, l: 4.9, c: 5.05, v: 100 },
    ];
    reply({
      bars,
      provider: "东方财富",
      spot: { t: "invalid-time-data", price: 2 },
    });
    const [valid] = await akshareQuotes(["601000"]);
    assert.equal(valid?.livePrice, 5.05);
    assert.deepEqual(valid?.warnings, []);
    reply({ bars, provider: "东方财富", delayed: true });
    const [delayed] = await akshareQuotes(["601000"]);
    assert.match(delayed!.warnings[0]!, /收线延迟/);
    reply({});
    const [offline] = await akshareQuotes(["601000"]);
    assert.match(offline!.warnings[0]!, /刷新失败/);
    now = Date.parse("2026-12-14T15:01:00+08:00");
    assert.deepEqual(await refreshIndex(true), []);
    assert.deepEqual(await refreshIndex(), []);
    reply([row("2026-12-14")]);
    assert.deepEqual(await refreshIndex(true), [row("2026-12-14")]);
  } finally {
    db.close();
  }
});
