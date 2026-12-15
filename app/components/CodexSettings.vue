<script setup lang="ts">
import {
  ElSelect,
  ElOption,
  ElSwitch,
  ElButton,
  ElMessage,
  ElTag,
  ElAlert,
} from "element-plus";
import {
  baseProfile,
  effortName,
  profileName,
  type CodexProfile,
  type CodexView,
} from "../../shared/codex";
import { useDesk } from "../composables/useDesk";

const props = defineProps<{ settings: CodexView }>();
const { state, busy, send, notice } = useDesk();
const profiles = reactive({
  main: baseProfile(props.settings.config),
  intraday: baseProfile(
    props.settings.config.intraday ?? props.settings.config,
  ),
});
const separate = ref(!!props.settings.config.intraday);
const draft = computed(() => ({
  ...profiles.main,
  ...(separate.value ? { intraday: profiles.intraday } : {}),
}));
const changed = computed(
  () => JSON.stringify(draft.value) !== JSON.stringify(props.settings.config),
);
type Slot = keyof typeof profiles;
const keys = computed<Slot[]>(() =>
  separate.value ? ["main", "intraday"] : ["main"],
);
const option = (p: CodexProfile) =>
  props.settings.models.find((m) => m.model === p.model);
const valid = (p: CodexProfile) =>
  option(p)?.efforts.includes(p.effort) === true;
function changeModel(slot: Slot, model: string) {
  const p = profiles[slot];
  p.model = model;
  const choices = option(p)?.efforts;
  if (choices?.length && !choices.includes(p.effort))
    p.effort = choices.includes("medium") ? "medium" : choices[0]!;
}
function toggle() {
  if (separate.value) profiles.intraday = baseProfile(profiles.main);
}
const checking = ref<Slot | null>(null),
  seconds = ref(0);
