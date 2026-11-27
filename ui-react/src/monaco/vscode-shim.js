/**
 * 极简 `vscode` API shim：只让 `vscode-languageclient/browser` 能在纯 Monaco 里启动。
 * 业务 provider 仍由 MonacoPane / lsp-providers.js 注册；这里把语言服务的 UI 注册做成
 * no-op，避免依赖 @codingame/monaco-vscode-api 整套 VS Code 服务。
 */
class Uri {
  constructor(scheme, authority, path, query = "", fragment = "") {
    this.scheme = scheme;
    this.authority = authority;
    this.path = path;
    this.query = query;
    this.fragment = fragment;
  }
  static file(p) {
    let s = String(p || "").replace(/\\/g, "/");
    if (!s.startsWith("/")) s = "/" + s;
    s = encodeURI(s).replace(/#/g, "%23").replace(/\?/g, "%3F");
    return new Uri("file", "", s);
  }
  static parse(value) {
    const m = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)(.*)$/i.exec(String(value || ""));
    if (!m) return Uri.file(value);
    return new Uri(m[1], m[2], m[3] || "/");
  }
  static joinPath(base, ...parts) {
    let p = base.path || "/";
    for (const part of parts) p = p.replace(/\/$/, "") + "/" + String(part).replace(/^\//, "");
    return new Uri(base.scheme, base.authority, p, base.query, base.fragment);
  }
  get fsPath() {
    let p = this.path || "/";
    try {
      p = decodeURIComponent(p);
    } catch {
      /* ignore */
    }
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
    return p;
  }
  toString() {
    return `${this.scheme}://${this.authority}${this.path}${this.query ? "?" + this.query : ""}${this.fragment ? "#" + this.fragment : ""}`;
  }
  with(change = {}) {
    return new Uri(
      change.scheme ?? this.scheme,
      change.authority ?? this.authority,
      change.path ?? this.path,
      change.query ?? this.query,
      change.fragment ?? this.fragment,
    );
  }
  toJSON() {
    return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment };
  }
}

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
  isBefore(other) {
    return this.line < other.line || (this.line === other.line && this.character < other.character);
  }
  isBeforeOrEqual(other) {
    return this.isBefore(other) || this.isEqual(other);
  }
  isAfter(other) {
    return !this.isBeforeOrEqual(other);
  }
  isAfterOrEqual(other) {
    return !this.isBefore(other);
  }
  isEqual(other) {
    return this.line === other.line && this.character === other.character;
  }
  compareTo(other) {
    return this.isBefore(other) ? -1 : this.isEqual(other) ? 0 : 1;
  }
  translate(lineDelta = 0, characterDelta = 0) {
    return new Position(this.line + lineDelta, this.character + characterDelta);
  }
  with(line = this.line, character = this.character) {
    return new Position(line, character);
  }
}

class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
  get isEmpty() {
    return this.start.isEqual(this.end);
  }
  get isSingleLine() {
    return this.start.line === this.end.line;
  }
  contains(positionOrRange) {
    const pos = positionOrRange.start || positionOrRange;
    return !this.start.isAfter(pos) && !this.end.isBefore(pos);
  }
  with(start = this.start, end = this.end) {
    return new Range(start, end);
  }
}

class Selection extends Range {}

class Location {
  constructor(uri, range) {
    this.uri = uri;
    this.range = range;
  }
}

class Diagnostic {
  constructor(range, message, severity = DiagnosticSeverity.Error) {
    this.range = range;
    this.message = message;
    this.severity = severity;
    this.source = "";
    this.code = undefined;
    this.relatedInformation = [];
  }
}

class DiagnosticRelatedInformation {
  constructor(location, message) {
    this.location = location;
    this.message = message;
  }
}

class MarkdownString {
  constructor(value = "") {
    this.value = value;
    this.isTrusted = false;
    this.supportThemeIcons = false;
  }
  appendText(v) {
    this.value += v;
    return this;
  }
  appendMarkdown(v) {
    this.value += v;
    return this;
  }
  appendCodeblock(v, lang = "") {
    this.value += "\n```" + lang + "\n" + v + "\n```";
    return this;
  }
}

class Hover {
  constructor(contents, range) {
    this.contents = Array.isArray(contents) ? contents : [contents];
    this.range = range;
  }
}

