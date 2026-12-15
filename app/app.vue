<script setup lang="ts">
import { analysisProfile, profileName } from "../shared/codex";
import { deskOverview } from "../shared/desk-overview";
import { tradeSignalExpiry } from "../shared/trading-schedule";
import { referenceBand } from "../shared/daily-plan";
import {
  ElAlert,
  ElDrawer,
  ElNotification,
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElIcon,
  ElInput,
  ElMenu,
  ElMenuItem,
  ElOption,
  ElSelect,
  ElTag,
  ElConfigProvider,
} from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import {
  DataAnalysis,
  TrendCharts,
  Wallet,
  Tickets,
  Setting,
  SwitchButton,
  User,
  Lock,
  Right,
  VideoPlay,
  VideoPause,
  Coin,
  Collection,
  Bell,
  Monitor,
  Search,
} from "@element-plus/icons-vue";
const menuIcons = [DataAnalysis, Collection, Wallet, Tickets, Setting];
import type { Idea } from "../shared/types";
import { catalog } from "../shared/types";
import { fmt, stamp, useDesk } from "./composables/useDesk";
const { state, connected, now, notice, busy, refresh, send } = useDesk();
const tabs = ["交易台", "股票池", "我的账户", "操盘记录", "系统设置"] as const;
const tab = ref<string>("交易台"),
  session = ref({ authenticated: false }),
  ready = ref(false);
const user = ref(""),
  password = ref(""),
  selected = ref(""),
  linked = ref<Idea | null>(null),
  filter = ref(""),
  recordTab = ref<string>("全部");
const recordTabs = [
  "全部",
  "提醒成绩单",
  "选股跟踪",
  "策略对照",
  "通知记录",
  "实盘成交",
  "建议与到价",
  "变更历史",
] as const;
const tagType = (label: string) =>
  label === "均线上方" || label === "成交额达标"
    ? "success"
    : label === "均线下方" || label === "成交额偏低" || label === "待更新"
      ? "warning"
      : label.startsWith("保护线") || label.startsWith("买点下沿")
        ? "primary"
        : "info";
const detailCode = ref(""),
  drawer = ref(false);
function openStock(code: string) {
  detailCode.value = code;
  drawer.value = true;
}
const detailName = computed(
  () =>
    state.value?.book.pool.find((p) => p.code === detailCode.value)?.name ||
    state.value?.monitor.poolRefreshFeedback?.potential?.find(
      (p) => p.code === detailCode.value,
    )?.name ||
    catalog[detailCode.value] ||
    detailCode.value,
);
const alertText = (a: NonNullable<typeof state.value>["alerts"][number]) =>
  (catalog[a.code] || a.code) +
  " · 5 分钟收盘 " +
  fmt(a.price) +
  (a.kind === "protection" ? " 元触及持仓保护线 " : " 元触及 ") +
  fmt(a.target) +
  (a.side === "buy" ? " 元，触发时参考买入 " : " 元，触发时参考卖出 ") +
  a.qty +
  " 股";
watch(
  () => state.value?.alerts,
  (next, prev) => {
    if (!next || !prev) return;
    for (const a of next.filter(
      (a) =>
        state.value?.book.settings.feed === "akshare" &&
        state.value.monitor.running &&
        !prev.some((b) => b.id === a.id) &&
        Date.parse(a.time) <= Date.now() &&
        tradeSignalExpiry(Date.parse(a.time), Date.parse(a.time) + 360000) >
          Date.now(),
    )) {
      ElNotification({
        title: "个股到价提醒",
        message: alertText(a),
        duration: 10000,
        onClick: () => openStock(a.code),
      });
    }
  },
);
const quote = computed(() =>
  selected.value
    ? state.value?.monitor.quotes.find((q) => q.code === selected.value)
    : state.value?.monitor.quotes[0],
);
const calendarPending = computed(
  () =>
    state.value?.book.settings.feed === "akshare" &&
    state.value?.monitor.running &&
    state.value?.notifications?.calendar === "unknown",
);
const overview = computed(() =>
  state.value?.book.settings.feed === "akshare"
    ? deskOverview(state.value, connected.value, now.value)
    : null,
);
const signalTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const activeCount = computed(() => {
  const desk = state.value;
  if (!desk || !connected.value || !desk.monitor.running) return "—";
  if (overview.value)
    return overview.value.countKnown ? overview.value.signals.length : "—";
  return desk.book.ideas.filter(
    (idea) => idea.status === "有效" && idea.until > now.value,
  ).length;
});
const chartPlan = computed(() =>
  state.value?.monitor.plan?.buys.find((p) => p.code === quote.value?.code),
);
const chartCost = computed(
  () =>
    Number(
      state.value?.account.positions.find((p) => p.code === quote.value?.code)
        ?.cost,
    ) || undefined,
);

