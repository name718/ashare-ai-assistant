<script setup lang="ts">
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElIcon,
  ElOption,
  ElSelect,
  ElTag,
} from "element-plus";
import { Search } from "@element-plus/icons-vue";
import { catalog } from "../../shared/types";
import { marketSummary } from "#desk/market-regime";
import { todayTrade } from "#desk/today-trade";
import { fmt, stamp, useDesk } from "../composables/useDesk";
const emit = defineEmits<{ stock: [code: string]; report: [name: string] }>();
type Stock = { code: string; name: string };
const { state, send, busy, notice, connected, now } = useDesk();
const held = computed(
  () => new Set(state.value!.account.positions.map((p) => p.code)),
);
const settings = computed(() => state.value!.book.settings);
const monitor = computed(() => state.value!.monitor);
const feedback = computed(() =>
  monitor.value.refreshingPool ? null : monitor.value.poolRefreshFeedback,
);
const weakMarket = computed(() => {
  const market = feedback.value?.market;
  return !!market && market.close < market.ma;
});
const resultTitle = computed(() => {
  const f = feedback.value;
  if (!f) return "";
  if (weakMarket.value && f.defensiveCount != null)
    return `本轮新增 ${f.added} 只 · 池内防守观察 ${f.defensiveCount} 只`;
  if (f.added) return `本轮新增 ${f.added} 只股票`;
  if (weakMarket.value) return "上次刷新时收盘低于均线，未新增股票";
  if (!f.screened) return "没有股票通过预算和量价初筛";
  if (f.newCandidates === 0) return "初筛后的短名单中没有新股票";
  if (f.qualifiedNew === 0) return "本轮没有新候选获准入池";
  if (f.qualifiedNew != null && f.qualifiedNew > 0)
    return "有候选通过复核，本轮名额未轮到新股";
  return "本轮没有新增股票";
});
const count = (n: number) => n.toLocaleString("zh-CN");
const selected = ref<string>(),
  results = ref<Stock[]>([]),
  loading = ref(false);