class CompletionItem {
  constructor(label, kind) {
    this.label = label;
    this.kind = kind;
    this.detail = undefined;
    this.documentation = undefined;
    this.sortText = undefined;
    this.filterText = undefined;
    this.insertText = undefined;
    this.textEdit = undefined;
    this.additionalTextEdits = [];
    this.command = undefined;
    this.data = undefined;
    this.preselect = false;
  }
}

class CompletionList {
  constructor(items = [], isIncomplete = false) {
    this.items = items;
    this.isIncomplete = isIncomplete;
  }
}

class HoverProvider {}

class SignatureInformation {
  constructor(label, documentation) {
    this.label = label;
    this.documentation = documentation;
    this.parameters = [];
    this.activeParameter = undefined;
  }
}

class ParameterInformation {
  constructor(label, documentation) {
    this.label = label;
    this.documentation = documentation;
  }
}

class SignatureHelp {
  constructor() {
    this.signatures = [];
    this.activeSignature = 0;
    this.activeParameter = 0;
  }
}

class DocumentSymbol {
  constructor(name, detail, kind, range, selectionRange) {
    this.name = name;
    this.detail = detail;
    this.kind = kind;
    this.range = range;
    this.selectionRange = selectionRange;
    this.children = [];
  }
}

class SymbolInformation {
  constructor(name, kind, range, uri) {
    this.name = name;
    this.kind = kind;
    this.location = new Location(uri, range);
  }
}

class TextEdit {
  constructor(range, newText) {
    this.range = range;
    this.newText = newText;
  }
  static replace(range, newText) {
    return new TextEdit(range, newText);
  }
  static insert(position, newText) {
    return new TextEdit(new Range(position, position), newText);
  }
  static delete(range) {
    return new TextEdit(range, "");
  }
}

class WorkspaceEdit {
  constructor() {
    this._edits = new Map();
    this._fileOps = [];
  }
  replace(uri, range, newText) {
    const key = uri.toString();
    const list = this._edits.get(key) || [];
    list.push(new TextEdit(range, newText));
    this._edits.set(key, list);
  }
  insert(uri, position, newText) {
    this.replace(uri, new Range(position, position), newText);
  }
  delete(uri, range) {
    this.replace(uri, range, "");
  }
  set(uri, edits) {
    this._edits.set(uri.toString(), edits || []);
  }
  get size() {
    return this._edits.size;
  }
  entries() {
    return [...this._edits.entries()];
  }
}

class CodeAction {
  constructor(title, kind) {
    this.title = title;
    this.kind = kind;
    this.edit = undefined;
    this.command = undefined;
    this.diagnostics = [];
    this.isPreferred = false;
  }
}

class CodeLens {
  constructor(range, command) {
    this.range = range;
    this.command = command;
  }
}

class Command {
  constructor(title, command, ...args) {
    this.title = title;
    this.command = command;
    this.arguments = args;
  }
  static create(title, command, ...args) {
    return new Command(title, command, ...args);
  }
}

class FoldingRange {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}

class DocumentLink {
  constructor(range, target) {
    this.range = range;
    this.target = target;
  }
}

class InlayHint {
  constructor(position, label) {
    this.position = position;
    this.label = label;
  }
}

class TypeHierarchyItem {
  constructor(name, kind, uri, range, selectionRange) {
    this.name = name;
    this.kind = kind;
    this.uri = uri;
    this.range = range;
    this.selectionRange = selectionRange;
  }
}

class DocumentHighlight {
  constructor(range, kind) {
    this.range = range;
    this.kind = kind;
  }
}

class Color {
  constructor(red, green, blue, alpha) {
    this.red = red;
    this.green = green;
    this.blue = blue;
    this.alpha = alpha;
  }
}

class ColorInformation {
  constructor(range, color) {
    this.range = range;
    this.color = color;
  }
}

class ColorPresentation {
  constructor(label) {
    this.label = label;
  }
}

class SelectionRange {
  constructor(range, parent) {
    this.range = range;
    this.parent = parent;
  }
}

class CallHierarchyItem {
  constructor(name, kind, uri, range, selectionRange) {
    this.name = name;
    this.kind = kind;
    this.uri = uri;
    this.range = range;
    this.selectionRange = selectionRange;
    this.children = [];
  }
}

