<script setup lang="ts">
import {
  ElButton,
  ElAlert,
  ElInput,
  ElInputNumber,
  ElSwitch,
  ElRadioGroup,
  ElRadioButton,
  ElSelect,
  ElOption,
} from "element-plus";
import { useDesk } from "../composables/useDesk";
const { state, send, busy, notice } = useDesk(),
  cfg = reactive(structuredClone(toRaw(state.value!.book.settings))),
  universe = ref(cfg.universe.join(", ")),
  token = ref("");
const refreshOptions = [
  { label: "1 分钟（推荐 · 实时价与盈亏）", value: 60 },
  { label: "3 分钟（均衡）", value: 180 },
  { label: "5 分钟（同步 5 分钟收线）", value: 300 },
  { label: "10 分钟（低频省流）", value: 600 },
  { label: "30 分钟（极简回看）", value: 1800 },
];
const intervalChoices = computed(() =>
  refreshOptions.some((o) => o.value === cfg.interval)
    ? refreshOptions
    : [
        { label: `自定义（${cfg.interval} 秒）`, value: cfg.interval },
        ...refreshOptions,
      ],
);
cfg.hideReportAmounts ??= true;
cfg.budgetMode ??= "custom";
cfg.tradeAmount ??= cfg.single;
const riskLimit = ref(cfg.riskLimit ?? "");
async function save() {
  cfg.riskLimit = riskLimit.value.trim() || undefined;
  cfg.universe = [...new Set(universe.value.split(/[,，\s]+/).filter(Boolean))];
  if (await send("settings", { settings: cfg, token: token.value })) {
    token.value = "";
    notice.value = "配置已保存";
  }
}
const testing = ref(false),
  elapsed = ref(0),
  result = ref(""),
  succeeded = ref(false);
