export type PoolRun = "手动" | "自动" | "补刷";

export type PoolRefreshFeedback = {
  at: string;
  run: PoolRun;
  scanned: number;
  mainboard: number;
  screened: number;
  added: number;
  removed: number;
  pendingExisting?: number;
  defensiveCount?: number;
  market?: { day: string; close: number; ma: number };
  potential?: { code: string; name: string; industry: string }[];
  // 旧版本未记录下列数据。新候选不含已有持仓、手动股或原 AI 名单。
  newCandidates?: number;
  aiReviewedNew?: number;
  qualifiedNew?: number;
  reasons?: { reason: string; count: number }[];
};
