<script setup lang="ts">
import { ElButton, ElPagination, ElTag } from "element-plus";
import type { DeliveryHistory } from "#desk/notification-settings";
import { stamp } from "../composables/useDesk";

const page = ref(1);
const { data, pending, error, refresh } = await useFetch<DeliveryHistory>(
  "/api/deliveries",
  { query: { page }, lazy: true },
);
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  timer = setInterval(() => {
    if (!document.hidden && !pending.value) void refresh();
  }, 15000);
});
onBeforeUnmount(() => clearInterval(timer));
const time = (value: number) => stamp(new Date(value).toISOString());
const tone = (status: string) =>
  status === "已发送"
    ? "success"
    : status === "投递失败"
      ? "danger"
      : status === "待发送"
        ? "info"
        : "warning";
</script>
<template>
  <section class="card">
    <header>
      <h2>滴聊通知记录</h2>
      <ElButton link type="primary" :loading="pending" @click="refresh()"
        >刷新</ElButton
      >
    </header>
    <p v-if="error" class="note">通知记录暂时无法读取，请刷新。</p>
    <p v-else-if="!data" class="empty">正在读取通知记录…</p>
    <template v-else-if="data.total">
      <p class="note">
        近 30 天 · 已发送表示滴聊已接收。投递待确认时，请在滴聊核对。
      </p>
      <article v-for="item in data.records" :key="item.id" class="delivery-row">
        <div>
          <strong>{{ item.title }}</strong>
          <ElTag size="small" effect="plain" :type="tone(item.status)">{{
            item.status
          }}</ElTag>
        </div>
        <small>
          <template v-if="item.sentAt"
            >{{ time(item.sentAt) }} 发送成功</template
          >
          <template v-else-if="item.attemptedAt"
            >{{ time(item.attemptedAt) }} 最后尝试</template
          >
          <template v-else-if="item.queuedAt"
            >{{ time(item.queuedAt) }} 加入队列</template
          >
          <template v-else>历史记录 · 截止 {{ time(item.expires) }}</template>
          <template v-if="item.attempts > 1">
            · 已重试 {{ item.attempts - 1 }} 次</template
          >
          <template v-if="item.nextRetry">
            · 计划 {{ time(item.nextRetry) }} 重试</template
          >
        </small>
        <p v-if="item.reason">{{ item.reason }}</p>
      </article>
      <ElPagination
        v-if="data.total > data.pageSize"
        v-model:current-page="page"
        layout="prev, pager, next"
        :pager-count="5"
        :page-size="data.pageSize"
        :total="data.total"
      />
    </template>
    <p v-else class="empty">
      近 30 天暂无记录，可在「系统设置」发送滴聊测试消息。
    </p>
  </section>
</template>
<style scoped>
.delivery-row {
  border-top: 1px solid var(--edge);
  padding: 12px 0;
}
.delivery-row > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.delivery-row small {
  display: block;
  margin-top: 3px;
  color: var(--muted);
}
.delivery-row p {
  margin: 4px 0 0;
  color: var(--ink-soft);
}
</style>