let ticker: ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => clearInterval(ticker));
async function test() {
  if (testing.value) return;
  testing.value = true;
  result.value = "";
  elapsed.value = 0;
  const start = Date.now();
  ticker = setInterval(() => {
    elapsed.value = Math.floor((Date.now() - start) / 1000);
  }, 500);
  try {
    await $fetch<{ ok: boolean }>("/api/agent-test", {
      method: "POST",
      body: {},
      timeout: 65000,
      retry: 0,
    });
    succeeded.value = true;
    result.value =
      "连接成功，" +
      state.value?.agentDriver +
      " 已返回测试结果（" +
      Math.max(1, Math.round((Date.now() - start) / 1000)) +
      " 秒）";
  } catch (error: unknown) {
    succeeded.value = false;
    const e = error as { data?: { message?: string } };
    result.value =
      e.data?.message || "未收到测试响应，请检查工作台服务和网络后重试";
  } finally {
    clearInterval(ticker);
    testing.value = false;
  }
}
</script>
<template>
  <CodexSettings
    v-if="state?.codex"
    :key="JSON.stringify(state.codex.config)"
    :settings="state.codex"
  />
  <NotificationSettings />
  <section class="card">
    <form @submit.prevent="save">
      <header><h2>行情与研判</h2></header>
      <div class="fields">
        <label
          >行情源<ElSelect v-model="cfg.feed"
            ><ElOption label="AKShare 免费研究行情" value="akshare" /><ElOption
              label="离线合成行情"
              value="demo" /><ElOption
              label="Tushare 真实行情"
              value="live" /></ElSelect
        ></label>
        <label
          >{{ cfg.feed === "akshare" ? "自动入池分析器" : "分析方式"
          }}<ElSelect v-model="cfg.analyst"
            ><ElOption :label="state!.agentDriver" value="codex" /><ElOption
              :label="
                cfg.feed === 'akshare' ? '研究规则' : '规则演示（仅合成行情）'
              "
              value="rules"
              :disabled="cfg.feed === 'live'" /></ElSelect
        ></label>
        <label v-if="cfg.feed !== 'akshare'"
          >Tushare 令牌<ElInput
            v-model="token"
            type="password"
            show-password
            autocomplete="off"
            :placeholder="
              state!.hasToken ? '已配置，留空保留' : '填入个人令牌'
            "
        /></label>
        <label
          >连续竞价刷新频率<ElSelect v-model="cfg.interval"
            ><ElOption
              v-for="opt in intervalChoices"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value" /></ElSelect
        ></label>
      </div>
      <p v-if="cfg.feed === 'akshare'" class="note">
        盯盘时段（9:30–11:30、13:00–14:55）按所选 1 / 3 / 5 / 10 / 30
        分钟刷新实时股价、持仓金额与每日盈亏；午休及休市自动切为低频缓存，不耗流量。选
        1–3 分钟时拉取 1 分钟实时参考价，买卖触发提醒仍以 5 分钟收线确认为准。
      </p>
      <h3 class="section-heading">买入预算</h3>
      <ElRadioGroup v-model="cfg.budgetMode" aria-label="预算模式"
        ><ElRadioButton value="auto">自动分配</ElRadioButton
        ><ElRadioButton value="simple">简易预算</ElRadioButton
        ><ElRadioButton value="custom">自定义</ElRadioButton></ElRadioGroup
      >
      <div v-if="cfg.budgetMode === 'simple'" class="fields">
        <label
          >每次最多花（元）<ElInput v-model="cfg.tradeAmount" required
        /></label>
      </div>
      <p v-if="cfg.budgetMode === 'simple'" class="note">
        按单笔金额和可用现金算股数。总预算、单股上限在自定义模式生效。
      </p>
      <template v-else-if="cfg.budgetMode === 'auto'"
        ><div class="fields">
          <label>总投入（元）<ElInput v-model="cfg.budget" required /></label>
        </div>
        <p class="note">
          分 5 份，每次最多用 1 份，每轮优先看 1 只。
        </p></template
      >
      <div v-else class="fields">
        <label>策略总预算（元）<ElInput v-model="cfg.budget" required /></label
        ><label
          >单笔买入上限（元）<ElInput v-model="cfg.single" required /></label
        ><label
          >单股仓位上限（元）<ElInput v-model="cfg.perStock" required
        /></label>
      </div>
      <div class="fields">
        <label
          >单笔风险额度（元）<ElInput
            v-model.trim="riskLimit"
            inputmode="decimal"
            :placeholder="
              cfg.budgetMode === 'auto'
                ? '自动 · 总预算的 1%'
                : '选填，留空只按资金限制'
            "
        /></label>
      </div>
      <p class="note">
        按买价上沿到保护线的价差和预估双边费用缩减股数。跳空或当天无法卖出时，实际亏损可能更大。
      </p>
      <label
        ><ElSwitch
          v-model="cfg.hideReportAmounts"
          aria-label="滴聊报告隐藏金额"
        />
        滴聊报告隐藏盈亏和账户金额</label
      >
      <h3 class="section-heading">自动选股</h3>
      <label class="switchline"
        ><ElSwitch v-model="cfg.autoPool" aria-label="自动选股" />{{
          cfg.feed === "akshare"
            ? "从沪深主板自动选股入池"
            : "允许分析器从候选范围选股入池"
        }}</label
      >
      <div class="fields">
        <label v-if="cfg.feed !== 'akshare'"
          >候选代码（逗号分隔）<ElInput
            v-model="universe"
            type="textarea"
            :rows="2" /></label
        ><label
          >自动入池名额<ElInputNumber
            v-model="cfg.poolCap"
            :min="1"
            :max="40"
            :precision="0"
            controls-position="right"
        /></label>
      </div>
      <p class="note">
        当前驱动 ·
        {{ state!.agentDriver }}。复核时会发送候选行情、公开资料和组合持仓。
      </p>
      <div class="actions">
        <ElButton type="primary" native-type="submit" :disabled="busy"
          >保存设置</ElButton
        ><ElButton
          v-if="!state?.codex"
          :loading="testing"
          :disabled="busy || testing"
          @click="test"
          >{{
            testing ? "正在测试 · " + elapsed + " 秒" : "测试分析器连接"
          }}</ElButton
        >
      </div>
      <p v-if="testing" class="note" role="status">
        正在等待分析器回复，最长 60 秒。
      </p>
      <ElAlert
        v-else-if="result"
        style="margin-top: 12px"
        :title="result"
        :type="succeeded ? 'success' : 'error'"
        :closable="false"
        show-icon
      />
    </form>
  </section>
</template>
