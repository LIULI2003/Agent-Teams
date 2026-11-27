/**
 * Phase 4 性能探针：10 万行文件从 readFile 到 Monaco 可编辑的时间。
 * 正文不走 URL（太大），页面用真实 preload 的 invoke 读文件。
 */
import React from "react";
import { createRoot } from "react-dom/client";
import * as monaco from "monaco-editor/editor/editor.main";

const q = new URLSearchParams(location.search);
const file = q.get("file") || "";
const steps = [];

const step = (name, data = {}) => {
  steps.push({ name, ...data });
  console.log("PERF_STEP " + JSON.stringify({ name, ...data }));
};
const report = (ok, data = {}) => {
  document.title = "PERF_PROBE:" + (ok ? "ok" : "fail");
  console.log("PERF_RESULT " + JSON.stringify({ ok, steps, ...data }));
};

async function main() {
  const tRead = performance.now();
  const r = await window.agentTeams.invoke("readFile", { path: file, large: true });
  const readMs = performance.now() - tRead;
  const text = r?.data?.text;
  if (typeof text !== "string") return report(false, { error: "readFile 没有返回 text", readMs });
  const lines = text.split("\n").length;
  step("read", { readMs: Math.round(readMs), chars: text.length, lines });

  const { default: MonacoPane } = await import("../components/monaco-pane.jsx");
  function Harness() {
    return (
      <MonacoPane
        file={{ path: file, name: String(file).split(/[\\/]/).pop(), text, tooBig: false }}
        rev={0}
        openPaths={[file]}
        onDirtyChange={() => {}}
        onOpenFile={() => {}}
      />
    );
  }
  const tOpen = performance.now();
  createRoot(document.getElementById("root")).render(<Harness />);

  const end = Date.now() + 40000;
  let gotLines = 0;
  while (Date.now() < end) {
    await new Promise((res) => setTimeout(res, 50));
    const ed = monaco.editor.getEditors()[0];
    gotLines = ed?.getModel()?.getLineCount() || 0;
    if (gotLines >= lines) break;
  }
  const openMs = performance.now() - tOpen;
  const ed = monaco.editor.getEditors()[0];
  const mem = (() => {
    const m = performance.memory;
    if (!m) return null;
    return {
      usedMB: Math.round(m.usedJSHeapSize / 1048576),
      totalMB: Math.round(m.totalJSHeapSize / 1048576),
      limitMB: Math.round(m.jsHeapSizeLimit / 1048576),
    };
  })();
  step("editor", { openMs: Math.round(openMs), lines: gotLines, hasEditor: !!ed, mem });
  report(gotLines >= lines, {
    readMs: Math.round(readMs),
    openMs: Math.round(openMs),
    totalMs: Math.round(readMs + openMs),
    chars: text.length,
    lines: gotLines,
    mem,
  });
}

main().catch((e) => report(false, { error: String(e?.stack || e) }));
