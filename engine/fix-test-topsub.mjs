/**
 * 修 `../../../<top>/<sub>/tests/<file>` 形式的跨包 fixture 引用（2026-11-22）
 *
 * 背景：DSH 的目录是 `packages/<top>/<sub>/tests/`，测试之间用
 *   import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
 * 但我们抄过来之后目录变成 `engine/<top>-<sub>/tests/`（用连字符合并），
 * 所以 `../../../core/agent-loop/` 这个路径不存在。
 *
 * 这个脚本按 `engine/<top>-<sub>/tests/<file>` 的映射重写这类路径。
 *
 * 用法：node engine/fix-test-topsub.mjs [--dry]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')
const dry = process.argv.includes('--dry')

/** engine 里实际存在的目录名 */
const present = new Set(
  readdirSync(HERE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(HERE, e.name, 'src')))
    .map((e) => e.name),
)

/** 扫 vendor 的 packages/<top>/<sub> 组合，只保留我们抄了的 */
const combos = []
for (const top of readdirSync(PKGS, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  let subs = []
  try {
    subs = readdirSync(join(PKGS, top.name), { withFileTypes: true }).filter((e) => e.isDirectory())
  } catch {
    continue
  }
  for (const sub of subs) {
    const name = `${top.name}-${sub.name}`
    if (present.has(name)) combos.push({ top: top.name, sub: sub.name, name })
  }
}
// 长的先试，避免 `core/agent` 抢先匹配 `core/agent-loop`
combos.sort((a, b) => b.top.length + b.sub.length - (a.top.length + a.sub.length))

let files = 0
let rewrites = 0
const unresolved = new Set()

const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name)
    if (e.isDirectory()) {
      walk(f)
      continue
    }
    if (!/\.(ts|tsx)$/.test(e.name)) continue
    if (!f.includes(`${sep}tests${sep}`)) continue
    let t = readFileSync(f, 'utf8')
    let changed = 0
    for (const c of combos) {
      // ../../../<top>/<sub>/tests/<rest>
      const re = new RegExp(`(\\.\\./)+(?:${c.top})/${c.sub}/tests/([^"']+?\\.(?:ts|tsx))`, 'g')
      if (!re.test(t)) continue
      re.lastIndex = 0
      t = t.replace(re, (m, _ups, rest) => {
        const isSame = f.includes(`${sep}${c.name}${sep}tests${sep}`)
        const target = isSame
          ? join(dirname(f), rest) // 同包内：保持相对
          : join(HERE, c.name, 'tests', rest)
        if (!existsSync(target)) {
          unresolved.add(`${c.top}/${c.sub}/tests/${rest}`)
          return m
        }
        const rel = relative(dirname(f), target).split(sep).join('/')
        changed++
        return rel.startsWith('.') ? rel : `./${rel}`
      })
    }
    if (changed) {
      if (!dry) writeFileSync(f, t)
      files++
      rewrites += changed
    }
  }
}
walk(HERE)

console.log(`════════ ${dry ? '（dry-run）' : ''}<top>/<sub>/tests 引用修正 ════════`)
console.log(`  可用组合: ${combos.length} 个`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处`)
if (unresolved.size) {
  console.log(`\n  目标不存在（保持原样）${unresolved.size} 种：`)
  for (const u of [...unresolved].slice(0, 12)) console.log(`      ${u}`)
}
