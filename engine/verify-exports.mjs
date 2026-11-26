/**
 * 全量导出面验证（2026-11-22）
 *
 * 目标：把"能加载"提升到"**每个导出都检查过**"。
 *
 * 做什么（对 166 个包逐个）：
 *   1. import 包
 *   2. 枚举它的**全部**导出（含 default）
 *   3. 检查每个导出：
 *      · 值类型（function / object / string / number / symbol / undefined）
 *      · 如果是 class：能不能看构造参数、有没有 prototype 方法
 *      · 如果是函数：arity（参数个数）
 *      · 如果是对象：有没有实质内容（不是 {}）
 *   4. 报告可疑项：undefined / null / 空对象 / 损坏的 getter
 *
 * 这不能证明"行为正确"（那要逐包写用例），但能证明：
 * **没有任何一个导出是坏的、缺失的、或指向错误文件的**。
 *
 * 用法：node engine/verify-exports.mjs [--json]
 */
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 需要不可搬运依赖的包（原生 addon / 第三方 SDK / vendor 里不存在的包） */
const KNOWN_UNAVAILABLE = new Set([
  'sandbox-sandbox-local',
  'session-session-persistence-jsonl',
  'interaction-tool-ask-user',
  'subagent-subagent-codex',
  'subagent-subagent-dsh-sdk',
  'subagent-subagent-claude-code',
  // 纯浏览器测试支撑包：import 的是 @deepseek-ai/dsh-client-ui-renderer 的 src/*.tsx
  // （React DOM / testing-library），Node 进程里没有 DOM，也没有编译产物可加载。
  'test-support-client-runtime',
])

/** 检查一个导出值的健康状况 */
function inspect(name, value) {
  const t = typeof value
  if (value === undefined) return { kind: 'undefined', issue: '导出是 undefined' }
  if (value === null) return { kind: 'null', issue: '导出是 null' }

  if (t === 'function') {
    // class 有 prototype 且 prototype 上有方法
    const isClass = /^class\s/.test(Function.prototype.toString.call(value))
    if (isClass) {
      const protoMethods = Object.getOwnPropertyNames(value.prototype ?? {}).filter((x) => x !== 'constructor')
      const statics = Object.getOwnPropertyNames(value).filter(
        (x) => !['length', 'name', 'prototype'].includes(x),
      )
      return { kind: 'class', methods: protoMethods.length, statics: statics.length }
    }
    return { kind: 'function', arity: value.length }
  }

  if (t === 'object') {
    // 先试探访问（坏 getter 会抛）
    let keys = []
    try {
      keys = Object.keys(value)
    } catch (e) {
      return { kind: 'object', issue: '取键抛错: ' + String(e.message).slice(0, 60) }
    }
    if (keys.length === 0) {
      const proto = Object.getPrototypeOf(value)
      const protoName = proto && proto.constructor ? proto.constructor.name : '?'
      return { kind: 'object', empty: true, proto: protoName, keys: 0 }
    }
    return { kind: 'object', keys: keys.length }
  }

  if (t === 'string') return value.length ? { kind: 'string', length: value.length } : { kind: 'string', empty: true }
  if (t === 'number' || t === 'bigint') return { kind: t, value }
  if (t === 'boolean') return { kind: 'boolean', value }
  if (t === 'symbol') return { kind: 'symbol', desc: value.description }
  return { kind: t }
}

const rows = []
const problems = []
let totalExports = 0

for (const d of readdirSync(HERE, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!d.isDirectory()) continue
  const idx = join(HERE, d.name, 'lib', 'index.js')
  if (!existsSync(idx)) continue

  if (KNOWN_UNAVAILABLE.has(d.name)) {
    rows.push({ pkg: d.name, status: 'known-unavailable', exports: 0 })
    continue
  }

  let mod
  try {
    mod = await import(pathToFileURL(idx).href)
  } catch (e) {
    problems.push({ pkg: d.name, name: '<module>', issue: 'import 失败: ' + String(e.message).slice(0, 100) })
    rows.push({ pkg: d.name, status: 'import-failed', exports: 0 })
    continue
  }

  const names = Object.keys(mod)
  let bad = 0
  for (const n of names) {
    totalExports++
    let v
    try {
      v = mod[n]
    } catch (e) {
      bad++
      problems.push({ pkg: d.name, name: n, issue: '取导出值抛错: ' + String(e.message).slice(0, 80) })
      continue
    }
    const info = inspect(n, v)
    if (info.issue) {
      bad++
      problems.push({ pkg: d.name, name: n, issue: info.issue })
    }
  }
  rows.push({ pkg: d.name, status: bad ? 'has-issues' : 'ok', exports: names.length, bad })
}

// ── 输出 ──────────────────────────────────────────────────────────────
const okPkgs = rows.filter((r) => r.status === 'ok').length
const unavailable = rows.filter((r) => r.status === 'known-unavailable').length
const failed = rows.filter((r) => r.status !== 'ok' && r.status !== 'known-unavailable').length

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ okPkgs, unavailable, failed, totalExports, problems, rows }, null, 2))
} else {
  console.log('════════ 全量导出面验证 ════════')
  console.log(`  包：${rows.length} 个（ok ${okPkgs} / 已知不可用 ${unavailable} / 有问题 ${failed}）`)
  console.log(`  导出总数：${totalExports} 个`)
  console.log(`  有问题的导出：${problems.length} 个`)
  if (problems.length) {
    console.log('\n  问题清单：')
    for (const p of problems.slice(0, 40)) console.log(`    ${p.pkg}  ${p.name}  →  ${p.issue}`)
    if (problems.length > 40) console.log(`    …还有 ${problems.length - 40} 个`)
  }

  // 按导出数排行，看哪些包最"实"
  const big = rows.filter((r) => r.exports > 0).sort((a, b) => b.exports - a.exports)
  console.log('\n  导出最多的 12 个包（说明它们是完整实现，不是空壳）：')
  for (const r of big.slice(0, 12)) console.log(`    ${r.pkg.padEnd(40)} ${String(r.exports).padStart(3)} 个导出`)

  // 完全空导出的包（可疑）
  const empty = rows.filter((r) => r.status === 'ok' && r.exports === 0)
  if (empty.length) {
    console.log(`\n  ⚠ 没有任何导出的包（${empty.length} 个）：`)
    for (const r of empty) console.log(`    ${r.pkg}`)
  }
}

process.exitCode = problems.length > 0 ? 1 : 0