const observed = computed(
  () => new Set(state.value!.book.pool.map((p) => p.code)),
);
const potential = computed(() =>
  (feedback.value?.potential ?? []).filter(
    (p) => !held.value.has(p.code) && !observed.value.has(p.code),
  ),
);
const focus = computed(() => {
  const result = new Map<string, string>();
  if (
    !connected.value ||
    monitor.value.planning ||
    monitor.value.plan?.reviewWarning
  )
    return result;
  for (const p of monitor.value.plan?.buys ?? []) {
    const trade = todayTrade(state.value!, p.code, now.value);
    result.set(p.code, trade.signal?.side === "买入" ? "买入提醒" : "重点关注");
  }
  return result;
});
let searchId = 0;
function clearSearch() {
  searchId++;
  selected.value = undefined;
  results.value = [];
  loading.value = false;
}
async function search(raw: string) {
  const term = raw.trim();
  clearSearch();
  if (!term) return;
  const id = searchId;
  loading.value = true;
  try {
    const { items } = await $fetch<{ items: Stock[] }>("/api/search", {
      method: "POST",
      body: { term },
    });
    if (id !== searchId) return;
    results.value =
      !items.length && /^(60[0135]|00[0-3])\d{3}$/.test(term)
        ? [{ code: term, name: catalog[term] || term }]
        : items;
  } catch (e: any) {
    if (id === searchId) notice.value = e.data?.message || e.message;
  } finally {
    if (id === searchId) loading.value = false;
  }
}
async function add(code: string) {
  const stock = results.value.find((s) => s.code === code);
  clearSearch();
  if (stock && !observed.value.has(code) && !busy.value)
    await send("pool-add", stock);
}
</script>
<template>
  <section class="card pool-card">
    <header class="pool-toolbar">
      <div class="pool-title">
        <h2>观察名单</h2>
        <span>{{ state!.book.pool.length }} 只</span>
      </div>
      <ElButton
        v-if="settings.feed === 'akshare'"
        type="primary"
        plain
        :loading="monitor.refreshingPool"
        title="扫描沪深主板，更新 AI 名单，保留手动股和持仓股"
        :disabled="busy || monitor.planning"
        @click="send('pool-refresh')"
        >{{ monitor.refreshingPool ? "刷新中…" : "AI 刷新股票池" }}</ElButton
      >
      <ElSelect
        v-model="selected"
        filterable
        remote
        :remote-method="search"
        :loading="loading"
        :disabled="busy"
        aria-label="搜索并添加股票"
        placeholder="输入股票代码或名称，添加观察"
        no-match-text="未找到匹配股票"
        no-data-text="请输入股票代码或名称"
        @change="add"
      >
        <template #prefix
          ><ElIcon><Search /></ElIcon
        ></template>
        <ElOption
          v-for="s in results"
          :key="s.code"
          :label="s.name"
          :value="s.code"
          :disabled="observed.has(s.code)"
        >
          <span
            >{{ s.name }} <small>{{ s.code }}</small></span
          >
          <span class="option-action">{{
            observed.has(s.code) ? "已观察" : "加入观察"
          }}</span>
        </ElOption>
      </ElSelect>
    </header>
    <template v-if="settings.feed === 'akshare'">
      <div class="pool-feedback" role="status" aria-live="polite">
        <template v-if="monitor.refreshingPool">
          <strong>正在刷新股票池</strong>
          <p>{{ monitor.planMessage }}</p>
        </template>
        <template v-else-if="feedback">
          <div class="feedback-heading">
            <strong>{{ resultTitle }}</strong>
            <small
              >{{ stamp(feedback.at) }} ·
              {{
                feedback.run === "补刷" ? "自动补刷" : feedback.run + "刷新"
              }}</small
            >
          </div>
          <p>
            扫描沪深主板 {{ count(feedback.mainboard) }} 只，{{
              count(feedback.screened)
            }}
            只通过预算和量价初筛。
            <template v-if="feedback.removed"
              >移出 {{ feedback.removed }} 只。</template
            >
          </p>
          <p v-if="feedback.market">
            {{ feedback.market.day }} 沪深 300 ·
            {{ marketSummary(feedback.market) }}
          </p>
          <p v-if="weakMarket && feedback.defensiveCount != null">
            达标股票可入池跟踪。等指数收盘回到均线或以上，再复核买点。
          </p>
          <p v-if="!feedback.added && feedback.reasons?.length">
            未入池原因包括{{ feedback.reasons[0]!.reason }}（{{
              feedback.reasons[0]!.count
            }}
            只）。
          </p>
          <p v-if="feedback.pendingExisting">
            原名单中有 {{ feedback.pendingExisting }} 只仍待核对，暂时保留。
          </p>
        </template>
        <template v-else-if="monitor.poolRefreshStatus">
          <strong>最近一次刷新</strong>
          <p>{{ monitor.poolRefreshStatus }}</p>
        </template>
        <strong v-else>还没有股票池刷新记录</strong>
      </div>
      <ElCollapse v-if="feedback" :key="feedback.at" class="pool-breakdown">
        <ElCollapseItem title="查看筛选明细" name="screening">
          <p>
            行情快照共 {{ count(feedback.scanned) }} 条，本轮只筛选沪深主板。
          </p>
          <p v-if="feedback.newCandidates != null">
            短名单中有 {{ feedback.newCandidates }} 只新候选
            <template v-if="feedback.qualifiedNew != null"
              >，其中 {{ feedback.qualifiedNew }} 只符合入池条件</template
            >。
          </p>
          <p v-if="feedback.aiReviewedNew != null">
            其中 {{ feedback.aiReviewedNew }} 只取得了 AI 复核结论。
          </p>
          <ul v-if="feedback.reasons?.length">
            <li v-for="item in feedback.reasons" :key="item.reason">
              {{ item.reason }} · {{ item.count }} 只
            </li>
          </ul>
          <p>
            本轮新增 {{ feedback.added }} 只，移出 {{ feedback.removed }} 只。
          </p>
        </ElCollapseItem>
      </ElCollapse>
      <div
        v-if="weakMarket && feedback?.potential && potential.length"
        class="potential-list"
      >
        <strong>上次筛出的候选 · {{ potential.length }} 只</strong>
        <p>
          旧记录仅供回看。点击「AI
          刷新股票池」按新规则复核，合格后加入防守观察。
        </p>
        <div v-for="p in potential" :key="p.code" class="potential-row">
          <ElButton link type="primary" @click="emit('stock', p.code)"
            >{{ p.name }} · {{ p.code }}</ElButton
          >
          <small>{{ p.industry }}</small>
        </div>
      </div>
      <div class="pool-tools">
        <ElButton link type="primary" @click="emit('report', '选股跟踪')"
          >看拦截后的涨跌</ElButton
        >
        <ElButton link type="primary" @click="emit('report', '策略对照')"
          >看模拟策略对照</ElButton
        >
      </div>
      <p class="refresh-info">
        {{
          !settings.autoPool
            ? "自动选股已关闭"
            : !monitor.running
              ? "盯盘已暂停，自动刷新暂停"
              : "每个交易日 " +
                state!.notifications.settings.morningTime +
                " 自动刷新一次"
        }}
        · 手动股和持仓股保留，AI 最多选 {{ settings.poolCap }} 只。
      </p>
    </template>
    <p v-if="!state!.book.pool.length" class="empty">
      观察名单为空，输入股票名称或代码即可添加。
    </p>
    <template v-else>
      <div class="pool-columns pool-head" aria-hidden="true">
        <span>股票</span><span>来源</span><span>入池价</span
        ><span>加入时间</span><span></span>
      </div>
      <article v-for="p in state!.book.pool" :key="p.code" class="pool-entry">
        <div class="pool-columns">
          <div class="stock-title">
            <ElButton
              v-if="state!.book.settings.feed === 'akshare'"
              link
              type="primary"
              @click="emit('stock', p.code)"
              >{{ p.name }} · 详情</ElButton
            ><strong v-else>{{ p.name }}</strong
            ><small>{{ p.code }}</small>
          </div>
          <div class="pool-source">
            <ElTag
              v-if="p.defensive && !held.has(p.code) && !focus.has(p.code)"
              type="warning"
              size="small"
              >防守观察</ElTag
            >
            <ElTag
              v-if="focus.has(p.code)"
              size="small"
              :type="focus.get(p.code) === '买入提醒' ? 'success' : 'warning'"
              >{{ focus.get(p.code) }}</ElTag
            >
            <ElTag
              size="small"
              effect="plain"
              :type="p.source === '个人' ? 'info' : 'primary'"
              >{{ p.source === "个人" ? "手动加入" : p.source }}</ElTag
            >
            <ElTag
              v-if="held.has(p.code)"
              size="small"
              type="success"
              effect="plain"
              >持仓</ElTag
            >
          </div>
          <div class="pool-price">
            <span class="mobile-label">入池价 </span
            >{{ p.price === null ? "待行情" : "¥ " + fmt(p.price) }}
          </div>
          <div class="pool-time">
            <span class="mobile-label">加入时间 </span>{{ stamp(p.at) }}
          </div>
          <ElButton
            class="pool-remove"
            text
            size="small"
            :aria-label="'移出 ' + p.name"
            :disabled="busy"
            @click="send('pool-remove', { code: p.code })"
            >移出</ElButton
          >
        </div>
        <p v-if="p.source !== '个人'" class="pool-reason">
          {{ p.reason }} · {{ p.watch }}
        </p>
      </article>
    </template>
  </section>