class RelativePattern {
  constructor(base, pattern) {
    this.baseUri = base?.uri || base;
    this.pattern = pattern;
  }
}

class CancellationError extends Error {}

class Disposable {
  constructor(fn) {
    this._fn = fn;
  }
  dispose() {
    try {
      this._fn?.();
    } catch {
      /* ignore */
    }
  }
  static from(...items) {
    return new Disposable(() => items.forEach((i) => i?.dispose?.()));
  }
}

class EventEmitter {
  constructor() {
    this._listeners = new Set();
    this.event = (listener) => {
      this._listeners.add(listener);
      return new Disposable(() => this._listeners.delete(listener));
    };
  }
  fire(value) {
    for (const fn of [...this._listeners]) {
      try {
        fn(value);
      } catch {
        /* ignore */
      }
    }
  }
  dispose() {
    this._listeners.clear();
  }
}

class CancellationTokenSource {
  constructor() {
    this._cancelled = false;
    this._listeners = new Set();
    this.token = {
      isCancellationRequested: false,
      onCancellationRequested: (fn) => {
        this._listeners.add(fn);
        return new Disposable(() => this._listeners.delete(fn));
      },
    };
  }
  cancel() {
    if (this._cancelled) return;
    this._cancelled = true;
    this.token.isCancellationRequested = true;
    for (const fn of [...this._listeners]) fn();
  }
  dispose() {
    this._listeners.clear();
  }
}

const DiagnosticSeverity = { Error: 1, Warning: 2, Information: 3, Hint: 4 };
const DiagnosticTag = { Unnecessary: 1, Deprecated: 2 };
const CompletionItemKind = {
  Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6,
  Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13,
  Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19,
  Constant: 20, Struct: 21, Event: 22, Operator: 23, TypeParameter: 24,
};
const CompletionTriggerKind = { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 };
const SymbolKind = {
  File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6,
  Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12,
  Constant: 13, String: 14, Number: 15, Boolean: 16, Array: 17, Object: 18,
  Key: 19, Null: 20, EnumMember: 21, Struct: 22, Event: 23, Operator: 24,
  TypeParameter: 25,
};
const SymbolTag = { Deprecated: 1 };
class CodeActionKind {
  constructor(value) {
    this.value = value;
  }
  append(part) {
    return new CodeActionKind(this.value ? `${this.value}.${part}` : String(part));
  }
  intersects(other) {
    return this.value === other.value || this.value.startsWith(other.value + ".");
  }
  contains(other) {
    return other.value === this.value || other.value.startsWith(this.value + ".");
  }
}
CodeActionKind.Empty = new CodeActionKind("");
CodeActionKind.QuickFix = new CodeActionKind("quickfix");
CodeActionKind.Refactor = new CodeActionKind("refactor");
CodeActionKind.RefactorExtract = new CodeActionKind("refactor.extract");
CodeActionKind.RefactorInline = new CodeActionKind("refactor.inline");
CodeActionKind.RefactorRewrite = new CodeActionKind("refactor.rewrite");
CodeActionKind.Source = new CodeActionKind("source");
CodeActionKind.SourceOrganizeImports = new CodeActionKind("source.organizeImports");
CodeActionKind.SourceFixAll = new CodeActionKind("source.fixAll");
const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
const LogLevel = { Off: 0, Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5 };
const Trace = { Off: 0, Messages: 1, Verbose: 2 };
const RevealOutputChannelOn = { Never: 1, OnError: 2, OnWarning: 3, Info: 4, Debug: 5, Trace: 6 };
const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
const UIKind = { Desktop: 1, Web: 2 };
const TextDocumentSaveReason = { Manual: 1, AfterDelay: 2, FocusOut: 3 };
const EndOfLine = { LF: 1, CRLF: 2 };
const FoldingRangeKind = { Comment: 1, Imports: 2, Region: 3 };
const SignatureHelpTriggerKind = { Invoke: 1, TriggerCharacter: 2, ContentChange: 3 };
const SemanticTokens = {};

