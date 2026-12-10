<script setup lang="ts">
import {
  ElButton,
  ElInput,
  ElAlert,
  ElSkeleton,
  ElCollapse,
  ElCollapseItem,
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
onMounted(() => {
  void refresh();
  timer = setInterval(refresh, 60000);
});
onBeforeUnmount(() => {
  alive = false;
  clearInterval(timer);
});
watch(() => state.value?.book.version, refresh);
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
const copyMessage = ref("");
async function copyCode() {
  try {
    await navigator.clipboard.writeText(props.code);
    copyMessage.value = "已复制";
  } catch {
    copyMessage.value = "请手动复制代码";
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
    <ElSkeleton v-if="!data && !error" :rows="4" animated />
    <template v-if="data">
      <p class="quote">
        最近价 <b>{{ fmt(data.price) }} 元</b> · {{ stamp(data.at) }}
      </p>
      <ElAlert
        :title="quoteState"
        :type="quoteState.includes('仅供回看') ? 'warning' : 'info'"
        :closable="false"
      />
      <ElButton
        v-if="state?.book.settings.budgetMode !== 'auto'"
        link
        type="primary"
        @click="editingBudget ? (editingBudget = false) : showBudget()"
        >{{ editingBudget ? "收起试算" : "试算买入金额" }}</ElButton
      >
      <div v-if="editingBudget" class="estimate">
        <label
          >每次最多花（元）<ElInput
            v-model="trial"
            inputmode="decimal"
            maxlength="13"
        /></label>
        <p v-if="preview !== null && data.band">
          按预算 {{ preview }} 股 · 约
          {{ fmt(estimatedDebit(preview, data.band.high).toNumber()) }}
          元（含预估费用）
        </p>
        <p v-else>
          {{ validAmount ? "等待参考买价" : "请输入金额，最多两位小数" }}
        </p>
        <small>简易模式只用这一个上限；实际可买股数还受可用现金限制。</small>
        <ElButton
          type="primary"
          :disabled="busy || !validAmount"
          @click="saveBudget"
          >设为简易预算</ElButton
        >
      </div>
      <div v-if="data.review" class="estimate">
        <strong
          >{{ data.review.verdict }} ·
          {{
            !data.buyAllowed
              ? "暂停新增买入"
              : data.review.factor === 0.5
                ? "最多用半份预算"
                : "最多用一份预算"
          }}</strong
        >
        <p>{{ data.review.why }}</p>
        <p>主要风险 · {{ data.review.risk }}</p>
        <p>下个交易日放弃条件 · {{ data.review.abandon }}</p>
        <small>{{ data.review.concentration }}</small>
        <p v-for="item in data.review.sources" :key="item.id">
          <a :href="item.url" target="_blank" rel="noopener noreferrer"
            >{{ item.day }} · {{ item.source }} · {{ item.title }}</a
          >
        </p>
      </div>
      <p v-if="data.buyRestriction" class="note">
        买入观察 · {{ data.buyRestriction }}
      </p>
      <dl>
        <div>
          <dt>{{ todaySession ? "今天" : "下一交易时段" }}参考买价</dt>
          <dd>
            {{
              data.band
                ? fmt(data.band.low) + "–" + fmt(data.band.high) + " 元"
                : "待行情"
            }}
          </dd>
        </div>
        <div>
          <dt>{{ data.buyRestriction ? "按资金试算" : "能买多少" }}</dt>
          <dd>
            {{ data.qty == null ? "待估算" : data.qty + " 股"
            }}<small v-if="data.qty && data.estimatedCost !== null"
              >约 {{ fmt(data.estimatedCost) }} 元（含预估费用）</small
            ><small
              v-if="data.budgetQty !== null && data.budgetQty !== data.qty"
              >按预算 {{ data.budgetQty }} 股</small
            ><small v-if="data.qty === 0">{{
              data.used
                ? "本轮已登记买入"
                : Number(data.cash) === 0 && !state!.book.cashConfirmed
                  ? "请先在交易台核对现金"
                  : Number(data.cash) === 0
                    ? "已登记现金为 0 元"
                    : "当前额度不足一手"
            }}</small>
          </dd>
        </div>
        <div>
          <dt>买入风险参考</dt>
          <dd>
            {{
              data.stop != null ? fmt(data.stop) + " 元保护线" : "日线样本不足"
            }}
            <small v-if="data.riskAmount != null"
              >按区间上沿买入，跌至该线约亏
              {{ fmt(data.riskAmount) }} 元（未含费用）</small
            >
            <small>跳空或当日无法卖出时，实际亏损可能更大</small>
          </dd>
        </div>
        <div>
          <dt>历史单日涨跌范围</dt>
          <dd>
            {{
              data.distribution
                ? signed(data.distribution.lower) +
                  " 至 " +
                  signed(data.distribution.upper)
                : "样本不足"
            }}
            <small v-if="data.distribution"
              >最近
              {{ data.distribution.count }} 个收盘日，中间一半的涨跌幅</small
            >
          </dd>
        </div>
        <div v-if="data.position">
          <dt>持仓收益率</dt>
          <dd>
            {{
              data.holdingReturn == null ? "待估算" : signed(data.holdingReturn)
            }}
          </dd>
        </div>
        <div>
          <dt>持仓保护提醒</dt>
          <dd v-if="!data.exits.length">登记买入后跟踪</dd>
          <dd v-else>
            <div v-for="x in data.exits" :key="x.id">
              {{
                x.nextLine == null
                  ? "等待足够日线"
                  : "跌至 " + fmt(x.nextLine) + " 元"
              }}
              <small v-if="x.nextLine != null">{{
                error || data.warnings.length
                  ? "行情待更新"
                  : holdingDiscipline(data.price, x.nextLine, x.tradable)
              }}</small>
              <small>剩余 {{ x.qty }} 股 · 当前可卖 {{ x.tradable }} 股</small>
            </div>
          </dd>
        </div>
      </dl>
      <section class="order-slip">
        <header>
          <b>券商下单速抄</b
          ><small>{{
            slip.ready
              ? "收线已确认"
              : slip.side
                ? "条件预案 · 等待确认"
                : "暂时观察"
          }}</small>
        </header>
        <div class="slip-fields">
          <div>
            <small>方向</small><b>{{ slip.side || "等待" }}</b>
          </div>
          <div>
            <small>证券代码</small><b>{{ code }}</b>
            <ElButton link type="primary" @click="copyCode">{{
              copyMessage || "复制"
            }}</ElButton>
          </div>
          <div>
            <small>参考委托价</small><b>{{ slip.price || "—" }}</b>
          </div>
          <div>
            <small>参考股数</small
            ><b>{{ slip.qty ? slip.qty + " 股" : "—" }}</b>
          </div>
        </div>
        <small v-if="!slip.side">{{ slip.text }}</small>
      </section>
      <div class="actions">
        <ElButton type="primary" @click="side = 'buy'">登记买入</ElButton
        ><ElButton v-if="data.position" @click="side = 'sell'"
          >登记卖出</ElButton
        ><ElButton
          v-if="!state!.monitor.running"
          :disabled="busy"
          @click="send('start')"
          >开启提醒</ElButton
        ><small v-else>提醒已开启</small>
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
      <ElCollapse
        ><ElCollapseItem title="看依据">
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
            保护线以成本减去两倍日均真实波幅（ATR14）起算。收盘后用收盘价和前复权
            ATR
            重新计算；同一价格口径下只在新线更高时上调，下一交易日生效。盘中以 5
            分钟收盘价确认；提醒后由你在券商下单。
          </p>
        </ElCollapseItem></ElCollapse
      >
    </template>
  </div>
</template>
<style scoped>
.order-slip {
  padding: 12px 14px;
  border: 1px solid var(--edge);
  border-radius: 8px;
  background: #f6f8fc;
}
.order-slip header,
.slip-fields {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.slip-fields {
  margin: 10px 0;
}
.slip-fields small {
  display: block;
}

.estimate {
  display: grid;
  gap: 8px;
  padding: 12px;
  background: #f4f7fb;
  border-radius: 8px;
  margin: 8px 0;
}
.estimate .el-button {
  justify-self: start;
}
.estimate p {
  margin: 0;
}
.stock-detail .quote,
.stock-detail small {
  color: var(--muted);
  font-size: 13px;
}
.quote {
  margin: 0 0 12px;
}
.stock-detail dl {
  margin: 0;
}
.stock-detail dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 0;
  border-top: 1px solid var(--edge);
}
.stock-detail dt {
  font-size: 15px;
}
.stock-detail dd {
  margin: 0;
  text-align: right;
  font-size: 19px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.stock-detail dd small {
  display: block;
  font-weight: 400;
  margin-top: 3px;
}
.stock-detail .actions {
  margin: 12px 0 16px;
  flex-wrap: wrap;
  align-items: center;
}
.stock-detail dd > div + div {
  margin-top: 8px;
}
</style>
