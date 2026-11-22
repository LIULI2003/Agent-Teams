/**
 * 修跨包 fixture 的引用路径（2026-11-22）
 *
 * 背景：DSH 的测试有"兄弟包共享 fixture"的写法，例如
 *   subagent-subagent-acp/tests/x.spec.ts
 *     import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
 *
 * 但抄过来之后目录结构变成 `engine/<top>-<name>/tests`，
 * `../../subagent/tests/...` 就指错了 —— 应该是
 * `../../subagent-subagent/tests/working-directory-fixture.ts`。
 *
 * 这个脚本做通用的修正：把任何 `../../<a>/tests/<b>` 形式、
 * 而 `engine/<a>/tests/<b>` 不存在的引用，尝试在 engine/ 下找唯一同名文件并改过去。
 *
 * 用法：node engine/fix-test-fixtures.mjs [--dry]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const dry = process.argv.includes('--dry')

// ── 建索引：文件名 → engine 下的全部路径 ────────────────────────────────
const byBasename = new Map()
const indexDir = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'lib' || e.name === 'node_modules') continue
      indexDir(p)
      continue
    }
    if (!/\.(ts|tsx)$/.test(e.name)) continue
    if (!byBasename.has(e.name)) byBasename.set(e.name, [])
    byBasename.get(e.name).push(p)
  }
}
indexDir(HERE)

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
    const t = readFileSync(f, 'utf8')
    let changed = 0
    const after = t.replace(/(from\s+)(["'])(\.\.\/)+([a-z][a-z0-9-]*)\/tests\/([^"']+?)(\.ts|\.tsx)(["'])/g, (m, pre, q1, _ups, pkg, rest, ext, q2) => {
      // 原意图：engine/<pkg>/tests/<rest><ext>
      const asIs = join(HERE, pkg, 'tests', `${rest}${ext}`)
      if (existsSync(asIs)) {
        // 路径本来对，算一下从当前文件到它的相对路径，避免 ../ 层数不对
        return m
      }
      // 找同名文件（要求唯一）
      const base = `${rest.split('/').pop()}${ext}`
      const cands = byBasename.get(base) ?? []
      if (cands.length !== 1) {
        unresolved.add(`${pkg}/tests/${rest}${ext}`)
        return m
      }
      const rel = relative(dirname(f), cands[0]).split(sep).join('/')
      changed++
      return `${pre}${q1}${rel.startsWith('.') ? rel : './' + rel}${q2}`
    })
    if (changed) {
      if (!dry) writeFileSync(f, after)
      files++
      rewrites += changed
    }
  }
}
walk(HERE)

console.log(`════════ ${dry ? '（dry-run）' : ''}跨包 fixture 路径修正 ════════`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处`)
if (unresolved.size) {
  console.log(`\n  找不到唯一同名文件（保持原样）${unresolved.size} 种：`)
  for (const u of [...unresolved].slice(0, 12)) console.log(`      ${u}`)
}
