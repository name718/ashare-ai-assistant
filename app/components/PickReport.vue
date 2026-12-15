<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElPagination,
  ElSegmented,
  ElSwitch,
} from "element-plus";
import { pickPeriods, type PickPeriod } from "#desk/pick-tracking";
import type { pickReport } from "../../server/utils/pick-tracking";
import { fmt, stamp } from "../composables/useDesk";
const page = ref(1);
const blockedOnly = ref(false);
const period = ref<PickPeriod>(5);
const options = pickPeriods.map((value) => ({
  label: "第 " + value + " 日",
  value,
}));
watch(
  blockedOnly,
  () => {
    page.value = 1;
  },
  { flush: "sync" },
);
const { data, pending, error, refresh } = await useFetch<
  ReturnType<typeof pickReport>
>("/api/picks", {
  query: { page, blocked: computed(() => (blockedOnly.value ? 1 : 0)) },
  lazy: true,
});
const percent = (n?: number | null) =>
  n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const tone = (n?: number | null) => (!n ? "" : n > 0 ? "gain" : "loss");
const reasons = computed(
  () =>
    data.value?.reasons.map((r) => ({
      label: r.label,
      total: r.total,
      ...r.periods[period.value],
    })) ?? [],
);
const verified = computed(() =>
  reasons.value.reduce((sum, row) => sum + row.count, 0),
);
const lines = computed(() => [
  { title: "按筛选结论", rows: data.value?.groups ?? [] },
  { title: "按记录时的走势", rows: data.value?.signals ?? [] },
]);
</script>
<template>
  <section class="card">
    <header>
      <h2>选股跟踪</h2>
      <ElButton link type="primary" :loading="pending" @click="refresh()"
        >刷新</ElButton
      >
    </header>
    <div class="pick-tools">
      <ElSegmented
        v-model="period"
        :options="options"
        aria-label="观察交易日"
      />
      <ElSwitch
        v-model="blockedOnly"
        active-text="只看被拦截"
        aria-label="只看被拦截"
      />
    </div>
    <p v-if="error" class="note">暂时无法读取选股记录，请重试。</p>
    <p v-else-if="!data" class="empty">正在读取选股记录…</p>
    <template v-else-if="data.total">
      <section v-if="data.blocked" class="blocked-summary">
        <h3>被拦截后，股价怎么走？</h3>
        <p class="summary-count">
          第 {{ period }} 个交易日 · 已验证 {{ verified }} 条，待验证
          {{ data.blocked - verified }} 条
        </p>
        <div v-for="row in reasons" :key="row.label" class="summary-row">
          <span
            >{{ row.label }} <small>· {{ row.total }} 条</small></span
          >
          <div v-if="row.count">
            <b :class="tone(row.mean)">平均 {{ percent(row.mean) }}</b>
            <small>{{ row.count }} 条已验证，{{ row.positive }} 条为正</small>
          </div>
          <small v-else>等待结果</small>
        </div>
      </section>
      <p class="note">
        按 100 股估算扣费后的涨跌。待验证记录不计入均值，参考价未必能成交。
      </p>
      <ElCollapse>
        <ElCollapseItem title="看不同筛选结论和走势的表现">
          <div class="summaries">
            <section v-for="group in lines" :key="group.title">
              <h3>{{ group.title }}</h3>
              <div
                v-for="row in group.rows"
                :key="row.label"
                class="summary-row"
              >
                <span
                  >{{ row.label }} <small>· {{ row.total }} 条</small></span
                >
                <div v-if="row.periods[period].count">
                  <b>平均 {{ percent(row.periods[period].mean) }}</b
                  ><small
                    >{{ row.periods[period].count }} 条有结果，{{
                      row.periods[period].positive
                    }}
                    条为正</small
                  >
                </div>
                <small v-else>等待 {{ period }} 日结果</small>
              </div>
            </section>
          </div>
        </ElCollapseItem>
      </ElCollapse>
      <h3>
        {{ blockedOnly ? "被拦截的记录" : "全部选股记录" }} ·
        {{ data.total }} 条
      </h3>
      <ElCollapse class="pick-records">
        <ElCollapseItem
          v-for="r in data.records"
          :key="r.at + r.code + r.group"
          :name="r.at + r.code + r.group"
        >
          <template #title>
            <span class="pick-heading">
              <span
                >{{ r.name }} · {{ r.blocker || r.group
                }}<small>{{ stamp(r.at) }}</small></span
              >
              <b
                v-if="r.progress?.results[period]"
                :class="tone(r.progress.results[period]?.net)"
              >
                {{ percent(r.progress.results[period]?.net) }}
              </b>
              <small v-else>{{
                r.progress?.missing ? "行情待补" : "待验证"
              }}</small>
            </span>
          </template>
          <p>
            {{ r.code }} · {{ r.decision }} · {{ r.group }} · {{ r.signal }} ·
            {{ r.analyst }}
          </p>
          <p>{{ r.reason }}</p>
          <template v-if="r.review">
            <p>当时的依据 · {{ r.review.why }}</p>
            <p v-if="r.review.risk !== r.reason">
              主要风险 · {{ r.review.risk }}
            </p>
            <p>放弃条件 · {{ r.review.abandon }}</p>
          </template>
          <p>当时参考价 ¥{{ fmt(r.price) }} · 行情 {{ stamp(r.quoteAt) }}</p>
          <div class="periods">
            <div v-for="n in pickPeriods" :key="n">
              <small>第 {{ n }} 个交易日</small>
              <b :class="tone(r.progress?.results[n]?.net)"
                >含费 {{ percent(r.progress?.results[n]?.net) }}</b
              >
              <small
                >未扣费 {{ percent(r.progress?.results[n]?.change) }}</small
              >
              <small>{{ r.progress?.results[n]?.day }}</small>
            </div>
          </div>
          <p v-if="r.progress?.observed">
            已观察 {{ r.progress.observed }} 个交易日，期间相对参考价最大下跌
            {{ percent(r.progress.adverse) }}。
          </p>
          <p v-if="r.progress?.missing">
            {{ r.progress.missing }} 日线待核实，后续结果暂缓计算。
          </p>
          <p v-else-if="!r.progress?.observed">
            等待后台核对后续交易日的收盘行情。
          </p>
        </ElCollapseItem>
      </ElCollapse>
      <ElPagination
        v-if="data.total > data.pageSize"
        v-model:current-page="page"
        :page-size="data.pageSize"
        :total="data.total"
        layout="prev, pager, next"
        :pager-count="5"
      />
    </template>
    <p v-else-if="blockedOnly" class="empty">暂无被拦截的记录。</p>
    <p v-else class="empty">
      下一次选股或复核后，自动记录候选股和筛选结论。没有买入也会跟踪。
    </p>
    <ElCollapse>
      <ElCollapseItem title="这些结果怎么算？">
        <p>
          同一只股票同日同类结论只取首次记录。同日结论变化会分开保存。AI
          通过代表风险复核通过，买入还需满足资金和行情条件。
        </p>
        <p>
          每条拦截只统计当时记录的首要原因。旧记录保留原结论，可能未覆盖全部限制。未到期或数据不齐的样本列为待验证。
        </p>
        <p>
          以记录时已知的 5 分钟收盘价为起点，从下一个交易日起跟踪 1、3、5、10
          个交易日的前复权涨跌。最大下跌按这些交易日最低价计算。
        </p>
        <p>
          含费结果按 100
          股折算，扣除估算的双边交易费用，假设能按参考价和对应收盘价成交。实际成交、滑点和盘口限制请看成交记录。
        </p>
      </ElCollapseItem>
    </ElCollapse>
  </section>
