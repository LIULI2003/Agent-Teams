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

  return fetch(base.url + "/cmd", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-AT-Token": base.token },
    body: JSON.stringify({ cmd, id: cmd + "#" + ++seq, ...payload }),
  })
    .then((r) => r.json())
    .catch(() => null);
}
