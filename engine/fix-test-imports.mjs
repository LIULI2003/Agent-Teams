/**
 * 修正测试文件里的跨包 import（2026-11-22）
 *
 * 背景：抄进来的 166 个包的 tests/ 里有大量 `@deepseek-ai/*` 引用（1,000+ 处），
 * 不改成相对路径就跑不起来。
 *
 * **教训**：第 2 轮我改过一次，结果通过数从 1143 掉到 1069 —— 改坏了。
 * 原因是没验证改完的路径对不对。这次改成：
 *   ① 只改**能在 engine/ 里找到目标文件**的引用（找不到就保持原样）
 *   ② 改完立刻检查目标文件是否存在，不存在就撤销这一处
 *   ③ 支持 --only <包名> 先小范围试
 *
 * 用法：
 *   node engine/fix-test-imports.mjs --only cordis      # 只改 cordis，验证效果
 *   node engine/fix-test-imports.mjs                   # 全量
 *   node engine/fix-test-imports.mjs --dry             # 只看会改什么
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')
const dry = process.argv.includes('--dry')
const onlyIdx = process.argv.indexOf('--only')
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : undefined

// ── 包名 → engine 目录名 ──────────────────────────────────────────────
const SPECIAL = {
  '@deepseek-ai/cordis': 'cordis',
  '@deepseek-ai/cosmokit': 'cosmokit',
  '@deepseek-ai/schemastery': 'schemastery',
}
const mapping = { ...SPECIAL }
for (const top of readdirSync(PKGS, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  for (const sub of readdirSync(join(PKGS, top.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const pj = join(PKGS, top.name, sub.name, 'package.json')
    if (!existsSync(pj)) continue
    try {
      const j = JSON.parse(readFileSync(pj, 'utf8'))
      if (j.name) mapping[j.name] = `${top.name}-${sub.name}`
    } catch {
      /* ignore */
    }
  }
}
const present = new Set(
  readdirSync(HERE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(HERE, e.name, 'src')))
    .map((e) => e.name),
)

/** 解析一个 @deepseek-ai/xxx[/sub] 到 engine 里的相对路径；解析不了返回 null */
function resolveTarget(fullPkg, sub, fileAbs) {
  const target = mapping[fullPkg]
  if (!target || !present.has(target)) return null

  let file = 'index.ts'
  if (sub) {
    const bare = sub.replace(/^\//, '')
    // src/client 是前端插件，我们没抄
    if (bare === 'client' || bare.startsWith('client/')) return null
    const asFile = join(HERE, target, 'src', `${bare}.ts`)
    const asIndex = join(HERE, target, 'src', bare, 'index.ts')
    if (existsSync(asFile)) file = `${bare}.ts`
    else if (existsSync(asIndex)) file = `${bare}/index.ts`
    else return null // 目标不存在 → 不瞎改
  }

  // 从当前文件所在目录往上退到 engine/
  const rel = relative(HERE, dirname(fileAbs)).split(sep).filter(Boolean)
  const up = '../'.repeat(rel.length)
  const out = { abs: join(HERE, target, 'src', file), path: `${up}${target}/src/${file}` }
  // ★ 最后再确认目标文件真的存在
  return existsSync(out.abs) ? out : null
}

let files = 0
let rewrites = 0
const failed = new Map()

for (const d of readdirSync(HERE, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const testsDir = join(HERE, d.name, 'tests')
  if (!existsSync(testsDir)) continue
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name)
      if (e.isDirectory()) {
        walk(f)
        continue
      }
      if (!/\.(ts|tsx)$/.test(e.name)) continue
      const t = readFileSync(f, 'utf8')
      let changed = 0
      const after = t.replace(
        /(from\s+)(["'])@deepseek-ai\/([^"'/]+)(\/[^"']*)?(["'])/g,
        (m, pre, q1, pkg, sub, q2) => {
          const key = `@deepseek-ai/${pkg}`
          if (only && pkg !== only) return m
          const resolved = resolveTarget(key, sub, f)
          if (!resolved) {
            failed.set(`${key}${sub ?? ''}`, (failed.get(`${key}${sub ?? ''}`) ?? 0) + 1)
            return m
          }
          changed++
          return `${pre}${q1}${resolved.path}${q2}`
        },
      )
      if (changed) {
        if (!dry) writeFileSync(f, after)
        files++
        rewrites += changed
      }
    }
  }
  walk(testsDir)
}

console.log(`════════ ${dry ? '（dry-run）' : ''}测试 import 修正 ════════`)
if (only) console.log(`  只处理: @deepseek-ai/${only}`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处`)
if (failed.size) {
  console.log(`\n  没能解析的引用（${failed.size} 种，保持原样）：`)
  for (const [k, c] of [...failed].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`      ${k.padEnd(52)} ${c} 处`)
  }
}