</template>
<style scoped>
.pick-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.gain {
  color: var(--gain);
}
.loss {
  color: var(--loss);
}
.blocked-summary {
  margin-bottom: 12px;
  border-radius: var(--radius-soft);
  padding: 14px;
  background: var(--surface-soft);
}
.summary-count {
  margin: 2px 0 6px;
  color: var(--muted);
  font-size: 13px;
}
.pick-records :deep(.el-collapse-item__header) {
  height: auto;
  min-height: 48px;
}
.pick-heading > span {
  display: grid;
  overflow-wrap: anywhere;
  min-width: 0;
}
.summaries,
.periods {
  display: grid;
  gap: 12px;
  margin: 12px 0;
}
.summaries {
  grid-template-columns: repeat(auto-fit, minmax(min(285px, 100%), 1fr));
}
.summaries section,
.periods {
  background: var(--surface-soft);
  border-radius: var(--radius-soft);
  padding: 12px;
}
h3 {
  font-size: 14px;
  margin: 0 0 6px;
}
.summary-row,
.pick-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  align-items: center;
  justify-content: space-between;
}
.summary-row {
  padding: 7px 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.summary-row + .summary-row {
  border-top: 1px solid var(--edge);
}
.summary-row div {
  display: grid;
  text-align: right;
}
small {
  font-size: 12px;
  color: var(--muted);
}
.pick-heading {
  flex: 1;
  min-width: 0;
  text-align: left;
  line-height: 1.5;
  padding: 6px 8px 6px 0;
}
.periods {
  grid-template-columns: repeat(auto-fit, minmax(min(105px, 100%), 1fr));
}
.periods div {
  display: grid;
  gap: 3px;
}
.el-pagination {
  margin: 12px 0;
}
</style>
