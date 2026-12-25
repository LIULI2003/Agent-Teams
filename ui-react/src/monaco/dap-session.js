/**
 * 渲染进程侧的 DAP 会话引导（2026-12-22）
 *
 * 协议层在 ./dap.js（createDapClient）；这里补上「端口怎么拿到」那一段：
 * 主进程 dap-host.js 起适配器后，把 MessagePort 通过 webContents.postMessage
 * 发到 preload，preload 再 window.postMessage 转交给页面 —— 端口和 invoke
 * 的返回是两条独立的路，端口有可能**先**到，所以要用 pending 表兜住时序。
 *
 * 做法跟 lsp.js 的 pendingPorts / portWaiters 一模一样。
 */
import { createDapClient, DAP_EXIT_METHOD } from "./dap.js";

const pendingPorts = new Map(); // id -> MessagePort
const portWaiters = new Map(); // id -> {resolve, reject, timer}

if (typeof window !== "undefined") {
  window.addEventListener("message", (event) => {
    const info = event.data;
    if (!info || !info.__atDapPort) return;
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
      reject(new Error("等待调试适配器端口超时"));
    }, timeoutMs);
    portWaiters.set(id, { resolve, reject, timer });
  });
}

/**
 * 起一个调试会话：拉起适配器 → 拿端口 → 建客户端 → 握手。
 *
 * @param payload  { adapter, args, cwd, env } —— adapter 必须是真实存在的可执行文件
 * @param handlers { onEvent, onExit }
 * @returns { client, info, capabilities }
 */
export async function startDapSession(payload = {}, handlers = {}) {
  if (!window.agentTeams?.dap?.connect) {
    throw new Error("当前环境不支持调试器（需要 Electron 外壳）");
  }
  const info = await window.agentTeams.dap.connect(payload);
  if (!info?.ok) throw new Error(info?.error || "调试适配器启动失败");
  const port = await waitForPort(info.id, 30000);
  const client = createDapClient({
    port,
    onEvent: handlers.onEvent,
    onExit: handlers.onExit,
    onRequest: handlers.onRequest,
  });

  const capabilities = await client.request("initialize", {
    clientID: "agentteams",
    clientName: "Agent Teams",
    adapterID: payload.adapterID || "agentteams",
    locale: "zh-CN",
    linesStartAt1: true,
    columnsStartAt1: true,
    pathFormat: "path",
    supportsVariableType: true,
    supportsVariablePaging: false,
    supportsRunInTerminalRequest: false,
  });

  return { client, info, capabilities };
}

export { DAP_EXIT_METHOD };
