/**
 * LSP → Monaco provider（Phase 3）。
 *
 * 只在有对应语言会话时返回结果；没有会话就返回 null，不影响 TS worker / 本地高亮。
 * 诊断不走这里：publishDiagnostics 在 monaco-pane.jsx 里直接 setModelMarkers，
 * 这样 Problems 面板和波浪线共享同一份 marker。
 */
import * as monaco from "monaco-editor/editor/editor.main";
import { sessionForPath, uriToPath } from "./lsp.js";
import { monacoLanguage } from "./languages.js";
import { ask } from "../bridge.js";

let registered = false;
const foreignModels = new Map(); // 为 references/definition 按需建的未打开文件模型

/** FileWorkspace 没有打开页签时，释放只为 Peek/定义临时建的模型。 */
export function disposeForeignModels() {
  for (const model of foreignModels.values()) {
    try {
      model.dispose();
    } catch {
      /* ignore */
    }
  }
  foreignModels.clear();
}

/** 这个模型已经被 MonacoPane 接管为正式页签，不再算 foreign。 */
export function claimForeignModel(uri) {
  foreignModels.delete(String(uri).toLowerCase());
}

const SELECTOR = [{ language: "typescript" }, { language: "javascript" }, { language: "java" }];

function toRange(r) {
  if (!r) return undefined;
  return new monaco.Range(
    (r.start?.line ?? 0) + 1,
    (r.start?.character ?? 0) + 1,
    (r.end?.line ?? r.start?.line ?? 0) + 1,
    (r.end?.character ?? r.start?.character ?? 0) + 1,
  );
}

function toContents(contents) {
  if (!contents) return [];
  if (typeof contents === "string") return [{ value: contents }];
  if (Array.isArray(contents)) return contents.flatMap((c) => toContents(c));
  if (typeof contents === "object") {
    if (typeof contents.language === "string" && typeof contents.value === "string") {
      return [{ value: "```" + contents.language + "\n" + contents.value + "\n```" }];
    }
    if (typeof contents.value === "string") return [{ value: contents.value }];
  }
  return [];
}

function existingModel(uri) {
  const needle = String(uri || "").toLowerCase();
  return monaco.editor.getModels().find((m) => m.uri.toString().toLowerCase() === needle) || null;
}

const COMPLETION_KIND = {
  1: monaco.languages.CompletionItemKind.Text,
  2: monaco.languages.CompletionItemKind.Method,
  3: monaco.languages.CompletionItemKind.Function,
  4: monaco.languages.CompletionItemKind.Constructor,
  5: monaco.languages.CompletionItemKind.Field,
  6: monaco.languages.CompletionItemKind.Variable,
  7: monaco.languages.CompletionItemKind.Class,
  8: monaco.languages.CompletionItemKind.Interface,
  9: monaco.languages.CompletionItemKind.Module,
  10: monaco.languages.CompletionItemKind.Property,
  11: monaco.languages.CompletionItemKind.Unit,
  12: monaco.languages.CompletionItemKind.Value,
  13: monaco.languages.CompletionItemKind.Enum,
  14: monaco.languages.CompletionItemKind.Keyword,
  15: monaco.languages.CompletionItemKind.Snippet,
  16: monaco.languages.CompletionItemKind.Color,
  17: monaco.languages.CompletionItemKind.File,
  18: monaco.languages.CompletionItemKind.Reference,
  19: monaco.languages.CompletionItemKind.Folder,
  20: monaco.languages.CompletionItemKind.EnumMember,
  21: monaco.languages.CompletionItemKind.Constant,
  22: monaco.languages.CompletionItemKind.Struct,
  23: monaco.languages.CompletionItemKind.Event,
  24: monaco.languages.CompletionItemKind.Operator,
  25: monaco.languages.CompletionItemKind.TypeParameter,
};

/** 引用/定义的目标文件可能没打开：按需读盘建模型，Peek 才能显示。 */
async function ensureModel(uri) {
  const hit = existingModel(uri);
  if (hit) return hit;
  const p = uriToPath(uri);
  if (!p) return null;
  const r = await ask("readFile", { path: p, large: true });
  const text = r?.data?.text;
  if (typeof text !== "string") return null;
  const again = existingModel(uri);
  if (again) return again;
  try {
    const model = monaco.editor.createModel(text, monacoLanguage(p) || "plaintext", monaco.Uri.file(p));
    const key = model.uri.toString().toLowerCase();
    foreignModels.set(key, model);
    // rename 会直接改这些“未打开文件”的 model；改完自动落盘，避免只改内存。
    let timer = null;
    model.onDidChangeContent(() => {
      if (!foreignModels.has(key)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!foreignModels.has(key)) return;
        ask("fileSave", { path: p, text: model.getValue() }).catch(() => {});
      }, 200);
    });
    return model;
  } catch {
    return null;
  }
}

async function toLocationAsync(loc) {
  const uri = loc?.targetUri || loc?.uri;
  if (!uri) return null;
  const model = await ensureModel(uri);
  if (!model) return null;
  const range = loc.targetSelectionRange || loc.targetRange || loc.range;
  return { uri: model.uri, range: toRange(range) };
}

function sessionOf(model) {
  const path = model?.uri?.fsPath || "";
  return path ? sessionForPath(path) : null;
}

function toSymbols(items) {
  if (!Array.isArray(items)) return null;
  const mapKind = (k) => Math.max(0, Math.min(25, (Number(k) || 1) - 1));
  const convert = (it) => {
    const range = it.selectionRange || it.range || it.location?.range;
    return {
      name: it.name || "",
      detail: it.detail || it.containerName || "",
      kind: mapKind(it.kind),
      tags: [],
      range: toRange(it.range || it.location?.range),
      selectionRange: toRange(range),
      children: it.children ? it.children.map(convert) : undefined,
    };
  };
  return items.map(convert);
}