const noopDisposable = () => new Disposable();
const noopProvider = () => noopDisposable();
const config = {
  get: (_key, fallback) => fallback,
  has: () => false,
  inspect: () => undefined,
  update: async () => undefined,
};
const diagnostics = () => {
  const map = new Map();
  return {
    set: (uri, list) => map.set(String(uri), list || []),
    get: (uri) => map.get(String(uri)),
    delete: (uri) => map.delete(String(uri)),
    clear: () => map.clear(),
    dispose: () => map.clear(),
    forEach: (fn) => map.forEach(fn),
  };
};
const outputLogLevel = new EventEmitter();
const output = {
  append: () => {},
  appendLine: () => {},
  replace: () => {},
  clear: () => {},
  show: () => {},
  hide: () => {},
  dispose: () => {},
  debug: () => {},
  error: () => {},
  info: () => {},
  log: () => {},
  trace: () => {},
  warn: () => {},
  logLevel: LogLevel.Info,
  onDidChangeLogLevel: outputLogLevel.event,
};

export const window = {
  activeTextEditor: undefined,
  visibleTextEditors: [],
  createOutputChannel: () => output,
  createStatusBarItem: () => ({ text: "", tooltip: "", show: noopDisposable, hide: noopDisposable, dispose: noopDisposable }),
  showErrorMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showInformationMessage: async () => undefined,
  showQuickPick: async () => undefined,
  showInputBox: async () => undefined,
  showTextDocument: async () => undefined,
  showOpenDialog: async () => undefined,
  showSaveDialog: async () => undefined,
  withProgress: async (_options, task) =>
    task({ report: () => {} }, { isCancellationRequested: false, onCancellationRequested: noopDisposable }),
  onDidChangeActiveTextEditor: noopDisposable,
  onDidChangeVisibleTextEditors: noopDisposable,
  onDidChangeTextEditorSelection: noopDisposable,
  onDidChangeTextEditorVisibleRanges: noopDisposable,
  onDidChangeWindowState: noopDisposable,
  createTreeView: () => ({ dispose: noopDisposable }),
  registerWebviewViewProvider: noopDisposable,
  createWebviewPanel: () => ({ webview: {}, dispose: noopDisposable }),
  showNotebookDocument: async () => undefined,
};

export const workspace = {
  workspaceFolders: null,
  textDocuments: [],
  notebookDocuments: [],
  rootPath: undefined,
  name: undefined,
  fs: {
    stat: async () => ({ type: FileType.Unknown }),
    readFile: async () => new Uint8Array(),
    writeFile: async () => {},
    delete: async () => {},
    createDirectory: async () => {},
    readDirectory: async () => [],
  },
  getConfiguration: () => config,
  getWorkspaceFolder: () => undefined,
  onDidChangeConfiguration: noopDisposable,
  onDidChangeWorkspaceFolders: noopDisposable,
  onDidOpenTextDocument: noopDisposable,
  onDidChangeTextDocument: noopDisposable,
  onDidCloseTextDocument: noopDisposable,
  onDidSaveTextDocument: noopDisposable,
  onWillSaveTextDocument: noopDisposable,
  onDidCreateFiles: noopDisposable,
  onDidDeleteFiles: noopDisposable,
  onDidRenameFiles: noopDisposable,
  registerTextDocumentContentProvider: noopDisposable,
  registerFileSystemProvider: noopDisposable,
  createFileSystemWatcher: () => ({ onDidCreate: noopDisposable, onDidChange: noopDisposable, onDidDelete: noopDisposable, dispose: noopDisposable }),
  applyEdit: async () => true,
  saveAll: async () => true,
  openTextDocument: async () => undefined,
  asRelativePath: (p) => String(p),
  findFiles: async () => [],
};

