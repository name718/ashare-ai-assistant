<script setup lang="ts">
import {
  ElCollapse,
  ElCollapseItem,
  ElNotification,
  ElTag,
} from "element-plus";
import type { Quote } from "../../shared/types";
import { researchSignals } from "../../shared/akshare";
import { marketOpen, tradeSignalExpiry } from "../../shared/trading-schedule";
import { useDesk } from "../composables/useDesk";
const props = defineProps<{
  quote?: Quote;
  running: boolean;
}>();
const { connected, now } = useDesk();
const signals = computed(() => researchSignals(props.quote?.bars || []));
const phase = computed(() => {
  if (!props.quote) return "等待行情";
  if (!props.running) return "已暂停";
  if (!connected.value || props.quote.warnings.length) return "数据更新异常";
  if (!marketOpen(now.value)) return "历史回看";
  const at = Date.parse(props.quote.at);
  return at <= now.value && tradeSignalExpiry(at, at + 360000) > now.value
    ? "盘中收线"
    : "行情延迟";
});
watch(
  () => [props.quote?.code, props.quote?.at] as const,
  ([code, at], [oldCode, oldAt]) => {
    const signal = signals.value[0],
      last = props.quote?.bars.at(-1);
    if (
      code === oldCode &&
      at &&
      oldAt &&
      at > oldAt &&
      phase.value === "盘中收线" &&
      signal &&
      signal.time === last?.t
    )
      ElNotification({
        title: props.quote!.name + " · K 线形态",
        message: signal.title + "，收盘 " + signal.price.toFixed(2) + " 元",
        duration: 6000,
      });
  },
);
</script>
<template>
  <section class="card" aria-label="五分钟走势回看">
    <ElCollapse
      ><ElCollapseItem name="research">
        <template #title>
          <strong>5 分钟走势回看（{{ signals.length }} 条）</strong>
          <ElTag round effect="plain">{{ phase }}</ElTag>
        </template>
        <p class="note">
          这里记录价格突破或跌破前五根 K 线的情况。买卖条件和股数见交易台顶部。
        </p>
        <p v-if="!signals.length" class="empty">
          {{
            quote
              ? "本次返回的K线中尚无突破或跌破信号。"
              : "等待 AKShare 数据。"
          }}
        </p>
        <article class="rowbox" v-for="item in signals" :key="item.time">
          <div class="line">
            <h3>{{ item.title }}</h3>
            <small>{{ item.time }}</small>
          </div>
          <p>
            {{ quote?.name }} · 收盘 {{ item.price.toFixed(2) }} 元 · 前五根{{
              item.title.includes("高点") ? "高点" : "低点"
            }}
            {{ item.level.toFixed(2) }} 元
          </p>
        </article>
      </ElCollapseItem></ElCollapse
    >
  </section>
</template>