async function toWorkspaceEdit(out) {
  const byUri = new Map();
  const add = async (uri, textEdits) => {
    if (!Array.isArray(textEdits)) return;
    const model = await ensureModel(uri);
    if (!model) return;
    const list = byUri.get(model.uri.toString()) || { model, edits: [] };
    for (const e of textEdits) {
      if (!e?.range) continue;
      list.edits.push({ range: toRange(e.range), text: e.newText ?? "" });
    }
    byUri.set(model.uri.toString(), list);
  };
  if (out?.changes) {
    for (const [uri, edits] of Object.entries(out.changes)) await add(uri, edits);
  }
  if (Array.isArray(out?.documentChanges)) {
    for (const change of out.documentChanges) {
      if (change?.textDocument) await add(change.textDocument.uri, change.edits);
    }
  }
  const edits = [];
  for (const { model, edits: list } of byUri.values()) {
    edits.push({ resource: model.uri, versionId: model.getVersionId(), edits: list });
  }
  return { edits };
}

export function registerLspProviders() {
  if (registered) return;
  registered = true;

  monaco.languages.registerHoverProvider(SELECTOR, {
    async provideHover(model, position) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.hover(model.uri.fsPath, position.lineNumber - 1, position.column - 1);
      if (!out || !out.contents) return null;
      return { contents: toContents(out.contents), range: toRange(out.range) };
    },
  });

  monaco.languages.registerDefinitionProvider(SELECTOR, {
    async provideDefinition(model, position) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.definition(model.uri.fsPath, position.lineNumber - 1, position.column - 1);
      if (!out) return null;
      const arr = Array.isArray(out) ? out : [out];
      return (await Promise.all(arr.map(toLocationAsync))).filter(Boolean);
    },
  });

  monaco.languages.registerReferenceProvider(SELECTOR, {
    async provideReferences(model, position, context) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.references(
        model.uri.fsPath,
        position.lineNumber - 1,
        position.column - 1,
        !!context?.includeDeclaration,
      );
      if (!Array.isArray(out)) return null;
      return (await Promise.all(out.map(toLocationAsync))).filter(Boolean);
    },
  });

  monaco.languages.registerCompletionItemProvider(SELECTOR, {
    triggerCharacters: [".", "/", ":", "<", '"', "'"],
    async provideCompletionItems(model, position) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.completion(model.uri.fsPath, position.lineNumber - 1, position.column - 1);
      const items = Array.isArray(out) ? out : out?.items;
      if (!Array.isArray(items) || !items.length) return null;
      const word = model.getWordUntilPosition(position);
      const defaultRange = new monaco.Range(
        position.lineNumber,
        word.startColumn,
        position.lineNumber,
        word.endColumn,
      );
      return {
        suggestions: items.map((it) => ({
          label: it.label || "",
          kind: COMPLETION_KIND[it.kind] ?? monaco.languages.CompletionItemKind.Text,
          detail: it.detail || "",
          documentation: typeof it.documentation === "string" ? it.documentation : it.documentation?.value || "",
          insertText: it.insertText || it.label || "",
          insertTextRules:
            it.insertTextFormat === 2
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
          range: it.textEdit?.range ? toRange(it.textEdit.range) : defaultRange,
          sortText: it.sortText || undefined,
        })),
        incomplete: !!out.isIncomplete,
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(SELECTOR, {
    signatureHelpTriggerCharacters: ["(", ","],
    async provideSignatureHelp(model, position) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.signatureHelp(model.uri.fsPath, position.lineNumber - 1, position.column - 1);
      if (!out || !Array.isArray(out.signatures)) return null;
      return {
        value: {
          signatures: out.signatures.map((sig) => ({
            label: typeof sig.label === "string" ? sig.label : "",
            documentation:
              typeof sig.documentation === "string" ? sig.documentation : sig.documentation?.value || "",
            parameters: (sig.parameters || []).map((p) => ({
              label: typeof p.label === "string" ? p.label : p.label?.join?.("") || "",
              documentation: typeof p.documentation === "string" ? p.documentation : p.documentation?.value || "",
            })),
          })),
          activeSignature: out.activeSignature || 0,
          activeParameter: out.activeParameter || 0,
        },
        dispose: () => {},
      };
    },
  });

  // 大纲 / 面包屑
  monaco.languages.registerDocumentSymbolProvider(SELECTOR, {
    async provideDocumentSymbols(model) {
      const s = sessionOf(model);
      if (!s) return null;
      return toSymbols(await s.documentSymbol(model.uri.fsPath));
    },
  });

  // 格式化（Shift+Alt+F / editor.action.formatDocument）
  monaco.languages.registerDocumentFormattingEditProvider(SELECTOR, {
    async provideDocumentFormattingEdits(model) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.formatting(model.uri.fsPath);
      if (!Array.isArray(out)) return null;
      return out.filter((e) => e?.range).map((e) => ({ range: toRange(e.range), text: e.newText ?? "" }));
    },
  });

  // rename（F2；服务端支持才生效，返回 null 时 Monaco 不弹重命名框之外的编辑）
  monaco.languages.registerRenameProvider(SELECTOR, {
    async provideRenameEdits(model, position, newName) {
      const s = sessionOf(model);
      if (!s) return null;
      const out = await s.rename(model.uri.fsPath, position.lineNumber - 1, position.column - 1, newName);
      if (!out) return null;
      return await toWorkspaceEdit(out);
    },
  });
}
