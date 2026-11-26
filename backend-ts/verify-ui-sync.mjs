/**
 * UI 构建产物同步检查
 *
 * 用法：node backend-ts/verify-ui-sync.mjs
 *
 * 背景（审计原话）："3 份 UI 构建产物：`ui-react/dist`、`electron/ui`、`Release/ui`。
 * 当前 `Release/ui` 的 asset hash 已经和另外两份不一致（stale），靠手工 `sync-ui.js` 同步，迟早出错。"
 *
 * 现在只剩两份（`Release/ui` 已删），但它们仍然靠 `npm run build:electron` 手工同步：
 *   · `ui-react/dist`  —— vite 的输出
 *   · `electron/ui`    —— 前端真正加载的那份（由 `sync-ui.js` 从 dist 拷过去）
 *
 * 两份不一致 = **你改了前端、构建了，但界面跑的还是旧的**。这种错最难发现，
 * 因为构建日志是成功的。
 *
 * 检查：两份的 `assets/` 文件名集合必须完全一致；`index.html` 必须指向同一批 hash。
 * 任一份不存在时跳过（比如刚 clone、没构建过）。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const DIST = path.join(ROOT, 'ui-react/dist')
const UI = path.join(ROOT, 'electron/ui')

if (!fs.existsSync(DIST)) {
  console.log('跳过：没有 ui-react/dist（先跑 npm run build:electron）')
  process.exit(0)
}
if (!fs.existsSync(UI)) {
  console.log('跳过：没有 electron/ui（先跑 npm run build:electron）')
  process.exit(0)
}

const assetsOf = (dir) => {
  const p = path.join(dir, 'assets')
  if (!fs.existsSync(p)) return new Set()
  return new Set(fs.readdirSync(p).filter((f) => fs.statSync(path.join(p, f)).isFile()))
}

const distAssets = assetsOf(DIST)
const uiAssets = assetsOf(UI)
check('两份都有 assets', distAssets.size > 0 && uiAssets.size > 0, `dist ${distAssets.size} / electron/ui ${uiAssets.size}`)

const onlyDist = [...distAssets].filter((f) => !uiAssets.has(f)).sort()
const onlyUi = [...uiAssets].filter((f) => !distAssets.has(f)).sort()
check('electron/ui 没有落后于 dist（dist 里的文件都在）', onlyDist.length === 0, `\n    只在 dist：${onlyDist.slice(0, 6).join(', ')}`)
check('electron/ui 没有多余旧文件（dist 里已没有）', onlyUi.length === 0, `\n    只在 electron/ui：${onlyUi.slice(0, 6).join(', ')}`)

// index.html 指向的脚本必须两边一致
const indexOf = (dir) => {
  const p = path.join(dir, 'index.html')
  if (!fs.existsSync(p)) return null
  const html = fs.readFileSync(p, 'utf8')
  return [...html.matchAll(/assets\/([A-Za-z0-9._-]+\.js)/g)].map((m) => m[1]).sort().join(',')
}
const iDist = indexOf(DIST)
const iUi = indexOf(UI)
check('两份 index.html 引用同一批脚本', iDist !== null && iDist === iUi, `dist=${iDist} / ui=${iUi}`)

console.log(`\nassets：dist ${distAssets.size} 个 / electron/ui ${uiAssets.size} 个`)
console.log(`${failures === 0 ? 'UI 构建产物同步检查通过' : `${failures} 项失败 —— 跑 cd ui-react && npm run build:electron`}`)
process.exitCode = failures === 0 ? 0 : 1
