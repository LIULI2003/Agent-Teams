/**
 * 静态自检：语法 + 相对 import 是否都能落到真实文件。
 *
 * 为什么需要：后端是 Node 直接跑 .ts（类型剥离），没有 tsc 兜底。
 * 删文件/改导出之后，只有跑到那条路径才会炸；这个脚本 3 秒内全量扫一遍。
 *
 * 用法：node backend-ts/verify-imports.mjs
 * 退出码：0 = 通过；1 = 有语法错误或新的断链。
 */
import fs from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

const ROOT = path.resolve(import.meta.dirname, '..')
const HERE = path.join(ROOT, 'backend-ts')

/**
 * 已知断链白名单：2026-11-24 起已清空（三个引用已删 `core/dsh_sdk.ts` 的 probe 一起删了）。
 * 以后再有历史断链要豁免，加在这里并写明原因。
 */
const ALLOW = new Set([])

const files = []
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') walk(p)
    } else if (/\.(ts|mjs)$/.test(e.name)) files.push(p)
  }
}
walk(HERE)

const syntaxErrors = []
const broken = []
const importRe = /(?:from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g
const resolveSpec = (from, spec) => {
  const base = path.resolve(path.dirname(from), spec)
  return [
    base,
    base + '.ts',
    base + '.mjs',
    base + '.js',
    path.join(base, 'index.ts'),
    path.join(base, 'index.mjs'),
  ].find((c) => fs.existsSync(c) && fs.statSync(c).isFile())
}

for (const f of files) {
  const code = fs.readFileSync(f, 'utf8')
  if (f.endsWith('.ts')) {
    try {
      stripTypeScriptTypes(code, { mode: 'strip' })
    } catch (e) {
      syntaxErrors.push(`${path.relative(ROOT, f).replace(/\\/g, '/')}: ${e.message}`)
    }
  }
  for (const m of code.matchAll(importRe)) {
    if (!resolveSpec(f, m[1])) {
      broken.push(`${path.relative(ROOT, f).replace(/\\/g, '/')} -> ${m[1]}`)
    }
  }
}

const fresh = broken.filter((b) => !ALLOW.has(b))
const stale = ALLOW.size - (broken.length - fresh.length)

console.log(`扫描 ${files.length} 个文件`)
console.log(`语法错误：${syntaxErrors.length}`)
syntaxErrors.slice(0, 20).forEach((e) => console.log('  ✗ ' + e))
console.log(`断链：${fresh.length} 个新断链，${stale > 0 ? stale : 0} 个已知历史断链`)
broken.filter((b) => ALLOW.has(b)).forEach((e) => console.log('  · 已知 ' + e))
fresh.forEach((e) => console.log('  ✗ ' + e))

process.exitCode = syntaxErrors.length + fresh.length ? 1 : 0
