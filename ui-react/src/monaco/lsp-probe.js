/**
 * Phase 3 探针：主进程 lsp-host + preload 端口转交 + vscode-jsonrpc/browser + Monaco marker。
 * 验证：tsserver / jdtls 能 initialize、didOpen、返回 publishDiagnostics，并落到 Monaco marker。
 */
import * as monaco from "monaco-editor/editor/editor.main";
import { installMonacoWorkers } from "./workers.js";
import { ensureLsp, pathToUri, uriToPath } from "./lsp.js";

installMonacoWorkers();

const q = new URLSearchParams(location.search);
const lang = q.get("lang") || "typescript";
const file = q.get("file") || "";
const text = q.get("text") || "";
const hoverLine = Number(q.get("hoverLine") || "0");
const hoverChar = Number(q.get("hoverChar") || "7");

const steps = [];
const started = performance.now();
const step = (name, data = {}) => {
  const row = { name, ms: Math.round(performance.now() - started), ...data };
  steps.push(row);
  document.getElementById("status").textContent = JSON.stringify(steps, null, 2);
  console.log("LSP3_PROBE_STEP " + JSON.stringify(row));
};
const finish = (ok, data = {}) => {
  document.title = "LSP3_PROBE:" + (ok ? "ok" : "fail");
  console.log("LSP3_PROBE_RESULT " + JSON.stringify({ ok, steps, ...data }));
};

function toMarkers(diags) {
  const sev = { 1: 8, 2: 4, 3: 2, 4: 1 };
  return (diags || []).map((d) => ({
    severity: sev[d.severity] || 1,
    message: d.message || "",
    source: d.source || lang,
    code: d.code === undefined ? undefined : String(d.code),
    startLineNumber: (d.range?.start?.line ?? 0) + 1,
    startColumn: (d.range?.start?.character ?? 0) + 1,
    endLineNumber: (d.range?.end?.line ?? 0) + 1,
    endColumn: (d.range?.end?.character ?? 0) + 1,
  }));
}

const langId = lang === "java" ? "java" : lang === "javascript" ? "javascript" : "typescript";
const uri = pathToUri(file);
const model = monaco.editor.createModel(text, langId, monaco.Uri.file(file));
const editor = monaco.editor.create(document.getElementById("editor"), {
  model,
  theme: "vs-dark",
  automaticLayout: true,
  readOnly: true,
  minimap: { enabled: false },
});
void editor;

let reported = false;
const report = (ok, data) => {
  if (reported) return;
  reported = true;
  finish(ok, data);
};

(async () => {
  const session = await ensureLsp(lang, file);
  if (!session) return report(false, { error: "ensureLsp 返回 null" });
  step("session", { lang, root: session.root, status: session.status });
  session.addStatusListener((st) => step("status", st));
  session.addDiagnosticsListener((p) => {
    const pth = uriToPath(p.uri);
    step("diagnostics", { uri: p.uri, path: pth, count: (p.diagnostics || []).length });
    if (pth.toLowerCase() !== file.toLowerCase()) return;
    const markers = toMarkers(p.diagnostics);
    monaco.editor.setModelMarkers(model, "lsp", markers);
    const errors = markers.filter((m) => m.severity === 8).length;
    if (markers.length) {
      // 等 hover 也回来再收口，证明请求通道可用；顺便验证 didChange 250ms 合并
      session
        .hover(file, hoverLine, hoverChar)
        .then(async (h) => {
          const originalPost = session.port.postMessage.bind(session.port);
          let changes = 0;
          session.port.postMessage = (m) => {
            if (m?.method === "textDocument/didChange") changes += 1;
            return originalPost(m);
          };
          for (let i = 0; i < 5; i++) session.didChange(file, text + "\n// debounce " + i + "\n");
          await new Promise((r) => setTimeout(r, 700));
          session.port.postMessage = originalPost;
          step("didChange-debounce", { notifications: changes });
          const textOut =
            typeof h?.contents === "string"
              ? h.contents
              : h?.contents?.value || (Array.isArray(h?.contents) ? h.contents.map((x) => x.value || "").join("\n") : "");
          report(true, {
            uri,
            markers: markers.length,
            errors,
            hover: String(textOut || "").slice(0, 300),
            debounceNotifications: changes,
            serverCapabilities: Object.keys(session.serverCapabilities || {}).length,
          });
        })
        .catch((e) => report(true, { uri, markers: markers.length, errors, hoverError: String(e) }));
    }
  });
  session.didOpen(file, langId, text);
  step("didOpen", { uri, chars: text.length });
  setTimeout(() => {
    if (!reported) {
      const markers = monaco.editor.getModelMarkers({ resource: model.uri });
      report(false, { error: "等待诊断超时", markers: markers.length, lsp: session.status });
    }
  }, 120000);
})().catch((e) => report(false, { error: String(e?.stack || e) }));
