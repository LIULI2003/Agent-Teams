/**
 * 渲染进程的 LSP 客户端（Phase 3）。
 *
 * 传输：MessagePort（主进程 lsp-host.js 把 tsserver/jdtls 的 stdio 接上来）。
 * 客户端：vscode-languageclient/browser 的 LanguageClient（browser 传输），
 *        自定义 BrowserMessageReader/Writer 由 MessagePort 驱动。
 * 只有 Monaco provider / marker 仍由本仓库自己转换（见 lsp-providers.js / monaco-pane.jsx）。
 */
import { CancellationTokenSource } from "vscode-jsonrpc/browser";
import {
  LanguageClient,
  BrowserMessageReader,
  BrowserMessageWriter,
} from "vscode-languageclient/browser";
import * as vscode from "vscode";

const sessions = new Map(); // lspLanguage -> LspSession
const connecting = new Map(); // lspLanguage -> Promise<LspSession|null>（并发去重）
const pendingPorts = new Map(); // id -> MessagePort
const portWaiters = new Map(); // id -> {resolve, reject, timer}

if (typeof window !== "undefined") {
  window.addEventListener("message", (event) => {
    const info = event.data;
    if (!info || !info.__atLspPort) return;
    const port = event.ports && event.ports[0];
    if (!port) return;
    const waiter = portWaiters.get(info.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      portWaiters.delete(info.id);
      waiter.resolve(port);
    } else {
      pendingPorts.set(info.id, port);
    }
  });
}

function waitForPort(id, timeoutMs = 30000) {
  const hit = pendingPorts.get(id);
  if (hit) {
    pendingPorts.delete(id);
    return Promise.resolve(hit);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      portWaiters.delete(id);
      reject(new Error("等待 LSP 端口超时"));
    }, timeoutMs);
    portWaiters.set(id, { resolve, reject, timer });
  });
}

const EXT_LANG = new Map([
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "typescript"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "javascript"],
  ["java", "java"],
]);

export function lspLanguageForPath(p) {
  const base = String(p || "").split(/[\\/]/).pop()?.toLowerCase() || "";
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1) : "";
  return EXT_LANG.get(ext) || null;
}

function isLspLanguage(lang) {
  return lang === "typescript" || lang === "javascript" || lang === "java";
}

