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
const marketTone = computed(() => {
  const trend = plan.value?.marketTrend;
  if (!trend) return "is-pending";
  return trend.close < trend.ma ? "is-weak" : "is-strong";
});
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
    return { h, p, band, stop, discipline };
  }),
);
const tagTone = (label: string, hasBuy: boolean) =>
  label.includes("已触发")
    ? "danger"
    : hasBuy
      ? "primary"
      : label.includes("偏弱") ||
          label.includes("不足") ||
          label.includes("下方")
        ? "warning"
        : "info";
</script>
<template>
  <section class="card trade-plan">
    <header>
      <h2>买卖参考</h2>
      <ElButton
        type="primary"
        size="small"
        :loading="mon.planning && !mon.refreshingPool"
        title="只分析股票池和持仓，不更换股票"
        :disabled="busy || mon.planning"
        @click="send('plan')"
        >{{
          mon.planning && !mon.refreshingPool ? "分析中…" : "重新分析"
        }}</ElButton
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
    <p v-if="!mon.planning && plan?.reviewWarning" class="note" role="status">
      {{ plan.reviewWarning }} 可点「重新分析」重试。
    </p>
    <div v-if="plan" class="market-pill" :class="marketTone" role="status">
      <div class="market-pill-left">
        <span class="regime-dot" />
        <strong>{{
          !plan.marketTrend
            ? "大盘数据待更新 · 暂停新增买入"
            : plan.marketTrend.close < plan.marketTrend.ma
              ? "大盘偏弱 · 只跟踪持仓和观察股"
              : "大盘筛选通过 · 等待个股买点"
        }}</strong>
      </div>
      <small v-if="plan.marketTrend"
        >沪深 300 · {{ plan.marketTrend.day }} 收盘<template
          v-if="plan.marketTrend.source"
        >
          · {{ plan.marketTrend.source }}</template
        ><template v-if="plan.breadth">
          · 主板上涨 {{ (plan.breadth.ratio * 100).toFixed(0) }}%</template
        ></small
      >
    </div>

    <div v-if="auto" class="allocation">
      <div class="allocation-top">
        <small
          >自动分配（分 5 份）· 总投入 ¥{{ fmt(view.book.settings.budget) }} ·
          每份 ¥{{ fmt(allocation.tranche) }}</small
        >
        <ElButton
          v-if="first && !used"
          link
          type="primary"
          size="small"
          @click="emit('stock', first.code)"
          >打开速抄单 ›</ElButton
        >
      </div>
      <div v-if="used" class="allocation-state">
        <b>本轮已登记买入，等待下一交易轮次。</b>
      </div>
      <div v-else-if="first" class="spotlight">
        <div class="spotlight-head">
          <button
            type="button"
            class="stock-link"
            @click="emit('stock', first.code)"
          >
            {{ first.name }} <small>{{ first.code }}</small>
          </button>
          <span class="price-pill"
            >¥{{ fmt(first.low) }} – {{ fmt(first.high) }}</span
          >
        </div>
        <div class="spotlight-grid">
          <div>
            <small>{{ needsCash ? "按预算试算" : "触发参考股数" }}</small>
            <b>{{ needsCash ? first.budgetQty : first.actualQty }} 股</b>
          </div>
          <div>
            <small>预估成交额（含费）</small>
            <b
              >¥{{
                fmt(
                  estimatedDebit(
                    needsCash ? first.budgetQty : first.actualQty,
                    first.high,
                  ).toNumber(),
                )
              }}</b
            >
          </div>
          <div v-if="first.stop != null">
            <small>保护线 / 预计风险</small>
            <b class="risk-val"
              >¥{{ fmt(first.stop) }}
              <em v-if="first.actualQty"
                >(-¥{{
                  fmt(cashAtRisk(first.high, first.stop, first.actualQty)!)
                }})</em
              ></b
            >
          </div>
        </div>
      </div>
      <div v-else class="allocation-state">
        <b>{{
          mon.planning
            ? mon.refreshingPool
              ? "正在刷新股票池…"
              : "正在分析股票池和持仓…"
            : plan?.reviewWarning
              ? "复核不完整，暂未确认买点"
              : plan
                ? "本轮暂无达标买点，先观察"
                : "点「重新分析」查看股票池和持仓"
        }}</b>
      </div>

      <div v-if="needsCash" class="cash-bar is-warn">
        <span>还需核对一次券商可用现金，才能算出准确可买股数。</span>
        <ElButton
          link
          type="primary"
          size="small"
          @click="editingCash = !editingCash"
          >{{ editingCash ? "取消" : "核对现金" }}</ElButton
        >
      </div>
      <div v-else class="cash-bar">
        <span
          >可用现金 <b>¥{{ fmt(view.account.cash) }}</b></span
        >
        <span
          >已投入持仓成本 <b>¥{{ fmt(allocation.invested) }}</b></span
        >
      </div>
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

    <div
      v-if="!auto && buys.some((p) => p.stop != null)"
      class="risk-strip-list"
    >
      <div
        v-for="p in buys.filter((p) => p.stop != null)"
        :key="p.code"
        class="risk-strip"
      >
        <span
          >{{ p.name }} · 保护线 <b>¥{{ fmt(p.stop!) }}</b></span
        >
        <small v-if="p.actualQty"
          >跌至该线约亏 ¥{{
            fmt(cashAtRisk(p.high, p.stop, p.actualQty)!)
          }}（未含费）</small
        >
      </div>
    </div>

    <div class="subhead">
      <h3>股票池买入参考</h3>
      <small>{{ poolRows.length }} 只</small>
    </div>
    <p v-if="!poolRows.length" class="empty-inline">
      尚未添加观察股，<ElButton
        link
        type="primary"
        @click="emit('go', '股票池')"
        >去股票池添加或刷新</ElButton
      >
    </p>
    <div v-else class="item-list">
      <div
        v-for="row in poolRows"
        :key="row.code"
        class="plan-row"
        role="button"
        tabindex="0"
        @click="emit('stock', row.code)"
        @keydown.enter="emit('stock', row.code)"
      >
        <div class="plan-row-title">
          <strong>{{ row.name }}</strong>
          <small>{{ row.code }}</small>
        </div>
        <span v-if="row.buy" class="plan-row-mid">
          ¥{{ fmt(row.buy.low) }}–{{ fmt(row.buy.high) }} ·
          <b>{{ auto && used ? 0 : row.buy.actualQty }} 股</b>
        </span>
        <ElTag
          size="small"
          effect="light"
          :type="
            tagTone(
              row.buy
                ? auto && used
                  ? '本轮已登记'
                  : planStatus(
                      'buy',
                      row.buy.basis,
                      quote(row.code),
                      mon.running,
                    )
                : row.review?.status || (mon.planning ? '分析中' : '待分析'),
              !!row.buy,
            )
          "
          >{{
            row.buy
              ? auto && used
                ? "本轮已登记"
                : planStatus("buy", row.buy.basis, quote(row.code), mon.running)
              : row.review?.status || (mon.planning ? "分析中" : "待分析")
          }}</ElTag
        >
      </div>
    </div>

    <template v-if="outside.length">
      <div class="subhead">
        <h3>池外新候选</h3>
        <small>{{ outside.length }} 只</small>
      </div>
      <div class="item-list">
        <div
          v-for="p in outside"
          :key="p.code"
          class="plan-row"
          role="button"
          tabindex="0"
          @click="emit('stock', p.code)"
          @keydown.enter="emit('stock', p.code)"
        >
          <div class="plan-row-title">
            <strong>{{ p.name }}</strong>
            <small>{{ p.code }}</small>
          </div>
          <span class="plan-row-mid"
            >¥{{ fmt(p.low) }}–{{ fmt(p.high) }} ·
            <b>{{ p.actualQty }} 股</b></span
          >
        </div>
      </div>
    </template>

    <p v-if="plan?.marketWarning" class="note">{{ plan.marketWarning }}</p>

    <div class="subhead">
      <h3>我的持仓保护</h3>
      <small>{{ held.length }} 只</small>
    </div>
    <p v-if="!held.length" class="empty-inline">
      当前空仓，<ElButton link type="primary" @click="emit('go', '我的账户')"
        >去录入持仓</ElButton
      >
    </p>
    <div v-else class="item-list">
      <div
        v-for="{ h, p, stop, discipline } in held"
        :key="h.code"
        class="holding-row"
        role="button"
        tabindex="0"
        @click="emit('stock', h.code)"
        @keydown.enter="emit('stock', h.code)"
      >
        <div class="holding-row-top">
          <div class="plan-row-title">
            <strong>{{ p?.name || catalog[h.code] || h.code }}</strong>
            <small>{{ h.shares }} 股（可卖 {{ h.available }}）</small>
          </div>
          <span class="holding-cta"
            >{{ stop ? "保护线 ¥" + fmt(stop) : "看买卖价" }} ›</span
          >
        </div>
        <small v-if="discipline" class="holding-note">{{ discipline }}</small>
      </div>
    </div>

    <ElCollapse v-if="plan"
      ><ElCollapseItem title="查看本轮分析依据">
        <p>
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
          <b>{{ row.name }}</b> · {{ row.review?.reason }}
        </p>
        <p v-for="p in outside" :key="p.code">
          <b>{{ p.name }}</b> · {{ p.reason }}
        </p>
        <p v-for="{ h, p, band } in held" :key="h.code">
          <template v-if="p && band"
            ><b>{{ p.name }}</b> · {{ p.reason }} ·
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
.market-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 13px;
  border-radius: var(--radius-soft);
  margin-bottom: 14px;
  border: 1px solid var(--edge);
  background: var(--surface-soft);
}
.market-pill-left {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
}
.regime-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #94a3b8;
  flex-shrink: 0;
}
.market-pill.is-strong {
  background: var(--loss-bg);
  border-color: #c5e6d8;
}
.market-pill.is-strong .regime-dot {
  background: #147d56;
}
.market-pill.is-strong strong {
  color: #105e41;
}
.market-pill.is-weak {
  background: var(--warn-bg);
  border-color: #f0d7ac;
}
.market-pill.is-weak .regime-dot {
  background: #c77710;
}
.market-pill.is-weak strong {
  color: #854d0e;
}
.allocation {
  padding: 14px;
  background: var(--surface-soft);
  border: 1px solid var(--edge);
  border-radius: 12px;
  display: grid;
  gap: 10px;
}
.allocation-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.allocation-state {
  font-size: 14px;
  color: var(--ink-soft);
  padding: 4px 0;
}
.spotlight {
  padding: 12px 14px;
  background: var(--surface);
  border: 1px solid #d5e0f5;
  border-radius: 10px;
  display: grid;
  gap: 10px;
}
.spotlight-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.stock-link {
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
  cursor: pointer;
}
.stock-link:hover {
  color: var(--accent);
}
.stock-link small {
  font-weight: 500;
  margin-left: 4px;
}
.price-pill {
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 660;
  font-size: 14px;
}
.spotlight-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--edge);
}
.spotlight-grid small {
  display: block;
  margin-bottom: 2px;
}
.spotlight-grid b {
  font-size: 14.5px;
  color: var(--ink);
}
.risk-val {
  color: var(--warn) !important;
}
.risk-val em {
  font-style: normal;
  font-size: 12px;
  font-weight: 500;
}
.cash-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--muted);
  padding-top: 8px;
  border-top: 1px dashed var(--edge-strong);
}
.cash-bar b {
  color: var(--ink);
}
.cash-bar.is-warn {
  color: var(--warn);
}
.cash-form {
  display: flex;
  align-items: end;
  gap: 10px;
  flex-wrap: wrap;
}
.risk-strip-list {
  display: grid;
  gap: 6px;
  margin-top: 10px;
}
.risk-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 9px;
  background: var(--warn-bg);
  border: 1px solid #f0d7ac;
  font-size: 13px;
}
.subhead {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin: 18px 0 8px;
}
.empty-inline {
  font-size: 13px;
  color: var(--muted);
  padding: 8px 0;
}
.item-list {
  display: grid;
  gap: 6px;
}
.plan-row,
.holding-row {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--edge);
  background: var(--surface);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}
.plan-row:hover,
.holding-row:hover {
  border-color: var(--edge-strong);
  background: var(--surface-soft);
}
.plan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.plan-row-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.plan-row-title strong {
  font-size: 14px;
  color: var(--ink);
}
.plan-row-mid {
  margin-left: auto;
  font-size: 13px;
  color: var(--ink-soft);
}
.holding-row {
  display: grid;
  gap: 5px;
}
.holding-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.holding-cta {
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
}
.holding-note {
  color: var(--muted);
  line-height: 1.45;
}
.trade-plan p {
  margin: 6px 0;
  line-height: 1.6;
}
</style>
