<script setup lang="ts">
import { ElButton, ElCollapse, ElCollapseItem, ElTag } from "element-plus";
import type { labReport } from "../../server/utils/strategy-lab";
import { fmt, stamp } from "../composables/useDesk";

const {
  data: response,
  pending,
  error,
  refresh,
} = await useFetch<{ report: ReturnType<typeof labReport> }>(
  "/api/strategy-lab",
  { lazy: true },
);
const data = computed(() => response.value?.report);
const time = (at: number) => stamp(new Date(at).toISOString());
const pct = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  timer = setInterval(() => {
    if (!document.hidden && !pending.value) void refresh();
  }, 60_000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>
<template>
  <section class="card strategy-lab">
    <header>
      <h2>
        策略对照 <ElTag size="small" type="info" effect="plain">仅模拟</ElTag>
      </h2>
      <ElButton link type="primary" :loading="pending" @click="refresh()"
        >刷新</ElButton
      >
    </header>
    <p v-if="error" class="note">暂时无法读取对照记录，请刷新。</p>
    <template v-else-if="data">
      <p class="note">
        从 {{ time(data.start) }} 开始，已观察
        {{ data.sessions }} 个交易日。估值截至 {{ time(data.valuedAt) }}。
      </p>
      <p v-if="data.valuedAt !== data.through" class="warning">
        部分持仓缺少行情，两组都沿用上次完整估值。
      </p>
      <div class="strategies">
        <article v-for="g in data.groups" :key="g.group">
          <h3>{{ g.group }}</h3>
          <div class="measures">
            <span
              >累计收益率<b>{{ g.orders ? pct(g.earnings) : "—" }}</b></span
            >
            <span
              >最大回撤<b>{{ g.orders ? pct(g.drawdown) : "—" }}</b></span
            >
            <span
              >日均成交<b
                >{{ (g.orders / data.sessions).toFixed(2) }} 笔</b
              ></span
            >
          </div>
          <p>{{ g.status }}</p>
          <small v-if="!g.stats.some((s) => s.closed)"
            >尚无完整买卖，暂不能评价效果。</small
          >
          <p v-for="lot in g.positions" :key="lot.code" class="holding">
            {{ lot.name }} · {{ lot.pattern }} · {{ lot.qty }} 股<br />
            <small
              >{{ time(lot.opened) }} 建仓 ·
              {{
                lot.exit
                  ? lot.exit + "，等待可成交行情"
                  : "已观察 " + lot.days + " 天"
              }}</small
            >
          </p>
        </article>
      </div>
      <small
        >以上均为模拟。成交频率按买入和卖出分别计数，观察期短时不宜比较优劣。</small
      >
    </template>
    <p v-else-if="pending" class="empty">正在读取模拟结果…</p>
    <p v-else class="note">
      开启 AKShare 盯盘并登记可用现金后，从下一根有效的盘中 5
      分钟线开始，同时记录原突破和多策略表现。
    </p>
    <ElCollapse>
      <ElCollapseItem v-if="data" title="看每种买点的表现">
        <template v-for="g in data.groups" :key="g.group">
          <h3>{{ g.group }}</h3>
          <div v-for="r in g.stats" :key="r.pattern" class="row">
            <span
              >{{ r.pattern }} · {{ r.signals }} 次信号 ·
              {{ r.buys }} 次买入</span
            >
            <span v-if="r.average != null"
              >{{ r.closed }} 笔平仓，{{ r.wins }} 笔盈利，平均
              {{ pct(r.average) }}</span
            >
            <small v-else>暂无平仓</small>
          </div>
        </template>
      </ElCollapseItem>
      <ElCollapseItem v-if="data?.events.length" title="最近的模拟记录">
        <div
          v-for="e in data.events"
          :key="[e.at, e.group, e.code, e.action].join('-')"
          class="row"
        >
          <span
            >{{ e.group }} · {{ e.name }} {{ e.code }} · {{ e.pattern }} ·
            {{ e.action }}<br />
            <small>{{ time(e.at) }} · {{ e.reason }}</small>
            <small v-if="e.action === '待买' && e.band"
              ><br />
              模拟区间 {{ fmt(e.band[0]) }}–{{ fmt(e.band[1]) }} 元 · 保护线
              {{ fmt(e.stop) }} 元
            </small></span
          >
          <span
            >{{ e.qty }} 股
            <template v-if="e.price"> · ¥{{ fmt(e.price) }}</template>
            <template v-if="e.net != null">
              · 含费 {{ pct(e.net) }}</template
            ></span
          >
        </div>
      </ElCollapseItem>
      <ElCollapseItem title="两组怎么比？">
        <p>
          两组用相同的起始现金，取首次有效观察时登记的可用现金与剩余预算中较小值。持仓和盈亏各自独立，每组每天最多买一只。不会发滴聊、下单或修改账户。
        </p>
        <p>
          原突破按当时的行情和复核结果，沿用原来的突破条件与单笔额度。多策略还会在合资格的观察股中寻找冲高回调或两次测试支撑后企稳的形态。按大盘强弱，分别最多用一份、半份、四分之一份或暂停。两组都受现金和风险额度约束。
        </p>
        <p>
          信号后只尝试下一根 5
          分钟线，收盘价向不利方向滑一分，须有量且成交价在当根波幅内。突破沿用参考区间，另两种形态限信号价上下
          0.5%。从次日起收线触及保护线或满 5
          个有行情的后续交易日，尝试下一根收线退出。
        </p>
        <p>
          已扣估算手续费，持仓按最新有效收线估值。最大回撤按两组同时有完整报价的时点计算。只记录盯盘期间可见的行情和预案，缺失时段不补成交，未计分红送转及排队影响。
        </p>
      </ElCollapseItem>
    </ElCollapse>
  </section>
</template>
<style scoped>
.strategies {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 285px), 1fr));
  gap: 12px;
  margin: 12px 0;
}
article {
  background: var(--surface-soft);
  padding: 14px;
  border-radius: var(--radius-soft);
}
.strategy-lab p {
  margin: 6px 0;
  font-size: 13px;
}
.measures,
.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 8px 0;
  font-size: 13px;
}
.measures span {
  display: grid;
  color: var(--muted);
  font-size: 12px;
}
.measures b {
  font-size: 16px;
  color: var(--ink);
}
.holding,
.row + .row {
  padding-top: 8px;
  border-top: 1px solid var(--edge);
}
.warning {
  color: var(--warn);
}
.el-collapse {
  margin-top: 10px;
}
</style>
