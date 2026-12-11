<script setup lang="ts">
import { ElButton, ElIcon, ElOption, ElSelect, ElTag } from "element-plus";
import { Search } from "@element-plus/icons-vue";
import { catalog } from "../../shared/types";
import { fmt, stamp, useDesk } from "../composables/useDesk";
const emit = defineEmits<{ stock: [code: string] }>();
type Stock = { code: string; name: string };
const { state, send, busy, notice } = useDesk();
const held = computed(
  () => new Set(state.value!.account.positions.map((p) => p.code)),
);
const settings = computed(() => state.value!.book.settings);
const monitor = computed(() => state.value!.monitor);
const selected = ref<string>(),
  results = ref<Stock[]>([]),
  loading = ref(false);
const observed = computed(
  () => new Set(state.value!.book.pool.map((p) => p.code)),
);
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
    <div v-if="settings.feed === 'akshare'" class="refresh-info">
      <span
        >{{
          !settings.autoPool
            ? "自动选股已关闭"
            : !monitor.running
              ? "盯盘已暂停，自动刷新暂停"
              : "每个交易日 " +
                state!.notifications.settings.morningTime +
                " 自动刷新一次"
        }}
        · 手动股和持仓股保留，不占 {{ settings.poolCap }} 个名额</span
      >
      <span role="status">{{
        monitor.refreshingPool ? monitor.planMessage : monitor.poolRefreshStatus
      }}</span>
    </div>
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
.refresh-info {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin: 0 0 16px;
  font-size: 13px;
  color: var(--muted);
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
