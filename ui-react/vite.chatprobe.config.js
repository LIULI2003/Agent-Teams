import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// DSH 行样式并排对比探针（2026-11-27）：只构建 chat-probe/，产物落 .run，不进正式 dist。
export default defineConfig({
  root: ".",
  plugins: [react()],
  base: "./",
  build: {
    outDir: "../.run/dsh-chat-probe/dist",
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: { probe: "./chat-probe/index.html" },
    },
  },
});
