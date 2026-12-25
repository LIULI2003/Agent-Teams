/**
 * 应用图标守卫（2026-12-25）
 *
 * 用法：node backend-ts/verify-electron-icon.mjs
 *
 * 起因：项目**没有自己的图标**。三件事叠在一起：
 *   1. electron/icon/icon.svg 是本项目画的那版（墨色 squircle + 三根信号柱），
 *      但 PNG/ICO 还停在早期那版借来的 Orca 三角标（蓝点那张）—— 两边不是一回事；
 *   2. electron/package.json 的 build.files 里**没有 icon/**，
 *      打包出来的应用根本没有图标文件，任务栏 / Alt-Tab 落回 Electron 默认图标；
 *   3. 窗口标题栏里也没有任何标记，界面上看不出这是哪个应用。
 *
 * 这道防线守四件事：
 *   · 资产齐备：icon.svg + 各尺寸 PNG + icon.ico 都在，ICO 里确实带着那几档尺寸；
 *   · 接线：main.js 的窗口图标指向 icon/icon.ico；
 *   · 打包：build.files 带得上 icon/，build.win.icon 指对了；
 *   · 界面：标题栏画着那枚标记，且跟 SVG 同一套形（三根柱子）。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const ICON_DIR = path.join(ROOT, 'electron', 'icon')
const read = (p) => fs.readFileSync(p, 'utf8')
const exists = (p) => fs.existsSync(p)

/* ── 1. 资产齐备 ──────────────────────────────────────────────────────── */
const svgPath = path.join(ICON_DIR, 'icon.svg')
check('icon.svg 在（矢量源）', exists(svgPath))
const svg = exists(svgPath) ? read(svgPath) : ''
const svgBars = (svg.match(/<rect[^>]*rx="66"/g) || []).length
check('icon.svg 是本项目那枚标记（白牌 + 三根信号柱）', svg.includes('rx="208"') && svgBars === 3, `柱子 ${svgBars} 根`)

const SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024]
const missing = SIZES.filter((s) => !exists(path.join(ICON_DIR, `icon-${s}.png`)))
check('各尺寸 PNG 齐备', missing.length === 0, missing.join('/'))

const icoPath = path.join(ICON_DIR, 'icon.ico')
check('icon.ico 在（Windows 任务栏 / Alt-Tab 用它）', exists(icoPath))
if (exists(icoPath)) {
  const ico = fs.readFileSync(icoPath)
  const type = ico.readUInt16LE(2)
  const count = ico.readUInt16LE(4)
  const dims = []
  for (let i = 0; i < count; i++) {
    const w = ico.readUInt8(6 + i * 16)
    dims.push(w === 0 ? 256 : w)
  }
  check('icon.ico 是合法 ICO（type=1）', type === 1, `type=${type}`)
  check('icon.ico 里带着 16/32/48/64/128/256 六档', [16, 32, 48, 64, 128, 256].every((d) => dims.includes(d)), dims.join('/'))
}

/* ── 2. 生成器在，且 SVG 与位图同源 ──────────────────────────────────── */
const genPath = path.join(ICON_DIR, 'make-icon.mjs')
check('生成器 make-icon.mjs 在（SVG 与位图同源，改设计只改一处）', exists(genPath))
if (exists(genPath)) {
  const gen = read(genPath)
  check('生成器覆盖全部尺寸', SIZES.every((s) => gen.includes(String(s))))
  check('生成器是白牌设计（tile 底色白）', /TILE\s*=\s*\{[^}]*fill:\s*'#ffffff'/s.test(gen))
}

/* ── 3. 主进程接线 + 打包接线 ─────────────────────────────────────────── */
const mainSrc = read(path.join(ROOT, 'electron', 'main.js'))
check('main.js 的窗口图标指向 icon/icon.ico', /icon:\s*path\.join\(__dirname,\s*"icon",\s*"icon\.ico"\)/.test(mainSrc))

const pkg = JSON.parse(read(path.join(ROOT, 'electron', 'package.json')))
const files = pkg.build?.files || []
check('打包带上 icon/（以前漏了，打包版没有图标）', files.includes('icon/**'), files.join(' '))
check('electron-builder 的 win.icon 指对了', pkg.build?.win?.icon === 'icon/icon.ico', String(pkg.build?.win?.icon))

/* ── 4. 界面里那枚标记 ────────────────────────────────────────────────── */
const appJsx = read(path.join(ROOT, 'ui-react', 'src', 'main.jsx'))
check('标题栏画着应用标记（.win-mark）', appJsx.includes('className="win-mark"'))
const markRects = (appJsx.match(/<rect[^>]*rx="66"/g) || []).length
check('标题栏标记也是三根柱子（跟图标同一套形）', markRects === 3, `柱子 ${markRects} 根`)

console.log(`\n${failures === 0 ? '应用图标验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