const watchRows = computed(() =>
  (state.value?.book.pool || []).map((p) => {
    const q = state.value?.monitor.quotes.find((row) => row.code === p.code);
    const tags: string[] = [];
    if (state.value?.book.settings.feed === "akshare") {
      if (!q?.basis || q.warnings.length) tags.push("待更新");
      else {
        tags.push(
          q.ma == null
            ? "均线待核对"
            : q.basis.close > q.ma
              ? "均线上方"
              : "均线下方",
        );
        tags.push(
          q.dailyAmount == null
            ? "成交额待核对"
            : q.dailyAmount >= 100000000
              ? "成交额达标"
              : "成交额偏低",
        );
        const buy = state.value.monitor.plan?.buys.find(
          (b) => b.code === p.code,
        );
        const stop = q.holdingStops?.[0];
        const level =
          stop ?? (buy ? referenceBand(buy.basis, "buy").low : undefined);
        if (level) {
          const pct = (level / q.price - 1) * 100;
          tags.push(
            (stop ? "保护线 " : "买点下沿 ") +
              (pct > 0 ? "+" : "") +
              pct.toFixed(1) +
              "%",
          );
        }
      }
    }
    return {
      ...p,
      price: q?.livePrice ?? q?.price,
      tags,
      day: q?.basis?.day,
    };
  }),
);
const records = computed(() =>
  [...(state.value?.book.ideas || [])]
    .reverse()
    .filter((i) => !filter.value || i.code.includes(filter.value)),
);
const fills = computed(() =>
  [...(state.value?.book.ledger || [])]
    .reverse()
    .filter((e) => e.type === "fill")
    .filter((e) => !filter.value || e.fill.code.includes(filter.value)),
);
let timer: ReturnType<typeof setInterval>;
async function sync() {
  try {
    session.value = await $fetch<{ authenticated: boolean }>("/api/session");
    if (session.value.authenticated) await refresh();
    else state.value = null;
    if (notice.value === "无法连接本地服务") notice.value = "";
  } catch {
    connected.value = false;
    notice.value = "无法连接本地服务";
  } finally {
    ready.value = true;
  }
}
onMounted(async () => {
  await sync();
  let loading = false;
  timer = setInterval(async () => {
    now.value = Date.now();
    if (loading || busy.value || !session.value.authenticated) return;
    loading = true;
    try {
      await sync();
    } finally {
      loading = false;
    }
  }, 2500);
});
onBeforeUnmount(() => clearInterval(timer));
async function login() {
  busy.value = true;
  notice.value = "";
  try {
    await $fetch("/api/login", {
      method: "POST",
      body: {
        user: user.value,
        password: password.value,
      },
    });
    password.value = "";
    await sync();
  } catch (e: any) {
    notice.value = e.data?.message || e.message;
  } finally {
    busy.value = false;
  }
}
async function logout() {
  await $fetch("/api/logout", { method: "POST", body: {} });
  state.value = null;
  linked.value = null;
  tab.value = "交易台";
  await sync();
}
function go(t: string) {
  linked.value = null;
  filter.value = "";
  tab.value = t;
  notice.value = "";
}
function actual(i: Idea) {
  linked.value = i;
  tab.value = "我的账户";
}
function filled(i: Idea) {
  return fills.value
    .filter((f) => !f.void && f.fill.idea === i.id)
    .reduce((n, f) => n + f.fill.qty, 0);
}
function describe(i: Idea) {
  const p = JSON.parse(i.evidence);
  return [
    p.condition,
    p.ma20 !== null ? "MA20 " + fmt(p.ma20) : "",
    p.rvol !== null ? "同段量比 " + p.rvol.toFixed(2) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
</script>
<template>
  <ElConfigProvider :locale="zhCn">
    <div v-if="ready && !session.authenticated" class="login">
      <div class="login-frame">
        <section class="login-intro">
          <div class="brand">
            <span class="brandmark"
              ><ElIcon><TrendCharts /></ElIcon></span
            >观市
          </div>
          <div class="login-display">
            <div class="login-art" aria-hidden="true">
              <i
                v-for="(h, i) in [
                  26, 39, 33, 51, 45, 37, 57, 68, 54, 72, 65, 85, 77, 96,
                ]"
                :key="i"
                :style="{ height: h + '%' }"
              />
            </div>
            <h1>个人 A 股<br />交易工作台</h1>
            <p>跟踪自选股，核对持仓，记录每一次判断。</p>
          </div>
        </section>
        <form class="login-form" @submit.prevent="login">
          <span class="login-symbol"
            ><ElIcon><Lock /></ElIcon
          ></span>
          <h2>登录工作台</h2>
          <p class="sub">使用后台分配的用户名和密码。</p>
          <label
            >用户名<ElInput
              v-model.trim="user"
              :prefix-icon="User"
              size="large"
              required
              autocomplete="username"
              maxlength="60"
              placeholder="请输入用户名"
              autofocus
          /></label>
          <label
            >密码<ElInput
              v-model="password"
              :prefix-icon="Lock"
              size="large"
              type="password"
              show-password
              required
              minlength="8"
              maxlength="128"
              autocomplete="current-password"
              placeholder="请输入密码"
          /></label>
          <ElButton
            type="primary"
            size="large"
            native-type="submit"
            :loading="busy"
            >登录<ElIcon class="el-icon--right"><Right /></ElIcon
          ></ElButton>
          <ElAlert
            v-if="notice"
            type="error"
            :title="notice"
            show-icon
            :closable="false"
          />
        </form>
      </div>
    </div>
    <div v-else-if="state && session.authenticated" class="shell">
      <aside>
        <div class="brand">
          <span class="brandmark"
            ><ElIcon><TrendCharts /></ElIcon></span
          >观市
        </div>
        <nav aria-label="工作台导航">
          <ElMenu :default-active="tab" @select="go"
            ><ElMenuItem v-for="(t, i) in tabs" :index="t" :key="t"
              ><ElIcon><component :is="menuIcons[i]" /></ElIcon
              ><span>{{ t }}</span></ElMenuItem
            ></ElMenu
          >
        </nav>
        <div class="aside-footer">
          <div class="aside-status" role="status">
            <div class="aside-status-row">
              <span
                class="pulse-dot"
                :class="{
                  'is-live':
                    connected && state.monitor.running && !calendarPending,
                }"
              />
              <span>{{
                !connected
                  ? "服务未连接"
                  : state.monitor.running
                    ? calendarPending
                      ? "交易日历待核对"
                      : "后台盯盘中"
                    : "监控已暂停"
              }}</span>
            </div>
            <small v-if="connected">{{ state.monitor.message }}</small>
          </div>
          <ElButton class="exit" text :icon="SwitchButton" @click="logout"
            >退出登录</ElButton
          >
        </div>
      </aside>
      <main>
        <div class="topline">
          <span class="breadcrumb"
            ><ElIcon><Monitor /></ElIcon>个人工作台 <i>/</i> {{ tab }}</span
          >
          <div class="topline-right">
            <ElTag
              round
              size="small"
              :type="
                calendarPending
                  ? 'warning'
                  : connected && state.monitor.running
                    ? 'success'
                    : 'info'
              "
              >{{
                !connected
                  ? "服务未连接"
                  : state.monitor.running
                    ? calendarPending
                      ? "交易日历待核对"
                      : "监控运行中"
                    : "已暂停"
              }}</ElTag
            >
            <ElTag
              round
              size="small"
              effect="plain"
              :type="
                state.book.settings.feed === 'demo' ? 'warning' : 'primary'
              "
              >{{
                state.book.settings.feed === "akshare"
                  ? "AKShare · 研究行情"
                  : state.book.settings.feed === "demo"
                    ? "合成行情"
                    : "Tushare 行情"
              }}</ElTag
            >
          </div>
        </div>
        <div class="page-title">
          <div>
            <h1>{{ tab }}</h1>
            <p class="sub">
              {{
                tab === "交易台"
                  ? state.monitor.message
                  : tab === "我的账户"
                    ? "手动登记与券商校正"
                    : tab === "股票池"
                      ? "个人观察与 AI 入池"
                      : tab === "操盘记录"
                        ? "提醒成绩单、建议、真实成交与变更历史"
                        : "行情、盯盘通知、资金约束与分析器"
              }}
            </p>
          </div>
          <div v-if="tab === '交易台'" class="page-actions">
            <ElButton
              v-if="state.codex && state.book.settings.analyst === 'codex'"
              text
              class="model-link"
              title="打开模型设置"
              @click="go('系统设置')"
              >{{
                profileName(analysisProfile(state.codex.config, now))
              }}</ElButton
            >
            <ElButton
              :icon="state.monitor.running ? VideoPause : VideoPlay"
              :type="state.monitor.running ? 'default' : 'primary'"
              :disabled="busy"
              @click="send(state.monitor.running ? 'pause' : 'start')"
            >
              {{ state.monitor.running ? "暂停监控" : "开始监控" }}
            </ElButton>
          </div>
        </div>
        <section
          v-if="tab === '交易台' && overview"
          class="today-cue"
          :class="{
            'is-paused': !state.monitor.running || !connected,
            'is-sell': overview.signals[0]?.side === '卖出',
            'is-ready': overview.signals[0]?.side === '买入',
          }"
          aria-labelledby="action-heading"
        >
          <div class="today-cue-body" aria-live="polite">
            <h2 id="action-heading">
              {{
                overview.signals.length
                  ? "现在有信号，先核对券商行情"
                  : "现在要做什么"
              }}
            </h2>
            <p v-if="overview.status">{{ overview.status }}</p>
          </div>
          <ElButton
            v-if="connected && !state.monitor.running"
            type="primary"
            size="small"
            :disabled="busy"
            @click="send('start')"
            >开启监控</ElButton
          >
          <div
            v-for="s in overview.signals"
            :key="s.code"
            class="current-signal"
          >
            <div>
              <strong>{{ s.text }}</strong>
              <small
                >{{ s.code }} · {{ signalTime.format(s.at) }} 收线 ¥{{
                  fmt(s.close)
                }}
                · 到 {{ signalTime.format(s.expires) }} 过期</small
              >
            </div>
            <ElButton
              plain
              type="primary"
              size="small"
              @click="openStock(s.code)"
              >查看{{ s.side }}条件</ElButton
            >
          </div>
          <ElButton
            v-if="
              connected &&
              state.monitor.running &&
              !state.account.positions.length &&
              !state.book.pool.length &&
              !state.monitor.plan?.buys.length
            "
            plain
            size="small"
            @click="go('股票池')"
            >去股票池</ElButton
          >
          <TodayHoldings
            @stock="openStock"
            @history="
              go('操盘记录');
              recordTab = '通知记录';
            "
          />
        </section>
        <ElAlert
          v-if="notice"
          :title="notice"
          show-icon
          type="info"
          @close="notice = ''"
        />
        <template v-if="tab === '交易台'"
          ><div class="metrics">
            <article>
              <span class="metric-icon"
                ><ElIcon><Coin /></ElIcon></span
              ><small>可用现金</small
              ><strong>¥ {{ fmt(state.account.cash) }}</strong>
            </article>
            <article>
              <span class="metric-icon"
                ><ElIcon><Wallet /></ElIcon></span
              ><small>当前持仓</small
              ><strong>{{ state.account.positions.length }} <em>只</em></strong>
            </article>
            <article>
              <span class="metric-icon"
                ><ElIcon><Collection /></ElIcon></span
              ><small>观察股票</small
              ><strong>{{ state.book.pool.length }} <em>只</em></strong>
            </article>
            <article>
              <span class="metric-icon"
                ><ElIcon><Bell /></ElIcon></span
              ><small>{{
                state.book.settings.feed === "akshare"
                  ? "当前有效买卖信号"
                  : "有效提醒"
              }}</small
              ><strong>{{ activeCount }} <em>条</em></strong>
            </article>
          </div>
          <div
            v-if="state.book.settings.feed === 'akshare'"
            class="desk-primary"
          >
            <TradePlan
              @go="go"
              @stock="openStock"
              @report="
                (name) => {
                  go('操盘记录');
                  recordTab = name;
                }
              "
            />
            <PerformancePanel />
          </div>
          <PerformancePanel v-else />
          <div class="marketgrid">
            <section class="card">
              <header>
                <h2>盘中走势</h2>
                <ElSelect
                  v-if="state.monitor.quotes.length"
                  :model-value="selected || quote?.code"
                  @update:model-value="selected = $event"
                  aria-label="切换图表股票"
                  style="width: 190px"
                  ><ElOption
                    v-for="q in state.monitor.quotes"
                    :key="q.code"
                    :label="q.name + ' · ' + q.code"
                    :value="q.code"
                /></ElSelect>
              </header>
              <template v-if="quote"
                ><div class="charthead">
                  <div>
                    <strong>{{ quote.name }}</strong
                    ><small
                      >{{ quote.code }} · 5 分钟 K 线<template
                        v-if="quote.liveAt && quote.liveAt !== quote.at"
                      >
                        · 实时 {{ stamp(quote.liveAt).slice(-5) }}</template
                      ></small
                    >
                  </div>
                  <b>{{ fmt(quote.livePrice ?? quote.price) }}</b>
                </div>
                <LazyPriceChart
                  :bars="quote.bars"
                  :cost="chartCost"
                  :stop="chartPlan?.stop"
                  :holding-stops="quote.holdingStops"
                  :band="
                    chartPlan
                      ? referenceBand(chartPlan.basis, 'buy')
                      : undefined
                  "
                />
                <ElCollapse v-if="quote.news.length"
                  ><ElCollapseItem
                    :title="'公司公告 · ' + quote.news.length + ' 条'"
                  >
                    <p v-for="n in quote.news" :key="n.url">
                      <a
                        :href="n.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        >{{ n.title }}</a
                      >
                      <small>{{ n.at }}</small
                      ><span v-if="n.excerpt" class="excerpt"
                        >{{ n.excerpt.slice(0, 180) }}…</span
                      >
                    </p>
                  </ElCollapseItem></ElCollapse
                >
                <div class="note">
                  {{ quote.barSource ? "收线" : "报价" }}
                  {{ stamp(quote.at) }} ·
                  {{
                    quote.barSource
                      ? "AKShare / " + quote.barSource
                      : quote.industry || "行业待获取"
                  }}<span v-if="quote.warnings.length">
                    · {{ quote.warnings.join("，") }}</span
                  >
                </div></template
              >
              <div v-else class="blankchart">
                <span class="chart-icon"
                  ><ElIcon><TrendCharts /></ElIcon
                ></span>
                <h3>
                  {{
                    selected
                      ? selected + " 行情待更新"
                      : state.book.ledger.length
                        ? "等待行情"
                        : "从你的实际持仓开始"
                  }}
                </h3>
                <p>
                  {{
                    state.book.settings.feed === "akshare"
                      ? state.monitor.message
                      : state.book.ledger.length
                        ? "添加观察股票，再启动监控。"
                        : "先录入可用现金和持仓，再选择要跟踪的股票。"
                  }}
                </p>
                <ElButton
                  @click="go(state.book.ledger.length ? '股票池' : '我的账户')"
                >
                  {{ state.book.ledger.length ? "管理股票池" : "录入账户" }}
                </ElButton>
              </div>
            </section>
            <section class="card">
              <header>
                <h2>观察列表</h2>
                <ElButton link type="primary" @click="go('股票池')"
                  >管理</ElButton
                >
              </header>
              <p v-if="!state.book.pool.length" class="empty">
                尚未加入观察股票
              </p>
              <div v-else class="watch-list">
                <div
                  class="watch-item"
                  :class="{ 'is-active': quote?.code === p.code }"
                  v-for="p in watchRows"
                  :key="p.code"
                  role="button"
                  tabindex="0"
                  @click="selected = p.code"
                  @keydown.enter="selected = p.code"
                >
                  <div class="watch-main">
                    <div class="watch-title">
                      <strong>{{ p.name }}</strong>
                      <small>{{ p.code }} · {{ p.source }}</small>
                    </div>
                    <div
                      v-if="p.tags.length"
                      class="watch-tags"
                      :title="p.day ? p.day + ' 收盘筛选' : undefined"
                    >
                      <ElTag
                        size="small"
                        :type="tagType(label)"
                        effect="light"
                        v-for="label in p.tags"
                        :key="label"
                        >{{ label }}</ElTag
                      >
                    </div>
                  </div>
                  <div class="watch-side">
                    <b>{{ p.price == null ? "—" : "¥" + fmt(p.price) }}</b>
                    <ElButton
                      v-if="state.book.settings.feed === 'akshare'"
                      link
                      size="small"
                      type="primary"
                      @click.stop="openStock(p.code)"
                      >详情 ›</ElButton
                    >
                  </div>
                </div>
              </div>
            </section>
          </div>
          <ResearchAlerts
            v-if="state.book.settings.feed === 'akshare'"
            :quote="quote"
            :running="state.monitor.running"
          />
          <section v-else class="card">
            <header>
              <h2>最近提醒</h2>
              <ElButton link type="primary" @click="go('操盘记录')"
                >全部记录</ElButton
              >
            </header>
            <p v-if="!records.length" class="empty">
              等待满足条件的行情或事件。
            </p>
            <article
              class="rowbox"
              v-for="i in records.slice(0, 4)"
              :key="i.id"
            >
              <div class="line">
                <h3>
                  {{ i.code }} ·
                  {{
                    i.side === "buy"
                      ? "考虑买入"
                      : i.side === "sell"
                        ? "考虑卖出"
                        : "风险观察"
                  }}
                </h3>
                <ElTag size="small" round>{{ i.status }}</ElTag>
              </div>
              <p>{{ i.reason }}</p>
              <small
                >{{ i.source }} · {{ stamp(i.at) }} · {{ i.qty }} 股 · ¥
                {{ i.low }} – {{ i.high }}</small
              >
              <div class="actions">
                <ElButton v-if="i.side !== 'watch'" @click="actual(i)">
                  登记实际成交</ElButton
                ><ElButton
                  v-if="i.status === '有效'"
                  @click="send('ignore', { id: i.id })"
                >
                  忽略
                </ElButton>
              </div>
            </article>
          </section>
          <p
            v-if="
              state.book.settings.feed === 'akshare' &&
              state.book.settings.autoPool &&
              state.monitor.scanMessage
            "
            class="sub"
          >
            {{ state.monitor.scanMessage }}
          </p>
          <p v-if="state.book.settings.feed !== 'akshare'" class="sub">
            {{ state.monitor.scanMessage }} · 最近行情检查
            {{ stamp(state.monitor.lastPoll) }} ·
            {{
              state.monitor.analyzing
                ? "分析中"
                : state.monitor.lastAnalysis
                  ? "最近分析 " +
                    (Number.isFinite(Date.parse(state.monitor.lastAnalysis))
                      ? stamp(state.monitor.lastAnalysis)
                      : state.monitor.lastAnalysis)
                  : "等待分析"
            }}
          </p></template
        >
        <PoolPanel
          v-if="tab === '股票池'"
          @stock="openStock"
          @report="
            (name) => {
              go('操盘记录');
              recordTab = name;
            }
          "
        /><AccountPanel
          v-if="tab === '我的账户'"
          :key="linked?.id || 'manual'"
          :idea="linked"
          @stock="openStock"
          @done="linked = null"
        /><SettingsPanel v-if="tab === '系统设置'" />
        <template v-if="tab === '操盘记录'"
          ><div class="records-toolbar">
            <div class="record-tabs" role="tablist" aria-label="记录分类">
              <button
                v-for="rt in recordTabs"
                :key="rt"
                type="button"
                role="tab"
                class="record-tab"
                :class="{ 'is-active': recordTab === rt }"
                :aria-selected="recordTab === rt"
                @click="recordTab = rt"
              >
                {{ rt }}
              </button>
            </div>
            <ElInput
              clearable
              :prefix-icon="Search"
              class="filter"
              v-model="filter"
              placeholder="按股票代码筛选"
              v-if="!['通知记录', '选股跟踪', '策略对照'].includes(recordTab)"
              aria-label="筛选记录"
            />
          </div>
          <DeliveryPanel v-if="recordTab === '通知记录'" />
          <StrategyLab v-if="recordTab === '策略对照'" />
          <PickReport v-if="recordTab === '选股跟踪'" />
          <PaperReport
            v-if="recordTab === '全部' || recordTab === '提醒成绩单'"
          />
          <section
            v-if="recordTab === '全部' || recordTab === '建议与到价'"
            class="card"
          >
            <header><h2>分析建议</h2></header>
            <p v-if="!records.length" class="empty">暂无匹配的建议</p>
            <article class="rowbox" v-for="i in records" :key="i.id">
              <div class="line">
                <h3>
                  {{ catalog[i.code] || i.code }} ·
                  {{
                    i.side === "buy"
                      ? "买入"
                      : i.side === "sell"
                        ? "卖出"
                        : "观察"
                  }}
                  {{ i.qty }} 股
                </h3>
                <ElTag size="small" round>{{ i.status }}</ElTag>
              </div>
              <p>{{ i.reason }}</p>
              <small
                >{{ i.source }} · {{ stamp(i.at) }} · 参考 {{ i.low }} –
                {{ i.high }} 元 · 已登记 {{ filled(i) }} 股</small
              >
              <ElCollapse
                ><ElCollapseItem title="查看当时依据">
                  <p>{{ describe(i) }}</p>
                  <p>
                    行情时间 {{ stamp(i.quoteAt) }} · 有效至
                    {{ stamp(new Date(i.until).toISOString()) }}
                  </p>
                  <p v-for="n in JSON.parse(i.evidence).news" :key="n.url">
                    <a
                      :href="n.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      >{{ n.title }}</a
                    >
                  </p>
                </ElCollapseItem></ElCollapse
              >
              <ElButton v-if="i.side !== 'watch'" @click="actual(i)">
                登记实际成交
              </ElButton>
            </article>
          </section>
          <section
            v-if="recordTab === '全部' || recordTab === '实盘成交'"
            class="card"
          >
            <header><h2>实际成交</h2></header>
            <p v-if="!fills.length" class="empty">尚未登记成交</p>
            <div class="rowbox" v-for="e in fills" :key="e.id">
              <div class="line">
                <h3>
                  {{ catalog[e.fill.code] || e.fill.code }} ·
                  {{ e.fill.code }} ·
                  {{ e.fill.side === "buy" ? "买入" : "卖出" }}
                  {{ e.fill.qty }} 股
                </h3>
                <ElTag
                  size="small"
                  round
                  :type="
                    e.void
                      ? 'info'
                      : e.fill.idea || e.fill.alertId
                        ? 'primary'
                        : 'warning'
                  "
                  >{{
                    e.void
                      ? "已撤销"
                      : e.fill.idea || e.fill.alertId
                        ? "关联建议"
                        : "自主交易"
                  }}</ElTag
                >
              </div>
              <p>
                {{ stamp(e.at) }} · 成交价 ¥{{ e.fill.price }} · 费用 ¥{{
                  e.fill.fee
                }}
              </p>
              <ElButton
                v-if="!e.void"
                size="small"
                @click="send('void', { id: e.id })"
              >
                撤销误录
              </ElButton>
            </div>
          </section>
          <section
            v-if="recordTab === '全部' || recordTab === '建议与到价'"
            class="card"
          >
            <header><h2>个股到价记录</h2></header>
            <p v-if="!state.alerts.length" class="empty">暂无到价记录。</p>
            <div
              class="rowbox"
              v-for="a in state.alerts.filter(
                (x) => !filter || x.code.includes(filter),
              )"
              :key="a.id"
            >
              <small>{{ stamp(a.time) }}</small>
              <p>{{ alertText(a) }}</p>
            </div>
          </section>
          <section
            v-if="recordTab === '全部' || recordTab === '变更历史'"
            class="card"
          >
            <header><h2>变更历史</h2></header>
            <p
              class="rowbox"
              v-for="(a, k) in [...state.book.audit]
                .reverse()
                .filter((x) => !filter || x.text.includes(filter))"
              :key="k"
            >
              <small>{{ stamp(a.at) }}</small> {{ a.text }}
            </p>
          </section></template
        >
        <ElDrawer
          v-model="drawer"
          :title="detailName + ' · ' + detailCode"
          size="min(640px, 100%)"
          destroy-on-close
          ><StockDetailPanel v-if="drawer" :key="detailCode" :code="detailCode"
        /></ElDrawer>
      </main>
    </div>
    <div v-else class="loading">正在打开工作台… {{ notice }}</div>
  </ElConfigProvider>
</template>
