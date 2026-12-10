import { formatIntradayBrief } from "#desk/intraday-brief";
import { ledgerView } from "#desk/ledger";
import { monitor } from "./engine";
import { book, settledDay } from "./storage";
import { akshareQuotes } from "./akshare";
import { currentPlan, planKey } from "./daily-plan";

export async function intradayBrief() {
  const start = Date.now();
  if (book().settings.feed === "akshare") await monitor.requestPlan(true);
  else await monitor.refreshLiveBrief();
  const b = book(),
    account = ledgerView(b.ledger, settledDay());
  const plan = currentPlan();
  const codes = new Set([
    ...b.pool.map((p) => p.code),
    ...account.positions.map((p) => p.code),
    ...(plan?.buys || []).map((p) => p.code),
  ]);
  const quotes =
    b.settings.feed === "akshare" && codes.size
      ? await akshareQuotes([...codes]).catch(() => [])
      : monitor.quotes;
  const view = monitor.view(b, account, quotes);
  if (book().version !== b.version) throw Error("账户已更新，等待重新复核");
  if (
    b.settings.feed !== "akshare" ||
    monitor.planMessage !== "预案已更新" ||
    !plan ||
    plan.key !== planKey(b) ||
    Date.parse(plan.generated) < start - 1000
  )
    view.plan = null;
  return formatIntradayBrief({ book: b, account, monitor: view });
}
