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
} from "element-plus";
import { fmt, useDesk } from "../composables/useDesk";
import type { Idea, Position } from "../../shared/types";
const props = defineProps<{
  idea?: Idea | null;
  stock?: string;
  side?: "buy" | "sell";
}>();
const emit = defineEmits<{ done: []; stock: [code: string] }>();
const { state, send, busy } = useDesk();
const mode = ref(props.idea || props.stock ? "fill" : "view"),
  cash = ref("0"),
  parts = ref<Position[]>([]),
  formVersion = ref(0);
const localTime = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19);
const form = reactive({
  code: props.idea?.code || props.stock || "",
  side: (props.idea?.side || props.side) === "sell" ? "sell" : "buy",
  qty: props.idea?.qty || 100,
  price: "",
  fee: "0",
  at: localTime(),
});
function edit() {
  cash.value = state.value!.account.cash;
  parts.value = structuredClone(toRaw(state.value!.account.positions));
  formVersion.value = state.value!.book.version;
  mode.value = "edit";
}
async function save() {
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
  if (!form.at) return;
  if (
    await send("fill", {
      ...form,
      at: new Date(form.at + "+08:00").toISOString(),
      idea: props.idea?.id,
      watchExit: !!props.stock && form.side === "buy",
    })
  ) {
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
        <ElButton @click="edit">校正账户</ElButton
        ><ElButton
          type="primary"
          @click="
            mode = 'fill';
            form.at = localTime();
          "
        >
          登记实际成交
        </ElButton>
      </div>
    </header>
    <form v-if="mode === 'edit'" @submit.prevent="save">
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
      <h3>{{ idea ? "回填关联建议" : "自主成交" }}</h3>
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
          >实际成交股数<ElInputNumber
            v-model="form.qty"
            :min="1"
            :precision="0"
            controls-position="right"
            required /></label
        ><label>成交均价（元）<ElInput v-model="form.price" required /></label
        ><label>费用合计（元）<ElInput v-model="form.fee" required /></label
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
      <div class="actions">
        <ElButton native-type="submit" type="primary" :disabled="busy">{{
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
          min-width="100" /></ElTable
    ></template>
  </section>
</template>
