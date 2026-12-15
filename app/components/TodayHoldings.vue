<script setup lang="ts">
import { ElButton } from "element-plus";
import { catalog } from "../../shared/types";
import { estimateSellBreakEven } from "../../shared/trade-fees";
import { marketOpen } from "../../shared/trading-schedule";
import { useDesk, fmt, stamp } from "../composables/useDesk";

const emit = defineEmits<{ stock: [code: string]; history: [] }>();
const { state, connected, now } = useDesk();
const view = computed(() => state.value!);
const inSession = computed(
  () =>
    marketOpen(now.value) && view.value.notifications?.calendar !== "closed",
);
const rows = computed(() =>
  view.value.account.positions.map((p) => {
    const q = view.value.monitor.quotes.find((item) => item.code === p.code);
    const time = q?.livePrice && q.liveAt ? q.liveAt : q?.at;
    const age = now.value - Date.parse(q?.at ?? "");
    const stale =
      !connected.value ||
      !q ||
      q.warnings.length > 0 ||
      (inSession.value && !(age >= 0 && age < 360000));
    const levels = q?.protectionLevels ?? [];
    const level = levels.find((l) => l.qty > 0) ?? levels[0];
    return {
      ...p,
      name:
        q?.name ||
        view.value.book.pool.find((x) => x.code === p.code)?.name ||
        catalog[p.code] ||
        p.code,
      price: q?.livePrice ?? q?.price,
      time: time ? stamp(time) : "",
      stale,
      level,
      extra: levels.length > 1,
      breakEven: estimateSellBreakEven(p.cost, p.shares),
    };
  }),
);
const health = computed(() => {
  const { monitor: m, notifications: n } = view.value;
  if (!connected.value) return "连接中断，保留上次数据";
  if (!m.running) return "监控已暂停";
  if (!inSession.value) return "非盯盘时段 · 最近行情回看";
  if (n?.calendar === "unknown") return "交易日历待核对";
  if (!m.lastPoll) return "等待首次行情";
  if (m.missingCodes?.length) return m.missingCodes.length + " 只行情待更新";
  if (!m.lastGoodPoll || now.value - m.lastGoodPoll >= 360000)
    return "尚未取得完整有效行情";
  return (
    "最近完整检查 " +
    stamp(new Date(m.lastGoodPoll).toISOString()).split(" ").at(-1)
  );
});
const notify = computed(() => {
  const n = view.value.notifications;
  if (!n?.configured) return "滴聊未配置";
  return n.settings.buy && n.settings.sell
    ? "滴聊通知记录"
    : n.settings.buy
      ? "卖出提醒已关"
      : n.settings.sell
        ? "买入提醒已关"
        : "买卖提醒已关";
});
</script>
<template>
  <div class="glance">
    <div class="position" v-for="p in rows" :key="p.code">
      <div>
        <ElButton link type="primary" @click="emit('stock', p.code)"
          >{{ p.name }} ›</ElButton
        >
        <small>持有 {{ p.shares }} · 可卖 {{ p.available }} 股</small>
      </div>
      <div>
        <small>{{ p.stale ? "待更新" : "最近价" }} {{ p.time }}</small
        ><strong>{{ p.price ? "¥" + fmt(p.price) : "—" }}</strong>
      </div>
      <div>
        <small>全卖回本估价 · 含费</small
        ><strong>{{ p.breakEven ? "¥" + fmt(p.breakEven) : "待核对" }}</strong>
      </div>
      <div>
        <small>持仓保护线{{ p.extra ? " · 多档" : "" }}</small
        ><strong>{{ p.level ? "¥" + fmt(p.level.price) : "待核对" }}</strong>
      </div>
    </div>
    <div class="health">
      <span>{{ health }}</span
      ><ElButton link type="primary" size="small" @click="emit('history')"
        >{{ notify }} ›</ElButton
      >
    </div>
  </div>
</template>
<style scoped>
.glance {
  flex: 1 1 100%;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.position {
  display: grid;
  grid-template-columns: 1fr 1.3fr 1fr 1fr;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--edge);
}
.position .el-button {
  font-size: 15px;
  font-weight: 700;
  margin-bottom: 3px;
}
.health {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
}
@media (max-width: 970px) {
  .position {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
