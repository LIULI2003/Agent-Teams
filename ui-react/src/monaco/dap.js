/**
 * 渲染进程侧的 DAP 客户端。
 *
 * 传输：MessagePort（主进程 dap-host.js 把调试适配器的 stdio 接上来）。
 * 协议：JSON-RPC 2.0 —— DAP 的请求/响应/事件都长这样，和 LSP 共用一套 vscode-jsonrpc。
 *
 * 为什么不用 vscode-languageclient：那是给 LSP 设计的（会自己发 initialize/didOpen 一堆 LSP 消息），
 * DAP 的握手是 initialize + 事件流，语义对不上；这里只借它的 JSON-RPC 传输层。
 *
 * 只做协议层：断点、变量、调用栈这些 UI 由页面那边消费事件后自己画。
 *
 * 2026-12-22
 */
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  ErrorCodes,
  ResponseError,
  createMessageConnection,
} from "vscode-jsonrpc/browser";

/** 请求超时 15 秒：再慢的适配器也该回了，不该让调用方永远挂着。 */
const REQUEST_TIMEOUT_MS = 15000;

/** 主进程在适配器退出/起不来时塞过来的退出通知。 */
export const DAP_EXIT_METHOD = "$/agentteams/dapExit";

/** vscode-jsonrpc 的 Logger 就这四个方法；这里只把异常打到控制台，不往 UI 抛。 */
const logger = {
  error: (m) => console.warn("[dap]", m),
  warn: (m) => console.warn("[dap]", m),
  info: () => {},
  log: () => {},
};

/**
 * 建一个 DAP 客户端。
 *
 * @param port       主进程给的 MessagePort（必需）
 * @param onEvent    (method, params) => void —— 服务端推来的事件（output / breakpoint / stopped …）
 * @param onExit     (info) => void —— 适配器退出（code / signal / error）
 * @param onRequest  (method, params) => any —— 服务端反过来的请求；不给就回 methodNotFound
 * @param timeoutMs  单次请求超时（默认 15 秒）
 * @returns { request(method, params), notify(method, params), dispose() }
 */
export function createDapClient({
  port,
  onEvent,
  onExit,
  onRequest,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (!port) throw new Error("createDapClient 需要一个 MessagePort");
  let disposed = false;

  const reader = new BrowserMessageReader(port);
  const writer = new BrowserMessageWriter(port);
  const connection = createMessageConnection(reader, writer, logger);

  /** 回调是页面给的，抛了不能把主流程带崩 —— 一律吞掉记日志。 */
  const safe = (fn, ...args) => {
    try {
      fn?.(...args);
    } catch (e) {
      console.warn("[dap] 回调抛错", e?.message || e);
    }
  };

  // 服务端 → 页面：事件（notification）。
  connection.onNotification((method, params) => {
    if (method === DAP_EXIT_METHOD) {
      safe(onExit, params || {});
      return;
    }
    safe(onEvent, method, params);
  });

  // 服务端 → 页面：请求。DAP 里少见，但适配器偶尔会问（runInTerminal 之类），
  // 不能让它变成未捕获异常 —— 没给 onRequest 就回 methodNotFound。
  connection.onRequest((method, params) => {
    if (typeof onRequest === "function") return onRequest(method, params);
    throw new ResponseError(ErrorCodes.MethodNotFound, `DAP 客户端不支持该请求：${method}`);
  });

  const onPortClose = () => {
    safe(onExit, { code: null, signal: null, error: "端口已关闭" });
  };
  try {
    port.addEventListener?.("close", onPortClose);
  } catch {
    /* 某些环境没有 addEventListener */
  }

  try {
    port.start();
  } catch {
    /* 已 start */
  }
  connection.listen();

  /**
   * 发请求。超时 15 秒后 reject，错误信息里带方法名（排障时一眼看出卡在哪一步）。
   */
  async function request(method, params, ms = timeoutMs) {
    if (disposed) throw new Error(`DAP 客户端已释放，无法请求：${method}`);
    const call = connection.sendRequest(method, params);
    let timer = null;
    const guard = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`DAP 请求超时（${ms}ms）：${method}`));
      }, ms);
    });
    try {
      return await Promise.race([call, guard]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 发通知（不等回复）。写失败只记日志，不能让页面崩。 */
  function notify(method, params) {
    if (disposed) return false;
    try {
      const p = connection.sendNotification(method, params);
      // sendNotification 返回的 promise 会被内部 rethrow，必须自己接住
      if (p && typeof p.catch === "function") {
        p.catch((e) => console.warn("[dap] 通知发送失败", method, e?.message || e));
      }
      return true;
    } catch (e) {
      console.warn("[dap] 通知发送失败", method, e?.message || e);
      return false;
    }
  }

  /** 断开：停连接 + 关端口。 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    try {
      port.removeEventListener?.("close", onPortClose);
    } catch {
      /* ignore */
    }
    try {
      connection.dispose();
    } catch {
      /* ignore */
    }
    try {
      port.close?.();
    } catch {
      /* ignore */
    }
  }

  return { request, notify, dispose };
}