export function pathToUri(p) {
  let abs = String(p || "").replace(/\\/g, "/");
  if (!abs.startsWith("/")) abs = "/" + abs;
  return encodeURI("file://" + abs).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

export function uriToPath(uri) {
  let s = String(uri || "");
  if (s.startsWith("file://")) s = s.slice("file://".length);
  try {
    s = decodeURIComponent(s);
  } catch {
    /* 保持原样 */
  }
  if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
  return s.replace(/\//g, "\\");
}

function statusLabel(state) {
  switch (state) {
    case "starting":
      return "LSP 启动中…";
    case "indexing":
      return "LSP 索引中…";
    case "ready":
      return "LSP 就绪";
    case "error":
      return "LSP 不可用";
    default:
      return "LSP —";
  }
}

class LspSession {
  constructor({ id, lang, root, port, logPath }) {
    this.id = id;
    this.lang = lang;
    this.root = root;
    this.port = port;
    this.logPath = logPath || "";
    this.client = null;
    this.connection = null;
    this.disposed = false;
    this.opened = new Map(); // uri -> {version, languageId}
    this.changeTimers = new Map(); // uri -> timer
    this.activeProgress = new Set();
    this.diagListeners = new Set();
    this.statusListeners = new Set();
    this.status = { state: "starting", label: statusLabel("starting") };
  }

  addDiagnosticsListener(fn) {
    this.diagListeners.add(fn);
    return () => this.diagListeners.delete(fn);
  }

  addStatusListener(fn) {
    this.statusListeners.add(fn);
    try {
      fn(this.status);
    } catch {
      /* ignore */
    }
    return () => this.statusListeners.delete(fn);
  }

  setStatus(state, message) {
    this.status = { state, label: message || statusLabel(state) };
    for (const fn of [...this.statusListeners]) {
      try {
        fn(this.status);
      } catch {
        /* ignore */
      }
    }
  }

  async start() {
    this.setStatus("starting");
    const reader = new BrowserMessageReader(this.port);
    const writer = new BrowserMessageWriter(this.port);
    const rootUri = vscode.Uri.file(this.root);
    const client = new LanguageClient(
      `agentteams-${this.lang}`,
      "Agent Teams LSP",
      () => ({ reader, writer }),
      {
        // provider 由 lsp-providers.js 自己注册；LanguageClient 只负责 LSP 生命周期/传输。
        documentSelector: [],
        workspaceFolder: {
          uri: rootUri,
          name: String(this.root).split(/[\\/]/).filter(Boolean).pop() || "workspace",
          index: 0,
        },
        initializationOptions: {},
        progressOnInitialization: true,
      },
    );
    this.client = client;
    this.connection = {
      sendRequest: (method, params, token) => client.sendRequest(method, params, token),
      sendNotification: (method, params) => client.sendNotification(method, params),
      onNotification: (method, fn) => client.onNotification(method, fn),
      dispose: () => client.stop(),
    };

    client.onNotification("textDocument/publishDiagnostics", (p) => {
      for (const fn of [...this.diagListeners]) {
        try {
          fn(p);
        } catch {
          /* ignore */
        }
      }
    });
    client.onNotification("$/progress", (p) => {
      const v = p?.value || {};
      if (v.kind === "begin") {
        this.activeProgress.add(String(p.token));
        if (this.status.state !== "ready") this.setStatus("indexing");
      } else if (v.kind === "end") {
        this.activeProgress.delete(String(p.token));
        if (!this.activeProgress.size && this.status.state === "indexing") this.setStatus("ready");
      }
    });
    client.onNotification("language/status", (p) => {
      const text = String(p?.message || "");
      if (/ServiceReady|Started|ready/i.test(text)) this.setStatus("ready");
      else if (/ServiceStatus|Starting|Build|Initialize/i.test(text)) this.setStatus("indexing");
    });
    client.onNotification("$/agentteams/lspExit", (p) => {
      this.setStatus("error", p?.error ? "LSP 启动失败" : "LSP 已退出");
    });

    try {
      this.port.start();
    } catch {
      /* 已 start */
    }

    await client.start();
    if (this.disposed) {
      await client.stop().catch(() => {});
      return this;
    }
    this.serverCapabilities = client.initializeResult?.capabilities || {};
    if (this.lang === "java") {
      this.setStatus("indexing");
      setTimeout(() => {
        if (!this.disposed && this.status.state === "indexing") this.setStatus("ready", "LSP 就绪（后台可能仍在索引）");
      }, 20000);
    } else {
      this.setStatus("ready");
    }
    return this;
  }

  request(method, params, timeoutMs = 20000) {
    if (!this.connection || this.disposed) return Promise.resolve(null);
    const source = new CancellationTokenSource();
    const p = this.connection.sendRequest(method, params, source.token);
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        try {
          source.cancel();
        } catch {
          /* ignore */
        }
        resolve(null);
      }, timeoutMs);
    });
    return Promise.race([p.catch(() => null), timeout]).finally(() => {
      if (timer) clearTimeout(timer);
      try {
        source.dispose();
      } catch {
        /* ignore */
      }
    });
  }

  didOpen(path, languageId, text) {
    if (!this.connection || this.disposed) return;
    const uri = pathToUri(path);
    const prev = this.opened.get(uri);
    if (prev) return this.didChange(path, text, true);
    this.opened.set(uri, { version: 1, languageId });
    this.connection.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
  }

  didChange(path, text, immediate = false) {
    if (!this.connection || this.disposed) return;
    const uri = pathToUri(path);
    if (!this.opened.has(uri)) return;
    const prev = this.changeTimers.get(uri);
    if (prev) clearTimeout(prev);
    const send = () => {
      this.changeTimers.delete(uri);
      if (!this.connection || this.disposed) return;
      const cur = this.opened.get(uri);
      if (!cur) return;
      const version = (cur.version || 1) + 1;
      cur.version = version;
      this.connection.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    };
    if (immediate) send();
    else this.changeTimers.set(uri, setTimeout(send, 250));
  }

  didSave(path, text) {
    if (!this.connection || this.disposed) return;
    const uri = pathToUri(path);
    if (!this.opened.has(uri)) return;
    this.connection.sendNotification("textDocument/didSave", { textDocument: { uri }, text });
  }

  didClose(path) {
    if (!this.connection || this.disposed) return;
    const uri = pathToUri(path);
    const timer = this.changeTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      this.changeTimers.delete(uri);
    }
    if (!this.opened.has(uri)) return;
    this.opened.delete(uri);
    this.connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
  }

  hover(path, line, character) {
    return this.request("textDocument/hover", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
    });
  }

  definition(path, line, character) {
    return this.request("textDocument/definition", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
    });
  }

  references(path, line, character, includeDeclaration = true) {
    return this.request("textDocument/references", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
      context: { includeDeclaration },
    });
  }

  completion(path, line, character) {
    return this.request("textDocument/completion", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
      context: { triggerKind: 1 },
    }, 15000);
  }

  signatureHelp(path, line, character) {
    return this.request("textDocument/signatureHelp", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
    }, 15000);
  }

  documentSymbol(path) {
    return this.request("textDocument/documentSymbol", {
      textDocument: { uri: pathToUri(path) },
    }, 15000);
  }

  formatting(path) {
    return this.request("textDocument/formatting", {
      textDocument: { uri: pathToUri(path) },
      options: { tabSize: 2, insertSpaces: true },
    }, 20000);
  }

  rename(path, line, character, newName) {
    return this.request("textDocument/rename", {
      textDocument: { uri: pathToUri(path) },
      position: { line, character },
      newName,
    }, 20000);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.changeTimers.values()) clearTimeout(timer);
    this.changeTimers.clear();
    try {
      for (const uri of this.opened.keys()) {
        this.connection?.sendNotification("textDocument/didClose", { textDocument: { uri } });
      }
    } catch {
      /* ignore */
    }
    try {
      this.connection?.dispose();
    } catch {
      /* ignore */
    }
    try {
      this.port.close();
    } catch {
      /* ignore */
    }
    if (sessions.get(this.lang) === this) sessions.delete(this.lang);
  }
}

