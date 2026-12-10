<script setup lang="ts">
import {
  ElInput,
  ElButton,
  ElTag,
  ElCollapse,
  ElCollapseItem,
} from "element-plus";
import {
  buyRows,
  planStatus,
  reduceQuantity,
  referenceBand,
} from "../../shared/daily-plan";
import { capitalSplit, estimatedDebit, trancheUsed } from "../../shared/ledger";
import { holdingDiscipline } from "../../shared/action-cue";
import { cashAtRisk } from "../../shared/stock-risk";
import { catalog } from "../../shared/types";
import { fmt, stamp, useDesk } from "../composables/useDesk";
const emit = defineEmits<{ go: [tab: string]; stock: [code: string] }>();
const { state, busy, send } = useDesk();
const view = computed(() => state.value!);
const mon = computed(() => view.value.monitor);
const plan = computed(() => mon.value.plan);
const quote = (code: string) => mon.value.quotes.find((q) => q.code === code);
const marks = computed(() => {
  const out: Record<string, number> = {};
  for (const h of plan.value?.holdings || []) out[h.code] = h.basis.close;
  for (const q of mon.value.quotes) out[q.code] = q.price;
  return out;
});
const buys = computed(() =>
  buyRows(
    plan.value?.buys || [],
    view.value.account,
    view.value.book.settings,
    marks.value,
  ),
);
const auto = computed(() => view.value.book.settings.budgetMode === "auto");
const allocation = computed(() =>
  capitalSplit(view.value.account, view.value.book.settings.budget),
);
const first = computed(() => buys.value[0]);
const used = computed(
  () =>
    !!first.value && trancheUsed(view.value.book.ledger, first.value.basis.day),
);
const needsCash = computed(
  () => !view.value.book.cashConfirmed && Number(view.value.account.cash) === 0,
);
const editingCash = ref(false),
  confirmedCash = ref("");
