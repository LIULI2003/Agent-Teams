#!/usr/bin/env node
/**
 * 生成自包含便携目录（不依赖 electron-builder）。
 *
 * 目标：新电脑不需要装 DSH / Node / 项目源码，双击 start.cmd 就能起。
 *
 * 用法：
 *   node scripts/package-portable.mjs --dry-run
 *   node scripts/package-portable.mjs --out dist/AgentTeams-portable
 *
 * 目录：
 *   runtime/                 Electron runtime
 *   app/electron/            main.js + preload.js + ui
 *   app/backend-ts/          TS 后端
 *   app/vendor/deepseek-harness/
 *   app/vendor/node/node.exe
 *   app/Release/data/agentteams.db  可写数据库种子
 *   start.cmd
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const force = args.includes('--force')
const outArg = args.find((a) => a.startsWith('--out='))?.slice(6) || 'dist/AgentTeams-portable'
const root = resolve(process.cwd())
const out = resolve(root, outArg)

const req = [
  ['electron runtime', 'electron/node_modules/electron/dist/electron.exe'],
  ['main.js', 'electron/main.js'],
  ['preload.js', 'electron/preload.js'],
  ['ui', 'electron/ui/index.html'],
  ['backend-ts', 'backend-ts/server.ts'],
  ['dsh vendor', 'vendor/deepseek-harness'],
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

function copy(from, to) {
  const src = join(root, from)
  const dst = join(out, to)
  mkdirSync(dst.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
  cpSync(src, dst, { recursive: true, force: true })
  console.log('复制', from, '→', to)
}

/** vendor 里有 pnpm junction；cpSync 遇到绝对 junction 会失败，robocopy 跟随复制。 */
function copyVendor(from, to) {
  const src = join(root, from)
  const dst = join(out, to)
  mkdirSync(dst, { recursive: true })
  if (process.platform === 'win32') {
    const r = spawnSync(
      'robocopy',
      [src, dst, '/E', '/XJ', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'],
      { encoding: 'utf8', windowsHide: true, timeout: 30 * 60 * 1000 },
    )
    if ((r.status ?? 99) > 7) {
      console.error('robocopy 失败', r.status, (r.stdout || '').slice(-2000), (r.stderr || '').slice(-1000))
      process.exit(1)
    }
    console.log('复制', from, '→', to, '(robocopy)')
    return
  }
  copy(from, to)
}

/**
 * /XJ 会跳过 junction；pnpm 的 node_modules 几乎全靠 junction。
 * 复制完真实目录后，把源里的 reparse point 按相对位置重建到目标，
 * 指向目标内部对应的真实目录（不再指向旧电脑路径）。
 */
function restoreJunctions(srcRoot, dstRoot) {
  const links = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      let st
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        try {
          links.push({ path: p, target: readlinkSync(p) })
        } catch {
          /* ignore */
        }
        continue
      }
      if (st.isDirectory()) walk(p)
    }
  }
  walk(srcRoot)
  let made = 0
  let skipped = 0
  for (const l of links) {
    const target = resolve(dirname(l.path), l.target)
    const relTarget = relative(srcRoot, target)
    if (relTarget.startsWith('..') || relTarget === '') {
      skipped += 1
      continue
    }
    const dstTarget = join(dstRoot, relTarget)
    if (!existsSync(dstTarget)) {
      skipped += 1
      continue
    }
    const dstLink = join(dstRoot, relative(srcRoot, l.path))
    try {
      mkdirSync(dirname(dstLink), { recursive: true })
      if (!existsSync(dstLink)) {
        symlinkSync(dstTarget, dstLink, 'junction')
        made += 1
      }
    } catch (e) {
      console.warn('junction 重建失败', relative(dstRoot, dstLink), String(e).slice(0, 120))
      skipped += 1
    }
  }
  console.log(`重建 junction：${made} 个，跳过 ${skipped} 个`)
}

copy('electron/node_modules/electron/dist', 'runtime')
copy('electron/main.js', 'app/electron/main.js')
copy('electron/preload.js', 'app/electron/preload.js')
copy('electron/package.json', 'app/electron/package.json')
copy('electron/ui', 'app/electron/ui')
copy('backend-ts', 'app/backend-ts')
copyVendor('vendor/deepseek-harness', 'app/vendor/deepseek-harness')
restoreJunctions(join(root, 'vendor/deepseek-harness'), join(out, 'app/vendor/deepseek-harness'))
mkdirSync(join(out, 'app', 'vendor', 'node'), { recursive: true })
cpSync(join(root, 'vendor/node/node.exe'), join(out, 'app/vendor/node/node.exe'))
mkdirSync(join(out, 'app', 'Release', 'data'), { recursive: true })
cpSync(join(root, 'Release/data/agentteams.db'), join(out, 'app/Release/data/agentteams.db'))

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
