import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { z } from "zod";
const run = promisify(execFile);
const story = z.object({
  day: z.iso.date(),
  source: z.string(),
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }),
});
const record = z.object({
  code: z.string(),
  industry: z.string().nullable(),
  cap: z.number().nullable(),
  pe: z.number().nullable(),
  pb: z.number().nullable(),
  ann: z.array(story).nullable(),
  news: z.array(story).nullable(),
});
type Intel = z.infer<typeof record>;
const cache = new Map<string, { time: number; data: Intel }>();
export async function loadIntel(codes: string[]) {
  const result = new Map<string, Intel>();
  const missing = codes.filter((code) => {
    const hit = cache.get(code);
    if (
      hit &&
      Date.now() - hit.time <
        (hit.data.ann && hit.data.industry ? 30 : 5) * 60000
    ) {
      result.set(code, hit.data);
      return false;
    }
    return true;
  });
  for (let i = 0; i < missing.length; i += 12) {
    const batch = missing.slice(i, i + 12);
    try {
      const { stdout } = await run(
        process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python"),
        [resolve("scripts/akshare_intel.py"), ...batch],
        { timeout: 65000, killSignal: "SIGKILL", maxBuffer: 4_000_000 },
      );
      for (const item of z.array(record).parse(JSON.parse(stdout))) {
        if (!batch.includes(item.code)) continue;
        result.set(item.code, item);
        cache.set(item.code, { time: Date.now(), data: item });
      }
    } catch {
      /* Missing evidence is handled by the buy gate. */
    }
  }
  return result;
}
export function reviewInputs(
  code: string,
  data: Map<string, Intel>,
  held: string[],
) {
  const info = data.get(code),
    industry = info?.industry;
  const items = [...(info?.ann || []), ...(info?.news || [])];
  const hard = items.find(
    (s) =>
      s.source.endsWith("公告") &&
      !/解除|撤销|结案|终止调查|不涉及|不予/.test(s.title) &&
      /收到.{0,16}立案告知书|被实施退市风险警示|终止上市决定/.test(s.title),
  );
  const same = held.filter((c) => data.get(c)?.industry === industry);
  const block =
    hard?.title ||
    (info?.ann == null
      ? "近期公告暂未核实"
      : !industry || held.some((c) => !data.get(c)?.industry)
        ? "行业资料不足，无法核对集中度"
        : same.length >= 2
          ? "该行业已有两只持仓"
          : "");
  const cap = block
    ? 0
    : same.length || info?.news == null || info?.pe == null || info?.cap == null
      ? 0.5
      : 1;
  // Keep hard events even if a company published numerous routine notices.
  const priority = items.filter((s) =>
    /预告|亏损|预亏|减持|解禁|商誉|质押|调查|立案|退市|减值/.test(s.title),
  );
  const sources = [...new Set([...(hard ? [hard] : []), ...priority, ...items])]
    .slice(0, 18)
    .map((s, i) => ({ ...s, id: code + "-" + (i + 1) }));
  return {
    industry: industry || "未知",
    same: same.length,
    cap,
    block,
    pe: info?.pe ?? null,
    pb: info?.pb ?? null,
    marketCap: info?.cap ?? null,
    newsAvailable: info?.news != null,
    annAvailable: info?.ann != null,
    sources,
  };
}
