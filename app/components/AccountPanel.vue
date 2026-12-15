<script setup lang="ts">
import {
  ElButton,
  ElInput,
  ElInputNumber,
  ElSelect,
  ElOption,
  ElDatePicker,
  ElTable,
  ElTableColumn,
  ElMessage,
  ElRadioGroup,
  ElRadioButton,
} from "element-plus";
import { Decimal } from "decimal.js";
import { fmt, useDesk } from "../composables/useDesk";
import type { Idea, Position } from "../../shared/types";
import { estimateSellBreakEven } from "../../shared/trade-fees";
import {
  cashAfterChange,
  parseReceipt,
  samePositions,
  type ReceiptAlert,
  type CashAction,
} from "../../shared/receipt";
const props = defineProps<{
  idea?: Idea | null;
  stock?: string;
  side?: "buy" | "sell";
}>();
const emit = defineEmits<{ done: []; stock: [code: string] }>();
const { state, send, busy, notice } = useDesk();
function formatBreakEven(position: Position) {
  const price = estimateSellBreakEven(position.cost, position.shares);
  return price === null ? "—" : fmt(price);
}
const mode = ref(props.idea || props.stock ? "fill" : "view"),
  cash = ref("0"),
  parts = ref<Position[]>([]),
  formVersion = ref(0);
const localTime = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19);
const emptyFill = () => ({
  code: props.idea?.code || props.stock || "",
  side: (props.idea?.side || props.side) === "sell" ? "sell" : "buy",
  qty: "",
  price: "",
  fee: "",
  at: localTime(),
});
const form = reactive(emptyFill());
let fillRequestId = crypto.randomUUID();
const pasted = ref(""),
  showPaste = ref(false),
  pasteStatus = ref("");
const matches = ref<ReceiptAlert[]>([]);
const alertId = ref("");
const matchWarning = ref("");
const selectedAlert = computed(() =>
  matches.value.find((a) => a.id === alertId.value),
);
const excess = computed(
  () =>
    !!selectedAlert.value && Number(form.qty) > selectedAlert.value.remaining,
);
function timeLabel(ms: number) {
  return new Date(ms + 8 * 3600000).toISOString().slice(11, 19);
}
function readReceipt() {
  try {
    const fields = parseReceipt(pasted.value);
    if (
      (props.stock || props.idea) &&
      (fields.code !== form.code || fields.side !== form.side)
    )
      throw Error("股票或方向与当前登记不符，请核对原始成交记录");
    Object.assign(form, fields);
    alertId.value = "";
    pasted.value = "";
    showPaste.value = false;
    const missing = [
      !fields.qty && "股数",
      !fields.price && "均价",
      !fields.fee && "税费合计",
      !fields.at && "完整成交时间",
    ].filter(Boolean);
    pasteStatus.value = missing.length
      ? "请补充" + missing.join("、") + "，并核对其他字段。"
      : "已预填，请核对后登记。";
  } catch (err) {
    pasteStatus.value = (err as Error).message;
  }
}
watch(
  () => [mode.value, form.code, form.side, form.at, props.idea?.id],
  (_, __, onCleanup) => {
    matches.value = [];
    alertId.value = "";
    matchWarning.value = "";
    if (
      mode.value !== "fill" ||
      props.idea ||
      !/^(60[0135]|00[0-3])\d{3}$/.test(form.code) ||
      !form.at
    )
      return;
    const time = Date.parse(form.at + "+08:00");
    if (!Number.isFinite(time)) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    $fetch<{ items: ReceiptAlert[] }>("/api/receipt-alerts", {
      method: "POST",
      body: {
        code: form.code,
        side: form.side,
        at: new Date(time).toISOString(),
      },
      signal: controller.signal,
    })
      .then(({ items }) => {
        if (!controller.signal.aborted) matches.value = items;
      })
      .catch(() => {
        if (!controller.signal.aborted)
          matchWarning.value = "暂时无法核对滴聊提醒，直接登记将归为自主交易。";
      });
  },
  { immediate: true },
);
const cashAction = ref<CashAction>("入金");
const cashValue = ref(""),
  openingCash = ref("0");