/** 取（或建）某语言 LSP 会话；失败时返回 null，不阻塞 Monaco。 */
export function ensureLsp(lang, file) {
  if (!isLspLanguage(lang)) return Promise.resolve(null);
  const hit = sessions.get(lang);
  if (hit && !hit.disposed && hit.status.state !== "error") return Promise.resolve(hit);
  if (hit) {
    hit.dispose();
    sessions.delete(lang);
  }
  if (!window.agentTeams?.lsp?.connect) return Promise.resolve(null);
  const inflight = connecting.get(lang);
  if (inflight) return inflight;
  const task = (async () => {
    try {
      const info = await window.agentTeams.lsp.connect({ lang, file });
      if (!info?.ok) throw new Error(info?.error || "LSP 连接失败");
      const port = await waitForPort(info.id, 30000);
      const session = new LspSession({ id: info.id, lang, root: info.root, port, logPath: info.logPath });
      sessions.set(lang, session);
      await session.start();
      return session;
    } catch (e) {
      console.warn("[lsp] connect failed", e?.stack || e);
      const dead = sessions.get(lang);
      dead?.dispose();
      sessions.delete(lang);
      return null;
    }
  })();
  connecting.set(lang, task);
  return task.finally(() => {
    if (connecting.get(lang) === task) connecting.delete(lang);
  });
}

export function sessionForPath(path) {
  const lang = lspLanguageForPath(path);
  if (!lang) return null;
  const s = sessions.get(lang);
  return s && !s.disposed ? s : null;
}

// 2026-11-27：暂时不对外导出 —— 还没有调用方（死导出守卫会红）。
// 接线到「应用退出/关闭工作区」时再恢复 export。
function disposeAllLsp() {
  for (const s of [...sessions.values()]) s.dispose();
  sessions.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => disposeAllLsp());
}
