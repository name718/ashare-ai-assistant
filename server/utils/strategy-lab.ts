import { db } from "#desk/database";
import {
  advanceLab,
  patterns,
  type LabEvent,
  type LabInput,
  type LabState,
} from "#desk/strategy-lab";

db.exec(`
CREATE TABLE IF NOT EXISTS strategy_lab_state (
  id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS strategy_lab_event (
  at INTEGER NOT NULL, lane TEXT NOT NULL, code TEXT NOT NULL, action TEXT NOT NULL,
  pattern TEXT NOT NULL, net REAL, detail TEXT NOT NULL,
  PRIMARY KEY(at,lane,code,action)
);`);

function readState(): LabState | undefined {
  const row = db
    .prepare("SELECT data FROM strategy_lab_state WHERE id=1")
    .get();
  if (row) return JSON.parse(String(row.data)) as LabState;
}

// 模拟持仓从正式名单移出后仍需估值和止损，不把它们写回股票池。
export function labCodes() {
  const state = readState();
  return [
    ...new Set(
      state?.wallets.flatMap((w) => [
        ...w.positions.map((p) => p.code),
        ...(w.pending ? [w.pending.code] : []),
      ]),
    ),
  ];
}

export function observeLab(input: LabInput) {
  db.exec("SAVEPOINT observe_lab");
  try {
    const next = advanceLab(readState(), input);
    if (next) {
      const insert = db.prepare(
        "INSERT INTO strategy_lab_event(at,lane,code,action,pattern,net,detail) VALUES (?,?,?,?,?,?,?)",
      );
      for (const e of next.events)
        insert.run(
          e.at,
          e.group,
          e.code,
          e.action,
          e.pattern,
          e.net ?? null,
          JSON.stringify(e),
        );
      db.prepare(
        "INSERT INTO strategy_lab_state(id,data) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      ).run(JSON.stringify(next.state));
    }
    db.exec("RELEASE observe_lab");
  } catch (e) {
    db.exec("ROLLBACK TO observe_lab; RELEASE observe_lab");
    throw e;
  }
}

export function labReport() {
  const state = readState();
  if (!state) return null;
  const stats = db
    .prepare(
      `
    SELECT lane,pattern,SUM(action='待买') signals,SUM(action='买入') buys,
    COUNT(net) closed,SUM(net>0) wins, AVG(net) average
    FROM strategy_lab_event GROUP BY lane,pattern`,
    )
    .all();
  return {
    start: state.start,
    through: state.through,
    valuedAt: state.valuedAt,
    sessions: state.sessions,
    groups: state.wallets.map((w) => ({
      group: w.group,
      earnings: (w.equity / state.capital - 1) * 100,
      drawdown: w.drawdown,
      orders: w.orders,
      positions: w.positions.map(
        ({ name, code, qty, pattern, opened, days, exit }) => ({
          name,
          code,
          qty,
          pattern,
          opened,
          days,
          exit: exit?.reason,
        }),
      ),
      status: w.status,
      stats: patterns
        .filter((pattern) => w.group === "多策略" || pattern === "突破")
        .map((pattern) => {
          const row = stats.find(
            (s) => s.lane === w.group && s.pattern === pattern,
          );
          return {
            pattern,
            signals: Number(row?.signals ?? 0),
            buys: Number(row?.buys ?? 0),
            closed: Number(row?.closed ?? 0),
            wins: Number(row?.wins ?? 0),
            average: row?.average == null ? null : Number(row.average),
          };
        }),
    })),
    events: db
      .prepare(
        "SELECT detail FROM strategy_lab_event ORDER BY at DESC,rowid DESC LIMIT 24",
      )
      .all()
      .map((row) => JSON.parse(String(row.detail)) as LabEvent),
  };
}
