// 前端热部署：改 ui-react/src → 自动重建 dist → 自动同步到 electron/ui
// Electron 的 main.js 已在监听 electron/ui，文件一变就 reload 窗口，所以界面自己就更新了，不用重启 app。
//
// 用法（由 scripts\dev-hot-reload.cmd 调用）：
//   node dev-ui.js <vite.js 路径>

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const here = __dirname;
const uiSrc = path.join(here, "..", "ui-react");
const uiDist = path.join(uiSrc, "dist");
const uiTarget = path.join(here, "ui");
const viteJs = process.argv[2] || path.join(uiSrc, "node_modules", "vite", "bin", "vite.js");

let building = false;
let pending = false;

function log() {
  const t = new Date().toTimeString().slice(0, 8);
  console.log("[" + t + "]", ...arguments);
}

function syncDist() {
  try {
    if (!fs.existsSync(path.join(uiDist, "index.html"))) return;
    fs.mkdirSync(uiTarget, { recursive: true });
    fs.rmSync(path.join(uiTarget, "assets"), { recursive: true, force: true });
    fs.cpSync(uiDist, uiTarget, { recursive: true });
    const js = fs.readdirSync(path.join(uiTarget, "assets")).find((f) => f.endsWith(".js"));
    log("已同步 electron/ui (" + (js || "?") + ") → Electron 会自动刷新窗口");
  } catch (e) {
    log("同步失败：", e.message);
  }
}

function build() {
  if (building) {
    pending = true;
    return;
  }
  building = true;
  const t0 = Date.now();
  const p = spawn(process.execPath, [viteJs, "build"], { cwd: uiSrc, windowsHide: true, stdio: "ignore" });
  p.on("exit", (code) => {
    building = false;
    if (code === 0) {
      log("构建完成 " + (Date.now() - t0) + "ms");
      syncDist();
    } else {
      log("构建失败 code=" + code);
    }
    if (pending) {
      pending = false;
      build();
    }
  });
}

// 初次构建一次，保证起点一致
build();

// 监听 src（只监听源码目录：之前监听整个 ui-react，build 写 dist 会反过来触发自己，形成构建死循环）
let timer = null;
const srcDir = path.join(uiSrc, "src");
try {
  fs.watch(srcDir, { recursive: true }, (event, file) => {
    if (!file) return;
    // dist / node_modules 里的产物改动不是源码变化，直接忽略
    if (/(^|[\\/])(dist|node_modules|\.vite)([\\/]|$)/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(build, 350);
  });
  log("热部署就绪：改 ui-react/src 里的文件，保存后 1~2 秒界面自动更新");
} catch (e) {
  log("监听 src 失败：", e.message);
}
