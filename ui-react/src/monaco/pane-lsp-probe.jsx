/**
 * 产品级探针：真实 MonacoPane + 真实 preload + 真实 lsp-host，
 * 只把 readFile/fileSave 换成内存桩，验证 LSP 状态栏、marker、Problems 面板。
 */
import React from "react";
import { createRoot } from "react-dom/client";
import * as monaco from "monaco-editor/editor/editor.main";

// 先把 provider 注册函数包一层，拿到 provider 对象后直接调用（比模拟 DOM 稳定）
const captured = {};
function captureRegister(name, key) {
  const orig = monaco.languages[name];
  if (typeof orig !== "function") return;
  monaco.languages[name] = (selector, provider) => {
    captured[key] = provider;
    return orig.call(monaco.languages, selector, provider);
  };
}
captureRegister("registerDocumentSymbolProvider", "symbols");
captureRegister("registerDocumentFormattingEditProvider", "format");
captureRegister("registerRenameProvider", "rename");

const q = new URLSearchParams(location.search);
const file = q.get("file") || "";
const text = q.get("text") || "";
const fixedText = q.get("fixedText") || "";
const errorText = q.get("errorText") || "";
const hoverLine = Number(q.get("hoverLine") || "1");
const hoverChar = Number(q.get("hoverChar") || "7");
const testProviders = q.get("providers") === "1";
const testCross = q.get("cross") === "1";
const testRefsCross = q.get("refsCross") === "1";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitDom(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await pause(120);
  }
  return null;
}
const steps = [];
const started = performance.now();
const step = (name, data = {}) => {
  const row = { name, ms: Math.round(performance.now() - started), ...data };
  steps.push(row);
  console.log("PANE_LSP_STEP " + JSON.stringify(row));
};
let reported = false;
const report = (ok, data = {}) => {
  if (reported) return;
  reported = true;
  document.title = "PANE_LSP_PROBE:" + (ok ? "ok" : "fail");
  console.log("PANE_LSP_RESULT " + JSON.stringify({ ok, steps, ...data }));
};

