/**
 * DSH 批量抄写（2026-11-22）
 *
 * 用法：
 *   node engine/copy-batch.mjs 0        # 抄第 1 层（依赖图的层号，从 0 开始）
 *   node engine/copy-batch.mjs 0 1      # 抄第 1、2 层
 *   node engine/copy-batch.mjs all      # 抄全部（按层顺序）
 *
 * 做什么（每个包）：
 *   1. vendor/.../packages/<top>/<name>/src  →  engine/<mapped>/src
 *   2. 把 `@deepseek-ai/xxx` 改成 `../../<mapped>/src/index.ts`
 *   3. 报告改写到哪些包、哪些依赖还没抄（要先去抄它们）
 *
 * 设计原则（踩过的坑）：
 *   · **已存在的目录不覆盖**（engine/cordis 等我们自己改过）
 *   · 路径统一 `../../<name>/src/index.ts`（所有模块都在 engine/<name>/src 同层）
 *   · 抄完必须 `node engine/build.mjs` + 真正 import 一遍验证（esbuild 不查 import 存在）
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')

// ── 读依赖图（复用 dsh-depgraph 的 JSON 输出）──────────────────────────
const graphScript = join(HERE, 'dsh-depgraph.mjs')
const { execFileSync } = await import('node:child_process')
const json = JSON.parse(execFileSync(process.execPath, [graphScript, '--json'], { encoding: 'utf8' }))

/** `@deepseek-ai/dsh-util-time` → `util-time`；特殊情况见 SPECIAL */
const SPECIAL = {
  '@deepseek-ai/cordis': 'cordis',
  '@deepseek-ai/cosmokit': 'cosmokit',
  '@deepseek-ai/schemastery': 'schemastery',
}

/** 已知的包名 → engine 目录名（含已抄的 + 本轮要抄的） */
const mapping = { ...SPECIAL }
for (const layer of json.layers) {
  for (const p of layer) {
    // key 形如 "util/time"，包名要从 package.json 读
    const [top, name] = p.key.split('/')
    const pj = join(PKGS, top, name, 'package.json')
    if (!existsSync(pj)) continue
    try {
      const j = JSON.parse(readFileSync(pj, 'utf8'))
      if (j.name) mapping[j.name] = p.key.replace('/', '-')
    } catch {
      /* ignore */
    }
  }
}

/** 已抄进 engine/ 的目录（不覆盖） */
const already = new Set(
  existsSync(HERE) ? readdirSync(HERE, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [],
)

const args = process.argv.slice(2)
const which = args.includes('all') ? json.layers.map((_, i) => i) : args.map(Number).filter((n) => Number.isFinite(n))
if (!which.length) {
  console.error('用法: node engine/copy-batch.mjs <层号...> | all')
  process.exit(1)
}

let copied = 0
let skipped = 0
let rewritten = 0
const unmapped = new Set()

function rewriteImports(dir) {
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name)
      if (e.isDirectory()) {
        if (e.name === 'node_modules') continue
        walk(f)
        continue
      }
      if (!/\.(ts|tsx)$/.test(e.name)) continue
      const t = readFileSync(f, 'utf8')
      // ★ 必须保留子路径（和第 3 轮 fix-imports 修的是同一个坑）：
      //   `@deepseek-ai/dsh-core-tools/pipeline` 是 src/pipeline.ts，
      //   不是 src/index.ts。改成 index.ts 会导致导出符号缺失。
      const after = t.replace(/(from\s+)(["'])@deepseek-ai\/([^"'/]+)(\/[^"']*)?(["'])/g, (m, pre, q1, pkg, sub, q2) => {
        const full = `@deepseek-ai/${pkg}`
        const target = mapping[full]
        if (!target) {
          unmapped.add(`${full}${sub ?? ''}`)
          return m
        }
        let file = 'index.ts'
        if (sub) {
          const bare = sub.replace(/^\//, '')
          if (bare === 'client' || bare.startsWith('client/')) {
            unmapped.add(`${full}${sub}`)
            return m
          }
          if (existsSync(join(HERE, target, 'src', `${bare}.ts`))) file = `${bare}.ts`
          else if (existsSync(join(HERE, target, 'src', bare, 'index.ts'))) file = `${bare}/index.ts`
          else {
            unmapped.add(`${full}${sub}（目标不存在）`)
            return m
          }
        }
        rewritten++
        return `${pre}${q1}../../${target}/src/${file}${q2}`
      })
      if (after !== t) writeFileSync(f, after)
    }
  }
  walk(dir)
}

for (const li of which) {
  const layer = json.layers[li]
  if (!layer) continue
  console.log(`\n── 第 ${li + 1} 层（${layer.length} 个包 / ${layer.reduce((a, p) => a + p.lines, 0)} 行）──`)
  for (const p of layer) {
    const [top, name] = p.key.split('/')
    const srcDir = join(PKGS, top, name, 'src')
    if (!existsSync(srcDir)) {
      console.log(`  - ${p.key}（没有 src/，跳过）`)
      continue
    }
    const dstName = p.key.replace('/', '-')
    const dstDir = join(HERE, dstName)
    if (already.has(dstName)) {
      console.log(`  = ${p.key}（engine/${dstName} 已存在，跳过）`)
      skipped++
      continue
    }
    mkdirSync(dstDir, { recursive: true })
    // 有些包运行时读自己的 package.json（版本号），必须一起拷
    const pjSrc = join(PKGS, top, name, 'package.json')
    if (existsSync(pjSrc)) cpSync(pjSrc, join(dstDir, 'package.json'))
    cpSync(srcDir, join(dstDir, 'src'), {
      recursive: true,
      filter: (s) => !s.replace(/\\\\/g, '/').includes('/src/client')
    })
    rewriteImports(join(dstDir, 'src'))
    console.log(`  ✓ ${p.key.padEnd(38)} → engine/${dstName}`)
    copied++
  }
}

console.log(`\n════════ 结果 ════════`)
console.log(`  新抄: ${copied} 个包`)
console.log(`  跳过: ${skipped}（已存在）`)
console.log(`  改写 import: ${rewritten} 处`)
if (unmapped.size) {
  console.log(`\n  ⚠ 还有 ${unmapped.size} 个依赖没抄（要先抄它们）：`)
  for (const u of [...unmapped].sort().slice(0, 20)) console.log(`      ${u}`)
} else {
  console.log(`  所有 import 都指向已抄的包 ✓`)
}
console.log(`\n下一步: node engine/build.mjs`)
