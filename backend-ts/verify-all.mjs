#!/usr/bin/env node
/**
 * 统一测试入口（2026-11-24，2026-11-25 收编前端单测）
 *
 * 以前没有 runner：验证靠"再写一个 verify-xxx.mjs"，跑之前也没人知道哪些能过。
 * 现在一条命令跑全部：
 *   · backend-ts/verify-*.mjs           后端（含产品级 e2e）
 *   · ui-react/verify-*.mjs             前端纯函数 / SSR 单测
 *
 * 用法：
 *   node backend-ts/verify-all.mjs              # 全跑
 *   node backend-ts/verify-all.mjs --fast       # 跳过起真后端的慢用例
 *   node backend-ts/verify-all.mjs --list       # 只列不跑
 *   node backend-ts/verify-all.mjs planmode     # 只跑名字含它的
 *
 * 退出码：0 = 全过 / 1 = 有失败 / 2 = 一个都没匹配到
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const BACKEND = join(ROOT, 'backend-ts')
const UI = join(ROOT, 'ui-react')

const args = process.argv.slice(2)
const listOnly = args.includes('--list')
const fast = args.includes('--fast')
const filters = args.filter((a) => !a.startsWith('--'))

/** 起真后端 / 真数据库的用例：慢（几分钟）—— `--fast` 跳过它们。 */
const SLOW = /(server-e2e|planmode-server)/
const TIMEOUT_MS = 20 * 60 * 1000

/** 收集 [展示名, 绝对路径, 工作目录]。 */
function collect() {
  const out = []
  for (const f of readdirSync(BACKEND)) {
    if (/^verify-.*\.mjs$/.test(f) && f !== 'verify-all.mjs') out.push([f, join(BACKEND, f), ROOT])
  }
  if (existsSync(UI)) {
    for (const f of readdirSync(UI)) {
      if (/^verify-.*\.mjs$/.test(f)) out.push([`ui-react/${f}`, join(UI, f), UI])
    }
  }
  return out.sort((a, b) => {
    // 快的先跑：慢用例放最后，早点看到大部分结果
    const sa = SLOW.test(a[0]) ? 1 : 0
    const sb = SLOW.test(b[0]) ? 1 : 0
    return sa - sb || a[0].localeCompare(b[0])
  })
}

const all = collect()
const selected = all.filter(([name]) => (filters.length ? filters.some((k) => name.includes(k)) : true))
if (!selected.length) {
  console.error(`没有匹配到用例：${filters.join(' ') || '(空)'}`)
  process.exit(2)
}

console.log(`用例 ${selected.length} 个${fast ? '（--fast：跳过起真后端的）' : ''}：`)
for (const [name] of selected) console.log(`  - ${name}${SLOW.test(name) && fast ? '（跳过）' : ''}`)
if (listOnly) process.exit(0)

const results = []
for (const [name, file, cwd] of selected) {
  if (fast && SLOW.test(name)) {
    results.push({ name, status: 'skip', ms: 0 })
    continue
  }
  const started = Date.now()
  const code = await new Promise((done) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', file], {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    })
    const timer = setTimeout(() => {
      console.error(`  ⏱ ${name} 超时（${TIMEOUT_MS / 60000} 分钟），已终止`)
      child.kill('SIGKILL')
    }, TIMEOUT_MS)
    child.on('exit', (c) => {
      clearTimeout(timer)
      done(typeof c === 'number' ? c : 1)
    })
    child.on('error', () => {
      clearTimeout(timer)
      done(1)
    })
  })
  const ms = Date.now() - started
  // 用例里自己用 exitCode=2 表示"缺前置条件（比如没有测试库）"，按跳过算
  results.push({ name, status: code === 0 ? 'pass' : code === 2 ? 'skip' : 'fail', ms })
}

console.log('\n──────── 结果 ────────')
let failed = 0
for (const r of results) {
  const mark = r.status === 'pass' ? '✓' : r.status === 'skip' ? '·' : '✗'
  if (r.status === 'fail') failed += 1
  console.log(`${mark} ${r.name.padEnd(40)} ${r.status.padEnd(5)} ${(r.ms / 1000).toFixed(1)}s`)
}
const pass = results.filter((r) => r.status === 'pass').length
const skip = results.filter((r) => r.status === 'skip').length
console.log(`\n通过 ${pass} / 失败 ${failed} / 跳过 ${skip}（共 ${results.length}）`)
process.exitCode = failed === 0 ? 0 : 1
