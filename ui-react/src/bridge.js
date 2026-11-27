// 与后端通信的三种模式：
//  ① Electron 外壳：window.agentTeams.invoke(cmd, payload)（preload 注入）
//  ② WPF WebView2 宿主：window.chrome.webview.postMessage
//  ③ 浏览器直连：window.__AT_BRIDGE__ = { url, token } → fetch

let seq = 0;
const pending = new Map();
const listeners = new Set();

/** 订阅服务端推送（{push:"thread", data}）；返回取消函数 */
export function onPush(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function dispatchPush(msg) {
  listeners.forEach((fn) => {
    try {
      fn(msg);
    } catch {
      /* 单个订阅出错不影响其它 */
    }
  });
}

// WebView2 模式的消息入口
window.chrome?.webview?.addEventListener("message", (e) => {
  const msg = e.data || {};
  if (msg.push) {
    dispatchPush(msg);
    return;
  }
  const key = msg.id || msg.cmd;
  const resolve = pending.get(key);
  if (resolve) {
    pending.delete(key);
    resolve(msg);
  }
});

/** Electron 外壳通过 preload 注入的推送通道 */
export function bindPush(channel) {
  if (!channel?.onPush) return;
  channel.onPush((msg) => dispatchPush(msg));
}

export function isHosted() {
  return Boolean(window.agentTeams?.invoke || window.chrome?.webview || window.__AT_BRIDGE__);
}

export function ask(cmd, payload = {}, timeout = 8000) {
  // ① Electron 外壳
  if (window.agentTeams?.invoke) {
    return window.agentTeams.invoke(cmd, payload).catch(() => null);
  }

  // ② WPF WebView2
  const wv = window.chrome?.webview;
  if (wv) {
    return new Promise((resolve) => {
      const id = cmd + "#" + ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, timeout);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      wv.postMessage({ cmd, id, ...payload });
    });
  }

  // ③ 浏览器直连本地 HTTP 桥
  const base = window.__AT_BRIDGE__;
  if (!base) return Promise.resolve(null);

  // 协议加固（2026-11-11）：{ rpcId, ok, value | error:{ code, message } }
  // 客户端统一转成老的 { data, error } 形状，调用点不用改。
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(timeout * 4, 20000));
  return fetch(base.url + "/cmd", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-AT-Token": base.token },
    body: JSON.stringify({ cmd, id: cmd + "#" + ++seq, ...payload }),
    signal: ctl.signal,
  })
    .then(async (r) => {
      let j = null;
      try {
        j = await r.json();
      } catch {
        return { cmd, data: null, error: "响应不是 JSON", code: "bad-response", id: "" };
      }
      if (j && j.ok) return { cmd, data: j.value, error: null, id: j.rpcId || "" };
      return {
        cmd,
        data: null,
        error: j?.error?.message || "HTTP " + r.status,
        code: j?.error?.code || "",
        id: j?.rpcId || "",
      };
    })
    .catch(() => null)
    .finally(() => clearTimeout(timer));
}

/**
 * /events WebSocket（2026-11-11，Step 2/3）
 * 一条连接承载多条逻辑流：thread / steps / live / pty。
 * 帧：server → ready / item{stream,seq,value} / error / end；client → open / item / resize / cancel。
 * 断线指数退避重连，重连后把所有流重新 open 一遍。
 */
export function connectEvents(gid, handlers = {}) {
  const base = window.__AT_BRIDGE__;
  const streams = handlers.streams || ["thread", "steps"];
  const wsUrl =
    (base ? String(base.url).replace(/^http/, "ws").replace(/\/$/, "") : "ws://127.0.0.1:47822") +
    "/events" +
    (gid ? "?gid=" + encodeURIComponent(gid) : "");
  let ws = null;
  let closed = false;
  let retry = 0;
  const seqs = {};

  const send = (obj) => {
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
    } catch {
      /* ignore */
    }
  };

  const open = () => {
    if (closed) return;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      return;
    }
    ws.onopen = () => {
      retry = 0;
      // PTY 需要 cwd/cols/rows/shell，由 onOpen 里的 ptyOpen() 发；
      // 这里不能再提前发裸 open，否则会同时创建两个 shell。
      for (const s of streams) {
        if (s !== "pty") send({ type: "open", stream: s, gid, seq: seqs[s] || 0 });
      }
      if (handlers.onOpen) handlers.onOpen();
    };
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "ready") return;
      if (m.type === "error") {
        if (handlers.onError) handlers.onError(m);
        return;
      }
      if (m.type === "end") {
        if (m.stream === "pty" && handlers.onPtyEnd) handlers.onPtyEnd();
        return;
      }
      if (m.type !== "item") return;
      const s = m.stream;
      if (s === "thread" && handlers.onThread && m.value) handlers.onThread(m.value);
      else if (s === "steps" && handlers.onSteps && m.value) handlers.onSteps(m.value);
      // live：150ms 的运行时增量（流式正文 / 推理 / 后台 job 输出），只合并、不全量刷新
      else if (s === "live" && handlers.onLive && m.value) handlers.onLive(m.value);
      else if (s === "pty" && handlers.onPty && m.value) handlers.onPty(m.value);
      if (typeof m.seq === "number") seqs[s] = m.seq;
    };
    ws.onclose = () => {
      if (closed) return;
      retry += 1;
      setTimeout(open, Math.min(15000, 500 * 2 ** Math.min(retry, 5)));
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
  };

  open();
  return {
    close() {
      closed = true;
      try {
        ws && ws.close();
      } catch {
        /* ignore */
      }
    },
    ptyOpen(opts = {}) {
      send({
        type: "open",
        stream: "pty",
        cwd: opts.cwd || "",
        cols: opts.cols || 100,
        rows: opts.rows || 30,
        shell: opts.shell || "powershell",
      });
    },
    ptyWrite(data) {
      send({ type: "item", stream: "pty", value: { data: String(data ?? "") } });
    },
    ptyResize(cols, rows) {
      send({ type: "resize", stream: "pty", cols, rows });
    },
  };
}
