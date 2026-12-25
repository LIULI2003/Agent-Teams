/**
 * 分发包内容守卫（2026-12-25）
 *
 * 用法：node backend-ts/verify-package-filters.mjs
 *
 * 起因：第一次打 Windows 便携版，打出来的 zip 是 **664.6MB**（解包 1,693.9MB）。
 * 拆开看，里面有三类不该进去的东西：
 *
 *   1. `engine/node_modules/.vitest-cache` —— **256.4MB**，是跑 vitest 时留下的测试缓存。
 *      打包规则写的是 `from: ../engine/node_modules` 加一条"全收"的通配过滤，
 *      于是测试缓存、source map（42.7MB）全被扫进分发包 —— 这是配置疏漏，不是功能依赖。
 *   2. `scripts/package-portable.mjs` 产出的便携版是**坏的**：它只复制 main.js / preload.js /
 *      ui / backend-ts / node.exe / 种子库，漏掉 `engine/`（后端 import ../../engine/... 全部断链
 *      → 没有 AI 后端）、`rail/`（独立原生悬浮窗），以及 main.js require 到的
 *      lsp-host.js / dap-host.js / editors.js / env-refresh.js。
 *   3. Java 语言服务链（`.run/ls/jdtls131` + `.run/jdk21` + `.run/ls/node_modules`）**389MB**，
 *      只有 Java 项目的 LSP 补全用得上 —— 不是垃圾，是可选功能，所以做成 `--lite` 档。
 *
 * 这道防线守：
 *   · 打包规则不再把测试缓存 / source map 扫进包；
 *   · `../engine` 与 `../engine/node_modules` 不再重复拷同一份；
 *   · 便携版脚本把 engine / rail / 主进程模块都带上（不会再产出坏包）；
 *   · 精简版入口存在，且只砍 Java LS、不砍别的。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const exists = (p) => fs.existsSync(path.join(ROOT, p))

/* ── 1. electron-builder 的资源规则 ───────────────────────────────────── */
const pkg = JSON.parse(read('electron/package.json'))
const extra = pkg.build?.extraResources ?? []
const byFrom = (frag) => extra.find((r) => (r.from ?? '').includes(frag))

const nmRule = byFrom('engine/node_modules')
check('engine/node_modules 的打包规则在', !!nmRule)
if (nmRule) {
  const f = nmRule.filter ?? []
  check('排除了 vitest 测试缓存（256MB 级的垃圾）', f.includes('!**/.vitest-cache/**'), f.join(' '))
  check('排除了 source map（42MB 级的垃圾）', f.includes('!**/*.map'), f.join(' '))
}

const engineRule = extra.find((r) => r.from === '../engine')
check('engine 源码目录的打包规则在', !!engineRule)
if (engineRule) {
  const f = engineRule.filter ?? []
  check('engine 源码那条不重复拷 node_modules（否则同一份拷两遍）', f.includes('!**/node_modules/**'), f.join(' '))
}

/* ── 2. 必须进包的东西（曾经漏过） ───────────────────────────────────── */
const files = pkg.build?.files ?? []
check('build.files 带上 rail/（独立原生悬浮窗）', files.includes('rail/**'), files.join(' '))
check('build.files 带上 icon/（应用图标）', files.includes('icon/**'), files.join(' '))
check('electron-builder 的 win.icon 指对了', pkg.build?.win?.icon === 'icon/icon.ico', String(pkg.build?.win?.icon))

/* ── 3. 便携版脚本不能产出坏包 ───────────────────────────────────────── */
check('便携版脚本在', exists('scripts/package-portable.mjs'))
if (exists('scripts/package-portable.mjs')) {
  const src = read('scripts/package-portable.mjs')
  check('便携版带上 engine/（后端 import ../../engine 的落点）', src.includes("copy('engine', 'app/engine'"))
  check('便携版带上 rail/（悬浮窗）', src.includes("copy('electron/rail', 'app/electron/rail')"))
  for (const m of ['lsp-host.js', 'dap-host.js', 'editors.js', 'env-refresh.js']) {
    check(`便携版带上 ${m}（main.js require 的同目录模块）`, src.includes(m))
  }
  check('便携版排除测试缓存', src.includes('.vitest-cache'))
  check('便携版的语言服务路径与 lsp-host.js 对齐（ROOT/.run/ls）', src.includes('app/.run/ls/jdtls131'))
  check('便携版的 JDK 路径与 lsp-host.js 对齐（ROOT/.run/jdk21）', src.includes('app/.run/jdk21'))
}

/* ── 4. 精简版入口 ───────────────────────────────────────────────────── */
check('build-short.mjs 在', exists('electron/build-short.mjs'))
if (exists('electron/build-short.mjs')) {
  const src = read('electron/build-short.mjs')
  check('build-short.mjs 支持 --lite', src.includes('"--lite"'))
  check('--lite 只砍 .run/ 那几条（Java LS）', src.includes('\\.run'))
  check('精简版用独立产物目录（不覆盖标准版）', src.includes('out-lite'))
}
check(
  'electron/package.json 有 pack:lite 入口',
  String(pkg.scripts?.['pack:lite'] ?? '').includes('--lite'),
  String(pkg.scripts?.['pack:lite']),
)

console.log(`\n${failures === 0 ? '分发包内容守卫通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
