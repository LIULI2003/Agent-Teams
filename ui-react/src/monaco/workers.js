/**
 * Monaco worker 安装（Electron file:// 安全版）。
 *
 * 为什么用 `?worker&inline`：
 * Electron 生产环境用 `win.loadFile()` 加载页面，页面 origin 是 `file://`。
 * Chromium 对 `new Worker('file:///...')` 有限制（不同版本表现不一，常见
 * "Script cannot be accessed from origin 'null'"）。Vite 的 inline worker
 * 会把 worker 脚本编译成 base64，运行时用 Blob URL 创建，绕开 file:// 限制。
 *
 * 代价是产物变大（editor/ts/json 三个 worker 约 5–8 MB），桌面端可接受；
 * 如果以后改成自定义协议（app://）加载 UI，可以换回普通 `?worker`。
 */
import EditorWorker from "monaco-editor/editor/editor.worker?worker&inline";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker&inline";
// 0.58 的 json worker 是 ESM stub，走包 exports 的 `./*` 映射会被 Rollup 判成
// 不可解析；显式带 .js 后命中 `./*.js` 映射（两者最终都指向同一个文件）。
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker&inline";

let installed = false;

export function installMonacoWorkers() {
  if (installed || typeof self === "undefined") return;
  installed = true;
  self.MonacoEnvironment = {
    getWorker(_moduleId, label) {
      if (label === "typescript" || label === "javascript") return new TsWorker();
      if (label === "json") return new JsonWorker();
      return new EditorWorker();
    },
  };
}
