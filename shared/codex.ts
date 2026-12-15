import { marketOpen } from "#desk/trading-schedule";

export const efforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export type Effort = (typeof efforts)[number];
export type CodexProfile = { model: string; effort: Effort };
export type CodexConfig = CodexProfile & { intraday?: CodexProfile };
export type CodexModel = { model: string; label: string; efforts: Effort[] };
export type CodexView = { config: CodexConfig; models: CodexModel[] };
export const defaultCodex: CodexProfile = {
  model: "gpt-6.3-astra",
  effort: "ultra",
};

export function modelName(id: string) {
  return id
    .replace(/^gpt-/, "GPT-")
    .replace(/-([a-z])/g, (_, c: string) => " " + c.toUpperCase());
}
export const effortName = (effort: Effort) =>
  effort === "xhigh" ? "XHigh" : effort[0]!.toUpperCase() + effort.slice(1);
export const profileName = (profile: CodexProfile) =>
  modelName(profile.model) + " " + effortName(profile.effort);
export function baseProfile(config: CodexConfig = defaultCodex): CodexProfile {
  return { model: config.model, effort: config.effort };
}
// 盘中复核可单独配置，手动复盘和收盘教练始终沿用主配置。
export function analysisProfile(
  config?: CodexConfig,
  now = Date.now(),
): CodexProfile {
  return config?.intraday && marketOpen(now)
    ? config.intraday
    : baseProfile(config);
}
