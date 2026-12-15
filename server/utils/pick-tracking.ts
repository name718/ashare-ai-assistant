import { db } from "#desk/database";
import {
  evaluatePick,
  pickPeriods,
  type PickPeriod,
  type PickProgress,
  type PickSnapshot,
} from "#desk/pick-tracking";
import { shDay } from "#desk/types";
import { loadDaily } from "./akshare";
import { exchangeOpen, latestClosedDay } from "./trading-calendar";

db.exec(`CREATE TABLE IF NOT EXISTS pick_tracking (
  day TEXT NOT NULL, code TEXT NOT NULL, category TEXT NOT NULL, signal TEXT NOT NULL,
  snapshot TEXT NOT NULL, progress TEXT, nextCheck INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, code, category)
);
CREATE INDEX IF NOT EXISTS pick_due ON pick_tracking(done, nextCheck, day);
-- 旧版已结算的记录没有第 3 日，重新取行情补算，保留原始快照和已核实结果。
UPDATE pick_tracking SET done=0, nextCheck=0
WHERE done=1 AND json_extract(progress,'$.results."3".net') IS NULL;`);

// 跟随预案的 SQLite 事务。同一股票同日同类结论只保留第一条，禁止事后替换参考价。
export function archivePicks(samples: PickSnapshot[]) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO pick_tracking(day,code,category,signal,snapshot) VALUES(?,?,?,?,?)",
  );
  for (const sample of samples) {
    const at = Date.parse(sample.at);
    const quote = Date.parse(sample.quoteAt);
    if (
      !Number.isFinite(at) ||
      !Number.isFinite(quote) ||
      quote > at ||
      !Number.isFinite(sample.price) ||
      !(sample.price > 0)
    )
      continue;
    insert.run(
      shDay(at),
      sample.code,
      sample.group,
      sample.signal,
      JSON.stringify(sample),
    );
  }
}

async function closedSessions(day: string, through: string) {
  const result: string[] = [];
  let noon = Date.parse(day + "T12:00:00+08:00");
  while (result.length < 10) {
    noon += 86400000;
    if (shDay(noon) > through) break;
    const open = await exchangeOpen(noon);
    if (open == null) return null;
    if (open) result.push(shDay(noon));
  }
  return result;
}

let checking = false;
let nextAttempt = 0;

export async function refreshPickResults() {
  const now = Date.now();
  if (checking || now < nextAttempt) return;
  checking = true;
  nextAttempt = now + 60000;
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM pick_tracking WHERE done=0 AND nextCheck<=? AND day<? LIMIT 1",
        )
        .get(now, shDay(now))
    )
      return;
    const through = await latestClosedDay(now);
    if (!through) return;
    // 每次只处理少量代码，不挤占持仓轮询。相同代码的多条记录只取一次完整日线。
    const codes = db
      .prepare(
        "SELECT code FROM pick_tracking WHERE done=0 AND day<? AND nextCheck<=? GROUP BY code ORDER BY MIN(nextCheck),MIN(day),code LIMIT 4",
      )
      .all(through, now);
    const due = db.prepare(
      "SELECT rowid,day,snapshot,progress FROM pick_tracking WHERE done=0 AND code=? AND day<? AND nextCheck<=?",
    );
    const save = db.prepare(
      "UPDATE pick_tracking SET progress=?,nextCheck=?,done=? WHERE rowid=? AND done=0",
    );
    const calendar = new Map<string, string[] | null>();
    for (const item of codes) {
      const code = String(item.code);
      const rows = due.all(code, through, now).map((row) => ({
        rowid: row.rowid,
        day: row.day,
        progress: row.progress,
        sample: JSON.parse(String(row.snapshot)) as PickSnapshot,
      }));
      if (!rows.length) continue;
      // 盘前选股的行情基准在前一交易日，有时跨长假，须包含报价日。
      const firstQuote = Math.min(
        ...rows.map((r) => Date.parse(r.sample.quoteAt)),
      );
      const { raw, adjusted } = await loadDaily(
        code,
        through,
        through,
        shDay(firstQuote),
        through,
      ).catch(() => ({ raw: [], adjusted: [] }));
      for (const row of rows) {
        const day = String(row.day);
        if (!calendar.has(day))
          calendar.set(day, await closedSessions(day, through));
        const sessions = calendar.get(day);
        if (!sessions?.length) {
          db.prepare("UPDATE pick_tracking SET nextCheck=? WHERE rowid=?").run(
            now + 900000,
            row.rowid!,
          );
          continue;
        }
        const sample = row.sample;
        const progress = evaluatePick(sample, sessions, raw, adjusted, now);
        const previous = row.progress
          ? (JSON.parse(String(row.progress)) as PickProgress)
          : null;
        if (previous && previous.observed > progress.observed) {
          // 一次上游失败不能抹去已经核实的观察值。
          progress.observed = previous.observed;
          progress.results = { ...progress.results, ...previous.results };
          progress.adverse = previous.adverse;
        }
        const done = pickPeriods.every(
          (period) => progress.results[period] != null,
        );
        if (done) delete progress.missing;
        const retry = progress.missing
          ? now +
            (now - Date.parse(sample.at) > 40 * 86400000
              ? 86400000
              : 30 * 60000)
          : Date.parse(shDay(now) + "T15:10:00+08:00") +
            (through === shDay(now) ? 86400000 : 0);
        save.run(
          JSON.stringify(progress),
          Math.max(now + 300000, retry),
          Number(done),
          row.rowid!,
        );
      }
    }
  } finally {
    checking = false;
  }
}

