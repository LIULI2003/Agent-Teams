/**
 * 对"正在运行的后端"做一轮只读 RPC 冒烟（真实服务 + 真实库）。
 *
 * 用法：node --experimental-strip-types backend-ts/probe/live-rpc-check.ts [baseUrl]
 *       默认 http://127.0.0.1:47822（Electron 托管的后端；47900 是旧端口）
 *
 * 为什么需要它：`verify-*` 用假网关 + 临时库，验的是"代码能跑通"；
 * 这个脚本打的是**真实在跑的服务 + 真实库**，验的是"拆出来的 rpc/ 模块在真实数据上没把字段改坏"。
 *
 * 注意：命令名必须和 `handlers` 里的真名一致（`server.ts` + `rpc/*.ts`），
 * 猜名字会得到 `未实现的命令`——这正是我第一次跑时犯的错。
 *
 * 只调用只读命令，不写库、不改状态。
 */
const BASE = process.argv[2] ?? 'http://127.0.0.1:47822'

type Res = { ok?: boolean; value?: unknown; error?: { code?: string; message?: string } }

async function call(cmd: string, body: Record<string, unknown> = {}): Promise<Res> {
  const res = await fetch(`${BASE}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd, id: cmd, ...body }),
  })
  return (await res.json()) as Res
}

const shape = (v: unknown): string => {
  if (v == null) return String(v)
  if (Array.isArray(v)) return `Array(${v.length})`
  if (typeof v === 'object') return `{${Object.keys(v as object).slice(0, 6).join(',')}}`
  return typeof v
}

// ① HTTP 健康检查（不是 RPC！）
let bad = 0
try {
  const res = await fetch(`${BASE}/health`)
  const body = (await res.json()) as { ok?: boolean; engine?: string; pid?: number }
  const ok = res.ok && body.ok !== false
  if (!ok) bad++
  console.log(`${ok ? '✓' : '✗'} /health      ${res.status} engine=${body.engine} pid=${body.pid}`)
} catch (e) {
  bad++
  console.log(`✗ /health      请求失败：${String((e as Error)?.message ?? e).slice(0, 60)}`)
}

// ② 只读 RPC（名字取自 handlers）
const CASE: Array<[string, Record<string, unknown>]> = [
  ['overview', {}],
  ['agents', {}],
  ['groups', {}],
  ['settings', {}],
  ['usageStats', {}],
  ['boardList', {}],
]

for (const [cmd, body] of CASE) {
  try {
    const r = await call(cmd, body)
    const ok = r.ok !== false
    if (!ok) bad++
    console.log(`${ok ? '✓' : '✗'} ${cmd.padEnd(12)} ${ok ? shape(r.value) : `${r.error?.code ?? ''} ${r.error?.message ?? ''}`.slice(0, 70)}`)
  } catch (e) {
    bad++
    console.log(`✗ ${cmd.padEnd(12)} 请求失败：${String((e as Error)?.message ?? e).slice(0, 60)}`)
  }
}

// ③ 有团队时再打带 gid 的只读命令（groups 返回 { current, items }，不是数组）
const groups = await call('groups')
const gv = groups.value as { items?: Array<{ id?: string }>; current?: { id?: string } } | undefined
const list = Array.isArray(gv?.items) ? gv.items : []
const gid = gv?.current?.id ?? list[0]?.id
if (gid) {
  for (const cmd of ['thread', 'tickets', 'runEvents']) {
    const r = await call(cmd, { gid })
    const ok = r.ok !== false
    if (!ok) bad++
    console.log(`${ok ? '✓' : '✗'} ${cmd.padEnd(12)} ${ok ? shape(r.value) : `${r.error?.code ?? ''} ${r.error?.message ?? ''}`.slice(0, 70)}`)
  }
} else {
  console.log('· groups 返回空，跳过带 gid 的命令')
}

console.log(bad === 0 ? '\n全部只读命令通过（真实服务 + 真实库）' : `\n${bad} 条失败`)
process.exitCode = bad === 0 ? 0 : 1
