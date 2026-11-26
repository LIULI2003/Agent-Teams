/**
 * vendor/ 资产守卫
 *
 * 用法：node backend-ts/verify-vendor-assets.mjs
 *
 * 背景（2026-11-25 更正）：之前几份文档都写"`vendor/` 2.56GB 已无引用、可整删" —— **错了**。
 * 实测这个目录里混着两样东西：
 *
 *   · `vendor/node/node.exe`（87MB）—— **必须保留**：`capability/lsp.ts` 用它起 LSP，
 *     `electron/package.json` 打包时要拷它；
 *   · `vendor/deepseek-harness/`（2.50GB / 14 万文件）—— 旧 DSH 副本（2026-11-26 已删）。
 *
 * 2026-11-26 事故：删掉 `vendor/deepseek-harness` 后，`engine/node_modules` 里 **33 个 pnpm junction
 * 指向它**，14 个 DSH 用例当场红 —— 源码 grep 完全看不见这种依赖。已用 npm 同版本重装修复，
 * 并把"链接目标必须存在"加进本守卫。
 *
 * 这条守卫做三件事：
 *   1. 必需的 `vendor/node/node.exe` 必须在（有人手滑整删就会红）；
 *   2. 代码里**不许**再出现对 `vendor/deepseek-harness` 的引用；
 *   3. `engine/node_modules` 里的符号链接/junction 目标必须都存在（悬空 = 删了别的东西的依赖）。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')

// ── 1) 必需资产 ──
const nodeExe = path.join(ROOT, 'vendor/node/node.exe')
const hasNode = fs.existsSync(nodeExe)
check('vendor/node/node.exe 在（LSP + 打包要用）', hasNode, '缺了它 LSP 起不来、打包会缺文件')
if (hasNode) {
  const mb = fs.statSync(nodeExe).size / 1024 / 1024
  check(`node.exe 大小合理（${mb.toFixed(1)} MB）`, mb > 20, '文件疑似损坏/被替换')
}

// ── 2) 引用检查 ──
const SKIP = new Set(['node_modules', 'dist', 'vendor', 'engine', '.run', 'ui', 'assets'])
const files = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(p)
    } else if (/\.(ts|tsx|js|jsx|mjs|json)$/.test(e.name)) files.push(p)
  }
}
for (const d of ['backend-ts', 'ui-react/src', 'electron']) {
  const abs = path.join(ROOT, d)
  if (fs.existsSync(abs)) walk(abs)
}

const refsHarness = []
const refsNode = []
const SELF = path.resolve(import.meta.filename)
for (const f of files) {
  if (f === SELF) continue // 本文件的注释里提到了这些路径，跳过自己
  const t = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f)
  if (/vendor[\\/]deepseek-harness/.test(t)) refsHarness.push(rel)
  if (/vendor[\\/]node/.test(t)) refsNode.push(rel)
}

check('没有代码引用 vendor/deepseek-harness（删它的前提）', refsHarness.length === 0, refsHarness.join(', '))
check('确实有代码引用 vendor/node（保留它的理由）', refsNode.length > 0, '没人引用的话就不用保留了，请更新文档')
if (refsNode.length) console.log(`  （引用 vendor/node 的文件：${refsNode.join(', ')}）`)

// ── 3) engine/node_modules 的链接不能悬空 ──
// 2026-11-26 事故：删 vendor/deepseek-harness 后，engine/node_modules 里 33 个 pnpm junction
// 指向它，14 个 DSH 用例当场红。源码 grep 看不到这种依赖，必须检查链接目标本身。
{
  const nm = path.join(ROOT, 'engine/node_modules')
  const dead = []
  let scanned = 0
  const walkLinks = (dir, depth) => {
    if (depth > 4) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      scanned += 1
      const p = path.join(dir, e.name)
      let st
      try {
        st = fs.lstatSync(p)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        if (!fs.existsSync(p)) dead.push(path.relative(ROOT, p))
        continue
      }
      if (st.isDirectory()) walkLinks(p, depth + 1)
    }
  }
  if (fs.existsSync(nm)) walkLinks(nm, 0)
  check('engine/node_modules 的链接目标都存在（删 vendor 前必须查）', dead.length === 0, dead.slice(0, 8).join(', '))
  console.log(`  （扫了 ${scanned} 个条目，悬空 ${dead.length} 个）`)
}

// ── 4) 顺带报告可回收体积 ──
const harness = path.join(ROOT, 'vendor/deepseek-harness')
if (fs.existsSync(harness)) {
  console.log('  vendor/deepseek-harness 存在：删除可回收约 2.50GB / 14.2 万文件（见 docs/ROADMAP.md 第 ② 项）')
} else {
  console.log('  vendor/deepseek-harness 已不存在（已删）')
}

console.log(`\n${failures === 0 ? 'vendor 资产校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
