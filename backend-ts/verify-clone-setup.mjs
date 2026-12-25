/**
 * 克隆后可运行 守卫（2026-12-25）
 *
 * 用法：node backend-ts/verify-clone-setup.mjs
 *
 * 起因：2026-12-25 把仓库克隆到干净目录实测，后端起不来：
 *   Error [ERR_MODULE_NOT_FOUND]: Cannot find module
 *     .../engine/identity-anonymous-user-id/lib/index.js
 * 因为仓库只提交源码 —— 这五类运行时目录都被 .gitignore 掉：
 *   · node_modules（backend-ts / ui-react / engine / electron 四处）
 *   · engine/*\/lib（node engine/build.mjs 的编译产物）
 *   · Release/data/agentteams.db（库，靠 backend-ts/init-db.mjs 建）
 *   · electron/ui（ui-react 的构建产物）
 *   · engine 的 67 个第三方依赖 —— 以前 engine/package.json 里**一条 dependencies 都没有**，
 *     engine/node_modules 是上游 pnpm workspace 的产物，克隆后根本装不回来
 *     （engine 还有 227 个包互相按 @deepseek-ai/* 裸包名 import，这些是本地别名，不是 npm 包）
 *
 * 这道防线守：克隆后有一条命令把这些补齐（scripts/setup-from-clone.mjs）。
 *   · 脚本在，且 6 件事都覆盖（Node 版本 / npm install ×4 / 别名 / engine 编译 / 建库 / 前端构建）
 *   · engine/package.json 有 dependencies（版本锁死），且包含运行时真需要的包
 *   · README 的「从克隆到运行」一节把这条命令写出来了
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

/* ── 1. setup 脚本 ─────────────────────────────────────────────────────── */
const setupPath = 'scripts/setup-from-clone.mjs'
check('scripts/setup-from-clone.mjs 在', exists(setupPath))
if (exists(setupPath)) {
  const s = read(setupPath)
  check('检查 Node 版本 >= 24（--experimental-strip-types 与 node:sqlite 要）', s.includes('process.versions.node') && s.includes('24'))
  for (const dir of ['backend-ts', 'ui-react', 'engine', 'electron']) {
    check(`npm install 覆盖 ${dir}`, s.includes(`'${dir}'`), `没看到 ${dir}`)
  }
  check('建 engine 的 @deepseek-ai/* 别名（junction；227 个包按裸包名互相 import）', s.includes('junction') && s.includes('@deepseek-ai'))
  check('调 engine/build.mjs 编译引擎', s.includes('engine/build.mjs'))
  check('调 backend-ts/init-db.mjs 建库', s.includes('init-db.mjs'))
  check('跑 ui-react 的 build:electron 构建前端', s.includes('build:electron'))
  check('有 --skip-electron（只跑后端 / 用例不下载 Electron）', s.includes('--skip-electron'))
}

/* ── 2. engine 依赖清单 ────────────────────────────────────────────────── */
check('engine/package.json 在', exists('engine/package.json'))
if (exists('engine/package.json')) {
  let pkg = null
  try {
    pkg = JSON.parse(read('engine/package.json'))
  } catch {
    /* ignore */
  }
  check('engine/package.json 是合法 JSON', !!pkg)
  const deps = pkg?.dependencies ?? {}
  const names = Object.keys(deps)
  check('engine/package.json 有 dependencies（以前一条都没有 → 克隆后装不回来）', names.length >= 50, `${names.length} 条`)
  check('engine 包 type=module（Node 直接跑 lib 的 ESM）', pkg?.type === 'module', String(pkg?.type))
  // 版本锁死：range 会让「克隆时装的」跟「本地跑通的」不是同一个东西
  const ranged = names.filter((n) => !/^\d+\.\d+\.\d+/.test(String(deps[n])))
  check('engine 依赖版本锁死（不带 ^ / ~）', ranged.length === 0, ranged.slice(0, 5).join(', '))
  for (const need of ['zod', 'semver', 'eventsource-parser', 'undici', 'ws', '@deepseek-ai/cordis', '@deepseek-ai/node-addon-system', '@earendil-works/pi-ai']) {
    check(`engine 依赖里有 ${need}（engine lib 真的 import 它）`, !!deps[need], '没在 dependencies 里')
  }
}

/* ── 3. .gitignore 别把要用的文件忽略掉（2026-12-25 踩过） ────────────── */
{
  const lines = read('.gitignore').split('\n').map((l) => l.trim())
  check(
    '.gitignore 的 vendor 是根锚定 /vendor/（不锚定会连 ui-react/src/vendor 一起忽略 → 克隆后前端构建报 Could not resolve "./vendor/xterm/xterm.mjs"）',
    lines.includes('/vendor/') && !lines.includes('vendor/'),
    '写成了不锚定的 vendor/',
  )
  check('ui-react/src/vendor/xterm/xterm.mjs 在（pty 页用的 xterm 打包文件，构建要）', exists('ui-react/src/vendor/xterm/xterm.mjs'))
  check('ui-react/src/vendor/vial-core.js 在', exists('ui-react/src/vendor/vial-core.js'))
}

/* ── 4. ui-react 的依赖清单要覆盖源码真正 import 的包（2026-12-25 克隆实测） ── */
{
  let ui = null
  try {
    ui = JSON.parse(read('ui-react/package.json'))
  } catch {
    /* ignore */
  }
  const deps = { ...(ui?.dependencies ?? {}), ...(ui?.devDependencies ?? {}) }
  check('ui-react/package.json 是合法 JSON', !!ui)
  for (const need of ['clsx', 'shiki', 'katex', 'simple-icons', 'mdast-util-from-markdown', 'micromark-extension-gfm']) {
    check(
      `ui-react 声明了 ${need}（源码真的 import 它）`,
      !!deps[need],
      '没在 dependencies 里 → 克隆后 vite 构建报 Rollup failed to resolve',
    )
  }
}

/* ── 5. README 写清这条命令 ────────────────────────────────────────────── */
{
  const t = read('README.md')
  check('README 有「从克隆到运行」一节', t.includes('## 从克隆到运行'))
  check('README 写出了 node scripts/setup-from-clone.mjs', t.includes('node scripts/setup-from-clone.mjs'))
}

console.log(`\n${failures === 0 ? '克隆后可运行守卫通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
