import { intradayBrief } from "./intraday-brief";
import { refreshPickResults } from "./pick-tracking";
import {
  alreadyQueued,
  deliverSignals,
  enqueueSignal,
  notificationState,
  notificationPreferences,
  intradayReportId,
  recordRecovery,
  setCalendarStatus,
} from "./dichat";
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
let lastActiveBeat: number | undefined,
  resumeDay = "",
  briefBusy = false,
  briefRetry = 0;
async function sendResumeBrief(day: string, session: string, id: string) {
  if (
    !notificationPreferences().intraday ||
    briefBusy ||
    Date.now() < briefRetry ||
    alreadyQueued(id) ||
    !notificationState().configured
  )
    return;
  briefBusy = true;
  try {
    put("jobStatus", day + " 正在分析盘中机会");
    const brief = await intradayBrief(),
      end = tradingClock();
    if (
      !notificationPreferences().intraday ||
      !enabled() ||
      !monitor.running ||
      end.day !== day ||
      end.session !== session
    )
      return;
    if (Date.now() + 5000 >= brief.expires) {
      briefRetry = Date.now() + 10000;
      return;
    }
    const text = id.endsWith("/recovery")
      ? brief.text.replace("盘中开机简报", "行情恢复后重新分析")
      : brief.text;
    enqueueSignal(id, text, brief.expires);
    put("jobStatus", day + " 盘中开机简报已生成");
  } catch {
    briefRetry = Date.now() + 60000;
    put("jobStatus", day + " 盘中简报等待复核");
  } finally {
    briefBusy = false;
  }
}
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
      if (
        !dueReports(Date.now(), notificationPreferences()).includes(kind) ||
        alreadyQueued(id)
      )
        continue;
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
        if (!dueReports(Date.now(), notificationPreferences()).includes(kind))
          continue;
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
      prefs = notificationPreferences(),
      kinds = dueReports(now, prefs);
    if (!enabled()) {
      setCalendarStatus(undefined);
      healthSession = "";
      lastActiveBeat = undefined;
      resumeDay = "";
      return;
    }
    if (
      (clock.session || (clock.minute >= 690 && clock.minute < 780)) &&
      (lastActiveBeat === undefined || now - lastActiveBeat >= 300000)
    )
      resumeDay = clock.day;
    lastActiveBeat = now;
    // Prime this month's calendar while online so brief outages do not disable alerts.
    const open = await exchangeOpen(now);
    setCalendarStatus(open);
    if (!open) {
      healthSession = "";
      if (
        open == null &&
        clock.session &&
        prefs.health &&
        monitor.running &&
        enabled()
      ) {
        enqueueSignal(
          "health/" + clock.day + "/calendar",
          "**观市 · 交易日历待确认**\n暂时无法确认今天是否开市，盯盘检查已暂停。后台会自动重试。",
          Date.now() + 300000,
        );
        await deliverSignals(false, false, true);
      }
      return;
    }
    if (kinds.includes("morning") && !monitor.running) enableMonitoring();
    if (!monitor.running) return;
    monitor.requestDailyPool();
    monitor.requestPendingPool(now);
    if (book().settings.feed === "akshare")
      void refreshPickResults().catch(() =>
        console.error("候选跟踪暂时无法更新"),
      );
    if (clock.session) {
      // A late login during lunch can also miss the entire pre-market window.
      const onWake =
        resumeDay === clock.day ||
        (prefs.morning && !alreadyQueued("report/" + clock.day + "/morning"));
      const briefId = intradayReportId(clock.day, onWake, monitor.lastGoodPoll);
      if (briefId) void sendResumeBrief(clock.day, clock.session, briefId);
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
      if (hasTargets && prefs.health && now - monitor.lastGoodPoll < 300000)
        recordRecovery(clock.day, monitor.lastGoodPoll);
      if (
        prefs.health &&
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
    if (clock.minute >= 540 && clock.minute < 960)
      await deliverSignals(!!clock.session);
    else if (clock.minute >= 960) await deliverSignals(false, true);
  } finally {
    heartbeat = false;
  }
}
