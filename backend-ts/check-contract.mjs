#!/usr/bin/env node
/**
 * 前后端契约自检（2026-11-07）
 *
 * 做的事情：
 *   ① 扫 UI 里所有 ask("命令名", {字段…}) → 得到"前端要求哪些命令、带哪些字段"
 *   ② 扫后端 handlers 里注册了哪些命令
 *   ③ 对比：前端要了后端没有的 → 报错；后端有前端没用的 → 提示（不报错）
 *   ④ 检查每个命令的返回值是否可能为 null（UI 直接 .map 会崩）
 *
 * 为什么需要：恢复 server.ts 时丢了 5 个命令（usageReport / providerInventory /
 * providerBalance / exportDiagnostics / backupRestore），界面一片空白但没人发现 ——
 * 因为没有一处"前端要什么、后端给什么"的对照检查。
 *
 * 用法：node backend-ts/check-contract.mjs        → 有问题时退出码 1
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const uiPath = join(root, 'ui-react', 'src', 'main.jsx')
const bePath = join(here, 'server.ts')

const ui = readFileSync(uiPath, 'utf8')
const be = readFileSync(bePath, 'utf8')

// ① 前端：ask("cmd", { … }) / ask('cmd')
const wanted = new Map()
const askRe = /ask\(\s*["']([\w]+)["']\s*(?:,\s*\{([^}]*)\})?/g
for (const m of ui.matchAll(askRe)) {
  const cmd = m[1]
  const fields = (m[2] || '')
    .split(',')
    .map((s) => s.split(':')[0].trim())
    .filter((s) => /^[A-Za-z_]\w*$/.test(s))
  const cur = wanted.get(cmd) || new Set()
  for (const f of fields) cur.add(f)
  wanted.set(cmd, cur)
}

// ② 后端：handlers 里的键（形如 "  cmdName: " 或 "  cmdName: async (body) =>"）
const have = new Set()
for (const m of be.matchAll(/^\s{2}([A-Za-z_]\w*):\s*(?:async\s*)?\(/gm)) {
  have.add(m[1])
}

const missing = [...wanted.keys()].filter((c) => !have.has(c)).sort()
const unused = [...have].filter((c) => !wanted.has(c)).sort()

const problems = []
if (missing.length) {
  problems.push(`前端调用了后端没有的命令（${missing.length} 个）：\n  ` + missing.join('\n  '))
}

// ③ 返回值可能是 null 的命令（UI 里直接 .map / .length 的地方要小心）
const nullable = []
for (const [cmd, fields] of wanted) {
  const re = new RegExp(`\\n  ${cmd}:\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*\\{([\\s\\S]{0,4000}?)`, 'm')
  const body = be.match(re)?.[1] || ''
  if (/return null\b/.test(body)) nullable.push(cmd)
}

console.log(`前端用到命令：${wanted.size}`)
console.log(`后端注册命令：${have.size}`)
console.log(`后端有、前端没用到：${unused.length}${unused.length ? ' → ' + unused.slice(0, 12).join(', ') : ''}`)
if (nullable.length) console.log(`返回 null 的命令（UI 需判空）：${nullable.join(', ')}`)

if (problems.length) {
  console.error('\n✖ 契约不一致：')
  for (const p of problems) console.error(p)
  process.exit(1)
}
console.log('\n✔ 契约一致：前端要的命令，后端都有')
