import { tradingHeartbeat } from "../utils/trading-jobs";
import { get } from "../utils/storage";
import { enableMonitoring } from "../utils/control";
export default defineNitroPlugin((nitro) => {
  const tick = () =>
    void tradingHeartbeat().catch(() => console.error("交易日调度暂不可用"));
  const timer = setInterval(tick, 5000);
  timer.unref();
  nitro.hooks.hook("close", () => {
    clearInterval(timer);
  });
  tick();
  if (get("monitorEnabled") === "1") {
    try {
      enableMonitoring();
    } catch (e) {
      console.error(
        "监控恢复失败",
        e instanceof Error ? e.message : "请检查设置",
      );
    }
  }
});
