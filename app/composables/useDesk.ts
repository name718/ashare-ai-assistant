import type { NotificationView } from "../../shared/notification-settings";
import type { StockAlert } from "../../server/utils/stock-detail";
import type { DailyPlan } from "../../shared/daily-plan";
import type { Account, Book, Quote } from "../../shared/types";
export type View = {
  notifications: NotificationView;
  alerts: StockAlert[];
  account: Account;
  book: Book;
  agentDriver: string;
  hasToken: boolean;
  monitor: {
    plan: DailyPlan | null;
    planning: boolean;
    refreshingPool: boolean;
    planMessage: string;
    scanMessage: string;
    poolRefreshStatus?: string;
    running: boolean;
    analyzing: boolean;
    message: string;
    quotes: Quote[];
    lastPoll: string;
    lastAnalysis: string;
  };
};
export const fmt = (v: number | string) =>
  Number(v).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export const stamp = (s: string) =>
  s
    ? new Date(s).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
export function useDesk() {
  const state = useState<View | null>("desk", () => null),
    notice = useState("notice", () => ""),
    busy = useState("busy", () => false);
  const refresh = async () => {
    state.value = await $fetch<View>("/api/state");
  };
  async function send(action: string, payload: Record<string, unknown> = {}) {
    if (busy.value) return false;
    busy.value = true;
    notice.value = "";
    try {
      await $fetch("/api/" + action, {
        method: "POST",
        body: {
          requestId: crypto.randomUUID(),
          revision: state.value?.book.version,
          ...payload,
        },
      });
      await refresh();
      return true;
    } catch (e: any) {
      notice.value = e.data?.message || e.message;
      try {
        await refresh();
      } catch {}
      return false;
    } finally {
      busy.value = false;
    }
  }
  return { state, notice, busy, refresh, send };
}
