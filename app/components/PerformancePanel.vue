<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElTable,
  ElTableColumn,
} from "element-plus";
import type { accountPerformance } from "../../server/utils/performance";
type Performance = ReturnType<typeof accountPerformance>;
import { shDay } from "../../shared/types";
import { fmt, useDesk } from "../composables/useDesk";
const { state } = useDesk();
const result = ref<Performance | null>(null),
  error = ref("");
const today = computed(() => result.value?.days.find((d) => d.day === shDay()));
const hidden = ref(false);
function toggleHidden() {
  hidden.value = !hidden.value;
  localStorage.setItem("desk.hidePnl", String(hidden.value));
}
const signed = (v?: number | null) =>
  hidden.value ? "•••" : v == null ? "—" : (v > 0 ? "+" : "") + fmt(v) + " 元";
const color = (v?: number | null) =>
  hidden.value || v == null || !v ? "" : v > 0 ? "gain" : "loss";
let fetching = false,
  timer: ReturnType<typeof setInterval>;
async function refresh() {
  if (fetching) return;
  fetching = true;
  try {
    result.value = await $fetch<Performance>("/api/performance");
    error.value = "";
  } catch {
    error.value = "收益暂时无法加载，请稍后刷新";
  } finally {
    fetching = false;
  }
}
onMounted(() => {
  hidden.value = localStorage.getItem("desk.hidePnl") === "true";
  void refresh();
  timer = setInterval(refresh, 12000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => state.value?.book.version, refresh);
</script>
<template>
  <section class="card pnl">
    <header>
      <h2>每日收益</h2>
      <div>
        <ElButton link @click="toggleHidden">{{
          hidden ? "显示金额" : "隐藏金额"
        }}</ElButton
        ><ElButton link type="primary" @click="refresh">刷新</ElButton>
      </div>
    </header>
    <div class="pnl-grid">
      <div>
        <small>今日盈亏</small
        ><strong :class="color(today?.value)">{{ signed(today?.value) }}</strong
        ><small>{{
          today?.note || (result ? "等待当日行情与持仓基准" : "正在读取")
        }}</small>
      </div>
      <div>
        <small>持仓浮盈亏</small
        ><strong :class="color(result?.floating)">{{
          signed(result?.floating)
        }}</strong
        ><small>{{
          result?.asOf
            ? "按持仓成本估算 · 行情 " + result.asOf.slice(0, 16)
            : "按现有持仓和成本价估算"
        }}</small>
      </div>
    </div>
    <p v-if="error || result?.warning" role="status">
      {{ error || result?.warning }}
    </p>
    <ElCollapse>
      <ElCollapseItem title="看复盘 · 净值与成交">
        <template v-if="result && result.curve.length >= 2">
          <p>
            {{ result.curve[0]!.day }} 至 {{ result.curve.at(-1)!.day }} ·
            收盘最大回撤 {{ fmt(result.drawdown!) }}%
          </p>
          <LazyNetChart :points="result.curve" />
          <p>
            近 30 天收盘净值，同日起点为
            1。校正资金、持仓或缺少收盘价后重新起算。
          </p>
        </template>
        <p v-else>等待至少两个可核对的账户与指数收盘日。</p>
        <template v-if="result">
          <p v-for="group in ['linked', 'manual'] as const" :key="group">
            <b>{{ group === "linked" ? "关联建议买入" : "自主买入" }}</b> · 已平
            {{ result.stats[group].count }} 笔 · 胜率
            {{
              result.stats[group].winRate == null
                ? "—"
                : fmt(result.stats[group].winRate!) + "%"
            }}
            · 盈亏比
            {{
              result.stats[group].ratio == null
                ? "—"
                : fmt(result.stats[group].ratio!)
            }}
          </p>
          <small
            >按买入时的建议关联分组，先进先出，整批卖完计一笔，扣除登记费用。期初持仓不参与统计。</small
          >
        </template>
      </ElCollapseItem>
      <ElCollapseItem title="查看近 30 天收益明细">
        <ElTable :data="result?.days || []" empty-text="暂无可核对的收益记录">
          <ElTableColumn prop="day" label="日期" min-width="106" />
          <ElTableColumn label="当日盈亏" min-width="104"
            ><template #default="{ row }"
              ><span :class="color(row.value)">{{
                signed(row.value)
              }}</span></template
            ></ElTableColumn
          >
          <ElTableColumn prop="note" label="估值时间或说明" min-width="155" />
        </ElTable> </ElCollapseItem
    ></ElCollapse>
    <p>
      在券商成交后，到「我的账户 →
      登记实际成交」填写价格、股数和费用。每日盈亏按持仓市值变化及成交估算，分红与送转以券商账单为准。
    </p>
  </section>
</template>
<style scoped>
.pnl {
  margin-bottom: 16px;
}
.pnl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 16px;
  margin: 12px 0 16px;
}
.pnl-grid small,
.pnl p {
  font-size: 13px;
  color: #52627a;
}
.pnl-grid strong {
  display: block;
  font-size: 25px;
  font-variant-numeric: tabular-nums;
  margin: 5px 0;
}
.pnl .gain {
  color: #b83432;
}
.pnl .loss {
  color: #13744f;
}
.pnl p {
  margin-bottom: 0;
  line-height: 1.6;
}
</style>
