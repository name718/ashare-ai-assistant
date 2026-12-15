import { shDay } from "../../shared/types";
import { relativeStrength } from "../../shared/indicators";
import { demoQuote, query, tsCode } from "./market";
import { akshareQuotes } from "./akshare";
import { researchSignals } from "../../shared/akshare";
import { continuous } from "./market";
import { analysisProfile } from "#desk/codex";
import { consult } from "./agent";
import { book, get, update, audit } from "./storage";

type Candidate = {
  code: string;
  name: string;
  asOf: string;
  price: number;
  breakoutLevel?: number;
  aboveMA?: number;
  relative?: number | null;
  volRatio?: number;
};
let working = false;
export async function screen(isCurrent: () => boolean) {
  if (working) throw Error("选股任务正在运行");
  working = true;
  try {
    const b = book(),
      s = b.settings;
    if (!s.autoPool) throw Error("请先在设置中开启自动选股");
    const inputs = s.universe.filter((c) => !b.pool.some((p) => p.code === c));
    if (
      !inputs.length ||
      b.pool.filter((p) => p.source !== "个人").length >= s.poolCap
    )
      return 0;
    let picks: Candidate[] = [];
    if (s.feed === "demo") {
      picks = inputs.map((c) => {
        const q = demoQuote(c);
        return {
          code: c,
          name: q.name,
          asOf: q.at,
          price: q.price,
          aboveMA: q.price / q.ma! - 1,
          relative: q.relative,
          volRatio: q.rvol!,
        };
      });
    } else if (s.feed === "akshare") {
      for (let i = 0; i < inputs.length; i += 2) {
        if (!isCurrent()) return 0;
        const quotes = await akshareQuotes(inputs.slice(i, i + 2));
        for (const q of quotes) {
          const bar = q.bars.at(-1);
          if (
            !bar ||
            q.warnings.some((w) => w.includes("刷新失败")) ||
            !bar.t.startsWith(shDay())
          )
            continue;
          if (continuous() && Date.now() - Date.parse(q.at) > 360000) continue;
          const latest = researchSignals(q.bars)[0];
          if (latest?.time !== bar.t || latest.price <= latest.level) continue;
          picks.push({
            code: q.code,
            name: q.name,
            asOf: bar.t,
            price: bar.c,
            breakoutLevel: latest.level,
          });
        }
      }
    } else {
      const token = get("token") || "";
      if (!token) throw Error("请先配置 Tushare 令牌");
      const hour = new Date(Date.now() + 8 * 3600000).getUTCHours();
      const end = shDay(Date.now() - (hour >= 17 ? 0 : 86400000)).replaceAll(
          "-",
          "",
        ),
        start = shDay(Date.now() - 80 * 86400000).replaceAll("-", "");
      const dates = await query(
        token,
        "trade_cal",
        { exchange: "SSE", start_date: start, end_date: end, is_open: "1" },
        "cal_date",
        3600000,
      );
      const last = dates
        .map((r) => String(r.cal_date))
        .sort()
        .at(-1);
      if (!last) throw Error("未取得最近交易日");
      const names = await query(
        token,
        "stock_basic",
        { list_status: "L", market: "主板" },
        "symbol,name",
        86400000,
      );
      const valid = new Map(
        names.map((r) => [String(r.symbol), String(r.name)]),
      );
      for (const code of inputs) {
        if (!isCurrent()) return 0;
        const name = valid.get(code);
        if (!name || /ST|退/i.test(name)) continue;
        const rows = (
          await query(
            token,
            "daily",
            { ts_code: tsCode(code), start_date: start, end_date: last },
            "trade_date,close,pre_close,vol",
            3600000,
          )
        ).sort((a, b) =>
          String(a.trade_date).localeCompare(String(b.trade_date)),
        );
        const bar = rows.at(-1);
        if (
          !bar ||
          bar.trade_date !== last ||
          rows.length < 21 ||
          Number(bar.vol) <= 0
        )
          continue;
        let anchor = Number(bar.close);
        const closes = rows
          .slice(-20)
          .reverse()
          .map((r) => {
            const close = anchor;
            anchor *= Number(r.pre_close) / Number(r.close);
            return close;
          });
        const aboveMA =
          Number(bar.close) / (closes.reduce((v, n) => v + n, 0) / 20) - 1;
        const volRatio =
          Number(bar.vol) /
          (rows.slice(-21, -1).reduce((v, r) => v + Number(r.vol), 0) / 20);
        if (!(aboveMA > 0 && volRatio >= 1)) continue;
        let relative: number | null = null;
        try {
          const [member] = await query(
            token,
            "index_member_all",
            { ts_code: tsCode(code), is_new: "Y" },
            "l1_code",
            86400000,
          );
          if (member) {
            const id = String(member.l1_code).split(".")[0] + ".SI";
            const hist = await query(
              token,
              "sw_daily",
              { ts_code: id, start_date: start, end_date: last },
              "trade_date,close",
              3600000,
            );
            const values = hist.sort((a, b) =>
              String(b.trade_date).localeCompare(String(a.trade_date)),
            );
            if (values.length >= 2 && values[0]!.trade_date === last)
              relative = relativeStrength(
                Number(bar.close),
                Number(bar.pre_close),
                Number(values[0]!.close),
                Number(values[1]!.close),
              );
          }
        } catch {
          /* Missing industry data excludes the candidate. */
        }
        if (relative !== null && relative > 0)
          picks.push({
            code,
            name,
            asOf: last,
            price: Number(bar.close),
            aboveMA,
            relative,
            volRatio,
          });
      }
    }
    if (s.feed === "akshare") {
      picks.sort(
        (a, b) => b.price / b.breakoutLevel! - a.price / a.breakoutLevel!,
      );
    } else
      picks = picks
        .filter(
          (c) =>
            c.relative != null &&
            c.relative > 0 &&
            (c.volRatio ?? 0) >= 1 &&
            (c.aboveMA ?? 0) > 0,
        )
        .sort((a, b) => b.relative! - a.relative!);
    picks = picks.slice(0, 12);
    if (!picks.length || !isCurrent()) return 0;
    const choices =
      s.analyst === "codex"
        ? await consult(
            {
              task: "根据已完成行情初选。只允许add或hold。入池理由引用指标，写明仍需观察的触发条件。",
              candidates: picks,
            },
            undefined,
            false,
            false,
            analysisProfile(s.codex),
          )
        : picks.map((p) => ({
            code: p.code,
            action: "add",
            reason:
              p.breakoutLevel !== undefined
                ? "5 分钟收盘突破前五根 K 线高点 " +
                  p.breakoutLevel.toFixed(2) +
                  " 元"
                : "高于日线均值且相对行业表现较强",
            condition:
              p.breakoutLevel !== undefined
                ? "观察后续收盘是否保持在突破位之上"
                : "等待盘中收线和同段量能确认",
          }));
    if (!isCurrent()) return 0;
    let added = 0;
    update((state) => {
      if (JSON.stringify(state.settings) !== JSON.stringify(s)) return;
      for (const ch of choices) {
        const p = picks.find((p) => p.code === ch.code);
        if (
          !p ||
          ch.action !== "add" ||
          state.pool.some((i) => i.code === p.code) ||
          state.pool.filter((i) => i.source !== "个人").length >= s.poolCap
        )
          continue;
        state.pool.push({
          code: p.code,
          name: p.name,
          at: new Date().toISOString(),
          price: p.price,
          reason: ch.reason + "（依据 " + p.asOf + "）",
          watch: ch.condition,
          source:
            s.analyst === "codex"
              ? "Codex"
              : s.feed === "akshare"
                ? "研究规则"
                : "规则演示",
        });
        audit(state, "候选入池 · " + p.code + " · " + ch.reason);
        added++;
      }
    });
    return added;
  } finally {
    working = false;
  }
}
