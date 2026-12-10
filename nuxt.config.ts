export default defineNuxtConfig({
  compatibilityDate: "2025-09-01",
  ssr: false,
  devtools: { enabled: false },
  css: ["element-plus/dist/index.css", "~/assets/base.css"],
  app: { head: { title: "观市 · A 股交易助手", htmlAttrs: { lang: "zh-CN" } } },
  nitro: { preset: "node-server" },
});
