import type { SessionRange } from "./daily-plan";
export type Side = "buy" | "sell";
export type Position = {
  code: string;
  shares: number;
  available: number;
  cost: string;
};
export type Account = { cash: string; positions: Position[]; date: string };
export type Fill = {
  code: string;
  side: Side;
  qty: number;
  price: string;
  fee: string;
  at: string;
  idea?: string;
  alertId?: string;
};
export type Entry =
  | {
      id: string;
      at: string;
      type: "account";
      cashOnly?: boolean;
      cashDelta?: string;
      account: Account;
    }
  | { id: string; at: string; type: "fill"; fill: Fill; void?: boolean };
export type PoolItem = {
  defensive?: boolean;
  code: string;
  name: string;
  source: "个人" | "Codex" | "规则演示" | "研究规则";
  at: string;
  reason: string;
  watch: string;
  price: number | null;
};
export type Candle = {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  amount?: number;
};
export type Story = {
  title: string;
  at: string;
  url: string;
  excerpt?: string;
};
export const dailySources = ["腾讯日线", "新浪日线", "东方财富日线"] as const;
export type DailySource = (typeof dailySources)[number];
export type Quote = {
  code: string;
  name: string;
  at: string;
  price: number;
  livePrice?: number;
  liveAt?: string;
  spotSource?: string;
  prev: number | null;
  barSource?: string;
  dailyAmount?: number;
  dailySource?: DailySource | "分钟汇总";
  holdingStops?: number[];
  protectionLevels?: { price: number; qty: number }[];
  protectionQty?: number;
  indicatorDay?: string | null;
  basis?: SessionRange;
  previousDay?: string;
  bars: Candle[];
  ma: number | null;
  atr: number | null;
  mom20?: number | null;
  rvol: number | null;
  relative: number | null;
  industry: string;
  news: Story[];
  warnings: string[];
};
export type Idea = {
  id: string;
  code: string;
  side: Side | "watch";
  qty: number;
  reason: string;
  trigger: string;
  low: number;
  high: number;
  quoteAt: string;
  at: string;
  until: number;
  status: string;
  evidence: string;
  source: string;
};
export type Settings = {
  codex?: import("./codex").CodexConfig;
  hideReportAmounts?: boolean;
  budgetMode?: "auto" | "simple" | "custom";
  tradeAmount?: string;
  riskLimit?: string;
  budget: string;
  single: string;
  perStock: string;
  interval: number;
  poolCap: number;
  autoPool: boolean;
  universe: string[];
  feed: "demo" | "live" | "akshare";
  analyst: "rules" | "codex";
};
export type Book = {
  cashConfirmed?: boolean;
  version: number;
  ledger: Entry[];
  pool: PoolItem[];
  ideas: Idea[];
  settings: Settings;
  audit: { at: string; text: string }[];
};
export const defaults: Settings = {
  budgetMode: "auto",
  budget: "100000",
  single: "3000",
  perStock: "15000",
  interval: 15,
  poolCap: 5,
  autoPool: false,
  universe: ["600999", "600000", "000001", "600036", "000333", "600519"],
  feed: "demo",
  analyst: "codex",
};
export const catalog: Record<string, string> = {
  "601000": "唐山港",
  "600999": "招商证券",
  "600000": "浦发银行",
  "000001": "平安银行",
  "600036": "招商银行",
  "000333": "美的集团",
  "600519": "贵州茅台",
  "601318": "中国平安",
  "600030": "中信证券",
  "600276": "恒瑞医药",
  "000858": "五粮液",
};
export const shDay = (at = Date.now()) =>
  new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