async function main() {
  const { default: MonacoPane } = await import("../components/monaco-pane.jsx");

  function Harness() {
    const [current, setCurrent] = React.useState({
      path: file,
      name: String(file).split(/[\\/]/).pop(),
      text,
      tooBig: false,
    });
    const [paths, setPaths] = React.useState([file]);
    const open = (f) => {
      setCurrent(f);
      setPaths((prev) => (prev.includes(f.path) ? prev : [...prev, f.path]));
    };
    return (
      <MonacoPane
        file={current}
        rev={0}
        openPaths={paths}
        onDirtyChange={() => {}}
        onOpenFile={open}
      />
    );
  }
  createRoot(document.getElementById("root")).render(<Harness />);

  const end = Date.now() + 120000;
  let last = {};
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 250));
    const shell = document.querySelector(".mp-shell");
    if (!shell) continue;
    const lspText = document.querySelector(".mp-lsp")?.textContent || "";
    const marks = document.querySelector(".mp-marks")?.textContent || "";
    const problems = document.querySelectorAll(".mp-problem").length;
    last = { lspText, marks, problems };
    if ((/就绪|不可用|已退出/.test(lspText)) && /\d+ 错误/.test(marks) && problems >= 0) {
      // 有诊断就收口；若 LSP 不可用也收口（由 ok 判定）
      if (/不可用|已退出/.test(lspText)) return report(false, { ...last, reason: "lsp-unavailable" });
      if (/就绪/.test(lspText) && problems > 0) {
        step("ready", last);
        // provider 端到端：光标放到目标位置，触发 Monaco 自带 hover action
        const editor = monaco.editor.getEditors()[0];
        let hoverText = "";
        try {
          editor.setPosition({ lineNumber: hoverLine, column: hoverChar });
          editor.focus();
          editor.trigger("probe", "editor.action.showHover", {});
          const hoverEnd = Date.now() + 6000;
          while (Date.now() < hoverEnd) {
            const node = document.querySelector(".monaco-hover");
            if (node && node.textContent && node.textContent.trim()) {
              hoverText = node.textContent.trim().slice(0, 200);
              break;
            }
            await new Promise((r) => setTimeout(r, 150));
          }
        } catch {
          /* hover 失败不阻断诊断验证 */
        }
        step("hover-provider", { text: hoverText });
        if (testRefsCross) {
          const model = editor.getModel();
          const idx = model.getValue().indexOf("add(");
          editor.setPosition(model.getPositionAt(Math.max(0, idx + 1)));
          editor.focus();
          editor.trigger("probe", "editor.action.referenceSearch.trigger", {});
          const peek = await waitDom(() => document.querySelector(".peekview-widget"), 8000);
          const refText = (peek?.textContent || "").replace(/\s+/g, " ").slice(0, 400);
          step("references-cross", { hasPeek: !!peek, text: refText });
          if (!/B\.ts/i.test(refText)) return report(false, { ...last, reason: "cross references failed", text: refText });
        }
        if (testCross) {
          const model = editor.getModel();
          const idx = model.getValue().indexOf("add(");
          editor.setPosition(model.getPositionAt(Math.max(0, idx + 1)));
          editor.focus();
          await editor.getAction("agentteams.revealDefinition")?.run();
          const end = Date.now() + 10000;
          let uri = "";
          while (Date.now() < end) {
            uri = monaco.editor.getEditors()[0]?.getModel()?.uri.toString() || "";
            if (uri.toLowerCase().includes("/b.ts")) break;
            await pause(150);
          }
          step("cross-definition", { uri });
          if (!uri.toLowerCase().includes("/b.ts")) return report(false, { ...last, reason: "cross-definition failed", uri });
        }
        if (captured.symbols || captured.format || captured.rename) {
          const model = editor.getModel();
          const token = new monaco.CancellationTokenSource().token;
          const addAt = model.getPositionAt(Math.max(0, model.getValue().indexOf("add") + 1));
          if (captured.symbols) {
            const symbols = await captured.symbols.provideDocumentSymbols(model, token).catch(() => null);
            step("symbols-provider", {
              count: Array.isArray(symbols) ? symbols.length : 0,
              names: Array.isArray(symbols) ? symbols.map((s) => s.name).slice(0, 10) : [],
            });
          }
          if (captured.format) {
            const fmt = await captured.format
              .provideDocumentFormattingEdits(model, { tabSize: 2, insertSpaces: true }, token)
              .catch(() => null);
            step("format-provider", { edits: Array.isArray(fmt) ? fmt.length : 0 });
          }
          if (captured.rename) {
            const ren = await captured.rename.provideRenameEdits(model, addAt, "sum", token).catch(() => null);
            const edits = Array.isArray(ren?.edits) ? ren.edits : [];
            const count = edits.reduce((n, e) => n + (e.edits?.length || (e.textEdit ? 1 : 0)), 0);
            step("rename-provider", { resources: edits.length, edits: count });
          }
        }
        if (testProviders) {
          const model = editor.getModel();
          const textAll = model.getValue();
          const firstAdd = textAll.indexOf("add");
          const callAdd = textAll.indexOf("add", firstAdd + 3);
          const consoleDot = textAll.indexOf("console.") + "console.".length;
          const callArg = textAll.indexOf("add(1") + 5;

          // definition：在 add 调用处触发，应该跳到 add 声明（同文件第 1 行）
          editor.setPosition(model.getPositionAt(callAdd + 1));
          editor.focus();
          editor.trigger("probe", "editor.action.revealDefinition", {});
          await pause(1200);
          const defLine = editor.getPosition()?.lineNumber || 0;
          step("definition-provider", { line: defLine });

          // references：在 add 声明处触发 Peek
          editor.setPosition(model.getPositionAt(firstAdd + 1));
          editor.focus();
          editor.trigger("probe", "editor.action.referenceSearch.trigger", {});
          const peek = await waitDom(() => document.querySelector(".peekview-widget"), 5000);
          const refText = (peek?.textContent || "").replace(/\s+/g, " ").slice(0, 240);
          step("references-provider", { hasPeek: !!peek, text: refText });
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
          await pause(300);

          // completion：在 console. 后触发
          editor.setPosition(model.getPositionAt(consoleDot));
          editor.focus();
          editor.trigger("probe", "editor.action.triggerSuggest", {});
          const suggest = await waitDom(() => document.querySelector(".suggest-widget.visible"), 5000);
          const firstRow = suggest?.querySelector(".monaco-list-row")?.textContent || "";
          step("completion-provider", { visible: !!suggest, first: firstRow.slice(0, 80) });
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
          await pause(300);

          // signature：在 add(1 的括号内触发
          editor.setPosition(model.getPositionAt(callArg));
          editor.focus();
          editor.trigger("probe", "editor.action.triggerParameterHints", {});
          const hints = await waitDom(() => document.querySelector(".parameter-hints-widget"), 5000);
          const hintsText = (hints?.textContent || "").replace(/\s+/g, " ").slice(0, 160);
          step("signature-provider", { visible: !!hints, text: hintsText });
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
          await pause(300);
        }
        if (fixedText && errorText) {
          const marksNow = () => document.querySelector(".mp-marks")?.textContent || "";
          editor.setValue(fixedText);
          const fixedEnd = Date.now() + 30000;
          while (Date.now() < fixedEnd && !/0 错误/.test(marksNow())) await new Promise((r) => setTimeout(r, 200));
          const fixedOk = /0 错误/.test(marksNow());
          step("didChange-fixed", { marks: marksNow() });
          editor.setValue(errorText);
          const errEnd = Date.now() + 30000;
          while (Date.now() < errEnd && !/[1-9]\d* 错误/.test(marksNow())) await new Promise((r) => setTimeout(r, 200));
          await new Promise((r) => setTimeout(r, 800));
          step("didChange-error", { marks: marksNow() });
          return report(true, { ...last, fixedOk, marks: marksNow() });
        }
        return report(true, last);
      }
    }
  }
  report(false, { ...last, reason: "timeout" });
}

main().catch((e) => report(false, { error: String(e?.stack || e) }));
