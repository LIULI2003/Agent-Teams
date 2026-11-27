import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const vscodeShim = fileURLToPath(new URL("./src/monaco/vscode-shim.js", import.meta.url));

// Phase 0/1 专用：只构建探针页，不碰正式 UI 产物（ui-react/dist）。
// 产物放在 .run 下，由 .run/phase* 的 Electron 探针加载（file://）。
export default defineConfig({
  base: "./",
  resolve: { alias: { vscode: vscodeShim } },
  build: {
    outDir: "../.run/phase1/probe-dist",
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: {
        monaco: "./probe.html",
        pane: "./pane-probe.html",
        lsp3: "./lsp-probe.html",
        paneLsp: "./lsp-pane-probe.html",
        perf: "./perf-probe.html",
      },
    },
  },
});
