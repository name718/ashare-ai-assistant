export const notificationDefaults = {
  morning: true,
  morningTime: "09:05",
  intraday: true,
  buy: true,
  sell: true,
  health: true,
  poolRetry: true,
  close: true,
  closeTime: "15:15",
  week: true,
  weekTime: "15:30",
};
export type NotificationSettings = typeof notificationDefaults;
export type NotificationView = {
  settings: NotificationSettings;
  version: number;
  configured: boolean;
  calendar?: "unknown" | "open" | "closed";
};
export type DeliveryRecord = {
  id: string;
  title: string;
  status: string;
  queuedAt: number | null;
  attemptedAt: number | null;
  sentAt: number | null;
  expires: number;
  nextRetry: number | null;
  attempts: number;
  reason: string;
};
export type DeliveryHistory = {
  total: number;
  pageSize: number;
  records: DeliveryRecord[];
};
export function minutesAt(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours! * 60 + minutes!;
}
