<script setup lang="ts">
import { todayTrade } from "../../shared/today-trade";
import type { Quote } from "../../shared/types";
import { stamp, useDesk } from "../composables/useDesk";

const props = defineProps<{
  code: string;
  detailQuote?: Quote;
  buyOnly?: boolean;
  showTime?: boolean;
}>();
const { state, connected, now } = useDesk();

const advice = computed(() => {
  const desk = state.value;
  if (!desk) return null;
  const detail = props.detailQuote;
  const current = desk.monitor.quotes.find((q) => q.code === props.code);
  if (
    connected.value &&
    (!detail || (current && Date.parse(current.at) >= Date.parse(detail.at)))
  )
    return todayTrade(desk, props.code, now.value);
  const quotes = desk.monitor.quotes.filter((q) => q.code !== props.code);
  if (connected.value && detail?.code === props.code) quotes.push(detail);
  return todayTrade(
    { ...desk, monitor: { ...desk.monitor, quotes } },
    props.code,
    now.value,
  );
});
</script>
<template>
  <div v-if="advice" class="today-trade">
    <dl>
      <dt>今天怎么买</dt>
      <dd class="trade-buy">{{ advice.buy }}</dd>
      <template v-if="!buyOnly">
        <dt>今天怎么卖</dt>
        <dd class="trade-sell">{{ advice.sell }}</dd>
      </template>
    </dl>
    <small v-if="showTime && advice.asOf"
      >收线时间 {{ stamp(advice.asOf) }}</small
    >
  </div>
</template>
<style scoped>
.today-trade dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  align-items: baseline;
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
}
dt {
  color: var(--ink-soft);
  font-weight: 600;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--ink);
}
.today-trade > small {
  display: block;
  margin-top: 6px;
}
</style>
