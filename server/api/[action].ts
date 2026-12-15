import { samePositions } from "#desk/receipt";
import { Decimal } from "decimal.js";
import { paperReport } from "#paper-tracking";
import { labReport } from "../utils/strategy-lab";
import { pickReport } from "../utils/pick-tracking";
import { receiptAlerts, validateReceiptAlert } from "../utils/receipt";
import { generateAiReview, latestAiReview } from "../utils/ai-review";
import { stockDetail, stockAlerts } from "../utils/stock-detail";
import { accountPerformance } from "../utils/performance";
import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  randomUUID,
} from "node:crypto";
import { z } from "zod";
import {
  db,
  get,
  put,
  book,
  update,
  expire,
  audit,
  settledDay,
  transaction,
} from "../utils/storage";
import {
  enableMonitoring,
  pauseMonitoring,
  runtimeStatus,
  validCli,
} from "../utils/control";
import {
  cancelPending,
  deliveryHistory,
  testNotification,
  notificationView,
  saveNotificationSettings,
} from "../utils/dichat";
import { monitor } from "../utils/engine";
import { baseProfile, profileName } from "#desk/codex";
import { codexView, profileSchema, configSchema } from "../utils/codex-config";
import { testConnection, agentLabel } from "../utils/agent";
import { query } from "../utils/market";
import { catalog, shDay, type Account } from "../../shared/types";
import { ledgerView, tradeSecond } from "../../shared/ledger";

const code = z
  .string()
  .regex(/^(60[0135]|00[0-3])\d{3}$/, "请输入沪深主板六位代码");
const amount = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, "金额最多两位小数");
const price = z
  .string()
  .regex(/^\d{1,7}(\.\d{1,6})?$/, "价格最多六位小数")
  .refine((v) => Number(v) > 0, "价格须大于零");
const count = z.number().int().min(0).max(100000000);
const position = z
  .object({ code, shares: count.min(1), available: count, cost: price })
  .refine((p) => p.available <= p.shares, "可卖数量不能超过持股数");
