import { protectionLine, riskSessions } from "#desk/stock-risk";
import { shDay, type Entry, type Quote } from "#desk/types";
import { tradeSecond } from "#desk/ledger";
import type { Mark } from "./performance";

export function estimate(history: Record<string, Mark>, through: string) {
  const changes = Object.entries(history)
    .filter(
      ([day, m]) =>
        day <= through &&
        m.time.endsWith("15:00:00") &&
        m.price > 0 &&
        Number(m.prev) > 0,
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-20)
    .map(([, m]) => 100 * (m.price / m.prev! - 1))
    .sort((a, b) => a - b);
  if (changes.length < 12) return null;
  const quantile = (q: number) => {
    const i = q * (changes.length - 1),
      lo = Math.floor(i),
      hi = Math.ceil(i);
    return changes[lo]! + (changes[hi]! - changes[lo]!) * (i - lo);
  };
  return {
    count: changes.length,
    lower: quantile(0.25),
    upper: quantile(0.75),
  };
}
type Lot = {
  id: string;
  day: string;
  qty: number;
  price: string;
  initial: boolean;
};
export function remainingLots(entries: Entry[], code: string) {
  let lots: Lot[] = [];
  for (const e of [...entries].sort(
    (a, b) => tradeSecond(a.at) - tradeSecond(b.at),
  )) {
    const day = shDay(Date.parse(e.at));
    if (e.type === "account") {
      if (e.cashOnly) continue;
      const p = e.account.positions.find((p) => p.code === code);
      lots = p
        ? [{ id: e.id, day, qty: p.shares, price: p.cost, initial: true }]
        : [];
    } else if (!e.void && e.fill.code === code) {
      const f = e.fill;
      if (f.side === "buy")
        lots.push({
          id: e.id,
          day,
          qty: f.qty,
          price: f.price,
          initial: false,
        });
      else {
        let sold = f.qty;
        for (const l of lots) {
          const n = Math.min(l.qty, sold);
          l.qty -= n;
          sold -= n;
          if (!sold) break;
        }
        lots = lots.filter((l) => l.qty > 0);
      }
    }
  }
  return lots;
}
export function sellReferences(
  entries: Entry[],
  q: Quote,
  history: Record<string, Mark>,
  available: number,
  now = Date.now(),
) {
  const quoteDay = shDay(Date.parse(q.at)),
    today = shDay(now);
  let balance = available;
  const lots = remainingLots(entries, q.code);
  const sessions = riskSessions(history, quoteDay, q.indicatorDay);
  const last = q.bars.at(-1);
  const age = now - Date.parse(q.at);
  const fresh =
    quoteDay === today &&
    age >= 0 &&
    age < 360000 &&
    !!last?.v &&
    !q.warnings.length;
  return lots.map((lot) => {
    // 当日收盘形成的保护线从下一交易日使用，避免用同一根 K 线触发自己。
    const prior = sessions.filter((s) => s.day < quoteDay && s.atr != null);
    const protection = (rows: typeof sessions) => {
      const base =
        rows.filter((s) => s.day < lot.day).at(-1) ??
        rows.find((s) => s.day >= lot.day);
      if (!base?.atr) return { line: null as number | null, multiple: 2 };
      const entryFactor =
        sessions.filter((s) => s.day <= lot.day).at(-1)?.factor ?? base.factor;
      const entryCost = Number(lot.price) * entryFactor;
      let line = protectionLine(entryCost, base.atr, 2);
      let activeMultiple = 2;
      for (const s of rows) {
        if (s.day < lot.day || !s.atr) continue;
        const ratio = entryCost > 0 ? s.close / entryCost : 0;
        const mult = ratio >= 1.2 - 1e-9 ? 1.2 : ratio >= 1.1 - 1e-9 ? 1.5 : 2;
        const trailing = protectionLine(s.close, s.atr, mult);
        if (trailing != null && (line == null || trailing > line)) {
          line = trailing;
          activeMultiple = mult;
        }
      }
      return { line, multiple: activeMultiple };
    };
    const priorProt = protection(prior);
    const nextProt = protection(sessions.filter((s) => s.atr != null));
    const target = priorProt.line;
    const nextLine = nextProt.line;
    const atrMultiple = nextProt.multiple;
    const eligible = lot.initial || lot.day < today;
    const tradable = eligible ? Math.min(lot.qty, balance) : 0;
    balance -= tradable;
    const reached =
      fresh && target != null && q.price <= target && tradable > 0;
    return {
      ...lot,
      target,
      nextLine,
      atrMultiple,
      planned: lot.qty,
      tradable,
      reached,
    };
  });
}

// 盘口和提醒共用本交易日生效的保护线。同价批次合并，保留各档可卖股数。
export function holdingProtection(exits: ReturnType<typeof sellReferences>) {
  const quantities = new Map<number, number>();
  let protectionQty = 0;
  for (const x of exits) {
    if (x.target == null) continue;
    quantities.set(x.target, (quantities.get(x.target) ?? 0) + x.tradable);
    if (x.reached) protectionQty += x.tradable;
  }
  // 分笔成交先合并再按整手计算。高档不足一手的余量顺延，全部平仓才允许剩余零股。
  const total = exits.reduce((n, lot) => n + lot.qty, 0);
  const orderQty = (n: number) => (n === total ? n : Math.floor(n / 100) * 100);
  let sum = 0;
  const protectionLevels = [...quantities]
    .sort(([a], [b]) => b - a)
    .map(([price, shares]) => {
      const previous = orderQty(sum);
      sum += shares;
      return { price, qty: orderQty(sum) - previous };
    });
  return {
    protectionLevels,
    holdingStops: protectionLevels.map((level) => level.price),
    protectionQty: orderQty(protectionQty),
  };
}
