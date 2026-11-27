/**
 * Phase 1 探针：在 Electron（file://）里挂真实的 MonacoPane，验证：
 *   1. TS worker 诊断出 marker（状态栏计数）
 *   2. 编辑 → 脏状态；Ctrl+S → 调 fileSave、脏状态清除
 *   3. rev 变化读盘：不脏时自动同步；脏时出「外部修改」提示
 *   4. 切文件保留两个 model；关页签（openPaths 去掉）dispose 对应 model
 *
 * 结果走 document.title（摘要）和 console（完整 JSON），由 .run/phase1/electron-pane 读取。
 */
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const A = "D:/AAAA------workspace/DeepSeek--space/Agent teams/.run/phase1/ProbeA.ts";
const B = "D:/AAAA------workspace/DeepSeek--space/Agent teams/.run/phase1/ProbeB.ts";
const disk = new Map([
  [A, 'const n: number = "not a number";\n'],
  [B, "export const b = 2;\n"],
]);
const saves = [];

// 必须在动态 import MonacoPane（→ bridge.js）之前装好桥。
window.agentTeams = {
  isElectron: true,
  invoke: async (cmd, payload = {}) => {
    if (cmd === "readFile") {
      const text = disk.get(payload.path);
      if (typeof text !== "string") return { data: null, error: "ENOENT" };
      return { data: { path: payload.path, text, tooBig: false } };
    }
    if (cmd === "fileSave") {
      disk.set(payload.path, payload.text);
      saves.push({ path: payload.path, text: payload.text });
      return { data: { ok: true } };
    }
    return { data: null };
  },
  onPush: () => {},
};

const steps = [];
const started = performance.now();
const step = (name, data = {}) => {
  const row = { name, ms: Math.round(performance.now() - started), ...data };
  steps.push(row);
  document.getElementById("status").textContent = JSON.stringify(steps, null, 2);
  console.log("PANE_PROBE_STEP " + JSON.stringify(row));
};
const finish = (ok, data = {}) => {
  document.title = "PANE_PROBE:" + (ok ? "ok" : "fail");
  const result = { ok, steps, ...data };
  console.log("PANE_PROBE_RESULT " + JSON.stringify(result));
  document.getElementById("status").textContent = JSON.stringify(result, null, 2);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (fn()) return true;
    } catch {
      /* keep waiting */
    }
    await sleep(50);
  }
  throw new Error("timeout: " + label);
}

let Harness = null;
let MonacoPane = null;
let monaco = null;
let editor = null;
let dirtyLog = [];

function TestHarness({ MonacoPane, initialFile }) {
  const [file, setFile] = useState(initialFile);
  const [rev, setRev] = useState(0);
  const [openPaths, setOpenPaths] = React.useState([initialFile.path]);
  useEffect(() => {
    window.__paneProbe = {
      switchTo: (next) => {
        setFile(next);
        setOpenPaths((prev) => (prev.includes(next.path) ? prev : [...prev, next.path]));
      },
      openPaths: (paths) => setOpenPaths(paths),
      bumpRev: () => setRev((v) => v + 1),
    };
  }, []);
  return (
    <MonacoPane
      file={file}
      rev={rev}
      openPaths={openPaths}
      onDirtyChange={(path, dirty) => dirtyLog.push([path, dirty])}
    />
  );
}

