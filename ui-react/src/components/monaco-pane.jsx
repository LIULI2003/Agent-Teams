/**
 * MonacoPane —— FileWorkspace 里的新代码区（Phase 1）。
 *
 * 与 CodePane 的分工：
 *   · 大文件 / 二进制 / 不认识的后缀 → isMonacoEligible=false，FileWorkspace 回退 CodePane；
 *   · 其余文本 → 本组件。页签、文件树、路径栏、差异入口仍由 FileWorkspace 负责。
 *
 * 模型生命周期（本文件顶部模块级缓存）：
 *   · 打开路径 → createModel，按路径复用；
 *   · 页签关闭 → FileWorkspace 通过 openPaths 通知，这里 dispose；
 *   · 切页签 / 切差异视图 → saveViewState/restoreViewState，不清模型。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import * as monaco from "monaco-editor/editor/editor.main";
import {
  javascriptDefaults,
  typescriptDefaults,
  JsxEmit,
  ModuleKind,
  ScriptTarget,
} from "monaco-editor/language/typescript/monaco.contribution";
import { jsonDefaults } from "monaco-editor/language/json/monaco.contribution.js";
import { installMonacoWorkers } from "../monaco/workers.js";
import { defineAgentTeamsTheme, watchAgentTeamsTheme } from "../monaco/theme.js";
import { ensureTextMate } from "../monaco/textmate.js";
import { monacoLanguage } from "../monaco/languages.js";
import { ensureLsp, lspLanguageForPath, sessionForPath, uriToPath } from "../monaco/lsp.js";
import { registerLspProviders } from "../monaco/lsp-providers.js";
import { claimForeignModel, disposeForeignModels } from "../monaco/lsp-providers.js";
import { breakpointsFor, onBreakpointsChange, toggleBreakpoint } from "../lib/debug-state.js";
import { ask } from "../bridge.js";

installMonacoWorkers();

const norm = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();

// ── 模块级缓存：跨组件挂载/卸载保留模型与视口 ──────────────────────────
const models = new Map();     // key = norm(path)
const savedTexts = new Map(); // key = norm(path) → 最后一次落盘内容
const viewStates = new Map(); // key = norm(path) → editor.saveViewState()
const originalPaths = new Map(); // key = norm(path) → 原始大小写路径（Problems 跳转要显示）

let languageConfigured = false;
function configureLanguageServices() {
  if (languageConfigured) return;
  languageConfigured = true;
  const compilerOptions = {
    allowNonTsExtensions: true,
    target: ScriptTarget.ESNext,
    module: ModuleKind.ESNext,
    jsx: JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  };
  typescriptDefaults.setCompilerOptions(compilerOptions);
  typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  typescriptDefaults.setEagerModelSync(true);
  javascriptDefaults.setCompilerOptions({ ...compilerOptions, allowJs: true, checkJs: false });
  javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  javascriptDefaults.setEagerModelSync(true);
  jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, trailingCommas: "error", schemas: [] });
}

const SEVERITY_ERROR = 8;
const SEVERITY_WARNING = 4;

export default function MonacoPane({ file, rev = 0, openPaths = [], onDirtyChange, onOpenFile, onCursorChange }) {
  const hostRef = useRef(null);
  const editorRef = useRef(null);
  const modelRef = useRef(null);
  const pathRef = useRef("");
  const modelListenerRef = useRef(null);
  const saveRef = useRef(() => {});
  const dirtyCbRef = useRef(onDirtyChange);
  const openFileRef = useRef(onOpenFile);
  const onCursorChangeRef = useRef(onCursorChange);
  const dirtyRef = useRef(false);
  const pendingRevealRef = useRef(null);
  const markerTimerRef = useRef(null);
  const lspSessionRef = useRef(null);
  const lspSeqRef = useRef(0);
  const lspDiagOffRef = useRef(null);
  const lspStatusOffRef = useRef(null);
  const retryCleanupRef = useRef(null);

  const [dirty, setDirty] = useState(false);
  const [language, setLanguage] = useState("plaintext");
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [markers, setMarkers] = useState({ errors: 0, warnings: 0, infos: 0 });
  const [problems, setProblems] = useState([]);
  const [external, setExternal] = useState(null);
  const [msg, setMsg] = useState("");
  const [lsp, setLsp] = useState({ state: "off", label: "LSP —" });

  dirtyCbRef.current = onDirtyChange;
  openFileRef.current = onOpenFile;
  onCursorChangeRef.current = onCursorChange;

  useEffect(() => {
    if (Array.isArray(openPaths) && openPaths.length === 0) disposeForeignModels();
  }, [openPaths]);

  const applyDirty = useCallback((next) => {
    dirtyRef.current = next;
    setDirty(next);
    const p = file?.path;
    if (p) dirtyCbRef.current?.(p, next);
  }, [file?.path]);

  /** 当前文件错误数 + 所有打开模型的问题列表（Problems 面板）。 */
  const refreshMarkers = useCallback(() => {
    const model = modelRef.current;
    if (!model || model.isDisposed?.()) {
      setMarkers({ errors: 0, warnings: 0, infos: 0 });
    } else {
      const list = monaco.editor.getModelMarkers({ resource: model.uri });
      setMarkers({
        errors: list.filter((m) => m.severity === SEVERITY_ERROR).length,
        warnings: list.filter((m) => m.severity === SEVERITY_WARNING).length,
        infos: list.length,
      });
    }
    const all = [];
    for (const [key, m] of models) {
      if (m.isDisposed?.()) continue;
      for (const mk of monaco.editor.getModelMarkers({ resource: m.uri })) {
        all.push({
          key,
          path: originalPaths.get(key) || m.uri.fsPath || key,
          severity: mk.severity,
          message: mk.message,
          line: mk.startLineNumber,
          col: mk.startColumn,
          source: mk.source || "",
        });
      }
    }
    all.sort((a, b) => (b.severity - a.severity) || a.path.localeCompare(b.path) || a.line - b.line);
    setProblems(all.slice(0, 200));
  }, []);

  const scheduleMarkerRefresh = useCallback(() => {
    if (markerTimerRef.current) clearTimeout(markerTimerRef.current);
    markerTimerRef.current = setTimeout(() => {
      markerTimerRef.current = null;
      refreshMarkers();
    }, 120);
  }, [refreshMarkers]);

  const revealProblem = useCallback((p) => {
    const editor = editorRef.current;
    if (!editor) return;
    if (p.key === pathRef.current) {
      editor.setPosition({ lineNumber: p.line, column: p.col });
      editor.revealPositionInCenter({ lineNumber: p.line, column: p.col });
      editor.focus();
      return;
    }
    const model = models.get(p.key);
    if (!model || !onOpenFile) return;
    pendingRevealRef.current = { key: p.key, line: p.line, col: p.col };
    onOpenFile({
      path: p.path,
      name: String(p.path).split(/[\\/]/).pop() || p.path,
      text: model.getValue(),
      tooBig: false,
      line: p.line,
    });
  }, [onOpenFile]);

  // ── 编辑器只建一次 ───────────────────────────────────────────────
  useEffect(() => {
    configureLanguageServices();
    registerLspProviders();
    const theme = defineAgentTeamsTheme(monaco);
    const editor = monaco.editor.create(hostRef.current, {
      theme,
      automaticLayout: true,
      fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      lineHeight: 21,
      tabSize: 2,
      insertSpaces: true,
      minimap: { enabled: false },
      breadcrumbs: { enabled: true, showIcons: true, showSymbols: true },
      scrollBeyondLastLine: false,
      renderWhitespace: "selection",
      renderLineHighlight: "gutter",
      selectionHighlight: false,
      occurrencesHighlight: "off",
      cursorBlinking: "smooth",
      folding: true,
      glyphMargin: true,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 8,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      padding: { top: 8, bottom: 8 },
      largeFileOptimizations: true,
      maxTokenizationLineLength: 20000,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      smoothScrolling: false,
      contextmenu: true,
      bracketPairColorization: { enabled: false },
      guides: { bracketPairs: true, indentation: false },
      quickSuggestions: { other: true, comments: false, strings: false },
      suggestOnTriggerCharacters: true,
    });
    editorRef.current = editor;

    // TextMate 提供更细的语法 token；颜色始终来自应用主题，失败不影响编辑。
    ensureTextMate()
      .then(() => {
        // 已打开的文件可能已经用内置 tokenizer 画过首屏；未修改的文件重设一次内容，
        // 强制首屏也走 TextMate。已修改的文件不动，避免丢 undo。
        const model = editor.getModel();
        if (model && !model.isModified?.()) {
          const state = editor.saveViewState();
          const pos = editor.getPosition();
          editor.setValue(model.getValue());
          if (state) editor.restoreViewState(state);
          if (pos) editor.setPosition(pos);
        }
      })
      .catch((e) => {
        console.warn("[monaco] TextMate 启动失败，继续用 Monaco tokenizer", e);
      });

    const curtain = editor.onDidChangeCursorPosition((e) => {
      setCursor({ line: e.position.lineNumber, col: e.position.column });
      // 交给外层：用来「在外部编辑器里打开当前文件并定位到光标」
      onCursorChangeRef.current?.(e.position.lineNumber, e.position.column);
    });
    const markersSub = monaco.editor.onDidChangeMarkers(() => scheduleMarkerRefresh());
    const themeWatch = watchAgentTeamsTheme(() => {
      const name = defineAgentTeamsTheme(monaco);
      monaco.editor.setTheme(name);
    });

    // Ctrl+S 只在编辑器有焦点时触发；窗口级 Ctrl+S 由下方 effect 兜底。
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current?.());

    // ── 断点（2026-12-22）──────────────────────────────────────────
    // 点左边距（字形边距）加/去断点，断点存在 lib/debug-state.js 里，
    // 调试面板那边看到的是同一份。
    const bpDecorations = editor.createDecorationsCollection([]);
    const refreshBp = () => {
      const model = editor.getModel();
      if (!model) return;
      const list = breakpointsFor(model.uri.fsPath);
      bpDecorations.set(
        list.map((b) => ({
          range: new monaco.Range(b.line, 1, b.line, 1),
          options: {
            isWholeLine: false,
            glyphMarginClassName: "dbg-bp-glyph",
            glyphMarginHoverMessage: { value: `断点：第 ${b.line} 行` },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
      );
    };
    const bpSub = onBreakpointsChange(refreshBp);
    const bpClick = editor.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const model = editor.getModel();
      if (!model) return;
      const line = e.target.position?.lineNumber;
      if (!line) return;
      toggleBreakpoint(model.uri.fsPath, line);
    });
    // 换文件后要按新文件的断点重画
    const bpModelSub = editor.onDidChangeModel(() => refreshBp());
    refreshBp();

    // F12 自己处理：LSP 定义可能跨文件，先读盘再走 FileWorkspace 的 onOpenFile 开页签，
    // 不能只依赖 Monaco 默认的 revealDefinition（standalone 对未打开模型会失败）。
    editor.addAction({
      id: "agentteams.revealDefinition",
      label: "转到定义",
      keybindings: [monaco.KeyCode.F12],
      contextMenuGroupId: "navigation",
      run: async (ed) => {
        const model = ed.getModel();
        const session = lspSessionRef.current;
        const pos = ed.getPosition();
        if (!model || !session || !pos) return;
        const out = await session.definition(model.uri.fsPath, pos.lineNumber - 1, pos.column - 1);
        const loc = Array.isArray(out) ? out[0] : out;
        if (!loc) return;
        const targetUri = loc.targetUri || loc.uri;
        const range = loc.targetSelectionRange || loc.targetRange || loc.range;
        const targetPath = uriToPath(targetUri);
        const line = (range?.start?.line ?? 0) + 1;
        const col = (range?.start?.character ?? 0) + 1;
        if (norm(targetPath) === norm(model.uri.fsPath)) {
          ed.setPosition({ lineNumber: line, column: col });
          ed.revealPositionInCenter({ lineNumber: line, column: col });
          ed.focus();
          return;
        }
        const r = await ask("readFile", { path: targetPath, large: true });
        const text = r?.data?.text;
        if (typeof text !== "string") return;
        pendingRevealRef.current = { key: norm(targetPath), line, col };
        openFileRef.current?.({
          path: targetPath,
          name: targetPath.split(/[\\/]/).pop() || targetPath,
          text,
          tooBig: false,
          line,
        });
      },
    });

    return () => {
      const model = modelRef.current;
      if (model && !model.isDisposed?.()) viewStates.set(pathRef.current, editor.saveViewState());
      modelListenerRef.current?.dispose();
      modelListenerRef.current = null;
      if (markerTimerRef.current) clearTimeout(markerTimerRef.current);
      markerTimerRef.current = null;
      bpSub();
      bpClick.dispose();
      bpModelSub.dispose();
      curtain.dispose();
      markersSub.dispose();
      themeWatch?.();
      editor.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 当前路径 → 模型 → 编辑器 ─────────────────────────────────────
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !file?.path) return undefined;
    const key = norm(file.path);
    const lang = monacoLanguage(file.path) || "plaintext";
    let model = models.get(key);
    if (!model) {
      // references/definition 可能已经按需建过 foreign model；直接复用，避免
      // “Cannot add model because it already exists”。
      model = monaco.editor.getModel(monaco.Uri.file(file.path));
    }
    if (!model) {
      model = monaco.editor.createModel(
        typeof file.text === "string" ? file.text : "",
        lang,
        monaco.Uri.file(file.path),
      );
      models.set(key, model);
      savedTexts.set(key, model.getValue());
    } else if (model.getLanguageId() !== lang) {
      monaco.editor.setModelLanguage(model, lang);
    }
    if (!models.has(key)) models.set(key, model);
    claimForeignModel(model.uri.toString());
    if (!savedTexts.has(key)) savedTexts.set(key, model.getValue());
    originalPaths.set(key, file.path);

    modelListenerRef.current?.dispose();
    modelRef.current = model;
    pathRef.current = key;
    editor.setModel(model);
    const vs = viewStates.get(key);
    if (vs) editor.restoreViewState(vs);
    const pending = pendingRevealRef.current;
    if (pending && pending.key === key) {
      pendingRevealRef.current = null;
      editor.setPosition({ lineNumber: pending.line, column: pending.col });
      editor.revealPositionInCenter({ lineNumber: pending.line, column: pending.col });
    } else if (Number(file.line) > 0) {
      // 调试面板点断点跳过来时，file.line 带着目标行号
      editor.setPosition({ lineNumber: Number(file.line), column: 1 });
      editor.revealPositionInCenter({ lineNumber: Number(file.line), column: 1 });
    }
    setLanguage(model.getLanguageId());
    setExternal(null);
    setMsg("");
    const d = model.getValue() !== (savedTexts.get(key) ?? "");
    dirtyRef.current = d;
    setDirty(d);
    dirtyCbRef.current?.(file.path, d);

    modelListenerRef.current = model.onDidChangeContent(() => {
      if (modelRef.current !== model) return;
      const next = model.getValue() !== (savedTexts.get(pathRef.current) ?? "");
      if (next !== dirtyRef.current) {
        dirtyRef.current = next;
        setDirty(next);
        dirtyCbRef.current?.(file.path, next);
      }
      lspSessionRef.current?.didChange(file.path, model.getValue());
    });
    refreshMarkers();

    // ── LSP（Phase 3）：按语言连一次，后续切文件复用 ──────────────
    const lspLang = lspLanguageForPath(file.path);
    const seq = ++lspSeqRef.current;
    lspDiagOffRef.current?.();
    lspDiagOffRef.current = null;
    lspStatusOffRef.current?.();
    lspStatusOffRef.current = null;
    if (!lspLang) {
      lspSessionRef.current = null;
      setLsp({ state: "off", label: "LSP —", lang: lspLang });
    } else {
      let retryCount = 0;
      let retryTimer = null;
      const attach = (session) => {
        lspSessionRef.current = session;
        lspStatusOffRef.current?.();
        lspDiagOffRef.current?.();
        lspStatusOffRef.current = session.addStatusListener((st) => {
          setLsp({ ...st, lang: lspLang, logPath: session.logPath });
          if (lspLang === "typescript" || lspLang === "javascript") {
            if (st.state === "ready") {
              // 有 tsserver 了，关掉对应语言 Monaco 自带 worker 的语义诊断，避免同一处
              // 错误在 Problems 里出现两遍（worker 的 marker 也清掉）。
              const cur = modelRef.current;
              if (lspLang === "typescript") {
                typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
                if (cur) monaco.editor.setModelMarkers(cur, "typescript", []);
              } else {
                javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
                if (cur) monaco.editor.setModelMarkers(cur, "javascript", []);
              }
              scheduleMarkerRefresh();
            } else if (st.state === "error") {
              if (lspLang === "typescript") {
                typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
              } else {
                javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
              }
            }
          }
          // 崩溃/异常断开：同一文件自动重连一次（再失败就只显示不可用，等切文件）
          if (st.state === "error" && retryCount < 1 && seq === lspSeqRef.current) {
            retryCount += 1;
            setLsp({ state: "starting", label: "LSP 重启中…", lang: lspLang });
            retryTimer = setTimeout(() => {
              if (seq !== lspSeqRef.current) return;
              start();
            }, 1200);
          }
        });
        lspDiagOffRef.current = session.addDiagnosticsListener((p) => {
          const pth = uriToPath(p.uri);
          const target = models.get(norm(pth));
          if (!target) return;
          const sev = { 1: 8, 2: 4, 3: 2, 4: 1 };
          const list = (p.diagnostics || []).map((d) => {
            const sl = (d.range?.start?.line ?? 0) + 1;
            const sc = (d.range?.start?.character ?? 0) + 1;
            const el = (d.range?.end?.line ?? d.range?.start?.line ?? 0) + 1;
            const ec = (d.range?.end?.character ?? d.range?.start?.character ?? 0) + 1;
            return {
              severity: sev[d.severity] || 1,
              message: d.message || "",
              source: d.source || lspLang,
              code: d.code === undefined ? undefined : String(d.code),
              startLineNumber: sl,
              startColumn: sc,
              endLineNumber: Math.max(sl, el),
              endColumn: Math.max(sc, ec),
            };
          });
          monaco.editor.setModelMarkers(target, "lsp", list);
          scheduleMarkerRefresh();
        });
        session.didOpen(file.path, lspLang, model.getValue());
      };
      const start = () => {
        if (seq !== lspSeqRef.current) return;
        setLsp({ state: "starting", label: "LSP 启动中…", lang: lspLang });
        ensureLsp(lspLang, file.path)
          .then((session) => {
            if (seq !== lspSeqRef.current) return;
            if (!session) {
              setLsp({ state: "error", label: "LSP 不可用", lang: lspLang });
              return;
            }
            attach(session);
          })
          .catch(() => {
            if (seq === lspSeqRef.current) setLsp({ state: "error", label: "LSP 不可用", lang: lspLang });
          });
      };
      start();
      // retryTimer 在 cleanup 里清；start 通过闭包引用当前 effect 的 seq/model
      retryCleanupRef.current = () => {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = null;
      };
    }

    return () => {
      modelListenerRef.current?.dispose();
      modelListenerRef.current = null;
      lspDiagOffRef.current?.();
      lspDiagOffRef.current = null;
      lspStatusOffRef.current?.();
      lspStatusOffRef.current = null;
      retryCleanupRef.current?.();
      retryCleanupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path]);

  // ── 保存（Ctrl+S）────────────────────────────────────────────────
  const doSave = useCallback(async () => {
    const model = modelRef.current;
    const path = file?.path;
    if (!model || !path) return;
    const text = model.getValue();
    setMsg("保存中…");
    try {
      const r = await ask("fileSave", { path, text });
      if (r?.data?.ok) {
        savedTexts.set(norm(path), text);
        applyDirty(false);
        setExternal(null);
        setMsg("已保存");
        lspSessionRef.current?.didSave(path, text);
        setTimeout(() => setMsg((m) => (m === "已保存" ? "" : m)), 1600);
      } else {
        setMsg("保存失败：" + (r?.data?.error || r?.error || "未知错误"));
      }
    } catch (e) {
      setMsg("保存失败：" + String(e?.message || e));
    }
  }, [applyDirty, file?.path]);
  saveRef.current = doSave;

  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== "s") return;
      if (!editorRef.current || !modelRef.current) return;
      e.preventDefault();
      saveRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * 从磁盘重新读当前文件并同步到编辑器。
   *
   * 为什么需要它（2026-12-22）：
   *   之前只有 `rev` 变化（后端说"这个文件改了"）才读盘。可用户把文件交给
   *   **外部编辑器**（比如 OpenIDEA）改完再切回来时，后端根本不知道磁盘变了 ——
   *   代码区就停在旧内容，看起来像"改了没反应"。
   *   现在窗口重新拿到焦点 / 页面重新可见时也读一次盘，行为跟 VS Code 一致。
   *
   * 规则跟 rev 那条一样：
   *   · 内容和已保存内容一致 → 什么都不做；
   *   · 本地有未保存修改 → 不覆盖，弹"重新加载 / 保留我的"让用户选；
   *   · 干净 → 直接换内容（保留光标与滚动位置），提示"已同步外部修改"。
   */
  const reloadFromDisk = useCallback(async (_reason = "") => {
    const path = file?.path;
    if (!path) return "skip";
    const r = await ask("readFile", { path, large: true });
    const text = r?.data?.text;
    if (typeof text !== "string") return "skip";
    const model = modelRef.current;
    if (!model || pathRef.current !== norm(path)) return "skip";
    const key = norm(path);
    const saved = savedTexts.get(key) ?? "";
    if (text === saved) return "same";
    if (model.getValue() === text) {
      savedTexts.set(key, text);
      return "same";
    }
    if (dirtyRef.current) {
      setExternal({ text });
      return "conflict";
    }
    const vs = editorRef.current?.saveViewState();
    const pos = editorRef.current?.getPosition();
    savedTexts.set(key, text);
    model.setValue(text);
    if (vs) editorRef.current?.restoreViewState(vs);
    if (pos) editorRef.current?.setPosition(pos);
    applyDirty(false);
    setExternal(null);
    setMsg("已同步外部修改");
    setTimeout(() => setMsg((m) => (m === "已同步外部修改" ? "" : m)), 1800);
    return "updated";
  }, [file?.path, applyDirty]);

  // ── 外部改动：rev 变化时读盘，不覆盖未保存修改 ──────────────────
  useEffect(() => {
    if (!rev || !file?.path) return undefined;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        if (!alive) return;
        await reloadFromDisk("rev");
      } catch {
        /* 读盘失败不打扰用户 */
      }
    }, 450);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, file?.path]);

  // ── 窗口回到前台 → 再读一次盘（外部编辑器改完切回来）────────────
  useEffect(() => {
    if (!file?.path) return undefined;
    let alive = true;
    let timer = null;
    let lastCheck = 0;
    const check = () => {
      if (!alive) return;
      // 连着切窗口时别把磁盘读爆了：合并成一次，并且两次之间至少隔 1.5 秒
      // （大文件一次读盘要几十毫秒，频繁切窗口会明显感觉到卡）。
      const now = Date.now();
      if (now - lastCheck < 1500) return;
      lastCheck = now;
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        timer = null;
        try {
          await reloadFromDisk("focus");
        } catch {
          /* 读盘失败不打扰用户 */
        }
      }, 350);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path, reloadFromDisk]);

  // ── 流式写入：正文在变但路径没变 ────────────────────────────────
  useEffect(() => {
    if (!file?.live) return undefined;
    const text = typeof file.text === "string" ? file.text : "";
    const model = modelRef.current;
    if (!model) return undefined;
    if (model.getValue() === text) return undefined;
    const timer = setTimeout(() => {
      if (!modelRef.current || modelRef.current !== model) return;
      const editor = editorRef.current;
      const stick = editor ? editor.getScrollTop() + editor.getLayoutInfo().height >= editor.getScrollHeight() - 24 : true;
      model.setValue(text);
      savedTexts.set(norm(file.path), text);
      applyDirty(false);
      if (stick && editor) editor.revealLine(model.getLineCount(), monaco.editor.ScrollType.Smooth);
    }, 160);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.live, file?.text, file?.path]);

  // ── 页签关闭 → dispose 模型 ─────────────────────────────────────
  const openKey = (openPaths || []).map(norm).join("|");
  useEffect(() => {
    if (!openPaths || !openPaths.length) return;
    const keep = new Set(openPaths.map(norm));
    for (const [key, model] of [...models]) {
      if (keep.has(key)) continue;
      if (modelRef.current === model) {
        editorRef.current?.setModel(null);
        modelRef.current = null;
      }
      try {
        sessionForPath(originalPaths.get(key) || key)?.didClose(originalPaths.get(key) || key);
      } catch {
        /* ignore */
      }
      model.dispose();
      models.delete(key);
      savedTexts.delete(key);
      viewStates.delete(key);
      originalPaths.delete(key);
    }
    scheduleMarkerRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);

  const reloadExternal = () => {
    if (!external) return;
    const model = modelRef.current;
    if (!model) return;
    const vs = editorRef.current?.saveViewState();
    savedTexts.set(norm(file.path), external.text);
    model.setValue(external.text);
    if (vs) editorRef.current?.restoreViewState(vs);
    setExternal(null);
    setMsg("已重新加载");
    applyDirty(false);
  };

  const keepMine = () => {
    setExternal(null);
    setMsg("已保留你的修改，Ctrl+S 保存");
    setTimeout(() => setMsg((m) => (m === "已保留你的修改，Ctrl+S 保存" ? "" : m)), 2200);
  };

  if (!file) return null;

  const shortPath = (p) => String(p || "").replace(/\\/g, "/").split("/").slice(-2).join("/");
  const sevClass = (s) => (s === SEVERITY_ERROR ? "error" : s === SEVERITY_WARNING ? "warning" : "info");
  const sevText = (s) => (s === SEVERITY_ERROR ? "错误" : s === SEVERITY_WARNING ? "警告" : "提示");

  return (
    <div className="mp-shell">
      <div className="mp-host" ref={hostRef} />
      {problems.length ? (
        <div className="mp-problems" aria-label="问题列表">
          <div className="mp-problems-head">
            <b>问题</b>
            <em>{problems.length}</em>
            <span className="mp-problems-hint">点击跳转</span>
          </div>
          <div className="mp-problems-list">
            {problems.map((p, i) => (
              <button
                key={`${p.key}:${p.line}:${p.col}:${i}`}
                className={"mp-problem " + sevClass(p.severity)}
                title={`${p.path}:${p.line}:${p.col}\n${p.message}`}
                onClick={() => revealProblem(p)}
              >
                <span className={"mp-problem-dot " + sevClass(p.severity)} aria-hidden="true" />
                <span className="mp-problem-msg">{p.message}</span>
                <span className="mp-problem-pos">
                  {shortPath(p.path)}:{p.line}:{p.col}
                </span>
                <span className="mp-problem-sev">{sevText(p.severity)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {external ? (
        <div className="mp-banner" role="status">
          <span className="mp-banner-text">磁盘上的文件已被外部修改，当前编辑区还有未保存内容。</span>
          <button className="mp-banner-btn primary" onClick={reloadExternal}>重新加载</button>
          <button className="mp-banner-btn" onClick={keepMine}>保留我的修改</button>
        </div>
      ) : null}
      <div className="mp-status">
        <span className="mp-lang">{language}</span>
        <span className={"mp-lsp " + lsp.state}>{lsp.label}</span>
        {lsp.state === "error" && lsp.logPath ? (
          <button
            className="mp-log"
            title={"查看 LSP 日志：" + lsp.logPath}
            onClick={() => window.agentTeams?.fs?.reveal?.(lsp.logPath)}
          >
            日志
          </button>
        ) : null}
        {lsp.state === "error" ? (
          <button
            className="mp-log"
            title="导出 LSP 报告（会话信息 + 日志尾部）"
            onClick={async () => {
              const r = await window.agentTeams?.lsp?.report?.(lsp.lang);
              if (r?.ok) {
                if (r.uploaded) setMsg("报告已上传");
                else if (r.uploadError) setMsg("报告已保存，上传失败");
                window.agentTeams?.fs?.reveal?.(r.path);
              } else setMsg(r?.error || "报告导出失败");
            }}
          >
            报告
          </button>
        ) : null}
        {lsp.state === "error" ? (
          <button
            className="mp-log"
            title="重启应用以加载新的主进程/preload"
            onClick={async () => {
              try {
                await window.agentTeams?.app?.restart?.();
              } catch {
                setMsg("重启失败，请手动关闭后重开应用");
              }
            }}
          >
            重启
          </button>
        ) : null}
        <span className={"mp-dirty" + (dirty ? " on" : "")}>{dirty ? "● 未保存" : "已保存"}</span>
        <span className={"mp-marks" + (markers.errors ? " bad" : "")}>
          {markers.errors} 错误 · {markers.warnings} 警告
        </span>
        <span className="mp-pos">行 {cursor.line}, 列 {cursor.col}</span>
        <span className="mp-msg">{msg}</span>
        <span className="mp-hint">Ctrl+S 保存</span>
      </div>
    </div>
  );
}
