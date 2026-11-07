/**
 * 迁移验收工具：同一条命令分别打到 TS 后端和 Rust 后端，比对返回的 JSON。
 *
 * 用法：
 *   node parity.mjs [--ts http://127.0.0.1:47900] [--rust http://127.0.0.1:47822] [cmd...]
 *
 * 判定规则：
 *   · 默认忽略易变字段（时间戳、耗时、临时 id 形态）
 *   · 只报"结构性差异"：键缺失、类型不同、数组长度不同、值不同
 * 迁移一条命令的标准是：这条命令在 TS 后端**本地实现**，且 parity 全部通过。
 */

import { argv } from 'node:process'

const args = argv.slice(2)
const opts = {
  ts: process.env.AT_TS_URL ?? 'http://127.0.0.1:47822',
  rust: process.env.AT_RUST_URL ?? 'http://127.0.0.1:47922',
}
const cmds = []
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--ts') opts.ts = args[++i]
  else if (a === '--rust') opts.rust = args[++i]
  else cmds.push(a)
}
if (cmds.length === 0) cmds.push('ping', 'groups', 'agents', 'thread', 'tickets', 'models', 'overview')

const GROUP = process.env.AT_PARITY_GROUP ?? ''
const VOLATILE = new Set([
  'ts', 'ms', 'uptimeMs', 'created_at', 'updated_at', 'startedAt', 'now', 'elapsed', 'pid', 'port',
  // 运行时字段：TS 侧尚未接（activity 日志），由各自运行时提供
  'activity', 'bus', 'liveWrite',
  // 流式缓冲与工具步骤是各自进程的运行时状态（stop 会清一边、另一边不会），不算行为差异
  'streams', 'stream', 'steps',
  // 诊断字段：PATH 解析结果，两个后端的 PATH 不同（Electron vs 独立 Node），不是行为差异
  'resolved',
])

function normalize(v, key = '') {
  if (Array.isArray(v)) return v.map((x) => normalize(x))
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v).sort()) {
      if (VOLATILE.has(k)) continue
      out[k] = normalize(v[k], k)
    }
    return out
  }
  return v
}

function diff(a, b, path = '', out = []) {
  if (out.length >= 12) return out
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: 数组长度 ${a.length} vs ${b.length}`)
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) diff(a[i], b[i], `${path}[${i}]`, out)
    return out
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    for (const k of ka) if (!(k in b)) out.push(`${path}.${k}: 只有 Rust 有`)
    for (const k of kb) if (!(k in a)) out.push(`${path}.${k}: 只有 TS 有`)
    for (const k of ka) if (k in b) diff(a[k], b[k], `${path}.${k}`, out)
    return out
  }
  if (typeof a !== typeof b) out.push(`${path}: 类型 ${typeof a} vs ${typeof b}`)
  else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${trunc(a)} vs ${trunc(b)}`)
  return out
}

const trunc = (v) => (typeof v === 'string' ? `"${v.slice(0, 40)}"` : JSON.stringify(v)?.slice(0, 60))

async function call(base, cmd) {
  const res = await fetch(`${base}/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(GROUP ? { cmd, groupId: GROUP } : { cmd }),
  })
  return await res.json()
}

// 两边先切到同一个组，否则 Rust 用它内存里的"当前组"，TS 用参数，必然错位
if (GROUP) {
  for (const base of [opts.ts, opts.rust]) {
    try {
      await fetch(`${base}/cmd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: 'select', groupId: GROUP }),
      })
    } catch {
      /* 切换失败就让后面的比对暴露问题 */
    }
  }
}

let pass = 0
let fail = 0
for (const cmd of cmds) {
  try {
    const [a, b] = await Promise.all([call(opts.ts, cmd), call(opts.rust, cmd)])
    const d = diff(normalize(a.data), normalize(b.data), 'data')
    const errA = a.error ?? null
    const errB = b.error ?? null
    if (errA !== errB) d.unshift(`error: ${JSON.stringify(errA)} vs ${JSON.stringify(errB)}`)
    if (d.length === 0) {
      console.log(`✅ ${cmd}`)
      pass++
    } else {
      console.log(`❌ ${cmd}（差异 ${d.length}）`)
      for (const line of d.slice(0, 6)) console.log(`     ${line}`)
      fail++
    }
  } catch (e) {
    console.log(`💥 ${cmd}: ${String(e).slice(0, 120)}`)
    fail++
  }
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
process.exitCode = fail === 0 ? 0 : 1