const settings = z.object({
  hideReportAmounts: z.boolean().optional(),
  budgetMode: z.enum(["auto", "simple", "custom"]).optional(),
  tradeAmount: amount.optional(),
  riskLimit: amount
    .refine((value) => Number(value) > 0, "单笔风险额度应大于零")
    .optional(),
  budget: amount,
  single: amount,
  perStock: amount,
  interval: z.number().int().min(5).max(1800),
  poolCap: z.number().int().min(1).max(40),
  autoPool: z.boolean(),
  universe: z.array(code).max(40),
  feed: z.enum(["demo", "live", "akshare"]),
  analyst: z.enum(["codex", "rules"]),
});
const notifications = z.object({
  version: z.number().int().nonnegative(),
  webhook: z.string().trim().max(512).optional(),
  preferences: z
    .object({
      morning: z.boolean(),
      morningTime: z
        .string()
        .regex(/^09:[0-2][0-9]$/, "盘前时间为 09:00–09:29"),
      intraday: z.boolean(),
      buy: z.boolean(),
      sell: z.boolean(),
      health: z.boolean(),
      poolRetry: z.boolean().default(true),
      close: z.boolean(),
      closeTime: z
        .string()
        .regex(/^15:(?:0[5-9]|[1-5][0-9])$/, "盘后时间为 15:05–15:59"),
      week: z.boolean(),
      weekTime: z
        .string()
        .regex(/^15:(?:0[5-9]|[1-5][0-9])$/, "周报时间为 15:05–15:59"),
    })
    .strict(),
});
const sessions = new Map<string, number>();
let failed: number[] = [];
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const action = getRouterParam(event, "action"),
    method = getMethod(event);
  const host = getHeader(event, "host") || "";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))
    throw createError({ statusCode: 403, statusMessage: "Local access only" });
  if (
    method === "POST" &&
    (getHeader(event, "origin") !== "http://" + host ||
      !getHeader(event, "content-type")?.startsWith("application/json"))
  )
    throw createError({ statusCode: 403, statusMessage: "Invalid origin" });
  const cookie = getCookie(event, "assistant_session") || "",
    authenticated = (sessions.get(hash(cookie)) ?? 0) > Date.now();
  if (action === "session" && method === "GET") return { authenticated };
  if (action === "login" && method === "POST") {
    failed = failed.filter((t) => Date.now() - t < 60000);
    if (failed.length >= 8)
      throw createError({
        statusCode: 429,
        statusMessage: "Please retry after a minute",
      });
    const credentials = z
      .object({
        user: z.string().trim().min(1).max(60),
        password: z.string().min(8).max(128),
      })
      .strict()
      .safeParse(await readBody(event));
    if (!credentials.success)
      throw createError({
        statusCode: 400,
        message: "请填写用户名和至少 8 位密码",
      });
    const { user, password } = credentials.data;
    const record = get("identity");
    const identity = record ? JSON.parse(record) : null;
    if (
      !identity ||
      !timingSafeEqual(
        scryptSync(password, identity.salt, 64),
        Buffer.from(identity.digest, "hex"),
      ) ||
      identity.user !== user
    ) {
      failed.push(Date.now());
      throw createError({ statusCode: 401, message: "用户名或密码错误" });
    }
    const key = randomBytes(32).toString("hex");
    sessions.set(hash(key), Date.now() + 12 * 3600000);
    setCookie(event, "assistant_session", key, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
      maxAge: 43200,
    });
    return { ok: true };
  }
  const cli =
    !!action &&
    ["status", "start", "pause"].includes(action) &&
    validCli(getHeader(event, "x-guanshi-cli") || "");
  if (!authenticated && !cli)
    throw createError({ statusCode: 401, message: "请登录" });
  if (action === "strategy-lab" && method === "GET")
    return { report: labReport() };
  if (action === "status" && method === "GET") return runtimeStatus();
  if (action === "stock" && method === "GET") {
    const symbol = code.safeParse(getQuery(event).code);
    if (!symbol.success)
      throw createError({ statusCode: 400, message: "请输入沪深主板股票代码" });
    if (book().settings.feed !== "akshare")
      throw createError({
        statusCode: 400,
        message: "请在系统设置中选择 AKShare 免费行情",
      });
    try {
      return await stockDetail(symbol.data);
    } catch {
      throw createError({
        statusCode: 503,
        message: "个股行情暂不可用，请稍后重试",
      });
    }
  }
  if (
    ["paper", "picks", "deliveries"].includes(action || "") &&
    method === "GET"
  ) {
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(100000)
      .safeParse(getQuery(event).page ?? 1);
    if (!page.success)
      throw createError({ statusCode: 400, message: "页码无效" });
    if (action === "picks")
      return pickReport(page.data, getQuery(event).blocked === "1");
    if (action === "deliveries") return deliveryHistory(page.data);
    return paperReport(page.data);
  }
  if (action === "performance" && method === "GET")
    return accountPerformance(book());
  if (action === "ai-review" && method === "GET")
    return { review: latestAiReview() };
  if (action === "state" && method === "GET") {
    const b = book(),
      now = Date.now();
    for (const i of b.ideas)
      if (i.status === "有效" && (i.until < now || !monitor.running))
        i.status = "已失效";
    const account = ledgerView(b.ledger, settledDay());
    return {
      notifications: notificationView(),
      dailyCoach: JSON.parse(get("dailyCoach") || "null"),
      alerts: stockAlerts(),
      book: b,
      account,
      monitor: monitor.view(b, account),
      agentDriver: agentLabel(),
      codex: codexView(b.settings.codex),
      hasToken: !!get("token"),
    };
  }
  if (method !== "POST") throw createError({ statusCode: 405 });
  const body = (await readBody(event)) || {};
  try {
    if (action === "notification-test") return await testNotification();
    if (action === "receipt-alerts") {
      const input = z
        .object({
          code,
          side: z.enum(["buy", "sell"]),
          at: z.iso.datetime({ offset: true }),
        })
        .parse(body);
      return {
        items: receiptAlerts(book().ledger, input.code, input.side, input.at),
      };
    }
    if (action === "notifications") {
      const data = notifications.parse(body);
      transaction(() =>
        saveNotificationSettings(data.version, data.preferences, data.webhook),
      );
      return { ok: true };
    }
    if (action === "logout") {
      sessions.delete(hash(cookie));
      deleteCookie(event, "assistant_session", { path: "/" });
      return { ok: true };
    }
    if (action === "start") {
      enableMonitoring();
      return { ok: true };
    }
    if (action === "plan" || action === "pool-refresh") {
      if (monitor.planning) throw Error("正在分析，请等待本轮完成");
      // 自动选股开关只控制定时换股。交易台的分析请求始终只复核池内股和持仓。
      if (action === "pool-refresh") monitor.requestPlan(true, "手动");
      else monitor.requestPlan(true);
      return { ok: true };
    }
    if (action === "pause") {
      pauseMonitoring();
      return { ok: true };
    }
    if (action === "agent-test") {
      const local = codexView(book().settings.codex);
      if (!local && body.profile !== undefined)
        throw Error("HTTP 驱动无法测试本机模型");
      const profile =
        body.profile === undefined
          ? baseProfile(local?.config)
          : profileSchema.parse(body.profile);
      await testConnection(profile);
      return { ok: true, label: agentLabel(profile) };
    }
    if (action === "ai-review") {
      const b = book();
      const review = await generateAiReview(b, accountPerformance(b));
      return { review };
    }
    if (action === "search") {
      const term = z.string().trim().min(1).max(30).parse(body.term);
      let items = Object.entries(catalog).map(([code, name]) => ({
        code,
        name,
      }));
      if (get("token") && book().settings.feed === "live") {
        const data = await query(
          get("token")!,
          "stock_basic",
          { list_status: "L", market: "主板" },
          "symbol,name",
          3600000,
        );
        items = data
          .map((r) => ({ code: String(r.symbol), name: String(r.name) }))
          .filter((p) => code.safeParse(p.code).success);
      }
      return {
        items: items
          .filter((p) => p.code.includes(term) || p.name.includes(term))
          .slice(0, 20),
      };
    }
    const id = z.uuid().parse(body.requestId),
      fingerprint = hash(action + JSON.stringify(body));
    const past = db
      .prepare("SELECT fingerprint FROM requests WHERE id=?")
      .get(id);
    if (past) {
      if (past.fingerprint !== fingerprint) throw Error("请求编号重复");
      return { ok: true };
    }
    update((b) => {
      if (body.revision !== b.version) throw Error("数据已更新，请刷新后重试");
      const now = new Date().toISOString();
      switch (action) {
        case "confirm-cash": {
          const cash = amount.parse(body.cash);
          const operation = z
            .enum(["入金", "出金", "余额核对"])
            .default("余额核对")
            .parse(body.cashAction);
          const previous = ledgerView(b.ledger, settledDay());
          if (
            (operation === "入金" && Number(cash) <= Number(previous.cash)) ||
            (operation === "出金" && Number(cash) >= Number(previous.cash))
          )
            throw Error("请核对资金方向和金额");
          const account = {
            ...previous,
            cash,
            date: shDay(),
          };
          b.ledger.push({
            id,
            at: now,
            type: "account",
            cashOnly: true,
            ...(operation !== "余额核对"
              ? { cashDelta: new Decimal(cash).minus(previous.cash).toFixed(2) }
              : {}),
            account,
          });
          b.cashConfirmed = true;
          audit(
            b,
            operation + " · 可用现金 " + previous.cash + " → " + cash + " 元",
          );
          break;
        }
        case "auto-budget": {
          b.settings.budget = amount.parse(body.total);
          b.settings.budgetMode = "auto";
          audit(b, "启用自动分配 · 总投入 " + b.settings.budget + " 元");
          break;
        }
        case "account": {
          b.cashConfirmed = true;
          const data = z
            .object({ cash: amount, positions: z.array(position).max(150) })
            .parse(body);
          if (
            new Set(data.positions.map((p) => p.code)).size !==
            data.positions.length
          )
            throw Error("持仓代码重复");
          const account: Account = { ...data, date: shDay() };
          const cashOnly =
            b.ledger.some((e) => e.type === "account") &&
            samePositions(
              ledgerView(b.ledger, settledDay()).positions,
              data.positions,
            );
          b.ledger.push({
            id,
            at: now,
            type: "account",
            account,
            ...(cashOnly ? { cashOnly: true } : {}),
          });
          audit(
            b,
            cashOnly
              ? "余额核对 · 可用现金 " + data.cash + " 元"
              : "手动校正资金及持仓",
          );
          break;
        }
        case "fill": {
          const f = z
            .object({
              code,
              side: z.enum(["buy", "sell"]),
              qty: count.min(1),
              price,
              fee: amount,
              at: z.iso.datetime({ offset: true }),
              idea: z.string().optional(),
              alertId: z.string().min(1).max(200).optional(),
            })
            .parse(body);
          if (Date.parse(f.at) > Date.now() + 1000)
            throw Error("成交时间不能在未来");
          const last =
            b.ledger
              .filter((e) => e.type === "account" && e.cashDelta == null)
              .at(-1) ?? b.ledger.find((e) => e.type === "account");
          if (!last || tradeSecond(f.at) < tradeSecond(last.at))
            throw Error(
              "成交时间须在最近账户快照之后，较早的成交请通过账户校正处理",
            );
          if (f.idea) {
            const i = b.ideas.find((v) => v.id === f.idea);
            if (
              !i ||
              i.code !== f.code ||
              i.side !== f.side ||
              tradeSecond(f.at) < tradeSecond(i.at)
            )
              throw Error("成交与关联建议不匹配");
          }
          validateReceiptAlert(b.ledger, f);
          b.ledger.push({ id, at: f.at, type: "fill", fill: f });
          ledgerView(b.ledger, settledDay());
          audit(b, "登记实际成交 · " + f.code + " · " + f.qty + " 股");
          break;
        }
        case "void": {
          const e = b.ledger.find((e) => e.id === body.id);
          if (!e || e.type !== "fill" || e.void) throw Error("该成交不可撤销");
          e.void = true;
          ledgerView(b.ledger, settledDay());
          audit(b, "撤销误录成交 · " + e.fill.code);
          break;
        }
        case "pool-add": {
          const symbol = code.parse(body.code);
          if (b.pool.some((p) => p.code === symbol))
            throw Error("已在股票池中");
          b.pool.push({
            code: symbol,
            name: z
              .string()
              .max(40)
              .parse(body.name || catalog[symbol] || symbol),
            at: now,
            price: monitor.quotes.find((q) => q.code === symbol)?.price ?? null,
            source: "个人",
            reason: "手动加入",
            watch: "持续跟踪量价和行业变化",
          });
          audit(b, "手动入池 · " + symbol);
          break;
        }
        case "pool-remove": {
          const symbol = code.parse(body.code);
          b.pool = b.pool.filter((p) => p.code !== symbol);
          audit(b, "移出股票池 · " + symbol);
          break;
        }
        case "simple-budget": {
          b.settings.tradeAmount = amount.parse(body.amount);
          b.settings.budgetMode = "simple";
          audit(b, "启用简易预算 · 每次最多 " + b.settings.tradeAmount + " 元");
          break;
        }
        case "codex-settings": {
          if (!codexView())
            throw Error("HTTP 驱动由服务端管理，不使用本机 Codex 设置");
          const config = configSchema.parse(body.codex);
          b.settings.codex = config;
          audit(
            b,
            "更新本机模型 · " +
              profileName(config) +
              (config.intraday
                ? " · 盘中 " + profileName(config.intraday)
                : ""),
          );
          break;
        }
        case "settings": {
          const cfg = settings.parse(body.settings);
          if (cfg.feed === "live" && cfg.analyst === "rules")
            throw Error("规则演示仅用于合成行情");
          if (body.token)
            put("token", z.string().trim().min(3).max(512).parse(body.token));
          if (body.clearToken === true) put("token", "");
          if (monitor.running && cfg.feed === "live" && !get("token"))
            throw Error("请先设置行情令牌");
          b.settings = b.settings.codex
            ? { ...cfg, codex: b.settings.codex }
            : cfg;
          audit(b, "更新策略与数据源配置");
          break;
        }
        case "ignore": {
          const i = b.ideas.find((i) => i.id === body.id);
          if (!i) throw Error("找不到建议");
          i.status = "已忽略";
          audit(b, "忽略建议 · " + i.code);
          break;
        }
        default:
          throw Error("未知操作");
      }
      if (action !== "ignore") expire(b);
      db.prepare("INSERT INTO requests VALUES(?,?)").run(id, fingerprint);
    });
    if (action !== "ignore") {
      cancelPending();
      monitor.reset();
      if (action === "settings") monitor.quotes = [];
      if (
        action === "fill" &&
        body.side === "buy" &&
        body.watchExit === true &&
        book().settings.feed === "akshare"
      )
        enableMonitoring();
    }
    return { ok: true };
  } catch (err) {
    throw createError({
      statusCode: 400,
      message:
        err instanceof z.ZodError
          ? "输入无效：" +
            err.issues.map((i) => i.path.join(".") + " " + i.message).join("，")
          : err instanceof Error
            ? err.message
            : "请求失败",
    });
  }
});