async function confirmCash() {
  if (await send("confirm-cash", { cash: confirmedCash.value.trim() })) {
    editingCash.value = false;
    confirmedCash.value = "";
  }
}
const poolRows = computed(() =>
  view.value.book.pool.map((p) => ({
    ...p,
    buy: buys.value.find((x) => x.code === p.code),
    review: plan.value?.poolReviews?.find((x) => x.code === p.code),
  })),
);
const outside = computed(() =>
  buys.value.filter(
    (p) => !view.value.book.pool.some((x) => x.code === p.code),
  ),
);
const held = computed(() =>
  view.value.account.positions.map((h) => {
    const p = plan.value?.holdings.find((x) => x.code === h.code);
    const band = p ? referenceBand(p.basis, "sell") : undefined;
    const q = quote(h.code),
      stop = q?.holdingStops?.[0];
    const discipline =
      q && !q.warnings.length && stop
        ? holdingDiscipline(q.price, stop, h.available)
        : "";
    return { h, p, band, discipline };
  }),
);
</script>
<template>
  <section class="card trade-plan">
    <header>
      <h2>买卖参考</h2>
      <ElButton
        type="primary"
        :loading="mon.planning"
        :disabled="busy || mon.planning"
        @click="send('plan')"
        >{{ mon.planning ? "分析中" : "选股" }}</ElButton
      >
    </header>
    <p
      class="note"
      v-if="
        mon.planning || (mon.planMessage && mon.planMessage !== '预案已更新')
      "
      role="status"
    >
      {{ mon.planMessage }}
    </p>
    <p v-if="plan" class="market-mode" role="status">
      {{
        !plan.marketTrend
          ? "大盘数据待更新 · 暂停新增买入"
          : plan.marketTrend.close < plan.marketTrend.ma
            ? "大盘偏弱 · 只跟踪持仓和观察股"
            : "大盘筛选通过 · 等待个股买点"
      }}
      <small v-if="plan.marketTrend"
        >沪深 300 · {{ plan.marketTrend.day }} 收盘</small
      >
    </p>
    <div v-if="auto" class="allocation">
      <small
        >自动分配 · 总投入 {{ fmt(view.book.settings.budget) }} 元 · 每份
        {{ fmt(allocation.tranche) }} 元</small
      >
      <p v-if="used"><b>本轮已买入，等待下一轮。</b></p>
      <p v-else-if="first">
        <b>优先观察 {{ first.name }}</b> · {{ fmt(first.low) }}–{{
          fmt(first.high)
        }}
        元
      </p>
      <p v-else>
        <b>{{
          mon.planning ? "正在选股" : plan ? "本轮先观察" : "等待选股"
        }}</b>
      </p>
      <p v-if="first && !used">
        {{ needsCash ? "按预算试算" : "条件触发时参考" }}
        {{ needsCash ? first.budgetQty : first.actualQty }} 股 · 约
        {{
          fmt(
            estimatedDebit(
              needsCash ? first.budgetQty : first.actualQty,
              first.high,
            ).toNumber(),
          )
        }}
        元
      </p>
      <p v-if="needsCash" class="note">
        还需核对一次券商可用现金。<ElButton
          link
          type="primary"
          @click="editingCash = !editingCash"
          >核对现金</ElButton
        >
      </p>
      <p v-else class="note">
        可用现金 {{ fmt(view.account.cash) }} 元 · 持仓成本
        {{ fmt(allocation.invested) }} 元
      </p>
      <form
        v-if="editingCash && needsCash"
        class="cash-form"
        @submit.prevent="confirmCash"
      >
        <label
          >券商实际可用现金（元）<ElInput
            v-model="confirmedCash"
            inputmode="decimal"
            required
            placeholder="照券商账户填写" /></label
        ><ElButton
          native-type="submit"
          type="primary"
          :disabled="busy || !confirmedCash.trim()"
          >确认余额</ElButton
        >
      </form>
    </div>
    <p
      v-for="p in buys.filter((p) => p.stop != null && !(auto && used))"
      :key="p.code"
      class="note"
    >
      {{ p.name }} · 保护线 {{ fmt(p.stop!) }} 元
      <span v-if="p.actualQty">
        · 跌至该线约亏
        {{ fmt(cashAtRisk(p.high, p.stop, p.actualQty)!) }} 元（未含费用）</span
      >
    </p>
    <h3>股票池买入参考 · {{ poolRows.length }} 只</h3>
    <p v-if="!poolRows.length">
      <ElButton link type="primary" @click="emit('go', '股票池')"
        >去股票池添加</ElButton
      >
    </p>
    <div v-for="row in poolRows" :key="row.code" class="review-row">
      <ElButton link type="primary" @click="emit('stock', row.code)"
        >{{ row.name }} · {{ row.code }}</ElButton
      >
      <span>{{
        row.buy
          ? fmt(row.buy.low) +
            "–" +
            fmt(row.buy.high) +
            " 元 · 可买 " +
            (auto && used ? 0 : row.buy.actualQty) +
            " 股"
          : ""
      }}</span>
      <ElTag :type="row.buy ? 'primary' : 'info'">{{
        row.buy
          ? auto && used
            ? "本轮已登记"
            : planStatus("buy", row.buy.basis, quote(row.code), mon.running)
          : row.review?.status || (mon.planning ? "分析中" : "待分析")
      }}</ElTag>
    </div>
    <template v-if="outside.length"
      ><h3>池外新候选</h3>
      <div v-for="p in outside" :key="p.code" class="plan-line">
        <ElButton link type="primary" @click="emit('stock', p.code)"
          >{{ p.name }} · {{ p.code }}</ElButton
        ><span
          >{{ fmt(p.low) }}–{{ fmt(p.high) }} 元 · 可买
          {{ p.actualQty }} 股</span
        >
      </div>
    </template>
    <p v-if="plan?.marketWarning" class="note">{{ plan.marketWarning }}</p>
    <h3>我的持仓</h3>
    <p v-if="!held.length">
      <ElButton link @click="emit('go', '我的账户')">录入持仓</ElButton>
    </p>
    <div v-for="{ h, p, discipline } in held" :key="h.code" class="plan-line">
      <ElButton link type="primary" @click="emit('stock', h.code)"
        >{{ p?.name || catalog[h.code] || h.code }} ·
        {{ h.shares }} 股</ElButton
      ><ElButton link type="primary" @click="emit('stock', h.code)"
        >看买卖价 ›</ElButton
      ><small v-if="discipline" class="holding-note">{{ discipline }}</small>
    </div>
    <ElCollapse v-if="plan"
      ><ElCollapseItem title="看筛选依据"
        ><p>
          {{ plan.analyst }} · {{ stamp(plan.generated) }}
          <span v-if="plan.scanned">
            · 全市场初筛：沪深主板 {{ plan.mainboard }} 只，符合初筛
            {{ plan.eligible }} 只。</span
          >
        </p>
        <p
          v-for="row in poolRows.filter((r) => r.review?.reason)"
          :key="row.code"
        >
          {{ row.name }} · {{ row.review?.reason }}
        </p>
        <p v-for="p in outside" :key="p.code">{{ p.name }} · {{ p.reason }}</p>
        <p v-for="{ h, p, band } in held" :key="h.code">
          <template v-if="p && band"
            >{{ p.name }} · {{ p.reason }} ·
            {{ p.observeOnly ? "观察" : "减仓参考" }} {{ fmt(band.low) }}–{{
              fmt(band.high)
            }}
            元<span v-if="!p.observeOnly">
              · {{ reduceQuantity(h.available) }} 股</span
            ></template
          >
        </p>
      </ElCollapseItem></ElCollapse
    >
  </section>
</template>
<style scoped>
.holding-note {
  flex-basis: 100%;
  margin-bottom: 5px;
}
.market-mode small {
  margin-left: 8px;
}
.allocation {
  padding: 12px;
  background: #f4f7fb;
  border-radius: 8px;
}
.cash-form {
  display: flex;
  align-items: end;
  gap: 10px;
  flex-wrap: wrap;
}
.review-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 7px 0;
  border-bottom: 1px solid var(--edge);
}
.review-row > span {
  margin-left: auto;
  font-size: 13px;
}

.trade-plan {
  margin-bottom: 16px;
}
.trade-plan h3 {
  margin: 20px 0 8px;
  font-size: 16px;
}
.trade-plan article {
  padding: 12px 0;
  border-top: 1px solid #e2e7ef;
}
.trade-plan p {
  margin: 7px 0;
  line-height: 1.6;
}
.trade-plan small {
  color: #52627a;
}
.plan-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
