<script setup lang="ts">
import {
  ElButton,
  ElInput,
  ElAlert,
  ElSkeleton,
  ElCollapse,
  ElCollapseItem,
  ElTag,
} from "element-plus";
import {
  affordableShares,
  capitalSplit,
  estimatedDebit,
  simpleAmount,
} from "../../shared/ledger";
import type { StockDetail } from "../../server/utils/stock-detail";
import { fmt, stamp, useDesk } from "../composables/useDesk";
import { actionCue, holdingDiscipline } from "../../shared/action-cue";
import { shDay } from "../../shared/types";
const props = defineProps<{ code: string }>();
const { state, send, busy, notice } = useDesk();
const data = ref<StockDetail>(),
  error = ref(""),
  side = ref<"buy" | "sell" | null>(null);
let loading = false,
  again = false,
  alive = true,
  timer: ReturnType<typeof setInterval>;
async function refresh() {
  if (loading) {
    again = true;
    return;
  }
  loading = true;
  try {
    const res = await $fetch<StockDetail>("/api/stock", {
      query: { code: props.code },
    });
    if (alive) {
      data.value = res;
      error.value = "";
    }
  } catch (e: any) {
    if (alive) error.value = e.data?.message || "加载失败，请重试";
  } finally {
    loading = false;
    if (again && alive) {
      again = false;
      void refresh();
    }
  }
}
function scheduleRefresh() {
  clearInterval(timer);
  const sec = Math.min(
    1800,
    Math.max(60, state.value?.book.settings.interval ?? 60),
  );
  timer = setInterval(refresh, sec * 1000);
}
onMounted(() => {
  void refresh();
  scheduleRefresh();
});
onBeforeUnmount(() => {
  alive = false;
  clearInterval(timer);
});
watch(() => state.value?.book.version, refresh);
watch(() => state.value?.book.settings.interval, scheduleRefresh);
const editingBudget = ref(false),
  trial = ref("");
