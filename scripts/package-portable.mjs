#!/usr/bin/env node
/**
 * 生成自包含便携目录（不依赖 electron-builder）。
 *
 * 目标：新电脑不需要装 DSH / Node / 项目源码，双击 start.cmd 就能起。
 *
 * 用法：
 *   node scripts/package-portable.mjs --dry-run
 *   node scripts/package-portable.mjs --out dist/AgentTeams-portable
 *   node scripts/package-portable.mjs --out dist/AgentTeams-portable --lite   # 不带 Java 语言服务
 *
 * 目录（ROOT = app/，与 electron/lsp-host.js 的 ROOT 对齐）：
 *   runtime/                 Electron runtime
 *   app/electron/            main.js + preload.js + lsp/dap-host + editors + env-refresh + ui + rail
 *   app/backend-ts/          TS 后端（import '../../engine/...' → app/engine/）
 *   app/engine/              DSH 引擎（含 node_modules，排除测试缓存）
 *   app/vendor/node/node.exe 随包 Node
 *   app/Release/data/agentteams.db  可写数据库种子
 *   app/.run/ls/…            Java 语言服务（jdtls131 + node_modules）与 JDK（--lite 时不带）
 *   start.cmd
 *
 * 2026-12-25 修：原来这个脚本只复制 main.js + preload.js + ui + backend-ts + node.exe + 种子库，
 * 漏掉 engine/（后端 import '../../engine/...' 全部断链 → 没有 AI 后端）、rail/（独立原生悬浮窗），
 * 以及 main.js require 的 lsp-host.js / dap-host.js / editors.js / env-refresh.js —— 产出的便携版是坏的。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const force = args.includes('--force')
const lite = args.includes('--lite')
const outArg = args.find((a) => a.startsWith('--out='))?.slice(6) || 'dist/AgentTeams-portable'
const root = resolve(process.cwd())
const out = resolve(root, outArg)

/** main.js require 到的同目录模块 —— 少一个就起不来。 */
const MAIN_MODULES = ['main.js', 'preload.js', 'lsp-host.js', 'dap-host.js', 'editors.js', 'env-refresh.js']

const req = [
  ['electron runtime', 'electron/node_modules/electron/dist/electron.exe'],
  ['main.js', 'electron/main.js'],
  ['preload.js', 'electron/preload.js'],
  ['ui', 'electron/ui/index.html'],
  ['rail', 'electron/rail/rail.html'],
  ['backend-ts', 'backend-ts/server.ts'],
  ['engine', 'engine/cordis/lib/index.js'],
  ['engine node_modules', 'engine/node_modules'],
  ['node', 'vendor/node/node.exe'],
  ['seed db', 'Release/data/agentteams.db'],
]
const missing = req.filter(([, p]) => !existsSync(join(root, p)))
if (missing.length) {
  console.error('缺少打包输入：')
  for (const [name, p] of missing) console.error(` - ${name}: ${p}`)
  process.exit(1)
}
console.log(`输出目录：${out}`)
console.log(`模式：${lite ? '精简（不含 Java 语言服务）' : '完整'}`)
console.log('输入检查通过。')
if (dry) {
  for (const [name, p] of req) console.log(`  ✓ ${name}: ${p}`)
  process.exit(0)
}
if (existsSync(out) && !force) {
  console.error('输出目录已存在；加 --force 覆盖。')
  process.exit(1)
}
mkdirSync(out, { recursive: true })

/** 引擎目录里的垃圾：vitest 缓存 / source map —— 不该进分发包。 */
const JUNK = ['.vitest-cache', '.vite']
function engineFilter(src) {
  const base = src.split(/[\\/]/).pop()
  if (JUNK.includes(base)) return false
  if (base.endsWith('.map')) return false
  return true
}

function copy(from, to, opts = {}) {
  const src = join(root, from)
  const dst = join(out, to)
  mkdirSync(dst.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
  cpSync(src, dst, { recursive: true, force: true, ...opts })
  console.log('复制', from, '→', to)
}

copy('electron/node_modules/electron/dist', 'runtime')
for (const m of MAIN_MODULES) copy(`electron/${m}`, `app/electron/${m}`)
copy('electron/package.json', 'app/electron/package.json')
copy('electron/ui', 'app/electron/ui')
copy('electron/rail', 'app/electron/rail')
copy('backend-ts', 'app/backend-ts', { filter: (s) => !s.endsWith('.map') })
copy('engine', 'app/engine', { filter: engineFilter })
mkdirSync(join(out, 'app', 'vendor', 'node'), { recursive: true })
cpSync(join(root, 'vendor/node/node.exe'), join(out, 'app/vendor/node/node.exe'))
mkdirSync(join(out, 'app', 'Release', 'data'), { recursive: true })
cpSync(join(root, 'Release/data/agentteams.db'), join(out, 'app/Release/data/agentteams.db'))

if (!lite) {
  // lsp-host.js 在开发/未打包态按 ROOT/.run/ls 与 ROOT/.run/jdk21 找语言服务器
  copy('.run/ls/jdtls131', 'app/.run/ls/jdtls131')
  copy('.run/ls/node_modules', 'app/.run/ls/node_modules', { filter: engineFilter })
  copy('.run/jdk21', 'app/.run/jdk21')
} else {
  console.log('跳过 Java 语言服务（--lite）：Java 项目的 LSP 补全将不可用')
}

const cmd = [
  '@echo off',
  'setlocal',
  'cd /d "%~dp0"',
  'set "ELECTRON_RUN_AS_NODE="',
  'set "AGENTTEAMS_RUNTIME_DIR=%CD%\\runtime-data"',
  'if not exist "%AGENTTEAMS_RUNTIME_DIR%" mkdir "%AGENTTEAMS_RUNTIME_DIR%"',
  'start "" "runtime\\electron.exe" --no-sandbox --disable-gpu --disable-software-rasterizer "app\\electron"',
  '',
].join('\r\n')
writeFileSync(join(out, 'start.cmd'), cmd, 'utf8')

function sizeOf(dir) {
  let n = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) n += sizeOf(p)
    else try { n += statSync(p).size } catch { /* ignore */ }
  }
  return n
}
console.log(`完成：${out}`)
console.log(`大小：${(sizeOf(out) / 1024 / 1024).toFixed(1)} MB`)
console.log('启动：双击 start.cmd')
