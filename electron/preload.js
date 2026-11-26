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
  // 文件系统：选文件夹（返回真实绝对路径）、在资源管理器里显示、用默认程序打开
  // 用系统浏览器打开链接（dev server 地址）
  app: {
    openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
  },
  fs: {
    pickFolder: () => ipcRenderer.invoke("fs:pickFolder"),
    reveal: (target) => ipcRenderer.invoke("fs:reveal", target),
  },
});
