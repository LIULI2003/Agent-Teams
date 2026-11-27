import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const vscodeShim = fileURLToPath(new URL("./src/monaco/vscode-shim.js", import.meta.url));

// 产物用相对路径，方便 WebView2 用虚拟域名（app.local）直接加载
export default defineConfig({
  plugins: [react()],
  base: "./",
  resolve: { alias: { vscode: vscodeShim } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
  },
});
