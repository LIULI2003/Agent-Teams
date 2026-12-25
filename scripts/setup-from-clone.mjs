#!/usr/bin/env node
/**
 * 从克隆到能跑 —— 一条命令装齐依赖、编译引擎、建库、构建前端。
 *
 * 用法：
 *   node scripts/setup-from-clone.mjs
 *   node scripts/setup-from-clone.mjs --skip-electron   # 只跑后端 / 用例，不下载 Electron
 *   node scripts/setup-from-clone.mjs --skip-install    # 依赖已装过，只补别名 + 编译 + 建库 + 构建
 *
 * 为什么需要它：仓库里 `.gitignore` 掉的运行时目录有 5 类 ——
 *   node_modules（4 处）、engine/*\/lib（engine 的编译产物）、Release/data/agentteams.db（库）、
 *   electron/ui（前端构建产物）、engine/node_modules 里的 @deepseek-ai/* 别名（engine 有 227 个包，
 *   互相按裸包名 import；以前那份是从上游 pnpm workspace 装出来的，仓库里没有）。
 * 这个脚本把这 5 类一次补齐。
 *
 * 顺序有讲究：
 *   - engine/build.mjs 用 ui-react 的 esbuild → 先装 ui-react
 *   - engine 的别名要在 npm install 之后建（npm 可能已经装了同名的 @deepseek-ai/cordis）
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const skipElectron = args.includes('--skip-electron')
const skipInstall = args.includes('--skip-install')

let stepNo = 0
const TOTAL = skipInstall ? 4 : 8
const step = (title) => console.log(`\n[${++stepNo}/${TOTAL}] ${title}`)
const ok = (msg) => console.log(`  ✓ ${msg}`)
const warn = (msg) => console.log(`  ! ${msg}`)

/* ── Node 版本（--experimental-strip-types 与 node:sqlite 要 24+） ────── */
const major = Number(process.versions.node.split('.')[0])
if (major < 24) {
  console.error(`需要 Node.js 24 及以上（当前 ${process.versions.node}）。`)
  console.error('本项目的后端直接用 --experimental-strip-types 跑 .ts，并且依赖内置的 node:sqlite。')
  process.exit(1)
}
console.log(`Node ${process.versions.node} ✓`)

/** 跑一条命令，失败就退出。 */
function run(cmd, cwd, label) {
  console.log(`  $ ${cmd}   (${path.relative(ROOT, cwd) || '.'})`)
  const r = spawnSync(cmd, { cwd, stdio: 'inherit', shell: true })
  if (r.status !== 0) {
    console.error(`\n✗ ${label} 失败（退出码 ${r.status}）`)
    process.exit(r.status || 1)
  }
}

/* ── 依赖：backend-ts / ui-react / engine / electron ──────────────────── */
if (skipInstall) {
  step('跳过依赖安装（--skip-install）')
} else {
  step('安装依赖（backend-ts）')
  run('npm install --no-audit --no-fund', path.join(ROOT, 'backend-ts'), 'backend-ts 依赖')

  step('安装依赖（ui-react）')
  run('npm install --no-audit --no-fund', path.join(ROOT, 'ui-react'), 'ui-react 依赖')

  step('安装依赖（engine）')
  run('npm install --no-audit --no-fund', path.join(ROOT, 'engine'), 'engine 依赖')

  step('安装依赖（electron）')
  if (skipElectron) {
    warn('跳过（--skip-electron）：不能开窗口，但后端 / 用例照常能跑')
  } else {
    run('npm install --no-audit --no-fund', path.join(ROOT, 'electron'), 'electron 依赖')
  }
}

/* ── 给 engine 的 227 个本地包建 @deepseek-ai/* 别名（junction） ──────── */
step('建立 engine 的 @deepseek-ai/* 本地别名')
{
  const engineDir = path.join(ROOT, 'engine')
  const nm = path.join(engineDir, 'node_modules')
  fs.mkdirSync(nm, { recursive: true })
  let made = 0
  let kept = 0
  for (const d of fs.readdirSync(engineDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const pj = path.join(engineDir, d.name, 'package.json')
    if (!fs.existsSync(pj)) continue
    let name
    try {
      name = JSON.parse(fs.readFileSync(pj, 'utf8')).name
    } catch {
      continue
    }
    if (!name) continue
    const linkPath = path.join(nm, ...name.split('/'))
    if (fs.existsSync(linkPath)) {
      kept++
      continue
    }
    fs.mkdirSync(path.dirname(linkPath), { recursive: true })
    fs.symlinkSync(path.join(engineDir, d.name), linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    made++
  }
  ok(`新建 ${made} 个别名，已有 ${kept} 个（engine 的包互相按 @deepseek-ai/* 裸名 import）`)
}

/* ── 编译 engine（engine/*\/lib 是 gitignored 的产物） ────────────────── */
step('编译 engine（node engine/build.mjs）')
run(`"${process.execPath}" engine/build.mjs`, ROOT, 'engine 编译')

/* ── 建库（Release/data/agentteams.db 是 gitignored 的） ─────────────── */
step('建库（node backend-ts/init-db.mjs）')
{
  const db = path.join(ROOT, 'Release', 'data', 'agentteams.db')
  if (fs.existsSync(db)) {
    ok('Release/data/agentteams.db 已存在，跳过')
  } else {
    run(`"${process.execPath}" backend-ts/init-db.mjs`, ROOT, '建库')
  }
}

/* ── 构建前端（electron/ui 是 gitignored 的） ────────────────────────── */
step('构建前端并同步到 electron/ui')
run('npm run build:electron', path.join(ROOT, 'ui-react'), '前端构建')

/* ── 收尾 ─────────────────────────────────────────────────────────────── */
console.log('\n' + '─'.repeat(60))
if (skipElectron) {
  console.log('后端依赖、engine、数据库、前端都齐了（没装 Electron）。')
  console.log('跑用例：node backend-ts/verify-all.mjs --fast')
  console.log('要开窗口：cd electron && npm install，然后双击 启动应用.cmd')
} else {
  console.log('全部就绪。现在：')
  console.log('  双击 启动应用.cmd        （或 cd electron && npm start）')
  console.log('  改代码后热更新：scripts\\dev-hot-reload.cmd')
  console.log('  跑一遍自检：node backend-ts/verify-all.mjs --fast')
}
process.exit(0)