// 旧版本只保存了文字结论，按原文单列，避免拿今天的规则倒推历史。
const tracked = `WITH tracked AS (
  SELECT rowid AS seq, day, category, signal, snapshot, progress,
    CASE
      WHEN json_extract(snapshot,'$.decision')='买入预案' THEN NULL
      WHEN length(json_extract(snapshot,'$.blockedBy'))>0 THEN json_extract(snapshot,'$.blockedBy')
      WHEN category='AI 否决' THEN '旧记录 · AI 否决'
      WHEN category='弱市观察' THEN '旧记录 · 弱市观察'
      WHEN category='规则筛除' THEN '旧记录 · ' || COALESCE(NULLIF(json_extract(snapshot,'$.reason'),''),'规则筛除')
    END AS blocker
  FROM pick_tracking
)`;

type PeriodStats = { count: number; mean: number | null; positive: number };
// 未到期和缺行情的记录留在 total 中，不进入收益均值和盈利样本的分母。
const metrics = pickPeriods
  .map((n) => {
    const net = `json_extract(progress,'$.results."${n}".net')`;
    return `COUNT(${net}) n${n}, AVG(${net}) mean${n}, SUM(CASE WHEN ${net}>0 THEN 1 ELSE 0 END) positive${n}`;
  })
  .join(",");

export function pickReport(page = 1, blockedOnly = false) {
  const pageSize = 12;
  const filter = blockedOnly ? "WHERE blocker IS NOT NULL" : "";
  const records = db
    .prepare(
      `${tracked} SELECT snapshot,progress,blocker FROM tracked ${filter} ORDER BY day DESC,seq DESC LIMIT ? OFFSET ?`,
    )
    .all(pageSize, (page - 1) * pageSize)
    .map((row) => ({
      ...(JSON.parse(String(row.snapshot)) as PickSnapshot),
      blocker: row.blocker == null ? null : String(row.blocker),
      progress: row.progress
        ? (JSON.parse(String(row.progress)) as PickProgress)
        : null,
    }));
  function summary(group: "category" | "signal" | "blocker") {
    return db
      .prepare(
        `${tracked} SELECT ${group} label, COUNT(*) total, ${metrics}
         FROM tracked ${group === "blocker" ? "WHERE blocker IS NOT NULL" : filter}
         GROUP BY ${group} ORDER BY COUNT(*) DESC,label`,
      )
      .all()
      .map((row) => {
        const periods = {} as Record<PickPeriod, PeriodStats>;
        for (const n of pickPeriods) {
          const mean = row["mean" + n];
          periods[n] = {
            count: Number(row["n" + n]),
            mean: mean == null ? null : Number(mean),
            positive: Number(row["positive" + n]),
          };
        }
        return {
          label: String(row.label),
          total: Number(row.total),
          ...periods[5],
          periods,
        };
      });
  }
  const groups = summary("category");
  const reasons = summary("blocker");
  return {
    total: groups.reduce((sum, row) => sum + row.total, 0),
    blocked: reasons.reduce((sum, row) => sum + row.total, 0),
    reasons,
    pageSize,
    records,
    groups,
    signals: summary("signal"),
  };
}
