/**
 * DAP 宿主（Electron 主进程）。
 *
 * 职责：把调试适配器（DAP server）的 stdio 接到一个 MessagePort 上，端口交给渲染进程。
 * 渲染进程用 vscode-jsonrpc/browser 在端口上跑 JSON-RPC（见 ui-react/src/monaco/dap.js）。
 *
 * 为什么放在主进程：渲染进程没有 Node，起不了调试适配器（debugpy / js-debug / delve 之类）。
 * 为什么不用后端 /cmd：DAP 是长连接 + 服务端主动推事件（output / breakpoint / stackTrace），
 * 也不是一次请求一次响应。
 *
 * 为什么模块顶层不 require("electron")：验收脚本（backend-ts/verify-dap-host.mjs）要在纯 node 下
 * require 本文件，钉住切帧与参数校验；electron 相关的东西一律惰性取，取不到就当"不在主进程里"。
 *
 * 线协议：DAP 与 LSP 的头完全一样 —— Content-Length: N\r\n\r\n + JSON body，
 * 所以切帧、日志、子进程生命周期、MessagePort 传端口这几块与 lsp-host.js 是同一套写法。
 *
 * 2026-12-22
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

/** 单条消息上限 1MB：超了直接丢，别让适配器把主进程内存吃满。 */
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** 读写超时 10 秒：适配器不吭声 / 管道堵死都不能把会话挂死。 */
const IO_TIMEOUT_MS = 10000;

let seq = 0;

/**
 * 惰性拿 electron：纯 node 下 require("electron") 要么抛（没装），
 * 要么返回 npm 包导出的路径字符串（装了但不在 Electron 里），两种都当"没有 electron"。
 */
let electronCache;
function electronApi() {
  if (electronCache !== undefined) return electronCache;
  try {
    const api = require("electron");
    electronCache = api && typeof api === "object" ? api : null;
  } catch {
    electronCache = null;
  }
  return electronCache;
}

/** 打包态判断：纯 node / 测试里一律当开发态。 */
function isPackaged() {
  try {
    return !!electronApi()?.app?.isPackaged;
  } catch {
    return false;
  }
}

/** 临时目录：开发态 .run/tmp；打包后 userData（asar 内不可写）。 */
function tmpDir() {
  const api = electronApi();
  const dir = isPackaged()
    ? path.join(api.app.getPath("userData"), "dap-tmp")
    : path.join(ROOT, ".run", "tmp");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

const log = (...a) => {
  try {
    fs.appendFileSync(
      path.join(tmpDir(), "dap-host.log"),
      `${new Date().toISOString()} ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`,
    );
  } catch {
    /* ignore */
  }
};

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * DAP 切帧器（纯逻辑，不碰 electron）。
 *
 * 为什么要自己切：DAP 的头和 LSP 一样，但主进程这一侧要把适配器的 stdout（字节流）
 * 转成 MessagePort 上的 JSON 消息，中间必须自己做粘包/半包/坏包的处理。
 *
 * onMessage：收到一条完整且合法的 JSON 消息
 * onError  ：坏 JSON / 缺 Content-Length / 超上限 —— 只记日志，不让主进程崩
 */
function createFrameParser(onMessage, onError = () => {}) {
  let buf = Buffer.alloc(0);
  let need = -1; // >= 0：正在等 body 的字节数
  let skip = 0; // > 0 ：还要丢弃的字节数（超上限帧的 body）

  const feed = (chunk) => {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    buf = buf.length ? Buffer.concat([buf, part]) : part;
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, buf.length);
        buf = buf.subarray(n);
        skip -= n;
        if (skip > 0) return; // body 还没收全
        continue;
      }
      if (need < 0) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx < 0) return; // 头还没收全 —— 半包不误判
        const head = buf.subarray(0, idx).toString("utf8");
        const m = /Content-Length:\s*(\d+)/i.exec(head);
        buf = buf.subarray(idx + 4);
        if (!m) {
          onError("帧头缺少 Content-Length，已跳过");
          continue;
        }
        const len = Number(m[1]);
        if (!Number.isFinite(len) || len < 0) {
          onError(`Content-Length 非法（${m[1]}），已跳过`);
          continue;
        }
        if (len > MAX_MESSAGE_BYTES) {
          onError(`消息超过 ${MAX_MESSAGE_BYTES} 字节上限，已丢弃`);
          skip = len; // 按长度跳过 body，避免后面所有帧都错位
          continue;
        }
        need = len;
      }
      if (buf.length < need) return; // body 没到齐
      const body = buf.subarray(0, need).toString("utf8");
      buf = buf.subarray(need);
      need = -1;
      let msg = null;
      try {
        msg = JSON.parse(body);
      } catch (e) {
        onError(`坏 JSON：${String(e)}`);
        continue;
      }
      try {
        onMessage(msg);
      } catch (e) {
        onError(`消息处理失败：${String(e)}`);
      }
    }
  };

  return {
    push: feed,
    /** 还有没收全的东西吗：头没到齐 / body 没到齐 / 还有要丢的字节（测试/排障用）。 */
    pending: () => buf.length > 0 || need >= 0 || skip > 0,
    reset: () => {
      buf = Buffer.alloc(0);
      need = -1;
      skip = 0;
    },
  };
}