export const languages = new Proxy({
  createDiagnosticCollection: diagnostics,
  registerHoverProvider: noopProvider,
  registerDefinitionProvider: noopProvider,
  registerDeclarationProvider: noopProvider,
  registerTypeDefinitionProvider: noopProvider,
  registerImplementationProvider: noopProvider,
  registerReferenceProvider: noopProvider,
  registerCompletionItemProvider: noopProvider,
  registerSignatureHelpProvider: noopProvider,
  registerDocumentFormattingEditProvider: noopProvider,
  registerDocumentRangeFormattingEditProvider: noopProvider,
  registerOnTypeFormattingEditProvider: noopProvider,
  registerRenameProvider: noopProvider,
  registerDocumentSymbolProvider: noopProvider,
  registerWorkspaceSymbolProvider: noopProvider,
  registerCodeActionsProvider: noopProvider,
  registerCodeLensProvider: noopProvider,
  registerDocumentHighlightProvider: noopProvider,
  registerDocumentLinkProvider: noopProvider,
  registerColorProvider: noopProvider,
  registerFoldingRangeProvider: noopProvider,
  registerSelectionRangeProvider: noopProvider,
  registerCallHierarchyProvider: noopProvider,
  registerSemanticTokensProvider: noopProvider,
  registerDocumentSemanticTokensProvider: noopProvider,
  registerDocumentRangeSemanticTokensProvider: noopProvider,
  registerInlayHintsProvider: noopProvider,
  registerLinkedEditingRangeProvider: noopProvider,
  registerTypeHierarchyProvider: noopProvider,
  registerInlineCompletionItemProvider: noopProvider,
  setLanguageConfiguration: noopDisposable,
  match: () => 0,
  getLanguages: async () => [],
  onDidChangeDiagnostics: noopDisposable,
  getDiagnostics: () => [],
}, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop === "string" && (prop.startsWith("register") || prop.startsWith("create") || prop.startsWith("onDid"))) {
      return noopProvider;
    }
    return undefined;
  },
});

export const commands = {
  registerCommand: noopDisposable,
  registerTextEditorCommand: noopDisposable,
  executeCommand: async () => undefined,
  getCommands: async () => [],
};

export const env = {
  appName: "Agent Teams",
  appHost: "electron",
  language: "zh-cn",
  machineId: "agentteams",
  sessionId: "agentteams",
  uiKind: UIKind.Desktop,
  openExternal: async () => true,
  clipboard: { readText: async () => "", writeText: async () => {} },
};

export const version = "1.91.0";
export const CancellationToken = {
  None: { isCancellationRequested: false, onCancellationRequested: noopDisposable },
  Cancelled: { isCancellationRequested: true, onCancellationRequested: noopDisposable },
};

export {
  Uri,
  Position,
  Range,
  Selection,
  Location,
  Diagnostic,
  DiagnosticRelatedInformation,
  MarkdownString,
  Hover,
  CompletionItem,
  CompletionList,
  SignatureInformation,
  ParameterInformation,
  SignatureHelp,
  DocumentSymbol,
  SymbolInformation,
  TextEdit,
  WorkspaceEdit,
  CodeAction,
  CodeLens,
  Command,
  FoldingRange,
  DocumentLink,
  InlayHint,
  TypeHierarchyItem,
  DocumentHighlight,
  Color,
  ColorInformation,
  ColorPresentation,
  SelectionRange,
  CallHierarchyItem,
  RelativePattern,
  Disposable,
  CancellationError,
  EventEmitter,
  CancellationTokenSource,
  DiagnosticSeverity,
  DiagnosticTag,
  CompletionItemKind,
  CompletionTriggerKind,
  SymbolKind,
  SymbolTag,
  CodeActionKind,
  ConfigurationTarget,
  ProgressLocation,
  LogLevel,
  Trace,
  RevealOutputChannelOn,
  FileType,
  UIKind,
  TextDocumentSaveReason,
  EndOfLine,
  FoldingRangeKind,
  SignatureHelpTriggerKind,
  SemanticTokens,
};

export default {
  Uri, Position, Range, Selection, Location, Diagnostic, DiagnosticRelatedInformation,
  MarkdownString, Hover, CompletionItem, CompletionList, SignatureInformation,
  ParameterInformation, SignatureHelp, DocumentSymbol, SymbolInformation, TextEdit,
  WorkspaceEdit, CodeAction, CodeLens, Command, FoldingRange, DocumentLink, InlayHint,
  TypeHierarchyItem, DocumentHighlight, Color, ColorInformation, ColorPresentation, SelectionRange,
  CallHierarchyItem, RelativePattern, Disposable, CancellationError, EventEmitter, CancellationTokenSource,
  DiagnosticSeverity, DiagnosticTag, CompletionItemKind, CompletionTriggerKind,
  SymbolKind, SymbolTag, CodeActionKind, ConfigurationTarget, ProgressLocation,
  LogLevel, Trace, RevealOutputChannelOn, FileType, UIKind, TextDocumentSaveReason,
  EndOfLine, FoldingRangeKind, SignatureHelpTriggerKind, SemanticTokens,
  window, workspace, languages, commands, env, version, CancellationToken,
};