const result = ref<{ ok: boolean; message: string }>();
let timer: ReturnType<typeof setInterval> | undefined;
let controller: AbortController | undefined;
onBeforeUnmount(() => {
  clearInterval(timer);
  controller?.abort();
});
watch(
  () => JSON.stringify(draft.value),
  () => {
    result.value = undefined;
  },
);
async function test(slot: Slot) {
  if (checking.value || !valid(profiles[slot])) return;
  checking.value = slot;
  result.value = undefined;
  seconds.value = 0;
  const start = Date.now();
  timer = setInterval(
    () => (seconds.value = Math.floor((Date.now() - start) / 1000)),
    500,
  );
  controller = new AbortController();
  try {
    const res = await $fetch<{ ok: boolean; label: string }>(
      "/api/agent-test",
      {
        method: "POST",
        body: { profile: baseProfile(profiles[slot]) },
        retry: 0,
        timeout: 65000,
        signal: controller.signal,
      },
    );
    result.value = {
      ok: res.ok,
      message:
        res.label +
        " 连接成功，用时 " +
        Math.max(1, Math.round((Date.now() - start) / 1000)) +
        " 秒" +
        (changed.value ? "。新选择尚未保存。" : "。"),
    };
  } catch (err) {
    result.value = {
      ok: false,
      message:
        (err as { data?: { message?: string } }).data?.message ||
        "本次测试未收到回复，请核对连接或稍后重试。",
    };
  } finally {
    clearInterval(timer);
    checking.value = null;
  }
}
async function save() {
  if (
    !changed.value ||
    checking.value ||
    busy.value ||
    !keys.value.every((k) => valid(profiles[k]))
  )
    return;
  if (await send("codex-settings", { codex: draft.value }))
    ElMessage.success("模型设置已保存，下一次分析生效");
  else
    result.value = { ok: false, message: notice.value || "保存失败，请重试" };
}
</script>
<template>
  <section class="card model-settings">
    <header>
      <h2>Codex 模型</h2>
      <ElTag round size="small" :type="changed ? 'warning' : 'success'">{{
        changed ? "有未保存的修改" : "已配置"
      }}</ElTag>
    </header>
    <p class="effective">
      当前配置 <b>{{ profileName(settings.config) }}</b
      ><template v-if="settings.config.intraday">
        · 盘中 <b>{{ profileName(settings.config.intraday) }}</b></template
      >
    </p>
    <p v-if="state?.book.settings.analyst !== 'codex'" class="note">
      当前使用规则分析。切换到「本机 Codex」后会使用以下配置。
    </p>
    <form @submit.prevent="save">
      <template v-for="key in keys" :key="key">
        <div class="profile-fields">
          <label
            >{{ key === "main" ? "默认模型" : "盘中模型" }}
            <ElSelect
              :model-value="profiles[key].model"
              :aria-label="key === 'main' ? '默认模型' : '盘中模型'"
              :disabled="!!checking || busy"
              @change="changeModel(key, $event)"
            >
              <ElOption
                v-for="m in settings.models"
                :key="m.model"
                :label="m.label"
                :value="m.model"
              />
            </ElSelect>
          </label>
          <label
            >{{ key === "main" ? "推理强度" : "盘中推理强度" }}
            <ElSelect
              v-model="profiles[key].effort"
              :aria-label="key === 'main' ? '推理强度' : '盘中推理强度'"
              :disabled="!!checking || busy"
            >
              <ElOption
                v-for="e in option(profiles[key])?.efforts"
                :key="e"
                :label="effortName(e)"
                :value="e"
              />
            </ElSelect>
          </label>
          <ElButton
            native-type="button"
            :loading="checking === key"
            :disabled="busy || !!checking || !valid(profiles[key])"
            @click="test(key)"
            >{{
              checking === key
                ? "测试中 · " + seconds + " 秒"
                : key === "main"
                  ? "测试 Codex 连接"
                  : "测试盘中连接"
            }}</ElButton
          >
        </div>
        <p v-if="!valid(profiles[key])" class="note">
          这组模型和强度当前不可选，请重新选择。
        </p>
        <div v-if="key === 'main'" class="separate">
          <ElSwitch
            v-model="separate"
            :disabled="!!checking || busy"
            aria-label="盘中单独设置"
            @change="toggle"
          />
          <span>盘中单独设置</span>
        </div>
      </template>
      <p class="hint">
        {{
          separate
            ? "盘中选股和信号复核使用盘中配置，盘前、盘后和手动复盘使用默认配置。"
            : "选股、盘中复核和复盘共用默认配置。"
        }}推理强度越高，等待时间可能越长。
      </p>
      <ElAlert
        v-if="result"
        :type="result.ok ? 'success' : 'error'"
        :closable="false"
        show-icon
        :title="result.message"
        role="status"
      />
      <div class="save-model">
        <ElButton
          type="primary"
          native-type="submit"
          :disabled="
            busy ||
            !!checking ||
            !changed ||
            !keys.every((k) => valid(profiles[k]))
          "
          >保存模型设置</ElButton
        >
        <small role="status">{{
          checking
            ? "正在用空数据测试，最长 60 秒。"
            : "仅影响观市，保存后下一次分析生效。"
        }}</small>
      </div>
    </form>
  </section>
</template>
<style scoped>
.model-settings {
  margin-bottom: 16px;
}
.model-settings header {
  margin-bottom: 12px;
}
.effective,
.hint,
.save-model small {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
.effective {
  margin: 0 0 14px;
}
.effective b {
  color: var(--ink);
  margin-left: 6px;
}
.profile-fields {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) 152px;
  gap: 12px;
  align-items: end;
}
.profile-fields label {
  min-width: 0;
  display: grid;
  gap: 6px;
}
.separate,
.save-model {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 14px;
}
.separate {
  margin-bottom: 8px;
}
.hint {
  margin: 6px 0 12px;
}
@media (max-width: 720px) {
  .profile-fields {
    grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  }
  .profile-fields .el-button {
    grid-column: 1/-1;
  }
}
@media (max-width: 400px) {
  .profile-fields {
    grid-template-columns: 1fr;
  }
}
</style>