function showBudget() {
  const cfg = state.value!.book.settings;
  trial.value = simpleAmount(cfg);
  editingBudget.value = true;
}
const validAmount = computed(() => /^\d{1,10}(\.\d{1,2})?$/.test(trial.value));
const preview = computed(() =>
  validAmount.value && data.value?.band
    ? affordableShares(trial.value, data.value.band.high)
    : null,
);
async function saveBudget() {
  if (
    validAmount.value &&
    (await send("simple-budget", { amount: trial.value }))
  ) {
    editingBudget.value = false;
    await refresh();
  }
}
const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const quoteState = computed(() => {
  const q = data.value;
  if (!q) return "";
  if (error.value || q.warnings.length) return "行情更新异常 · 仅供回看";
  const now = Date.now(),
    local = new Date(now + 8 * 3600000);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (
    local.getUTCDay() % 6 === 0 ||
    !((minute >= 570 && minute < 690) || (minute >= 780 && minute < 900))
  )
    return "休市回看";
  const age = now - Date.parse(q.at);
  return age < 0 || age > 360000
    ? "暂无有效收线 · 仅供回看"
    : "盘中 5 分钟收线";
});
const slip = computed<ReturnType<typeof actionCue>>(() => {
  const desk = state.value,
    d = data.value;
  if (!desk || !d || d.code !== props.code || error.value || d.warnings.length)
    return { text: "等待有效行情。" } as ReturnType<typeof actionCue>;
  const monitorQuote = desk.monitor.quotes.find((q) => q.code === props.code);
  const snapshot =
    monitorQuote && monitorQuote.at > d.at ? monitorQuote : d.quote;
  const cue = actionCue(
    {
      ...desk,
      monitor: {
        ...desk.monitor,
        quotes: [
          ...desk.monitor.quotes.filter((q) => q.code !== props.code),
          snapshot,
        ],
      },
    },
    props.code,
  );
  if (
    !cue.side &&
    desk.monitor.running &&
    d.position &&
    !snapshot.warnings.length &&
    snapshot.indicatorDay &&
    quoteState.value !== "暂无有效收线 · 仅供回看"
  ) {
    const stop = snapshot.holdingStops?.[0];
    const qty = d.exits
      .filter((x) => x.nextLine === stop)
      .reduce((n, x) => n + x.tradable, 0);
    if (stop && qty > 0)
      return {
        code: props.code,
        side: "卖出",
        ready: false,
        qty,
        price: "触及 " + fmt(stop) + " 元后核价",
        text: "保护线预案，等待有效收线。",
      };
  }
  if (
    cue.side === "买入" &&
    (d.buyRestriction || d.used || !d.qty || cue.qty! > d.qty)
  )
    return { text: d.buyRestriction || "请重新核对买入数量。" };
  return cue;
});
const ruler = computed(() => {
  const d = data.value;
  if (!d) return null;
  const activeStop =
    d.exits.find((x) => x.nextLine != null)?.nextLine ?? d.stop;
  if (activeStop == null && !d.band) return null;
  const pts = [d.price];
  if (activeStop != null) pts.push(activeStop);
  if (d.band) pts.push(d.band.low, d.band.high);
  const rawMin = Math.min(...pts),
    rawMax = Math.max(...pts);
  const span = Math.max(0.02, rawMax - rawMin);
  const min = rawMin - span * 0.12,
    max = rawMax + span * 0.12;
  const pos = (v: number) =>
    Math.min(98, Math.max(2, ((v - min) / (max - min)) * 100));
  return {
    stop: activeStop,
    stopPct: activeStop != null ? pos(activeStop) : null,
    pricePct: pos(d.price),
    bandLeft: d.band ? pos(d.band.low) : null,
    bandWidth: d.band ? Math.max(3, pos(d.band.high) - pos(d.band.low)) : null,
  };
});
const verdictTone = computed(() => {
  const v = data.value?.review?.verdict;
  return v === "通过" ? "success" : v === "否决" ? "danger" : "warning";
});
const copyMessage = ref("");
async function copyCode() {
  try {
    await navigator.clipboard.writeText(props.code);
    copyMessage.value = "已复制";
  } catch {
    copyMessage.value = "请手动复制";
  }
}
const todaySession = computed(
  () => data.value?.day === shDay() && data.value?.basis?.day !== shDay(),
);
</script>
<template>
  <div class="stock-detail">
    <ElAlert
      v-if="error || notice"
      :title="error || notice"
      type="warning"
      show-icon
      :closable="false"
    />
    <ElButton v-if="error" @click="refresh">重试</ElButton>
    <ElSkeleton v-if="!data && !error" :rows="5" animated />
    <template v-if="data">
      <div class="quote-hero">
        <div>
          <small
            >{{
              data.liveAt && data.liveAt !== data.at
                ? "实时参考价"
                : "最近参考价"
            }}
            <template v-if="data.spotSource">· {{ data.spotSource }}</template>
            · {{ stamp(data.liveAt || data.at) }}</small
          >
          <strong class="hero-price"
            >¥ {{ fmt(data.livePrice ?? data.price) }}</strong
          >
        </div>
        <ElTag
          round
          effect="light"
          :type="
            quoteState.includes('仅供回看')
              ? 'warning'
              : quoteState === '盘中 5 分钟收线'
                ? 'success'
                : 'info'
          "
          >{{ quoteState }}</ElTag
        >
      </div>

      <section
        class="order-slip"
        :class="{
          'is-ready': slip.ready,
          'is-sell': slip.side === '卖出',
        }"
      >
        <header>
          <div class="slip-title">
            <b>券商下单速抄</b>
            <ElTag
              size="small"
              round
              :type="
                slip.ready
                  ? slip.side === '卖出'
                    ? 'danger'
                    : 'warning'
                  : 'info'
              "
              >{{
                slip.ready
                  ? "收线已确认"
                  : slip.side
                    ? "条件预案 · 等待触发"
                    : "暂时观察"
              }}</ElTag
            >
          </div>
          <ElButton
            v-if="state?.book.settings.budgetMode !== 'auto'"
            link
            size="small"
            type="primary"
            @click="editingBudget ? (editingBudget = false) : showBudget()"
            >{{ editingBudget ? "收起试算" : "试算金额" }}</ElButton
          >
        </header>
        <div class="slip-fields">
          <div class="slip-cell">
            <small>方向</small>
            <b
              :class="
                slip.side === '买入'
                  ? 'c-buy'
                  : slip.side === '卖出'
                    ? 'c-sell'
                    : ''
              "
              >{{ slip.side || "等待" }}</b
            >
          </div>
          <div class="slip-cell">
            <small>证券代码</small>
            <div class="code-copy">
              <b>{{ code }}</b>
              <ElButton link size="small" type="primary" @click="copyCode">{{
                copyMessage || "复制"
              }}</ElButton>
            </div>
          </div>
          <div class="slip-cell">
            <small>参考委托价</small>
            <b>{{ slip.price || "—" }}</b>
          </div>
          <div class="slip-cell">
            <small>参考股数</small>
            <b>{{ slip.qty ? slip.qty + " 股" : "—" }}</b>
          </div>
        </div>
        <small v-if="!slip.side" class="slip-note">{{ slip.text }}</small>
        <div class="slip-actions">
          <ElButton type="primary" size="small" @click="side = 'buy'"
            >登记买入成交</ElButton
          >
          <ElButton v-if="data.position" size="small" @click="side = 'sell'"
            >登记卖出成交</ElButton
          >
          <ElButton
            v-if="!state!.monitor.running"
            size="small"
            :disabled="busy"
            @click="send('start')"
            >开启提醒</ElButton
          >
          <small v-else class="monitor-on">● 提醒已开启</small>
        </div>
      </section>

      <div v-if="editingBudget" class="panel-box">
        <label
          >每次最多花（元）<ElInput
            v-model="trial"
            inputmode="decimal"
            maxlength="13"
        /></label>
        <p v-if="preview !== null && data.band">
          按预算 <b>{{ preview }} 股</b> · 约 ¥{{
            fmt(estimatedDebit(preview, data.band.high).toNumber())
          }}（含预估费用）
        </p>
        <p v-else>
          {{ validAmount ? "等待参考买价" : "请输入金额，最多两位小数" }}
        </p>
        <small>简易模式只用这一个上限；实际可买股数还受可用现金限制。</small>
        <ElButton
          type="primary"
          size="small"
          :disabled="busy || !validAmount"
          @click="saveBudget"
          >设为简易预算</ElButton
        >
      </div>

      <AccountPanel
        v-if="side"
        :key="side"
        :stock="code"
        :side="side"
        @done="
          side = null;
          refresh();
        "
      />

      <div v-if="ruler" class="ruler-card">
        <div class="ruler-head">
          <small>价格位置标尺（保护线 vs 现价 vs 买入区）</small>
          <small>现价 ¥{{ fmt(data.price) }}</small>
        </div>
        <div class="ruler-track">
          <div
            v-if="ruler.bandLeft != null && ruler.bandWidth != null"
            class="ruler-band"
            :style="{
              left: ruler.bandLeft + '%',
              width: ruler.bandWidth + '%',
            }"
            title="参考买入观察区"
          />
          <span
            v-if="ruler.stopPct != null"
            class="ruler-stop"
            :style="{ left: ruler.stopPct + '%' }"
            title="保护线"
          />
          <span
            class="ruler-now"
            :style="{ left: ruler.pricePct + '%' }"
            title="现价"
          />
        </div>
        <div class="ruler-legend">
          <span v-if="ruler.stop != null"
            ><i class="dot-stop" />保护线 ¥{{ fmt(ruler.stop) }}</span
          >
          <span><i class="dot-now" />现价 ¥{{ fmt(data.price) }}</span>
          <span v-if="data.band"
            ><i class="dot-band" />买价 ¥{{ fmt(data.band.low) }}–{{
              fmt(data.band.high)
            }}</span
          >
        </div>
      </div>

      <p v-if="data.buyRestriction" class="gate-banner">
        买入观察拦截：<b>{{ data.buyRestriction }}</b>
      </p>

      <div v-if="data.review" class="review-card" :class="'is-' + verdictTone">
        <div class="review-head">
          <ElTag :type="verdictTone" effect="dark" size="small" round>{{
            data.review.verdict
          }}</ElTag>
          <b>{{
            !data.buyAllowed
              ? "暂停新增买入"
              : data.review.factor === 0.5
                ? "最多用半份预算"
                : "最多用一份预算"
          }}</b>
        </div>
        <p><b>看好/观察理由：</b>{{ data.review.why }}</p>
        <p><b>主要风险：</b>{{ data.review.risk }}</p>
        <p><b>放弃条件：</b>{{ data.review.abandon }}</p>
        <small class="review-conc">{{ data.review.concentration }}</small>
        <div v-if="data.review.sources.length" class="source-list">
          <a
            v-for="item in data.review.sources"
            :key="item.id"
            :href="item.url"
            target="_blank"
            rel="noopener noreferrer"
            >{{ item.day }} · {{ item.source }} · {{ item.title }}</a
          >
        </div>
      </div>

      <div class="kpi-grid">
        <article class="kpi-tile">
          <small>{{ todaySession ? "今天" : "下一交易时段" }}参考买价</small>
          <strong>{{
            data.band
              ? "¥" + fmt(data.band.low) + "–" + fmt(data.band.high)
              : "待行情"
          }}</strong>
        </article>
        <article class="kpi-tile">
          <small>{{ data.buyRestriction ? "按资金试算" : "能买多少" }}</small>
          <strong>{{ data.qty == null ? "待估算" : data.qty + " 股" }}</strong>
          <small v-if="data.qty && data.estimatedCost !== null"
            >约 ¥{{ fmt(data.estimatedCost) }}（含预估费）</small
          >
          <small v-if="data.budgetQty !== null && data.budgetQty !== data.qty"
            >按预算 {{ data.budgetQty }} 股</small
          >
          <small v-if="data.qty === 0">{{
            data.used
              ? "本轮已登记买入"
              : Number(data.cash) === 0 && !state!.book.cashConfirmed
                ? "请先在交易台核对现金"
                : Number(data.cash) === 0
                  ? "已登记现金为 0 元"
                  : "当前额度不足一手"
          }}</small>
        </article>
        <article class="kpi-tile is-risk">
          <small>买入保护线与最大试算亏额</small>
          <strong>{{
            data.stop != null ? "¥" + fmt(data.stop) : "日线样本不足"
          }}</strong>
          <small v-if="data.riskAmount != null"
            >跌至该线约亏 ¥{{ fmt(data.riskAmount) }}（未含费）</small
          >
          <small>跳空或 T+1 当日不可卖时实际亏损可能更大</small>
        </article>
        <article class="kpi-tile">
          <small>历史单日涨跌常见范围</small>
          <strong>{{
            data.distribution
              ? signed(data.distribution.lower) +
                " ~ " +
                signed(data.distribution.upper)
              : "样本不足"
          }}</strong>
          <small v-if="data.distribution"
            >近 {{ data.distribution.count }} 日中间一半涨跌幅</small
          >
        </article>
        <article v-if="data.position" class="kpi-tile">
          <small>持仓收益率</small>
          <strong
            :class="
              data.holdingReturn == null || !data.holdingReturn
                ? ''
                : data.holdingReturn > 0
                  ? 'c-gain'
                  : 'c-loss'
            "
            >{{
              data.holdingReturn == null ? "待估算" : signed(data.holdingReturn)
            }}</strong
          >
        </article>
        <article class="kpi-tile" :class="{ 'is-full': !data.position }">
          <small>持仓移动保护提醒</small>
          <strong v-if="!data.exits.length">登记买入后自动跟踪</strong>
          <div v-else class="exit-list">
            <div v-for="x in data.exits" :key="x.id">
              <strong>{{
                x.nextLine == null ? "等待足够日线" : "跌至 ¥" + fmt(x.nextLine)
              }}</strong>
              <small v-if="x.nextLine != null && x.atrMultiple < 2"
                >浮盈已触发保护收紧（{{ x.atrMultiple }}×ATR 锁利）</small
              >
              <small v-if="x.nextLine != null">{{
                error || data.warnings.length
                  ? "行情待更新"
                  : holdingDiscipline(data.price, x.nextLine, x.tradable)
              }}</small>
              <small>剩余 {{ x.qty }} 股 · 当前可卖 {{ x.tradable }} 股</small>
            </div>
          </div>
        </article>
      </div>

      <ElCollapse
        ><ElCollapseItem title="查看计算口径与依据">
          <p v-if="data.basis && data.dailySource">
            {{ data.basis.day }} · {{ data.dailySource }} · 前复权 20 日均线
            {{ data.ma == null ? "待核对" : fmt(data.ma) + " 元" }} · 成交额
            {{
              data.dailyAmount == null
                ? "待核对"
                : fmt(data.dailyAmount / 100000000) + " 亿元"
            }}
          </p>
          <p v-if="data.basis">
            买入条件为 5 分钟收盘突破
            {{ fmt(data.basis.high) }} 元，且落在参考买价内。
          </p>
          <p>
            可用现金 {{ fmt(data.cash) }} 元。{{
              state!.book.settings.budgetMode === "auto"
                ? "自动分配每份 " +
                  capitalSplit(state!.account, state!.book.settings.budget)
                    .tranche +
                  " 元"
                : state!.book.settings.budgetMode === "simple"
                  ? "简易预算每次 " + simpleAmount(state!.book.settings) + " 元"
                  : "自定义单股上限 " + state!.book.settings.perStock + " 元"
            }}。
          </p>
          <p>
            买入筛选要求大盘站上 20 日均线、个股站上 20 日均线且偏离不超过
            8%（防追高）、日成交额满 1 亿元、20 日表现强于沪深 300；盘中高开超过
            3% 或无量脉冲不追。
          </p>
          <p>
            保护线以成本减去两倍日均真实波幅（2×ATR14）起算。浮盈达 10%
            时自动收紧至 1.5×ATR，达 20% 时收紧至 1.2×ATR
            锁定利润；只在新线更高时上调，下一交易日生效。盘中以 5
            分钟收盘价确认；提醒后由你在券商下单。
          </p>
        </ElCollapseItem></ElCollapse
      >
    </template>
  </div>
