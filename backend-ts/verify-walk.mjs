/**
 * 目录遍历单测（`core/walk.ts`）
 *
 * 用法：node backend-ts/verify-walk.mjs
 *
 * 这份 walk 是 2026-11-25 从两处重复实现合并来的（影子目录列文件、工作区快照），
 * 两边都依赖它的三个行为：深度上限、跳过重目录、读不到就静默跳过。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { walkFiles } from './core/walk.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-walk-'))
const mk = (rel, body = 'x') => {
  const abs = join(ROOT, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, body)
}

mk('a.txt')
mk('src/b.txt')
mk('src/deep/c.txt')
mk('src/deep/deeper/d.txt')
mk('node_modules/pkg/index.js')
mk('dist/out.js')

const collect = (opts = {}) => {
  const out = []
  walkFiles(ROOT, { onFile: (abs) => out.push(abs.slice(ROOT.length + 1).split('\\').join('/')), ...opts })
  return out.sort()
}

// ── 1) 基本遍历 ──
const all = collect()
check('遍历到所有文件', all.length === 6, JSON.stringify(all))
check('包含深层文件', all.includes('src/deep/deeper/d.txt'), JSON.stringify(all))

// ── 2) 跳过目录 ──
const skipped = collect({ skip: new Set(['node_modules', 'dist']) })
check('跳过 node_modules / dist', skipped.length === 4, JSON.stringify(skipped))
check('跳过目录内的文件一个都不在', !skipped.some((p) => p.startsWith('node_modules/') || p.startsWith('dist/')))

// ── 3) 深度上限（root 记为 0）──
const d1 = collect({ depth: 1 })
check('depth=1 只到 src 一层', d1.includes('a.txt') && d1.includes('src/b.txt') && !d1.some((p) => p.includes('deep')), JSON.stringify(d1))
const d2 = collect({ depth: 2 })
check('depth=2 到 src/deep', d2.some((p) => p === 'src/deep/c.txt') && !d2.some((p) => p.includes('deeper')), JSON.stringify(d2))

// ── 4) 返回值是文件数 ──
const counted = walkFiles(ROOT, { onFile: () => {} })
check('返回实际文件数', counted === 6, String(counted))
const countedSkip = walkFiles(ROOT, { skip: new Set(['src']), onFile: () => {} })
check('跳过 src 后计数也对', countedSkip === 3, String(countedSkip))

// ── 5) 不存在的根目录：静默返回 0，不抛 ──
let err = null
let n = -1
try {
  n = walkFiles(join(ROOT, 'nope'), { onFile: () => {} })
} catch (e) {
  err = e
}
check('不存在的目录不抛且返回 0', err === null && n === 0, `${err} / ${n}`)

rmSync(ROOT, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '目录遍历校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
