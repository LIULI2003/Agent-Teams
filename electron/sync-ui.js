// 把 ui-react/dist 同步到 electron/ui（Electron 窗口加载的就是这份静态拷贝）。
// 用法：ui-react 目录下 `npm run build:electron`；跑完后 Electron 的 ui 监视器会自动刷新窗口。
const fs = require("fs");
const path = require("path");

const src = path.join(__dirname, "..", "ui-react", "dist");
const dst = path.join(__dirname, "ui");

if (!fs.existsSync(path.join(src, "index.html"))) {
  console.error("[sync-ui] 找不到 " + src + "，请先 npm run build");
  process.exit(1);
}

fs.rmSync(path.join(dst, "assets"), { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log("[sync-ui] ui-react/dist -> electron/ui 同步完成");