/**
 * 往适配器 stdin 写一帧：Content-Length 头 + JSON body 一次写完。
 * 管道堵住（write 返回 false）时等 drain，等不到就按写超时失败。
 *
 * 返回 { ok, code, reason }：code 取值 serialize / timeout / write。
 */
function writeFrame(stream, msg, timeoutMs = IO_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let packet;
    try {
      const body = Buffer.from(JSON.stringify(msg), "utf8");
      packet = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8"), body]);
    } catch (e) {
      resolve({ ok: false, code: "serialize", reason: `序列化失败：${String(e?.message || e)}` });
      return;
    }
    let timer = null;
    let done = false;
    const finish = (ok, code, reason) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        stream.off?.("drain", onDrain);
      } catch {
        /* ignore */
      }
      resolve({ ok, code, reason: reason || "" });
    };
    const onDrain = () => finish(true, "", "");
    timer = setTimeout(() => finish(false, "timeout", "写入超时"), timeoutMs);
    try {
      const flushed = stream.write(packet);
      if (flushed) finish(true, "", "");
      else stream.on?.("drain", onDrain);
    } catch (e) {
      finish(false, "write", `写入失败：${String(e?.message || e)}`);
    }
  });
}

/**
 * 参数校验（纯逻辑，不 spawn）。
 * adapter 必须是绝对路径且真实存在的文件 —— 渲染进程只给路径，主进程只照着起，
 * 路径不对一律拒绝，绝不 spawn。
 */
function validateAdapterPayload(payload = {}) {
  const adapter = String(payload?.adapter || "").trim();
  if (!adapter) return { ok: false, error: "未指定调试适配器" };
  if (!path.isAbsolute(adapter)) return { ok: false, error: "调试适配器必须是绝对路径" };
  let st = null;
  try {
    st = fs.statSync(adapter);
  } catch {
    st = null;
  }
  if (!st) return { ok: false, error: `调试适配器不存在：${adapter}` };
  if (!st.isFile()) return { ok: false, error: `调试适配器不是文件：${adapter}` };

  let args = [];
  if (payload?.args !== undefined && payload?.args !== null) {
    if (!Array.isArray(payload.args)) return { ok: false, error: "args 必须是字符串数组" };
    args = payload.args.map((a) => String(a));
  }

  let cwd = "";
  if (payload?.cwd) {
    cwd = String(payload.cwd);
    if (!path.isAbsolute(cwd)) return { ok: false, error: "cwd 必须是绝对路径" };
    let cst = null;
    try {
      cst = fs.statSync(cwd);
    } catch {
      cst = null;
    }
    if (!cst) return { ok: false, error: `cwd 不存在：${cwd}` };
    if (!cst.isDirectory()) return { ok: false, error: `cwd 不是目录：${cwd}` };
  }

  let env = {};
  if (payload?.env !== undefined && payload?.env !== null) {
    if (typeof payload.env !== "object" || Array.isArray(payload.env)) {
      return { ok: false, error: "env 必须是对象" };
    }
    env = {};
    for (const [k, v] of Object.entries(payload.env)) {
      if (v === undefined || v === null) continue;
      env[String(k)] = String(v);
    }
  }

  return { ok: true, adapter, args, cwd, env };
}

