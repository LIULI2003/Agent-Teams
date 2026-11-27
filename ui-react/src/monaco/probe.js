/**
 * Phase 0 探针：验证 Monaco 在 Electron（file:// 页面）里三个 worker 都能工作。
 *
 * 判定标准不是"编辑器能画出来"，而是每个 worker 都完成一次真实往返：
 *   - editor worker：diff 计算（createDiffEditor + onDidUpdateDiff）
 *   - ts worker：TypeScript 语义诊断（类型错误 → marker）
 *   - json worker：JSON 语法诊断（尾逗号 → marker）
 *
 * 结果通过 document.title（摘要）和 console（完整 JSON）交给 Electron 主进程。
 */
import { installMonacoWorkers } from "./workers.js";
// monaco 0.58 的根入口只带 editor API；语言服务是独立模块，且不再挂到
// `monaco.languages.typescript/json` 上（旧版写法会拿到 undefined），
// 必须直接从 contribution 拿 defaults / 枚举。
import {
  typescriptDefaults,
  ScriptTarget,
  ModuleKind,
} from "monaco-editor/language/typescript/monaco.contribution";
import { jsonDefaults } from "monaco-editor/language/json/monaco.contribution.js";

const errors = [];
window.addEventListener("error", (e) => errors.push("window-error: " + (e.message || e.error)));
window.addEventListener("unhandledrejection", (e) => errors.push("unhandled: " + String(e.reason)));

installMonacoWorkers();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const since = () => performance.now();

function waitForMarkers(monaco, model, predicate, timeoutMs) {
  return new Promise((resolve) => {
    const uri = model.uri.toString();
    let done = false;
    const finish = (markers) => {
      if (done) return;
      done = true;
      sub.dispose();
      resolve(markers || []);
    };
    const current = monaco.editor.getModelMarkers({ resource: model.uri });
    if (current.length && (!predicate || predicate(current))) return finish(current);
    const sub = monaco.editor.onDidChangeMarkers((uris) => {
      if (!uris.some((u) => u.toString() === uri)) return;
      const markers = monaco.editor.getModelMarkers({ resource: model.uri });
      if (markers.length && (!predicate || predicate(markers))) finish(markers);
    });
    setTimeout(() => finish(monaco.editor.getModelMarkers({ resource: model.uri })), timeoutMs);
  });
}

async function run() {
  const t0 = since();
  const result = { ok: false, steps: [], errors, workers: {} };
  const mark = (name, data) => {
    result.steps.push({ name, ms: Math.round(since() - t0), ...data });
    console.log("MONACO_PROBE_STEP " + JSON.stringify({ name, ...data }));
  };

  let monaco;
  try {
    // editor.main = 编辑器核心 + 全部基础语言定义 + 全部编辑器 contribution。
    // 只引 editor.api 会缺 outline/codeLens/inlayHints 等服务，语言特性一启动就
    // 抛 "depends on UNKNOWN service"（且 TS 诊断不会初始化）。
    monaco = await import("monaco-editor/editor/editor.main");
    mark("import-monaco", { version: import.meta.env?.VITE_MONACO_VERSION || "0.58.0" });
  } catch (e) {
    result.errors.push("import-monaco: " + String(e?.stack || e));
    return result;
  }

  // 1) 编辑器本体
  const host = document.getElementById("editor");
  const editor = monaco.editor.create(host, {
    value: "const a = 1;\n",
    language: "typescript",
    automaticLayout: true,
    minimap: { enabled: false },
  });
  await sleep(50);
  mark("editor-create", { lines: editor.getModel().getLineCount() });
  editor.dispose();

  // 2) TypeScript worker：类型错误必须变成 marker
  typescriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
  });
  typescriptDefaults.setCompilerOptions({
    target: ScriptTarget.ES2020,
    module: ModuleKind.ESNext,
    strict: true,
    noEmit: true,
  });  const tsModel = monaco.editor.createModel(
    'const n: number = "not a number";\nfunction f(): string { return n; }\n',
    "typescript",
    monaco.Uri.parse("file:///phase0/probe.ts"),
  );
  const tsStarted = since();
  const tsMarkers = await waitForMarkers(
    monaco,
    tsModel,
    (m) => m.some((x) => x.severity === monaco.MarkerSeverity.Error),
    20000,
  );
  result.workers.typescript = {
    ms: Math.round(since() - tsStarted),
    markers: tsMarkers.map((m) => ({ severity: m.severity, message: m.message, line: m.startLineNumber })),
    ok: tsMarkers.some((m) => m.severity === monaco.MarkerSeverity.Error),
  };
  mark("ts-marker", { count: tsMarkers.length });
  tsModel.dispose();

  // 3) JSON worker：语法错误必须变成 marker
  jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: false,
    schemas: [],
  });
  const jsonModel = monaco.editor.createModel(
    '{\n  "a": 1,\n  "b": [1, 2,],\n}\n',
    "json",
    monaco.Uri.parse("file:///phase0/probe.json"),
  );
  const jsonStarted = since();
  const jsonMarkers = await waitForMarkers(
    monaco,
    jsonModel,
    (m) => m.some((x) => x.severity === monaco.MarkerSeverity.Error),
    15000,
  );
  result.workers.json = {
    ms: Math.round(since() - jsonStarted),
    markers: jsonMarkers.map((m) => ({ severity: m.severity, message: m.message, line: m.startLineNumber })),
    ok: jsonMarkers.some((m) => m.severity === monaco.MarkerSeverity.Error),
  };
  mark("json-marker", { count: jsonMarkers.length });
  jsonModel.dispose();

  // 4) editor worker：diff 计算必须回来
  const left = monaco.editor.createModel("a\nb\nc\nd\ne\n", "plaintext");
  const right = monaco.editor.createModel("a\nB\nc\nd\nE\n", "plaintext");
  const diffEditor = monaco.editor.createDiffEditor(document.createElement("div"), {
    readOnly: true,
    renderSideBySide: false,
  });
  diffEditor.setModel({ original: left, modified: right });
  const diffStarted = since();
  const changes = await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      sub.dispose();
      resolve(diffEditor.getLineChanges() || []);
    };
    const sub = diffEditor.onDidUpdateDiff(finish);
    setTimeout(finish, 15000);
  });
  result.workers.editor = {
    ms: Math.round(since() - diffStarted),
    changes: changes.length,
    ok: changes.length > 0,
  };
  mark("editor-diff", { changes: changes.length });
  diffEditor.dispose();
  left.dispose();
  right.dispose();

  result.ok = Boolean(
    result.workers.typescript?.ok && result.workers.json?.ok && result.workers.editor?.ok && !errors.length,
  );
  result.elapsedMs = Math.round(since() - t0);
  return result;
}

run()
  .then((result) => {
    document.title = "MONACO_PROBE:" + (result.ok ? "ok" : "fail");
    console.log("MONACO_PROBE_RESULT " + JSON.stringify(result));
    const box = document.getElementById("status");
    if (box) box.textContent = JSON.stringify(result, null, 2);
  })
  .catch((e) => {
    const result = { ok: false, fatal: String(e?.stack || e), errors };
    document.title = "MONACO_PROBE:fatal";
    console.log("MONACO_PROBE_RESULT " + JSON.stringify(result));
  });
