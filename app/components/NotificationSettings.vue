<script setup lang="ts">
import { ElButton, ElInput, ElSwitch, ElTimeSelect } from "element-plus";
import { useDesk } from "../composables/useDesk";
const { state, send, busy, notice } = useDesk();
const draft = reactive({ ...state.value!.notifications.settings });
const version = ref(state.value!.notifications.version);
const webhook = ref("");
const schedules = [
  {
    kind: "morning",
    time: "morningTime",
    label: "盘前简报",
    start: "09:00",
    end: "09:29",
  },
  {
    kind: "close",
    time: "closeTime",
    label: "盘后小结",
    start: "15:05",
    end: "15:59",
  },
  {
    kind: "week",
    time: "weekTime",
    label: "周五复盘",
    start: "15:05",
    end: "15:59",
  },
] as const;
const signals = [
  { key: "intraday", label: "盘中开机或唤醒时发简报" },
  { key: "buy", label: "买入提醒" },
  { key: "sell", label: "卖出提醒" },
  { key: "health", label: "行情连续中断提醒" },
] as const;
async function save() {
  if (
    await send("notifications", {
      version: version.value,
      preferences: draft,
      webhook: webhook.value.trim(),
    })
  ) {
    version.value = state.value!.notifications.version;
    webhook.value = "";
    notice.value = "盯盘通知设置已保存";
  }
}
</script>
<template>
  <section class="card">
    <header>
      <h2>盯盘与滴聊</h2>
      <ElSwitch
        :model-value="state!.monitor.running"
        :disabled="busy"
        aria-label="后台盯盘"
        inline-prompt
        active-text="盯盘中"
        inactive-text="已暂停"
        @change="(v) => send(v ? 'start' : 'pause')"
      />
    </header>
    <p class="note">
      开机登录后自动恢复上次的盯盘状态。盘中按最新行情分析，午休开机等下午开盘。离线期间的过期信号不会补发。
    </p>
    <form @submit.prevent="save">
      <div class="fields">
        <label v-for="item in signals" :key="item.key"
          >{{ item.label
          }}<ElSwitch v-model="draft[item.key]" :aria-label="item.label"
        /></label>
      </div>
      <h3 class="section-heading">定时简报（北京时间）</h3>
      <div class="fields">
        <div v-for="item in schedules" :key="item.kind">
          <label
            >{{ item.label
            }}<ElSwitch v-model="draft[item.kind]" :aria-label="item.label"
          /></label>
          <ElTimeSelect
            v-model="draft[item.time]"
            :aria-label="item.label + '时间'"
            :disabled="!draft[item.kind]"
            :clearable="false"
            :start="item.start"
            :end="item.end"
            step="00:01"
            include-end-time
          />
        </div>
      </div>
      <div class="fields">
        <label
          >滴聊机器人地址<ElInput
            v-model="webhook"
            type="password"
            autocomplete="new-password"
            :placeholder="
              state!.notifications.configured
                ? '已配置，留空保留'
                : '粘贴滴聊 webhook 地址'
            "
        /></label>
      </div>
      <ElButton native-type="submit" type="primary" :disabled="busy"
        >保存通知设置</ElButton
      >
    </form>
  </section>
</template>