</template>
<style scoped>
.pool-tools {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 10px;
}
.pool-tools .el-button {
  margin: 0;
}
.refresh-info {
  margin: 10px 0 16px;
  font-size: 13px;
  color: var(--muted);
}
.pool-feedback {
  padding: 12px 14px;
  border: 1px solid var(--edge);
  border-radius: var(--radius-soft);
  background: var(--surface-soft);
}
.feedback-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 12px;
}
.feedback-heading small {
  color: var(--muted);
}
.pool-feedback p,
.pool-breakdown p,
.pool-breakdown ul {
  color: var(--ink-soft);
  margin: 4px 0 0;
}
.pool-breakdown {
  --el-collapse-header-height: 36px;
  border-top: 0;
}
.potential-list {
  margin-top: 12px;
  border-left: 3px solid var(--accent);
  padding-left: 12px;
}
.potential-list p,
.potential-list small {
  margin: 4px 0;
  color: var(--muted);
  font-size: 13px;
}
.potential-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 12px;
}
.pool-source {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.pool-toolbar {
  gap: 14px;
  flex-wrap: wrap;
}
.pool-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pool-title > span {
  color: var(--muted);
  font-size: 13px;
}
.pool-toolbar .el-select {
  width: min(320px, 100%);
}
.pool-columns {
  display: grid;
  grid-template-columns:
    minmax(110px, 1.35fr) minmax(75px, 0.8fr) minmax(70px, 0.8fr)
    minmax(155px, 1.2fr) 58px;
  align-items: center;
  gap: 10px;
  padding: 12px;
}
.pool-head {
  color: var(--muted);
  font-size: 12px;
  background: #f4f7fb;
  border-radius: 7px;
}
.pool-entry + .pool-entry {
  border-top: 1px solid var(--edge);
}
.stock-title {
  display: grid;
  gap: 1px;
}
.stock-title strong {
  font-size: 16px;
}
.pool-time {
  color: var(--muted);
  font-size: 13px;
}
.pool-remove {
  justify-self: end;
}
.pool-reason {
  margin: 0 12px 12px;
  color: var(--muted);
  font-size: 13px;
}
.option-action {
  float: right;
  margin-left: 14px;
  font-size: 12px;
}
.mobile-label {
  display: none;
}
@media (max-width: 900px) {
  .pool-head {
    display: none;
  }
  .pool-columns {
    grid-template-columns: 1fr auto;
    gap: 5px 12px;
    padding: 12px 0;
  }
  .pool-entry {
    border-top: 1px solid var(--edge);
  }
  .pool-source {
    grid-row: 1;
    grid-column: 2;
    justify-self: end;
  }
  .pool-time,
  .pool-price {
    grid-column: 1;
  }
  .pool-remove {
    grid-column: 2;
    grid-row: 2 / 4;
  }
  .mobile-label {
    display: inline;
    color: var(--muted);
    font-size: 12px;
  }
  .pool-reason {
    margin-inline: 0;
  }
}
</style>
