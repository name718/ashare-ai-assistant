<script setup lang="ts">
import { ElInput, ElButton, ElCollapse, ElCollapseItem } from "element-plus";
import {
  buyRows,
  reduceQuantity,
  referenceBand,
} from "../../shared/daily-plan";
import { capitalSplit, estimatedDebit, trancheUsed } from "../../shared/ledger";
import { estimateSellBreakEven } from "../../shared/trade-fees";
import { cashAtRisk, riskBudget } from "../../shared/stock-risk";
import { marketRegime, marketSummary, cappedFactor } from "#desk/market-regime";
import { catalog } from "../../shared/types";
import { fmt, stamp, useDesk } from "../composables/useDesk";
const emit = defineEmits<{
  go: [tab: string];
  stock: [code: string];
  report: [name: string];
}>();
const { state, busy, send } = useDesk();
const view = computed(() => state.value!);
const mon = computed(() => view.value.monitor);
const plan = computed(() => mon.value.plan);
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
const riskLimit = computed(() => riskBudget(view.value.book.settings));
function loss(row: (typeof buys.value)[number]) {
  const amount = cashAtRisk(
    row.high,
    row.stop,
    needsCash.value ? row.budgetQty : row.actualQty,
  );
  if (amount == null) return "待核对";
  const budget = Number(view.value.book.settings.budget);
  return (
    "约亏 ¥" +
    fmt(amount) +
    (budget > 0 ? " · 占预算 " + fmt((amount / budget) * 100) + "%" : "")
  );
}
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
const trend = computed(() => plan.value?.marketTrend);
const regime = computed(() => marketRegime(trend.value));
const marketTone = computed(() =>
  regime.value.deviation == null
    ? "is-pending"
    : regime.value.factor === 1
      ? "is-strong"
      : "is-weak",
);
const roundLimit = computed(() =>
  used.value
    ? 0
    : Math.min(
        Number(allocation.value.allowance),
        Number(view.value.account.cash),
        Number(allocation.value.tranche) *
          cappedFactor(regime.value.factor, first.value?.review?.factor),
      ),
);
const poolRows = computed(() =>
  view.value.book.pool.map((p) => ({
    ...p,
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
    const breakEven = estimateSellBreakEven(h.cost, h.shares);
    return { h, p, band, breakEven };
  }),
);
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
        <strong>{{ marketSummary(trend) }}</strong>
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

    <div class="research-links">
      <span>回调与支撑形态仅模拟</span>
      <ElButton link type="primary" @click="emit('report', '策略对照')"
        >策略对照</ElButton
      >
      <ElButton link type="primary" @click="emit('report', '选股跟踪')"
        >选股跟踪</ElButton
      >
    </div>
    <p v-if="mon.labWarning" class="note">{{ mon.labWarning }}</p>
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
        v-for="{ h, p, breakEven } in held"
        :key="h.code"
        class="holding-row"
        role="button"
        tabindex="0"
        @click="emit('stock', h.code)"
        @keydown.enter="emit('stock', h.code)"
        @keydown.space.prevent="emit('stock', h.code)"
      >
        <div class="holding-row-top">
          <div class="plan-row-title">
            <strong>{{ p?.name || catalog[h.code] || h.code }}</strong>
            <small>{{ h.shares }} 股（可卖 {{ h.available }}）</small>
          </div>
          <span class="holding-cta">详情 ›</span>
        </div>
        <TodayTradeLines :code="h.code" />
        <span v-if="breakEven !== null"
          >卖出保本价 <b>¥{{ fmt(breakEven) }}</b>
          <small>（按全部 {{ h.shares }} 股一次卖出估算）</small></span
        >
      </div>
    </div>

    <div v-if="auto" class="allocation">
      <div class="allocation-top">
        <small
          >自动分配（分 5 份）· 总投入 ¥{{ fmt(view.book.settings.budget) }} ·
          每份 ¥{{ fmt(allocation.tranche) }} · 本轮上限
          {{ !trend ? "待核对" : "¥" + fmt(roundLimit) }} · 单笔风险额度 ¥{{
            fmt(riskLimit ?? 0)
          }}</small
        >
        <ElButton
          v-if="first && !used"
          link
          type="primary"
          size="small"
          @click="emit('stock', first.code)"
          >查看买卖条件 ›</ElButton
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
        </div>
        <TodayTradeLines :code="first.code" buy-only />
        <div class="spotlight-grid">
          <div>
            <small>{{ needsCash ? "按预算试算" : "计划股数" }}</small>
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
            <small>保护线 · 含买卖费用估算</small>
            <b class="risk-val">¥{{ fmt(first.stop) }}</b>
            <small v-if="needsCash ? first.budgetQty : first.actualQty">{{
              loss(first)
            }}</small>
            <small v-if="first.fundedQty > first.actualQty"
              >按风险额度从 {{ first.fundedQty }} 股减至
              {{ first.actualQty }} 股</small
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
              : trend && regime.factor === 0
                ? "收盘低于均线，仅跟踪观察股和持仓保护。"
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
        <ElButton link type="primary" @click="emit('go', '我的账户')"
          >核对现金</ElButton
        >
      </div>
      <small
        v-if="
          !needsCash && Number(view.account.cash) < Number(allocation.allowance)
        "
        class="cash-note"
      >
        已登记现金不足一份，按实际余额计算。余额有变动时请到「我的账户」核对。
      </small>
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
        <small v-if="p.actualQty">跌至该线{{ loss(p) }}（含买卖费用）</small>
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
        @keydown.space.prevent="emit('stock', row.code)"
      >
        <div class="plan-row-title">
          <strong>{{ row.name }}</strong>
          <small>{{ row.code }}</small>
        </div>
        <TodayTradeLines :code="row.code" buy-only />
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
          @keydown.space.prevent="emit('stock', p.code)"
        >
          <div class="plan-row-title">
            <strong>{{ p.name }}</strong>
            <small>{{ p.code }}</small>
          </div>
          <TodayTradeLines :code="p.code" buy-only />
        </div>
      </div>
    </template>

    <p v-if="plan?.marketWarning" class="note">{{ plan.marketWarning }}</p>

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
            ><b>{{ p.name }}</b> · {{ p.reason }}
            <span v-if="!p.observeOnly">
              · 减仓参考 {{ fmt(band.low) }}–{{ fmt(band.high) }} 元 ·
              {{ reduceQuantity(h.available) }} 股</span
            ></template
          >
        </p>
      </ElCollapseItem></ElCollapse
    >
  </section>
</template>
<style scoped>
.cash-note,
.research-links {
  color: var(--muted);
  font-size: 13px;
}
.research-links {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  flex-wrap: wrap;
  margin: 10px 0 14px;
}
.research-links .el-button {
  margin: 0;
}
.cash-note {
  display: block;
  margin-top: 8px;
}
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
.trade-plan p {
  margin: 6px 0;
  line-height: 1.6;
}
</style>
