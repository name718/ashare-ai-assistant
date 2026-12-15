import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  defaultCodex,
  efforts,
  modelName,
  type CodexConfig,
  type CodexModel,
  type Effort,
} from "#desk/codex";

// 仅返回公开的模型名和推理档位。没有本机目录时保留已知的可选组合。
const presets: CodexModel[] = [
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-5.6-luna",
].map((model) => ({
  model,
  label: modelName(model),
  efforts: efforts.filter(
    (e) =>
      e !== "none" &&
      e !== "minimal" &&
      !(model === "gpt-5.6-luna" && e === "ultra"),
  ),
}));
const id = /^[a-z0-9][a-z0-9._-]{0,95}$/;
let catalog: CodexModel[] = presets;
let lastCheck = 0,
  lastModified = 0;
export function codexModels() {
  if (Date.now() - lastCheck < 30_000) return catalog;
  lastCheck = Date.now();
  try {
    const path = join(
      process.env.CODEX_HOME || join(homedir(), ".codex"),
      "models_cache.json",
    );
    const stats = statSync(path);
    if (stats.mtimeMs === lastModified || stats.size > 8 * 1024 * 1024)
      return catalog;
    const { models } = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(models)) return catalog;
    const list = new Map<string, CodexModel>();
    for (const item of models) {
      const model = item?.slug;
      if (
        item?.visibility !== "list" ||
        typeof model !== "string" ||
        !id.test(model) ||
        !Array.isArray(item.supported_reasoning_levels)
      )
        continue;
      const levels = efforts.filter((e) =>
        item.supported_reasoning_levels.some(
          (v: { effort?: string }) => v?.effort === e,
        ),
      );
      if (levels.length)
        list.set(model, { model, label: modelName(model), efforts: levels });
    }
    if (list.size) {
      // 同机旧版 CLI 有时会用较短的目录覆盖桌面版缓存。
      for (const preset of presets)
        if (!list.has(preset.model)) list.set(preset.model, preset);
      catalog = [...list.values()];
      lastModified = stats.mtimeMs;
    }
  } catch {
    /* 缓存被重写或暂不可读时，保留最近有效的列表。 */
  }
  return catalog;
}
export function codexView(config?: CodexConfig) {
  return process.env.ASHARE_AGENT_DRIVER === "http"
    ? null
    : { config: config ?? defaultCodex, models: codexModels() };
}
const fields = {
  model: z.string().regex(id, "请选择可用模型"),
  effort: z.enum(efforts),
};
const supported = ({ model, effort }: { model: string; effort: Effort }) =>
  codexModels().some((m) => m.model === model && m.efforts.includes(effort));
const unsupported = "当前模型不支持所选推理强度，或模型不在可用列表中";
export const profileSchema = z
  .object(fields)
  .strict()
  .refine(supported, unsupported);
export const configSchema = z
  .object({ ...fields, intraday: profileSchema.optional() })
  .strict()
  .refine(supported, unsupported);
