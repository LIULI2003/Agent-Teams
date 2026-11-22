/**
 * 重写 engine/**\/src 下所有 `@deepseek-ai/*` 的 import（2026-11-22）
 *
 * 为什么需要：抄一个包的时候，它依赖的包可能还没抄进 engine/，
 * 那时 copy-batch 的映射表里没有它 → 那几行 import 保持原样。
 * 等依赖抄进来了，就得回头把之前留下的 `@deepseek-ai/xxx` 改掉。
 *
 * 用法：node engine/fix-imports.mjs [--dry]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')
const dry = process.argv.includes('--dry')

/** 特殊：这几个包名和 engine 目录名不一致 */
const SPECIAL = {
  '@deepseek-ai/cordis': 'cordis',
  '@deepseek-ai/cosmokit': 'cosmokit',
  '@deepseek-ai/schemastery': 'schemastery',
}

/** 扫 vendor 里所有包的 package.json，建 包名 → engine 目录名 的映射 */
const mapping = { ...SPECIAL }
const tops = existsSync(PKGS)
  ? readdirSync(PKGS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  : []
for (const top of tops) {
  const topDir = join(PKGS, top)
  let subs = []
  try {
    subs = readdirSync(topDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    continue
  }
  for (const sub of subs) {
    const pj = join(topDir, sub, 'package.json')
    if (!existsSync(pj)) continue
    try {
      const j = JSON.parse(readFileSync(pj, 'utf8'))
      if (j.name) mapping[j.name] = `${top}-${sub}`
    } catch {
      /* ignore */
    }
  }
}

/** 只映射到真的抄进来了的包 */
const present = new Set(
  existsSync(HERE) ? readdirSync(HERE, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [],
)

let files = 0
let rewrites = 0
const stillUnmapped = new Map()

function walk(dir) {
  // ★ 每个文件到 engine/ 的相对前缀要按它所在的子目录深度算：
  //   engine/<pkg>/src/x.ts      → ../../
  //   engine/<pkg>/src/patch/x.ts → ../../../
  //   之前固定写 '../../'，子目录里的文件就指错了（fs-tool-fs/src/patch/*）。
  const upToEngine = (fileAbs) => {
    const rel = relative(HERE, dirname(fileAbs)).split(/[\\/]/).filter(Boolean)
    // rel 形如 ['<pkg>','src'] 或 ['<pkg>','src','patch']
    // 到 engine/ 需要的 ../ 层数 = rel.length（每一层都要退一次）
    //   engine/<pkg>/src/x.ts       → 2 → ../../
    //   engine/<pkg>/src/patch/x.ts → 3 → ../../../
    return '../'.repeat(rel.length)
  }
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'lib' || e.name === 'node_modules' || e.name === 'client') continue
      walk(f)
      continue
    }
    if (!/\.(ts|tsx)$/.test(e.name)) continue
    const t = readFileSync(f, 'utf8')
    let changed = 0
    // ★ 必须捕获引号并在结尾用**同一个**：之前硬编码双引号，
    //   把 `from '@deepseek-ai/x'` 改成 `from '.../index.ts"` → 引号不匹配，
    //   esbuild 报 "Unterminated string literal"。
    // ★ 必须保留子路径：`@deepseek-ai/dsh-session/types` 是 `src/types.ts`，
    //   不是 `src/index.ts`。vendor 里有 190 种子路径（dsh-session/types 323 处、
    //   dsh-llm/brand 44 处），统一改成 index.ts 会让导出找不到。
    const after = t.replace(/(from\s+)(["'])@deepseek-ai\/([^"'/]+)(\/[^"']*)?(["'])/g, (m, pre, q1, pkg, sub, q2) => {
      const target = mapping[`@deepseek-ai/${pkg}`]
      if (!target || !present.has(target)) {
        stillUnmapped.set(`@deepseek-ai/${pkg}`, (stillUnmapped.get(`@deepseek-ai/${pkg}`) ?? 0) + 1)
        return m
      }
      // 子路径：/types → src/types.ts；/client → 我们跳过了前端目录，保持原样
      let file = 'index.ts'
      if (sub) {
        const bare = sub.replace(/^\//, '')
        if (bare === 'client' || bare.startsWith('client/')) {
          stillUnmapped.set(`@deepseek-ai/${pkg}${sub}`, (stillUnmapped.get(`@deepseek-ai/${pkg}${sub}`) ?? 0) + 1)
          return m
        }
        // 优先 <sub>.ts，没有就 <sub>/index.ts
        const asFile = join(HERE, target, 'src', `${bare}.ts`)
        const asIndex = join(HERE, target, 'src', bare, 'index.ts')
        if (existsSync(asFile)) file = `${bare}.ts`
        else if (existsSync(asIndex)) file = `${bare}/index.ts`
        else {
          stillUnmapped.set(`@deepseek-ai/${pkg}${sub}（目标文件不存在）`, 1)
          return m
        }
      }
      changed++
      return `${pre}${q1}${upToEngine(f)}${target}/src/${file}${q2}`
    })
    if (changed) {
      rewrites += changed
      files++
      if (!dry) writeFileSync(f, after)
    }
  }
}

walk(HERE)

console.log(`════════ ${dry ? '（dry-run）' : ''}结果 ════════`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处 import`)
if (stillUnmapped.size) {
  console.log(`\n  仍未映射（${stillUnmapped.size} 个包，还没抄或本就不可用）：`)
  for (const [k, c] of [...stillUnmapped].sort((a, b) => b[1] - a[1])) console.log(`      ${k.padEnd(48)} ${c} 处`)
} else {
  console.log('  所有 @deepseek-ai/* 都已指向 engine/ 里的包 ✓')
}
