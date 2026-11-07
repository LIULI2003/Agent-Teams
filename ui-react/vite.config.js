import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 产物用相对路径，方便 WebView2 用虚拟域名（app.local）直接加载
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
  },
});
