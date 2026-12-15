<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElTable,
  ElTableColumn,
} from "element-plus";
import type { accountPerformance } from "../../server/utils/performance";
import type { StoredAiReview } from "../../server/utils/ai-review";
type Performance = ReturnType<typeof accountPerformance>;
import { shDay } from "../../shared/types";
import { fmt, stamp, useDesk } from "../composables/useDesk";
const { state } = useDesk();
const result = ref<Performance | null>(null),
  error = ref(""),
  review = ref<StoredAiReview | null>(null),
  reviewing = ref(false),
  reviewError = ref("");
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
async function loadReview() {
  try {
    const res = await $fetch<{ review: StoredAiReview | null }>(
      "/api/ai-review",
    );
    review.value = res.review;
  } catch {
    /* Optional cached coach report. */
  }
}
async function runReview() {
  if (reviewing.value) return;
  reviewing.value = true;
  reviewError.value = "";
  try {
    const res = await $fetch<{ review: StoredAiReview }>("/api/ai-review", {
      method: "POST",
      body: {},
    });
    review.value = res.review;
  } catch (e: any) {
    reviewError.value = e.data?.message || e.message || "复盘生成失败，请重试";
  } finally {
    reviewing.value = false;
  }
}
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
function schedulePoll() {
  clearInterval(timer);
  const sec = state.value?.book.settings.interval ?? 60;
  const pollMs = Math.min(60000, Math.max(10000, (sec * 1000) / 2));
  timer = setInterval(refresh, pollMs);
}
onMounted(() => {
  hidden.value = localStorage.getItem("desk.hidePnl") === "true";
  void refresh();
  void loadReview();
  schedulePoll();
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => state.value?.book.version, refresh);
watch(() => state.value?.book.settings.interval, schedulePoll);
</script>
<template>
  <section class="card pnl">
    <header>
      <h2>每日收益与复盘</h2>
      <div class="pnl-actions">
        <ElButton link size="small" @click="toggleHidden">{{
          hidden ? "显示金额" : "隐藏金额"
        }}</ElButton>
        <ElButton link size="small" type="primary" @click="refresh"
          >刷新</ElButton
        >
      </div>
    </header>
    <div class="pnl-grid">
      <div class="pnl-tile" :class="color(today?.value)">
        <small>今日账户盈亏</small>
        <strong :class="color(today?.value)">{{ signed(today?.value) }}</strong>
        <small>{{
          today?.note || (result ? "等待当日行情与持仓基准" : "正在读取")
        }}</small>
      </div>
      <div class="pnl-tile" :class="color(result?.floating)">
        <small>持仓浮盈亏（未扣卖出费用）</small>
        <strong :class="color(result?.floating)">{{
          signed(result?.floating)
        }}</strong>
        <small>{{
          result?.asOf
            ? "按成本估算 · 行情 " + result.asOf.slice(0, 16)
            : "按现有持仓和成本价估算"
        }}</small>
      </div>
    </div>
    <div v-if="state?.dailyCoach" class="coach-box">
      <small
        >收盘复盘 · {{ state.dailyCoach.day }} ·
        {{ state.dailyCoach.source }}</small
      >
      <p class="coach-title">{{ state.dailyCoach.summary }}</p>
      <p>{{ state.dailyCoach.tip }}</p>
    </div>
    <p v-if="error || result?.warning" class="note" role="status">
      {{ error || result?.warning }}
    </p>
    <ElCollapse>
      <ElCollapseItem title="看复盘 · 净值、胜率与 AI 教练">
        <template v-if="result && result.curve.length >= 2">
          <div class="curve-meta">
            <span
              >{{ result.curve[0]!.day }} 至
              {{ result.curve.at(-1)!.day }}</span
            >
            <b>收盘最大回撤 {{ fmt(result.drawdown!) }}%</b>
          </div>
          <LazyNetChart :points="result.curve" />
          <small class="curve-tip">
            近 30 天收盘净值，同日起点为
            1。校正持仓或缺少收盘价后重新起算，现金变动按日剔除。
          </small>
        </template>
        <p v-else class="sub-empty">等待至少两个可核对的账户与指数收盘日。</p>

        <div v-if="result" class="stats-grid">
          <div
            v-for="group in ['linked', 'manual'] as const"
            :key="group"
            class="stat-card"
          >
            <small>{{
              group === "linked" ? "关联建议买入" : "自主买入"
            }}</small>
            <b>近 30 天已平 {{ result.stats[group].count }} 笔</b>
            <div v-if="result.stats[group].count" class="stat-nums">
              <span
                >胜率
                <strong>{{
                  result.stats[group].winRate == null
                    ? "—"
                    : fmt(result.stats[group].winRate!) + "%"
                }}</strong></span
              >
              <span
                >盈亏比
                <strong>{{
                  result.stats[group].ratio == null
                    ? "—"
                    : fmt(result.stats[group].ratio!)
                }}</strong></span
              >
            </div>
            <small v-else>等一批买入的股票全部卖完后统计胜率。</small>
          </div>
        </div>
        <small v-if="result" class="stats-foot"
          >按实盘买入批次统计，整批卖完计一笔，盈亏已扣登记费用。期初导入的持仓只参与账户收益计算。</small
        >

        <div class="coach-box">
          <div class="coach-head">
            <b>AI 操盘复盘教练</b>
            <ElButton
              size="small"
              type="primary"
              plain
              :loading="reviewing"
              @click="runReview"
              >{{ review ? "重新生成" : "生成复盘" }}</ElButton
            >
          </div>
          <p v-if="reviewError" role="status">{{ reviewError }}</p>
          <template v-if="review">
            <p class="coach-title">{{ review.report.headline }}</p>
            <p>{{ review.report.discipline }}</p>
            <ul class="coach-list">
              <li v-for="(w, idx) in review.report.weaknesses" :key="'w' + idx">
                <b>风险：</b>{{ w }}
              </li>
              <li
                v-for="(a, idx) in review.report.nextActions"
                :key="'a' + idx"
              >
                <b>建议：</b>{{ a }}
              </li>
            </ul>
            <small
              >{{ review.source }} · {{ stamp(review.generatedAt) }} ·
              {{ review.report.sampleWarning }}</small
            >
          </template>
          <p v-else>查看近 30 天实盘平仓记录、收盘回撤和单独统计的模拟结果。</p>
        </div>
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
        </ElTable>
      </ElCollapseItem>
    </ElCollapse>
    <p class="pnl-footnote">
      在券商成交后，到「我的账户 →
      登记实际成交」填写价格、股数和费用。分红与送转以券商账单为准。
    </p>
  </section>
</template>
<style scoped>
.pnl-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pnl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.pnl-tile {
  padding: 13px 14px;
  border-radius: 12px;
  background: var(--surface-soft);
  border: 1px solid var(--edge);
}
.pnl-tile.gain {
  background: var(--gain-bg);
  border-color: #f3d2d0;
}
.pnl-tile.loss {
  background: var(--loss-bg);
  border-color: #c8e7da;
}
.pnl-tile small {
  display: block;
  font-size: 12px;
  color: var(--muted);
}
.pnl-tile strong {
  display: block;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.025em;
  font-variant-numeric: tabular-nums;
  margin: 5px 0 4px;
}
.pnl .gain {
  color: var(--gain);
}
.pnl .loss {
  color: var(--loss);
}
.curve-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  margin-bottom: 6px;
}
.curve-tip,
.stats-foot {
  display: block;
  margin-top: 6px;
  line-height: 1.5;
}
.sub-empty {
  color: var(--muted);
  font-size: 13px;
  margin-bottom: 10px;
}
.stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 12px;
}
.stat-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-soft);
  border: 1px solid var(--edge);
  display: grid;
  gap: 4px;
}
.stat-card b {
  font-size: 15px;
  color: var(--ink);
}
.stat-nums {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--muted);
}
.stat-nums strong {
  color: var(--ink);
}
.coach-box {
  margin-top: 12px;
  padding: 13px 14px;
  border-radius: 11px;
  background: #f4f7ff;
  border: 1px solid #d7e2f8;
  display: grid;
  gap: 6px;
}
.coach-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.coach-title {
  font-weight: 650;
  color: var(--ink);
  font-size: 14px;
}
.coach-list {
  margin: 2px 0 4px;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-soft);
}
.pnl-footnote {
  margin-top: 12px;
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.55;
}
@media (max-width: 520px) {
  .stats-grid {
    grid-template-columns: 1fr;
  }
}
</style>
