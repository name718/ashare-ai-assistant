<script setup lang="ts">
import * as echarts from "echarts/core";
import { CandlestickChart, BarChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  MarkAreaComponent,
  MarkLineComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { chartLevels } from "../../shared/chart-levels";
import { ElTag } from "element-plus";
import type { Candle } from "../../shared/types";
echarts.use([
  CandlestickChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  CanvasRenderer,
  MarkAreaComponent,
  MarkLineComponent,
]);
const props = defineProps<{
  bars: Candle[];
  cost?: number;
  stop?: number;
  holdingStops?: number[];
  band?: { low: number; high: number };
}>();
const root = ref<HTMLElement>(),
  chart = shallowRef<echarts.ECharts>(),
  observer = shallowRef<ResizeObserver>();
const layout = computed(() =>
  chartLevels(
    props.bars,
    [
      ...(props.cost
        ? [{ name: "持仓成本", price: props.cost, color: "#576a80" }]
        : []),
      ...(props.holdingStops ?? []).map((price) => ({
        name: "持仓保护线",
        price,
        color: "#936018",
      })),
      ...(props.holdingStops === undefined && props.stop
        ? [{ name: "买入保护线", price: props.stop, color: "#936018" }]
        : []),
    ],
    props.band,
  ),
);
function distance(price: number) {
  const last = props.bars.at(-1)!.c;
  const pct = (price / last - 1) * 100;
  return (pct > 0 ? "+" : "") + pct.toFixed(1) + "%";
}
function draw() {
  const b = props.bars,
    x = b.map((v) => v.t.slice(11, 16)),
    common = {
      type: "category",
      data: x,
      boundaryGap: true,
      axisLine: { show: false },
      axisTick: { show: false },
    };
  chart.value?.setOption({
    animation: false,
    tooltip: { trigger: "axis", renderMode: "richText" },
    grid: [
      { left: 48, right: 14, top: 12, height: "65%" },
      { left: 48, right: 14, top: "78%", height: "13%" },
    ],
    xAxis: [
      { ...common, axisLabel: { show: false } },
      {
        ...common,
        gridIndex: 1,
        axisLabel: { color: "#70817c", fontSize: 10 },
      },
    ],
    yAxis: [
      {
        scale: true,
        min: layout.value.min,
        max: layout.value.max,
        splitNumber: 4,
        axisLabel: { color: "#70817c" },
        splitLine: { lineStyle: { color: "#e5ebe6" } },
      },
      { gridIndex: 1, show: false },
    ],
    series: [
      {
        type: "candlestick",
        name: "开收低高",
        markArea: {
          silent: true,
          itemStyle: { color: "rgba(69,107,200,.13)" },
          data: layout.value.band
            ? [
                [
                  { name: "买入观察区", yAxis: layout.value.band.low },
                  { yAxis: layout.value.band.high },
                ],
              ]
            : [],
        },
        markLine: {
          silent: true,
          symbol: "none",
          label: { position: "insideEndTop", formatter: "{b} {c}" },
          data: layout.value.lines.map((l) => ({
            name: l.name,
            yAxis: l.price,
            lineStyle: { color: l.color },
          })),
        },
        data: b.map((v) => [v.o, v.c, v.l, v.h]),
        itemStyle: {
          color: "#b83432",
          borderColor: "#c26450",
          color0: "#13744f",
          borderColor0: "#43836b",
        },
      },
      {
        type: "bar",
        name: "成交量",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: b.map((v) => ({
          value: v.v,
          itemStyle: {
            color: v.c === v.o ? "#87919c" : v.c > v.o ? "#b83432" : "#13744f",
          },
        })),
      },
    ],
  });
}
onMounted(() => {
  if (root.value) {
    chart.value = echarts.init(root.value);
    observer.value = new ResizeObserver(() => chart.value?.resize());
    observer.value.observe(root.value);
    draw();
  }
});
watch([() => props.bars, layout], draw);
onBeforeUnmount(() => {
  observer.value?.disconnect();
  chart.value?.dispose();
});
</script>
<template>
  <div v-if="layout.outside.length || layout.offBand" class="off-axis">
    <ElTag
      v-for="line in layout.outside"
      :key="line.name + line.price"
      type="info"
      effect="plain"
    >
      {{ line.name }} {{ line.price.toFixed(2) }} 元（距现价
      {{ distance(line.price) }}）
    </ElTag>
    <ElTag v-if="layout.offBand" type="info" effect="plain"
      >买入观察区 {{ layout.offBand.low.toFixed(2) }}–{{
        layout.offBand.high.toFixed(2)
      }}
      元</ElTag
    >
  </div>
  <div ref="root" class="chart" aria-label="五分钟价格与成交量图"></div>
</template>

<style scoped>
.off-axis {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 8px;
}
</style>
