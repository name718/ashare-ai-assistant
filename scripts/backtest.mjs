import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { runBacktest } from "../shared/backtest.ts";

// Representative liquid A-share mainboard basket across sectors (consumer, finance, tech, energy, pharma, industrials).
const DEFAULT_CODES = [
  "600519",
  "000858",
  "601318",
  "600036",
  "000333",
  "000651",
  "601899",
  "600900",
  "601088",
  "600276",
  "002594",
  "601012",
  "600030",
  "601166",
  "002415",
  "600309",
  "600887",
  "601668",
  "000001",
  "600028",
];

function parseArgs(argv) {
  let days = 730;
  let capital = 10000;
  let codes = DEFAULT_CODES;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--days" && argv[i + 1]) days = Number(argv[++i]);
    else if (arg === "--capital" && argv[i + 1]) capital = Number(argv[++i]);
    else if (arg === "--codes" && argv[i + 1])
      codes = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  }
  return { days, capital, codes };
}

const { days, capital, codes } = parseArgs(process.argv.slice(2));
const python =
  process.env.AKSHARE_PYTHON || resolve(".venv-akshare/bin/python");
const script = resolve("scripts/akshare_backtest_data.py");

console.log(
  `正在拉取/读取缓存：近 ${days} 天沪深 300 与 ${codes.length} 只主板样本（初始资金 ¥${capital}）...`,
);
const stdout = execFileSync(python, [script, String(days), ...codes], {
  maxBuffer: 64 * 1024 * 1024,
  encoding: "utf8",
  env: { ...process.env, TQDM_DISABLE: "1" },
});
const data = JSON.parse(stdout);
const loaded = Object.keys(data.stocks).length;
if (!loaded) {
  console.error("未能获取任何股票历史数据，请检查网络或 AKShare 环境。");
  process.exit(1);
}

const scenarios = [
  { label: "0. 当前基准 (2.0×ATR)", config: { atrMultiple: 2.0 } },
  {
    label: "1. + 防追高(乖离≤8% + 高开≤3%)",
    config: { atrMultiple: 2.0, maxMaDeviationPct: 8, maxGapPct: 3 },
  },
  {
    label: "2. + 风险调整动量 + 跑赢沪深300",
    config: {
      atrMultiple: 2.0,
      riskAdjustedRank: true,
      requireOutperformIndex: true,
    },
  },
  {
    label: "3. + 浮盈分级收紧保护线",
    config: { atrMultiple: 2.0, profitTighten: true },
  },
  {
    label: "4. + 时间止损(8天不涨换股)",
    config: { atrMultiple: 2.0, timeStopDays: 8 },
  },
  {
    label: "5. 组合A (防追高+风调动量+分级锁利)",
    config: {
      atrMultiple: 2.0,
      maxMaDeviationPct: 8,
      maxGapPct: 3,
      riskAdjustedRank: true,
      requireOutperformIndex: true,
      profitTighten: true,
    },
  },
  {
    label: "6. 组合B (组合A + 1.5×ATR)",
    config: {
      atrMultiple: 1.5,
      maxMaDeviationPct: 8,
      maxGapPct: 3,
      riskAdjustedRank: true,
      requireOutperformIndex: true,
      profitTighten: true,
    },
  },
  {
    label: "7. 组合C (组合A + 时间止损8天)",
    config: {
      atrMultiple: 2.0,
      maxMaDeviationPct: 8,
      maxGapPct: 3,
      riskAdjustedRank: true,
      requireOutperformIndex: true,
      profitTighten: true,
      timeStopDays: 8,
    },
  },
];

const rows = scenarios.map((sc) => {
  const r = runBacktest(data.index, data.stocks, {
    initialCash: capital,
    ...sc.config,
  });
  return { label: sc.label, r };
});

const first = rows[0].r;
console.log(
  `\n回测区间：${first.startDay} 至 ${first.endDay}（共 ${first.tradingDays} 个交易日：大盘强 ${first.strongDays} 天 / 偏弱空仓观察 ${first.weakDays} 天）`,
);
console.log(
  `有效样本股：${loaded}/${codes.length} 只 | 同期沪深 300：${first.benchmarkReturnPct >= 0 ? "+" : ""}${first.benchmarkReturnPct}%（最大回撤 ${first.benchmarkDrawdownPct}%）\n`,
);

console.log(
  "| 策略参数 | 总收益 | 超额收益 | 最大回撤 | 已平笔数 | 胜率 | 盈亏比 | 最长连亏 | 总费用 |",
);
console.log("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const { label, r } of rows) {
  const pct = (v) =>
    v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%";
  console.log(
    `| ${label} | ${pct(r.totalReturnPct)} | ${pct(r.excessReturnPct)} | ${r.maxDrawdownPct.toFixed(2)}% | ${r.closedTrades} | ${r.winRatePct == null ? "—" : r.winRatePct.toFixed(1) + "%"} | ${r.profitLossRatio == null ? "—" : r.profitLossRatio.toFixed(2)} | ${r.maxConsecutiveLosses} 笔 | ¥${r.totalFees.toFixed(0)} |`,
  );
}
console.log(
  "\n日线模拟按开盘价或当日可达区间的中点成交，扣除双边费用，考虑 T+1 与跳空。盘中五分钟确认、个性化风险限额和 AI 复核未纳入，固定股票样本存在幸存者偏差。",
);