</template>
<style scoped>
.stock-detail {
  display: grid;
  gap: 14px;
}
.quote-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 12px;
}
.hero-price {
  display: block;
  font-size: 28px;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--ink);
  margin-top: 2px;
}
.order-slip {
  padding: 14px 16px;
  border: 1px solid #cdd9f5;
  border-radius: 12px;
  background: linear-gradient(180deg, #f5f8ff 0%, #ffffff 100%);
  display: grid;
  gap: 12px;
}
.order-slip.is-ready {
  border-color: #ebb973;
  background: linear-gradient(180deg, #fff7eb 0%, #ffffff 100%);
}
.order-slip.is-sell.is-ready {
  border-color: #ebb0ae;
  background: linear-gradient(180deg, #fef2f1 0%, #ffffff 100%);
}
.order-slip header,
.slip-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.slip-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.slip-cell {
  padding: 9px 11px;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid var(--edge);
}
.slip-cell small {
  display: block;
  margin-bottom: 3px;
}
.slip-cell b {
  font-size: 15px;
  color: var(--ink);
}
.code-copy {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.c-buy,
.c-gain {
  color: var(--gain) !important;
}
.c-sell,
.c-loss {
  color: var(--loss) !important;
}
.slip-note {
  color: var(--muted);
}
.slip-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.monitor-on {
  color: var(--loss);
  font-weight: 560;
  margin-left: auto;
}
.panel-box {
  display: grid;
  gap: 8px;
  padding: 13px 14px;
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 11px;
}
.panel-box .el-button {
  justify-self: start;
}
.ruler-card {
  padding: 12px 14px;
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 12px;
  display: grid;
  gap: 10px;
}
.ruler-head,
.ruler-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ruler-track {
  position: relative;
  height: 10px;
  border-radius: 999px;
  background: #e6ecf5;
}
.ruler-band {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: rgba(47, 85, 200, 0.32);
  border: 1px solid var(--accent);
}
.ruler-stop {
  position: absolute;
  top: -3px;
  width: 4px;
  height: 16px;
  border-radius: 2px;
  background: var(--warn);
  transform: translateX(-50%);
}
.ruler-now {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--ink);
  border: 2px solid white;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  transform: translate(-50%, -50%);
}
.ruler-legend {
  font-size: 12px;
  color: var(--muted);
}
.ruler-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ruler-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.dot-stop {
  background: var(--warn);
}
.dot-now {
  background: var(--ink);
}
.dot-band {
  background: var(--accent);
}
.gate-banner {
  padding: 10px 13px;
  border-radius: 10px;
  background: var(--warn-bg);
  border: 1px solid #f0d7ac;
  color: #854d0e;
  font-size: 13px;
}
.review-card {
  padding: 13px 15px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--edge);
  border-left: 4px solid var(--warn);
  display: grid;
  gap: 6px;
  font-size: 13px;
  line-height: 1.55;
}
.review-card.is-success {
  border-left-color: var(--loss);
}
.review-card.is-danger {
  border-left-color: var(--gain);
}
.review-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 2px;
}
.review-conc {
  color: var(--muted);
}
.source-list {
  display: grid;
  gap: 4px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--edge);
  font-size: 12px;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.kpi-tile {
  padding: 12px 13px;
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 11px;
  display: grid;
  align-content: start;
  gap: 4px;
}
.kpi-tile.is-risk {
  background: #fffcf7;
  border-color: #f0dec1;
}
.kpi-tile.is-full {
  grid-column: 1 / -1;
}
.kpi-tile strong {
  font-size: 16.5px;
  font-weight: 680;
  color: var(--ink);
}
.exit-list {
  display: grid;
  gap: 8px;
}
.exit-list small {
  display: block;
}
@media (max-width: 520px) {
  .slip-fields,
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
