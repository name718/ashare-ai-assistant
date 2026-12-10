<script setup lang="ts">
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
echarts.use([
  LineChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
]);
const props = defineProps<{
  points: { day: string; account: number; index: number }[];
}>();
const root = ref<HTMLElement>();
let chart: echarts.ECharts | undefined, observer: ResizeObserver | undefined;
function draw() {
  chart?.setOption({
    animation: false,
    grid: { left: 50, right: 16, top: 35, bottom: 26 },
    tooltip: { trigger: "axis" },
    legend: { data: ["账户", "沪深 300"] },
    xAxis: { type: "category", data: props.points.map((p) => p.day.slice(5)) },
    yAxis: { type: "value", scale: true },
    series: [
      ["账户", "account"],
      ["沪深 300", "index"],
    ].map(([name, key]) => ({
      name,
      type: "line",
      showSymbol: props.points.length < 4,
      data: props.points.map((p) =>
        Number(p[key as "account" | "index"].toFixed(4)),
      ),
    })),
  });
}
onMounted(() => {
  chart = echarts.init(root.value!);
  observer = new ResizeObserver(() => chart?.resize());
  observer.observe(root.value!);
  draw();
});
watch(() => props.points, draw);
onBeforeUnmount(() => {
  observer?.disconnect();
  chart?.dispose();
});
</script>
<template>
  <div
    ref="root"
    style="height: 180px"
    aria-label="账户与沪深300同日起算净值"
  ></div>
</template>
