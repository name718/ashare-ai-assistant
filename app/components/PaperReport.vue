<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElPagination,
  ElTag,
} from "element-plus";
import type { paperReport } from "#paper-tracking";
import { fmt, stamp } from "../composables/useDesk";
const page = ref(1);
const { data, pending, error, refresh } = await useFetch<
  ReturnType<typeof paperReport>
>("/api/paper", { query: { page }, lazy: true });
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  timer = setInterval(() => {
    if (!document.hidden && !pending.value) void refresh();
  }, 15000);
});
onBeforeUnmount(() => clearInterval(timer));
const time = (n: number) => stamp(new Date(n).toISOString());
const money = (x: number | null) =>
  x == null ? "起点报价缺失" : (x > 0 ? "+" : "") + fmt(x) + " 元";
const tone = (x: number | null) =>
  x == null || !x ? "" : x > 0 ? "is-gain" : "is-loss";
const rate = (value: number | null) =>
  value != null && data.value?.startValue
    ? "（" + ((100 * value) / data.value.startValue).toFixed(2) + "%）"
    : "";
</script>
<template>
  <section class="card paper-card">
    <header>
      <h2>提醒成绩单（模拟账户）</h2>
      <ElButton link type="primary" :loading="pending" @click="refresh()"
        >刷新</ElButton
      >
    </header>
    <p v-if="error" class="note">成绩单暂时无法读取，请刷新。</p>
    <p v-else-if="!data" class="empty">正在读取提醒记录…</p>
    <template v-else-if="data.total">
      <p v-if="!data.fills" class="note">
        已有提醒送达，尚无模拟成交。第一笔模拟成交后开始比较收益。
      </p>
      <div v-else-if="data.values" class="paper-metrics">
        <article class="paper-tile" :class="tone(data.values.difference)">
          <small>模拟跟随提醒与持有原股票的差额</small>
          <strong :class="tone(data.values.difference)">{{
            data.values.difference === 0
              ? "持平"
              : (data.values.difference > 0 ? "+" : "−") +
                fmt(Math.abs(data.values.difference)) +
                " 元"
          }}</strong>
          <small>估值截至 {{ time(data.values.asOf) }}</small>
        </article>
        <article class="paper-tile">
          <small>按提醒模拟收益</small>
          <strong :class="tone(data.values.strategy)">{{
            money(data.values.strategy)
          }}</strong>
          <small>{{ rate(data.values.strategy) || "按起点对比" }}</small>
        </article>
        <article class="paper-tile">
          <small>原持仓不动收益</small>
          <strong :class="tone(data.values.hold)">{{
            money(data.values.hold)
          }}</strong>
          <small>{{ rate(data.values.hold) || "按起点对比" }}</small>
        </article>
      </div>
      <p v-else class="note">等待完整的起点和同期估值行情。</p>
      <div class="paper-tags">
        <ElTag size="small" effect="plain" type="info"
          >已送达 {{ data.total }} 条</ElTag
        >
        <ElTag size="small" effect="plain" type="primary"
          >模拟成交 {{ data.fills }} 笔</ElTag
        >
        <ElTag size="small" effect="plain" type="info"
          >模拟费用 ¥{{ fmt(data.fees) }}</ElTag
        >
      </div>
      <ElCollapse
        ><ElCollapseItem
          v-for="r in data.records"
          :key="r.id"
          :name="r.id"
          :title="
            time(r.sent) + ' · ' + r.side + ' ' + r.name + ' · ' + r.status
          "
        >
          <p>{{ r.code }} · {{ r.qty }} 股 · 参考 {{ r.price }}</p>
          <p v-if="r.fillAt">
            模拟成交 {{ time(r.fillAt) }} · ¥{{ fmt(r.fillPrice!) }} · 费用 ¥{{
              fmt(r.fee!)
            }}
          </p>
          <p v-if="r.note">{{ r.note }}</p>
          <p>{{ r.source }} · {{ r.reason }}</p>
          <details>
            <summary>查看当时的滴聊和研判依据</summary>
            <pre class="snapshot">{{ r.message }}</pre>
            <pre class="snapshot">{{
              JSON.stringify(
                { 行情: r.quote, 复核: r.review, 模拟成交行情: r.fillQuote },
                null,
                2,
              )
            }}</pre>
          </details>
        </ElCollapseItem></ElCollapse
      >
      <ElPagination
        v-if="data.total > 15"
        v-model:current-page="page"
        layout="prev, pager, next"
        :page-size="15"
        :total="data.total"
      />
    </template>
    <p v-else class="empty">
      等待第一条正式买卖提醒送达滴聊，届时自动开启模拟收益对照。
    </p>
    <details class="method-note">
      <summary>成绩单怎么算？</summary>
      <p>
        两边从第一条提醒时相同的现金和持仓开始：一边按提醒模拟买卖，另一边一直持有原股票、保留原现金。后续手动成交或入金只影响真实账户。
      </p>
      <p>
        只在提醒送达后、过期前，用新收线的 5 分钟价格试算。每股按不利方向加减
        0.01 元，超出参考区间或当根高低价则继续等；模拟执行整手买入和 T+1
        可卖限制，资金或可卖股数不足则跳过。
      </p>
      <p>
        费用沿用回测假设：佣金万分之 2.5（最低 5
        元）、双边过户费十万分之一、卖出印花税万分之五。分红送转及盘口排队暂未计入。
      </p>
    </details>
  </section>
</template>
<style scoped>
.paper-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.paper-tile {
  padding: 13px 14px;
  border-radius: 11px;
  background: var(--surface-soft);
  border: 1px solid var(--edge);
}
.paper-tile.is-gain {
  background: var(--gain-bg);
  border-color: #f3d2d0;
}
.paper-tile.is-loss {
  background: var(--loss-bg);
  border-color: #c8e7da;
}
.paper-tile small {
  display: block;
}
.paper-tile strong {
  display: block;
  font-size: 21px;
  font-weight: 700;
  margin: 4px 0;
  color: var(--ink);
}
.paper-tile strong.is-gain {
  color: var(--gain);
}
.paper-tile strong.is-loss {
  color: var(--loss);
}
.paper-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.snapshot {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 20rem;
  overflow: auto;
  padding: 10px;
  border-radius: 8px;
  background: var(--surface-soft);
  border: 1px solid var(--edge);
  font-size: 12px;
}
.method-note {
  margin-top: 14px;
  font-size: 13px;
  color: var(--muted);
}
.method-note summary {
  cursor: pointer;
  font-weight: 560;
}
.method-note p {
  margin: 6px 0;
  line-height: 1.6;
}
</style>