async function run() {
  const errors = [];
  window.addEventListener("error", (e) => errors.push("window-error: " + (e.message || e.error)));
  window.addEventListener("unhandledrejection", (e) => errors.push("unhandled: " + String(e.reason)));

  monaco = await import("monaco-editor/editor/editor.main");
  const mod = await import("../components/monaco-pane.jsx");
  MonacoPane = mod.default;

  const root = createRoot(document.getElementById("root"));
  root.render(<TestHarness MonacoPane={MonacoPane} initialFile={{ path: A, name: "ProbeA.ts", text: disk.get(A), tooBig: false }} />);

  await waitFor(() => document.querySelector(".monaco-editor"),
    20000, "editor-dom");
  step("editor-dom", { models: monaco.editor.getModels().length });
  editor = monaco.editor.getEditors()[0];
  if (!editor) throw new Error("no editor instance");

  // 1) TS 诊断 → marker
  await waitFor(() => /\b1 错误/.test(document.querySelector(".mp-marks")?.textContent || ""), 20000, "ts-marker");
  step("ts-marker", { marks: document.querySelector(".mp-marks")?.textContent });

  // 2) 编辑 → 脏；Ctrl+S → fileSave
  const before = editor.getValue();
  editor.setValue(before + "// dirty\n");
  await waitFor(() => document.querySelector(".mp-dirty.on"), 3000, "dirty-on");
  step("dirty-on", { text: document.querySelector(".mp-dirty")?.textContent });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
  await waitFor(() => saves.length === 1, 5000, "save");
  await waitFor(() => !document.querySelector(".mp-dirty.on"), 3000, "dirty-off");
  step("save", { saves: saves.length, savedChars: saves[0]?.text.length, dirtyOff: true });

  // 2b) 修掉类型错误 → Problems 面板清空（诊断清除）
  editor.setValue("const n: number = 1;\n// fixed\n");
  await waitFor(() => /0 错误/.test(document.querySelector(".mp-marks")?.textContent || ""), 10000, "diagnostics-clear");
  const problemsAfterClear = document.querySelectorAll(".mp-problem").length;
  step("diagnostics-clear", { marks: document.querySelector(".mp-marks")?.textContent, problems: problemsAfterClear });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
  await waitFor(() => saves.length === 2, 5000, "save-fixed");

  // 3a) 外部修改（不脏）→ 自动同步
  disk.set(A, "const n: number = 42;\n// external\n");
  window.__paneProbe.bumpRev();
  await waitFor(() => editor.getValue().includes("external"), 8000, "external-sync");
  step("external-sync", { value: editor.getValue() });

  // 3b) 外部修改（脏）→ 提示，不覆盖
  editor.setValue(editor.getValue() + "// mine\n");
  await waitFor(() => document.querySelector(".mp-dirty.on"), 3000, "dirty2");
  disk.set(A, "const n: number = 7;\n// external2\n");
  window.__paneProbe.bumpRev();
  await waitFor(() => document.querySelector(".mp-banner"), 8000, "external-banner");
  const banner = document.querySelector(".mp-banner")?.textContent || "";
  const keptMine = editor.getValue().includes("// mine");
  step("external-banner", { banner, keptMine });
  [...document.querySelectorAll(".mp-banner-btn")].find((b) => b.textContent.includes("保留"))?.click();
  await waitFor(() => !document.querySelector(".mp-banner"), 3000, "banner-close");

  // 4) 切到 B（两个 model），再关 A（dispose A）
  window.__paneProbe.switchTo({ path: B, name: "ProbeB.ts", text: disk.get(B), tooBig: false });
  await waitFor(() => document.querySelector(".mp-status") && editor.getModel()?.uri.toString().toLowerCase().includes("probeb.ts"), 5000, "switch-b");
  const modelsAfterSwitch = monaco.editor.getModels().map((m) => m.uri.toString());
  step("switch-b", { models: modelsAfterSwitch.length });
  window.__paneProbe.openPaths([B]);
  await waitFor(() => monaco.editor.getModels().length === 1, 5000, "dispose-a");
  const modelsAfterClose = monaco.editor.getModels().map((m) => m.uri.toString());
  step("dispose-a", { models: modelsAfterClose.length, uris: modelsAfterClose });

  const ok =
    !errors.length &&
    modelsAfterSwitch.length === 2 &&
    modelsAfterClose.length === 1 &&
    modelsAfterClose[0].toLowerCase().includes("probeb.ts") &&
    problemsAfterClear === 0 &&
    dirtyLog.some(([, d]) => d === true) &&
    dirtyLog.some(([, d]) => d === false);
  finish(ok, { errors, dirtyLog, saves: saves.length });
}

run().catch((e) => finish(false, { error: String(e?.stack || e) }));
