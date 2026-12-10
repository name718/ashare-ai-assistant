import { alreadyQueued, deliverSignals, enqueueSignal } from "./dichat";
import { get, put, book } from "./storage";
import { enableMonitoring } from "./control";
import { ledgerView } from "#desk/ledger";
import { monitor } from "./engine";
import { exchangeOpen } from "./trading-calendar";
import { scheduledReport } from "./scheduled-reports";
import {
  dueReports,
  reportExpiry,
  tradingClock,
  type ReportKind,
} from "#desk/trading-schedule";

let heartbeat = false,
  reportBusy = false,
  retryAt = 0,
  healthSession = "",
  healthStart = 0;
const titles = { morning: "盘前自检", close: "盘后结算", week: "周度复盘" };
function enabled() {
  return get("monitorEnabled") === "1" && book().settings.feed !== "demo";
}
async function reports(day: string, kinds: ReportKind[]) {
  if (reportBusy || Date.now() < retryAt) return;
  reportBusy = true;
  try {
    for (const kind of kinds) {
      const id = "report/" + day + "/" + kind;
      if (alreadyQueued(id)) continue;
      const expiry = reportExpiry(day, kind),
        minute = tradingClock().minute;
      put("jobStatus", day + " " + titles[kind] + "进行中");
      try {
        const text = await scheduledReport(
          kind,
          day,
          minute >= (kind === "week" ? 940 : 925),
        );
        if (!enabled() || Date.now() >= expiry) break;
        enqueueSignal(id, text, expiry);
        put("jobStatus", day + " " + titles[kind] + "已生成");
      } catch {
        retryAt = Date.now() + 60000;
        put("jobStatus", day + " " + titles[kind] + "等待数据");
      }
    }
  } finally {
    reportBusy = false;
  }
}
export async function tradingHeartbeat() {
  if (heartbeat) return;
  heartbeat = true;
  try {
    const now = Date.now(),
      clock = tradingClock(now),
      kinds = dueReports(now);
    if (!enabled()) {
      healthSession = "";
      return;
    }
    // Prime this month's calendar while online so brief outages do not disable alerts.
    const open = await exchangeOpen(now);
    if (!open) {
      healthSession = "";
      return;
    }
    if (kinds.includes("morning") && !monitor.running) enableMonitoring();
    if (!monitor.running) return;
    if (clock.session) {
      const key = clock.day + clock.session;
      if (key !== healthSession) {
        healthSession = key;
        healthStart =
          clock.minute === (clock.session === "上午" ? 570 : 780)
            ? now + 30000
            : now;
      }
      const b = book();
      const hasTargets =
        b.pool.length > 0 ||
        monitor.quotes.length > 0 ||
        ledgerView(b.ledger).positions.length > 0;
      if (
        hasTargets &&
        now - Math.max(healthStart, monitor.lastGoodPoll) >= 300000
      ) {
        const at = new Date(now).toLocaleTimeString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
        });
        enqueueSignal(
          "health/" + clock.day,
          `**观市 · 行情监控异常**\n${at} 已连续 5 分钟未取得完整的新行情，买卖提醒可能遗漏。请核对券商行情及本机网络。`,
          Date.parse(clock.day + "T16:00:00+08:00"),
        );
      }
    } else healthSession = "";
    if (kinds.length)
      void reports(clock.day, kinds).catch(() => {
        retryAt = Date.now() + 60000;
      });
    // Allow reports and a queued connectivity warning to drain outside auction hours.
    if (clock.minute >= 545 && clock.minute < 960)
      await deliverSignals(!!clock.session);
  } finally {
    heartbeat = false;
  }
}