let cashRequestId = crypto.randomUUID();
const closingCash = computed(() =>
  cashAfterChange(openingCash.value, cashAction.value, cashValue.value),
);
function changeCash() {
  openingCash.value = state.value!.account.cash;
  formVersion.value = state.value!.book.version;
  cashValue.value = "";
  cashAction.value = "入金";
  cashRequestId = crypto.randomUUID();
  mode.value = "cash";
}
async function confirmCash() {
  if (!closingCash.value || busy.value) return;
  const ok = await send("confirm-cash", {
    requestId: cashRequestId,
    revision: formVersion.value,
    cash: closingCash.value,
    cashAction: cashAction.value,
  });
  if (ok || state.value?.book.ledger.some((e) => e.id === cashRequestId)) {
    notice.value = "";
    mode.value = "view";
    ElMessage.success(
      "已更新账本，可用现金 ¥" + fmt(state.value!.account.cash),
    );
  }
}
const hasSnapshot = computed(() =>
  state.value?.book.ledger.some((entry) => entry.type === "account"),
);
const preview = computed(() => {
  const qty = Number(form.qty);
  if (
    !/^\d+$/.test(form.qty) ||
    qty < 1 ||
    qty > 100_000_000 ||
    !/^\d{1,7}(\.\d{1,6})?$/.test(form.price) ||
    Number(form.price) <= 0 ||
    !/^\d{1,10}(\.\d{1,2})?$/.test(form.fee)
  )
    return null;
  const gross = new Decimal(form.price).times(qty).toDecimalPlaces(2);
  const net =
    form.side === "buy" ? gross.plus(form.fee) : gross.minus(form.fee);
  return {
    gross: gross.toFixed(2),
    net: net.abs().toFixed(2),
    label:
      form.side === "buy"
        ? "本笔支出"
        : net.isNegative()
          ? "本笔需补付"
          : "本笔到账",
  };
});
function startFill() {
  Object.assign(form, emptyFill());
  pasted.value = "";
  pasteStatus.value = "";
  showPaste.value = false;
  fillRequestId = crypto.randomUUID();
  mode.value = "fill";
}
function edit() {
  cash.value = state.value!.account.cash;
  parts.value = structuredClone(toRaw(state.value!.account.positions));
  formVersion.value = state.value!.book.version;
  mode.value = "edit";
}
async function save() {
  if (
    hasSnapshot.value &&
    samePositions(state.value!.account.positions, parts.value)
  ) {
    if (
      await send("confirm-cash", {
        cash: cash.value,
        cashAction: "余额核对",
        revision: formVersion.value,
      })
    )
      mode.value = "view";
    return;
  }
  if (
    await send("account", {
      cash: cash.value,
      positions: parts.value,
      revision: formVersion.value,
    })
  )
    mode.value = "view";
}
async function fill() {
  if (
    !form.at ||
    !hasSnapshot.value ||
    !preview.value ||
    busy.value ||
    excess.value
  )
    return;
  const recorded = () =>
    state.value?.book.ledger.find((entry) => entry.id === fillRequestId);
  if (!recorded()) {
    await send("fill", {
      ...form,
      requestId: fillRequestId,
      qty: Number(form.qty),
      at: new Date(form.at + "+08:00").toISOString(),
      idea: props.idea?.id,
      alertId: selectedAlert.value?.id,
      watchExit: !!props.stock && form.side === "buy",
    });
  }
  // 响应丢失后重试同一笔登记，用账本回执确认结果。
  const entry = recorded();
  if (entry?.type === "fill") {
    notice.value = "";
    ElMessage.success(
      "已登记" +
        (entry.fill.side === "buy" ? "买入" : "卖出") +
        " " +
        entry.fill.code +
        " · " +
        entry.fill.qty +
        " 股",
    );
    mode.value = "view";
    emit("done");
  }
}
</script>
<template>
  <section class="card">
    <header v-if="!stock">
      <h2>账户持仓</h2>
      <div class="actions">
        <ElButton v-if="hasSnapshot" @click="changeCash">出入金与余额</ElButton>
        <ElButton @click="edit">校正账户</ElButton
        ><ElButton
          type="primary"
          :disabled="mode === 'fill'"
          @click="startFill"
        >
          登记实际成交
        </ElButton>
      </div>
    </header>
    <form v-if="mode === 'cash'" @submit.prevent="confirmCash">
      <ElRadioGroup
        v-model="cashAction"
        aria-label="资金操作"
        @change="cashValue = ''"
      >
        <ElRadioButton value="入金">入金</ElRadioButton>
        <ElRadioButton value="出金">出金</ElRadioButton>
        <ElRadioButton value="余额核对">余额核对</ElRadioButton>
      </ElRadioGroup>
      <p class="sub">在券商完成资金操作后，更新这里的手动账本。</p>
      <label>
        {{
          cashAction === "余额核对" ? "券商实际可用现金" : cashAction + "金额"
        }}（元）
        <ElInput
          v-model.trim="cashValue"
          inputmode="decimal"
          required
          placeholder="按券商记录填写"
        />
      </label>
      <p class="note" aria-live="polite">
        原余额 ¥{{ fmt(openingCash) }}
        <template v-if="closingCash">
          → 更新后 <b>¥{{ fmt(closingCash) }}</b></template
        >
        <template v-else-if="cashValue">
          · 请核对金额、可用余额及小数位数</template
        >
      </p>
      <div class="actions">
        <ElButton
          type="primary"
          native-type="submit"
          :disabled="!closingCash || busy"
          >确认更新账本</ElButton
        >
        <ElButton @click="mode = 'view'">取消</ElButton>
      </div>
    </form>
    <form v-else-if="mode === 'edit'" @submit.prevent="save">
      <label>可用现金（元）<ElInput v-model="cash" required /></label>
      <ElTable :data="parts" empty-text="暂无持仓" class="positions"
        ><ElTableColumn label="股票代码" min-width="135"
          ><template #default="{ row }"
            ><ElInput
              v-model="row.code"
              required
              pattern="[0-9]{6}"
              aria-label="股票代码" /></template
        ></ElTableColumn>
        <ElTableColumn label="持股数" min-width="120"
          ><template #default="{ row }"
            ><ElInputNumber
              v-model="row.shares"
              :controls="false"
              :min="1"
              :precision="0"
              aria-label="持股数"
              required /></template
        ></ElTableColumn>
        <ElTableColumn label="可卖数" min-width="120"
          ><template #default="{ row }"
            ><ElInputNumber
              v-model="row.available"
              :controls="false"
              :min="0"
              :max="row.shares"
              :precision="0"
              aria-label="可卖数"
              required /></template
        ></ElTableColumn>
        <ElTableColumn label="成本价" min-width="125"
          ><template #default="{ row }"
            ><ElInput
              v-model="row.cost"
              aria-label="成本价"
              required /></template
        ></ElTableColumn>
        <ElTableColumn width="70"
          ><template #default="scope"
            ><ElButton link type="danger" @click="parts.splice(scope.$index, 1)"
              >移除</ElButton
            ></template
          ></ElTableColumn
        ></ElTable
      >
      <div class="actions">
        <ElButton
          native-type="button"
          @click="
            parts.push({ code: '', shares: 100, available: 100, cost: '' })
          "
        >
          添加持仓</ElButton
        ><ElButton native-type="submit" type="primary" :disabled="busy"
          >保存账户</ElButton
        ><ElButton native-type="button" @click="mode = 'view'">取消</ElButton>
      </div>
    </form>
    <form v-else-if="mode === 'fill'" @submit.prevent="fill">
      <h3>{{ idea ? "登记与提醒关联的成交" : "登记券商实际成交" }}</h3>
      <p v-if="!hasSnapshot" class="note">
        请先录入成交前的可用现金和持仓。快照已包含的成交无需再登记。
        <ElButton v-if="!stock && !idea" link type="primary" @click="edit"
          >录入账户</ElButton
        >
      </p>
      <p v-else class="sub">按券商成交明细填写，只登记已成交的部分。</p>
      <div v-if="hasSnapshot" class="paste-receipt">
        <ElButton
          link
          type="primary"
          @click="
            showPaste = !showPaste;
            pasteStatus = '';
          "
          >{{ showPaste ? "收起" : "粘贴券商成交记录" }}</ElButton
        >
        <template v-if="showPaste">
          <ElInput
            v-model="pasted"
            type="textarea"
            :rows="3"
            maxlength="4000"
            aria-label="券商成交记录"
            placeholder="粘贴一笔成交短信，或表头和一行交割单。仅在本机识别。"
          />
          <ElButton :disabled="!pasted.trim()" @click="readReceipt"
            >识别并预填</ElButton
          >
        </template>
        <small v-if="pasteStatus" role="status">{{ pasteStatus }}</small>
      </div>
      <div class="fields">
        <label
          >股票代码<ElInput
            v-model="form.code"
            :readonly="!!idea || !!stock"
            required
            pattern="[0-9]{6}" /></label
        ><label
          >方向<ElSelect v-model="form.side" :disabled="!!idea || !!stock">
            <ElOption value="buy" label="买入" />
            <ElOption value="sell" label="卖出" /> </ElSelect></label
        ><label
          >实际成交股数<ElInput
            v-model.trim="form.qty"
            inputmode="numeric"
            pattern="[0-9]+"
            placeholder="按成交股数填写"
            required /></label
        ><label
          >成交均价（元）<ElInput
            v-model.trim="form.price"
            inputmode="decimal"
            placeholder="按成交均价填写"
            required /></label
        ><label
          >实际税费合计（元）<ElInput
            v-model.trim="form.fee"
            inputmode="decimal"
            placeholder="按交割单填写，无费用填 0"
            required /></label
        ><label
          >成交时间（北京时间）<ElDatePicker
            v-model="form.at"
            type="datetime"
            format="YYYY-MM-DD HH:mm:ss"
            value-format="YYYY-MM-DDTHH:mm:ss"
            :clearable="false"
            required
        /></label>
      </div>
      <label v-if="matches.length">
        关联滴聊提醒（选填）
        <ElSelect
          v-model="alertId"
          clearable
          placeholder="默认自主交易，点此选择对应的提醒"
        >
          <ElOption
            v-for="item in matches"
            :key="item.id"
            :value="item.id"
            :label="
              timeLabel(item.sent) +
              ' · ' +
              item.price +
              ' · 可关联 ' +
              item.remaining +
              ' 股'
            "
          />
        </ElSelect>
        <small v-if="excess" role="alert"
          >超过本条提醒剩余股数，请分笔登记或取消关联。</small
        >
      </label>
      <small v-if="matchWarning">{{ matchWarning }}</small>
      <p v-if="preview" class="note" aria-live="polite">
        {{ preview.label }} <strong>¥{{ fmt(preview.net) }}</strong>
        <small>
          · 成交额 ¥{{ fmt(preview.gross) }} · 税费 ¥{{ fmt(form.fee) }}</small
        >
      </p>
      <p
        v-else-if="form.qty && form.price && form.fee"
        class="note"
        role="status"
      >
        请核对成交股数为正整数、均价大于零且最多六位小数、税费最多两位小数。
      </p>
      <div class="actions">
        <ElButton
          native-type="submit"
          type="primary"
          :disabled="busy || !hasSnapshot || !preview || !form.at || excess"
          >{{
            stock && form.side === "buy" && !state?.monitor.running
              ? "登记买入并开启监控"
              : "登记成交"
          }}</ElButton
        ><ElButton
          native-type="button"
          @click="
            mode = 'view';
            emit('done');
          "
        >
          取消
        </ElButton>
      </div>
    </form>
    <template v-else
      ><p class="note">
        可用现金 <strong>¥ {{ fmt(state!.account.cash) }}</strong>
      </p>
      <ElTable
        class="holdings-table"
        :data="state!.account.positions"
        empty-text="暂无持仓，可通过「校正账户」录入券商数据。"
        ><ElTableColumn prop="code" label="股票代码" min-width="100"
          ><template #default="{ row }"
            ><ElButton
              v-if="state?.book.settings.feed === 'akshare'"
              link
              type="primary"
              @click="emit('stock', row.code)"
              >{{ row.code }} · 详情</ElButton
            ><span v-else>{{ row.code }}</span></template
          ></ElTableColumn
        ><ElTableColumn
          prop="shares"
          label="持股数"
          align="right"
          min-width="64" /><ElTableColumn
          prop="available"
          label="可卖数"
          align="right"
          min-width="64" /><ElTableColumn
          prop="cost"
          label="成本价（元）"
          align="right"
          min-width="100" /><ElTableColumn
          label="卖出保本价（元）"
          align="right"
          min-width="130"
          :formatter="formatBreakEven"
      /></ElTable>
      <small v-if="state!.account.positions.length"
        >保本价按每只股票剩余股数一次卖完估算，含卖出税费。</small
      ></template
    >
  </section>
</template>
<style scoped>
.paste-receipt {
  display: grid;
  justify-items: start;
  gap: 8px;
  margin-bottom: 12px;
}
.paste-receipt small {
  color: var(--ink-soft);
}
</style>
