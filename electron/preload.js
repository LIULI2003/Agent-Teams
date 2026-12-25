const { contextBridge, ipcRenderer } = require("electron");

// 暴露给 React：invoke 调后端，桥信息直接给渲染进程用（浏览器直连模式也会用到）
contextBridge.exposeInMainWorld("agentTeams", {
  // ★ 2026-11-22：内置浏览器标签靠它判断"当前是不是 Electron 环境"——
  //   只有 Electron 有 <webview>；浏览器里跑 dev 只能退回 iframe。
  isElectron: true,
  invoke: (cmd, payload) => ipcRenderer.invoke("at:invoke", cmd, payload),
  onPush: (fn) => {
    ipcRenderer.on("at:push", (_e, msg) => fn(msg));
  },
  // 无边框窗口控制：React 顶栏的最小化 / 最大化 / 关闭
  win: {
    minimize: () => ipcRenderer.invoke("win:min"),
    toggleMax: () => ipcRenderer.invoke("win:max"),
    state: () => ipcRenderer.invoke("win:state"),
    close: () => ipcRenderer.invoke("win:close"),
  },
  // 面板入口悬浮窗（独立原生小窗，electron/rail/）：动作上行 + 状态下行。
  // 浮窗里的按钮不直接改主窗口状态，而是把动作交给主进程转发给主窗口；
  // 主窗口再把「当前该高亮哪个页面」推回来。
  rail: {
    action: (name) => ipcRenderer.invoke("rail:action", name),
    setState: (state) => ipcRenderer.invoke("rail:state", state),
    onState: (fn) => ipcRenderer.on("rail:state", (_e, s) => fn(s || {})),
  },
  // 文件系统：选文件夹（返回真实绝对路径）、在资源管理器里显示、用默认程序打开
  // 用系统浏览器打开链接（dev server 地址）
  app: {
    openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
    restart: () => ipcRenderer.invoke("app:restart"),
  },
  fs: {
    pickFolder: () => ipcRenderer.invoke("fs:pickFolder"),
    reveal: (target) => ipcRenderer.invoke("fs:reveal", target),
  },
  // 外部编辑器：只给「选哪个」和「打开哪个路径」，命令由主进程白名单给（不拼命令行）；
  // choose = 主进程弹原生对话框挑一个 .exe，路径存在主进程侧，渲染进程只拿得到 id
  editor: {
    list: () => ipcRenderer.invoke("editor:list"),
    open: (id, target, opts) => ipcRenderer.invoke("editor:open", { id, target, ...(opts || {}) }),
    choose: () => ipcRenderer.invoke("editor:choose"),
  },
  // LSP：主进程起 tsserver/jdtls，端口经这里转交给页面主世界
  lsp: {
    connect: (payload) => ipcRenderer.invoke("lsp:connect", payload),
    report: (lang) => ipcRenderer.invoke("lsp:report", lang),
  },
  // DAP 调试器：主进程起调试适配器（debugpy / js-debug / delve…），端口经这里转交
  dap: {
    connect: (payload) => ipcRenderer.invoke("dap:connect", payload),
  },
});

// 主进程把 MessagePort 发到 preload；preload 再转交页面（contextIsolation 下
// 不能直接把 port 挂到 window 上，只能走 window.postMessage 的 transfer 列表）。
ipcRenderer.on("lsp:port", (event, info) => {
  const port = event.ports && event.ports[0];
  if (!port) return;
  window.postMessage({ __atLspPort: true, ...(info || {}) }, "*", [port]);
});

// DAP 端口同样走 postMessage 转交（带自己的标记，页面那边分开接）
ipcRenderer.on("dap:port", (event, info) => {
  const port = event.ports && event.ports[0];
  if (!port) return;
  window.postMessage({ __atDapPort: true, ...(info || {}) }, "*", [port]);
});
