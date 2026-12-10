<script setup lang="ts">
import { ElNotification, ElTag } from "element-plus";
import type { Quote } from "../../shared/types";
import { researchSignals } from "../../shared/akshare";
const props = defineProps<{
  quote?: Quote;
  running: boolean;
  message: string;
}>();
const signals = computed(() => researchSignals(props.quote?.bars || []));
const phase = computed(() => {
  if (!props.quote) return "等待行情";
  if (!props.running) return "已暂停";
  if (props.quote.warnings.length) return "数据更新异常";
  if (!props.message.startsWith("盘中")) return "历史回看";
  return Date.now() - Date.parse(props.quote.at) > 360000
    ? "行情延迟"
    : "盘中收线";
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
        title: props.quote!.name + " · 研究提醒",
        message: signal.title + "，收盘 " + signal.price.toFixed(2) + " 元",
        duration: 6000,
      });
  },
);
</script>
<template>
  <section class="card" aria-label="五分钟研究提醒">
    <header>
      <h2>5 分钟研究提醒</h2>
      <ElTag round effect="plain">{{ phase }}</ElTag>
    </header>
    <p class="note">
      比较每根已结束 K
      线的收盘价与此前五根的高低点。盘中新增信号会在当前页提示，收盘后可在这里回看。
    </p>
    <p v-if="!signals.length" class="empty">
      {{
        quote ? "本次返回的K线中尚无突破或跌破信号。" : "等待 AKShare 数据。"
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
  </section>
</template>
