// 把 ui-react/dist 同步到 electron/ui（Electron 窗口加载的就是这份静态拷贝）。
// 用法：ui-react 目录下 `npm run build:electron`；跑完后 Electron 的 ui 监视器会自动刷新窗口。
//
// ★ 2026-11-27：不要先 rmSync(dst/assets) 再整体拷 —— 窗口正在运行时它持有
//   assets 里的文件句柄，rmSync 会 ENOTEMPTY，而且删完到拷贝之间窗口会短暂白屏。
//   现在改成「先覆盖新文件 → 再删 dist 里已不存在的旧文件」，并对单文件拷贝做重试。
const fs = require("fs");
const path = require("path");

const src = path.join(__dirname, "..", "ui-react", "dist");
const dst = path.join(__dirname, "ui");

if (!fs.existsSync(path.join(src, "index.html"))) {
  console.error("[sync-ui] 找不到 " + src + "，请先 npm run build");
  process.exit(1);
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
}

function copyFileWithRetry(from, to) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.copyFileSync(from, to);
      return;
    } catch (e) {
      if (attempt === 7) throw e;
      const until = Date.now() + 120;
      while (Date.now() < until) {
        // 同步短等：窗口 watcher 正在重载，给它一点时间释放句柄
      }
    }
  }
}

fs.mkdirSync(dst, { recursive: true });
fs.mkdirSync(path.join(dst, "assets"), { recursive: true });

const srcAssets = listFiles(path.join(src, "assets"));
const dstAssets = listFiles(path.join(dst, "assets"));
for (const name of srcAssets) {
  copyFileWithRetry(path.join(src, "assets", name), path.join(dst, "assets", name));
}
const keep = new Set(srcAssets);
for (const name of dstAssets) {
  if (keep.has(name)) continue;
  try {
    fs.rmSync(path.join(dst, "assets", name), { force: true });
  } catch {
    // 窗口还锁着旧文件：留着不致命，下次同步会再删
  }
}

// 根目录文件（index.html 等）也走覆盖，不删。
for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  copyFileWithRetry(path.join(src, entry.name), path.join(dst, entry.name));
}

console.log("[sync-ui] ui-react/dist -> electron/ui 同步完成");
