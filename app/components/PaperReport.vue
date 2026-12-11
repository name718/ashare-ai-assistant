<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElPagination,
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
const rate = (value: number | null) =>
  value != null && data.value?.startValue
    ? "（" + ((100 * value) / data.value.startValue).toFixed(2) + "%）"
    : "";
</script>
<template>
  <section class="card">
    <header>
      <h2>提醒成绩单</h2>
      <ElButton link type="primary" :loading="pending" @click="refresh()"
        >刷新</ElButton
      >
    </header>
    <p v-if="error">成绩单暂时无法读取，请刷新。</p>
    <p v-else-if="!data">正在读取提醒记录…</p>
    <template v-else-if="data.total">
      <p v-if="data.values">
        <strong
          >跟随提醒比一直持有{{ data.values.difference >= 0 ? "多" : "少" }}
          {{ fmt(Math.abs(data.values.difference)) }} 元</strong
        >
      </p>
      <p v-if="data.values">
        跟随提醒 {{ money(data.values.strategy)
        }}{{ rate(data.values.strategy) }} · 一直持有
        {{ money(data.values.hold) }}{{ rate(data.values.hold) }}<br /><small
          >估值行情截至 {{ time(data.values.asOf) }}</small
        >
      </p>
      <p v-else>等待完整的起点和同期估值行情。</p>
      <p>
        已送达 {{ data.total }} 条 · 模拟成交 {{ data.fills }} 笔 · 已计费用
        {{ fmt(data.fees) }} 元
      </p>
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
            模拟成交 {{ time(r.fillAt) }} · {{ fmt(r.fillPrice!) }} 元 · 费用
            {{ fmt(r.fee!) }} 元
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
    <p v-else>等待第一条正式买卖提醒送达滴聊。届时开始记录模拟收益。</p>
    <details>
      <summary>怎么算</summary>
      <p>
        两边从第一条提醒时相同的现金和持仓开始。一边按提醒模拟买卖，另一边一直持有原股票、保留原现金。后续手动成交或入金只影响真实账户。
      </p>
      <p>
        只在提醒送达后、过期前，用新收线的 5 分钟价格试算。每股按不利方向加减
        0.01 元，超出参考区间或当根高低价则继续等。模拟执行整手买入和 T+1
        可卖限制，资金或可卖股数不足则跳过。
      </p>
      <p>
        费用沿用回测假设，佣金万分之 2.5、最低 5
        元，双边过户费十万分之一，卖出另计万分之五。持仓按行情估值，分红送转及盘口排队暂未计入。
      </p>
    </details>
  </section>
</template>
<style scoped>
.snapshot {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 20rem;
  overflow: auto;
}
details {
  margin: 12px 0;
  color: var(--muted);
}
</style>
