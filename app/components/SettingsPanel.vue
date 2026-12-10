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
cfg.hideReportAmounts ??= true;
cfg.budgetMode ??= "custom";
cfg.tradeAmount ??= cfg.single;
async function save() {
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
          >刷新间隔（秒）<ElInputNumber
            v-model="cfg.interval"
            :min="5"
            :max="300"
            :precision="0"
            controls-position="right"
            required
        /></label>
      </div>
      <p v-if="cfg.feed === 'akshare'" class="note">
        免费研究模式跟踪持仓和股票池，盘中至少间隔 60
        秒刷新。收盘后可以回看，无需令牌。开启自动选股后，按预算扫描沪深主板普通
        A 股，候选通过复核后自动入池。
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
          :loading="testing"
          :disabled="busy || testing"
          @click="test"
          >{{
            testing ? "正在测试 · " + elapsed + " 秒" : "测试 Codex 连接"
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