const sessions = new Map();

/**
 * 关掉一个会话：停计时器、关端口、杀适配器、从表里摘掉。
 * 幂等 —— 端口关闭 / 子进程退出 / 写超时可能同时来。
 */
function closeSession(session, reason) {
  if (!session || session.closed) return;
  session.closed = true;
  log("close session", session.id || "", reason || "");
  try {
    if (session.readTimer) clearTimeout(session.readTimer);
    session.readTimer = null;
  } catch {
    /* ignore */
  }
  try {
    session.port?.close?.();
  } catch {
    /* ignore */
  }
  try {
    session.child?.kill?.();
  } catch {
    /* ignore */
  }
  sessions.delete(session.id);
}

/**
 * 渲染进程请求连接：spawn 调试适配器 + 建 MessageChannel，把 port2 交给页面。
 * 返回值只带元信息；端口走 webContents.postMessage('dap:port')，由 preload 转交。
 *
 * deps.spawn 只给验收脚本用（钉"拒绝时绝不 spawn"），生产路径走 node:child_process。
 */
function connectDap(event, payload = {}, deps = {}) {
  const v = validateAdapterPayload(payload);
  if (!v.ok) {
    log("reject connect", v.error);
    return { ok: false, error: v.error };
  }

  const api = electronApi();
  if (!api || typeof api.MessageChannelMain !== "function") {
    return { ok: false, error: "调试适配器只能在 Electron 主进程里启动" };
  }

  let win = null;
  try {
    win = api.BrowserWindow?.fromWebContents?.(event?.sender) || null;
  } catch {
    win = null;
  }
  if (!win || (typeof win.isDestroyed === "function" && win.isDestroyed())) {
    return { ok: false, error: "窗口不存在" };
  }

  const id = `dap-${Date.now()}-${++seq}`;
  let port1 = null;
  let port2 = null;
  try {
    ({ port1, port2 } = new api.MessageChannelMain());
  } catch (e) {
    return { ok: false, error: `创建端口失败：${String(e?.message || e)}` };
  }

  const spawnFn = deps.spawn || spawn;
  const tmp = tmpDir();
  let child = null;
  try {
    child = spawnFn(v.adapter, v.args, {
      cwd: v.cwd || process.cwd(),
      env: {
        ...process.env,
        TMP: tmp,
        TEMP: tmp,
        TMPDIR: tmp,
        ELECTRON_RUN_AS_NODE: undefined,
        ...v.env,
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    try {
      port1.close();
    } catch {
      /* ignore */
    }
    return { ok: false, error: `启动适配器失败：${String(e?.message || e)}` };
  }

  const session = { id, adapter: v.adapter, cwd: v.cwd || process.cwd(), child, port: port1, closed: false };
  sessions.set(id, session);

  // 适配器的 stderr 单独存一份，方便排障（debugpy 的启动失败信息都在这）。
  const logPath = path.join(tmpDir(), `dap-${id}.log`);
  try {
    fs.writeFileSync(logPath, "", "utf8");
  } catch {
    /* ignore */
  }
  session.logPath = logPath;
  child.stderr?.on("data", (d) => {
    try {
      fs.appendFileSync(logPath, d);
    } catch {
      /* ignore */
    }
  });
  child.stdin?.on("error", () => {
    /* 页面先关时 stdin 会 EPIPE，不让它冒成 uncaught */
  });

  /** 适配器没了告诉渲染进程一声，免得页面一直转圈。 */
  const notifyExit = (params) => {
    try {
      port1.postMessage({ jsonrpc: "2.0", method: "$/agentteams/dapExit", params });
    } catch {
      /* 页面已关 */
    }
  };

  child.on("error", (e) => {
    log("child error", id, String(e));
    notifyExit({ code: null, signal: null, error: String(e?.message || e) });
    closeSession(session, "spawn-error");
  });
  child.on("exit", (code, signal) => {
    log("child exit", id, code, signal);
    notifyExit({ code: code ?? null, signal: signal ?? null });
    // 稍等一拍再关端口：退出通知要能先送出去
    setTimeout(() => closeSession(session, "exit"), 0);
  });

  // 读超时：适配器十分钟不吭声就当它死了（不能把会话永远挂着）。
  const armReadTimer = () => {
    try {
      if (session.readTimer) clearTimeout(session.readTimer);
    } catch {
      /* ignore */
    }
    session.readTimer = setTimeout(() => {
      log("read timeout", id);
      notifyExit({ code: null, signal: null, error: "读取超时" });
      closeSession(session, "read-timeout");
    }, IO_TIMEOUT_MS);
  };

  const parser = createFrameParser(
    (msg) => {
      try {
        port1.postMessage(msg);
      } catch {
        /* 页面已关 */
      }
    },
    (err) => log("frame", id, String(err)),
  );
  child.stdout?.on("data", (chunk) => {
    armReadTimer();
    parser.push(chunk);
  });
  armReadTimer();

  // 页面 → 适配器
  port1.on("message", (e) => {
    writeFrame(child.stdin, e.data).then((r) => {
      if (r.ok) return;
      log("write failed", id, r.code, r.reason);
      // 只有管道堵死（写超时）才收会话；EPIPE / 序列化失败记一笔就行 ——
      // 适配器真死了会走 exit 分支，不用在这里重复收。
      if (r.code === "timeout") closeSession(session, "write-timeout");
    });
  });
  // 页面关了 → 适配器也得走，别留孤儿调试进程
  port1.on("close", () => closeSession(session, "port-close"));
  port1.start();

  // 等 renderer 把监听挂好再给端口（invoke 返回前会先发；renderer 用 pending 表兜住）
  try {
    win.webContents.postMessage("dap:port", { id, adapter: v.adapter, cwd: session.cwd, pid: child.pid }, [port2]);
  } catch (e) {
    closeSession(session, "postMessage-failed");
    return { ok: false, error: String(e?.message || e) };
  }
  log("start", id, v.adapter, session.cwd, child.pid);
  return { ok: true, id, pid: child.pid, cwd: session.cwd };
}

/**
 * 自注册入口（等价于在 main.js 里写 `ipcMain.handle("dap:connect", connectDap)`）。
 *
 * 生产路径走 main.js 的字面量注册 —— `verify-electron-ipc.mjs` 的三向对账只扫
 * main.js 里的 `ipcMain.handle("…")` 字面量，注册藏在别的模块里会被误判成
 * 「preload 调了但 main 没注册」。这个函数留着给不想手写注册的场景与单测。
 */
function registerDapHost({ ipcMain }) {
  if (!ipcMain || typeof ipcMain.handle !== "function") return;
  ipcMain.handle("dap:connect", (event, payload) => connectDap(event, payload));
}

/** 应用退出时杀干净，别留孤儿调试进程。 */
function closeAllDap() {
  for (const s of [...sessions.values()]) closeSession(s, "app-quit");
}

module.exports = {
  registerDapHost,
  connectDap,
  closeAllDap,
  closeSession,
  createFrameParser,
  writeFrame,
  validateAdapterPayload,
  sessions,
  MAX_MESSAGE_BYTES,
  IO_TIMEOUT_MS,
};
