/**
 * 委派 RPC 单测（`rpc/delegate.ts`）
 *
 * 用法：node backend-ts/verify-delegate-rpc.mjs
 *
 * `delegateCreate` 是"异步派活"的入口：写账本 → 派工单 → **不等结果就返回** → 后台跑完再回写。
 * 这条"先返回、后台回写"的时序最容易出错（前端拿到 task_id 之后立刻查，必须能看到 running）。
 *
 * 契约（实测，不是猜的）：
 *   delegateCreate  → { task_id, agent, status }
 *   delegateStatus  → { tasks: [{ task_id, agent, status, result, progress }] }   （入参 taskIds）
 *   delegateCancel  → { ok, task_id }                                            （入参 taskId）
 */
import { createDelegateRpc } from './rpc/delegate.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const GID = 'g-test'

/** 内存版委派账本（替代 core/delegations.ts 的真表） */
function memoryStore() {
  const rows = new Map()
  return {
    rows,
    ensureTable: () => {},
    create: (row) => {
      rows.set(row.id, { id: row.id, agent: row.agent, status: 'running', result: '', progress: '', depth: row.depth })
    },
    get: (id) => rows.get(id) ?? null,
    set: (id, patch) => {
      const cur = rows.get(id)
      if (cur) rows.set(id, { ...cur, ...patch })
    },
    depthOf: () => 0,
  }
}

function fakeDb({ member = true, kind = 'group' } = {}) {
  return {
    prepare(sql) {
      return {
        get: () => {
          if (sql.includes('JOIN agents')) {
            return member ? { id: 'a1', name: '甲', model: 'm', baseUrl: 'https://x', apiKey: 'sk-1' } : undefined
          }
          if (sql.includes('FROM groups')) return { ws: '/ws', kind }
          return undefined
        },
        all: () => [],
        run: () => ({ changes: 1 }),
      }
    },
  }
}

const events = []
const make = (over = {}) =>
  createDelegateRpc({
    db: over.db ?? fakeDb(),
    currentGroupId: () => GID,
    delegations: over.delegations ?? memoryStore(),
    callMember: over.callMember ?? (async () => ({ ok: true, text: '干完了', usage: { input: 100, output: 20 } })),
    decryptOne: async (b) => b,
    outputBudget: () => 4096,
    resolvedPerm: () => 'workspace-write',
    workspaceFor: (_gid, ws) => ws ?? '/ws',
    createDispatchTicket: (...args) => {
      events.push(['createTicket', args[2], args[3]])
      return 'T-1'
    },
    finishDispatchTicket: (ticketId, ok, text) => events.push(['finishTicket', ticketId, ok, text]),
    pushDispatchStep: (...args) => events.push(['step', args[2], args[3]]),
    recordUsage: (...args) => events.push(['usage', args[1]]),
    memoryAdd: (...args) => events.push(['memory', args[1]]),
    auditLog: (op) => events.push(['audit', op]),
    withIdempotency: async (_gid, _op, _rid, run) => await run(),
  })

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
// delegateStatus 是 async（还支持 waitMs 长轮询），所以这里也 await
const statusOf = async (rpc, id) => (await rpc.delegateStatus({ taskIds: [id] })).tasks[0]

// ── 1) 正常派活：立刻拿到 task_id 且 running，后台跑完变 completed ──
{
  const store = memoryStore()
  // 让"后台那一轮"慢一点，才能观察到 running 这个中间态（真实 callMember 要跑几秒）
  const rpc = make({
    delegations: store,
    callMember: async () => {
      await tick(40)
      return { ok: true, text: '干完了', usage: { input: 100, output: 20 } }
    },
  })
  const out = await rpc.delegateCreate({ agent: '甲', task: '写个登录页' })
  check('返回 task_id / agent / status', Boolean(out?.task_id) && out.agent === '甲' && out.status === 'running', JSON.stringify(out))
  const first = await statusOf(rpc, out.task_id)
  check('立刻查是 running', first.status === 'running', JSON.stringify(first))
  await tick(80)
  const done = await statusOf(rpc, out.task_id)
  check('后台跑完变 completed', done.status === 'completed', JSON.stringify(done))
  check('结果文本回写了', String(done.result ?? '').includes('干完了'), JSON.stringify(done.result))
  check('派了工单', events.some((e) => e[0] === 'createTicket' && e[1] === '甲'))
  check('工单收尾 ok=true', events.some((e) => e[0] === 'finishTicket' && e[2] === true))
  check('记了 token 用量', events.some((e) => e[0] === 'usage' && e[1] === '甲'))
  check('写了记忆池', events.some((e) => e[0] === 'memory'))
  check('写了审计日志', events.some((e) => e[0] === 'audit' && e[1] === 'delegateCreate'))
}

// ── 2) 模型失败 → 账本 failed，工单 ok=false ──
{
  events.length = 0
  const store = memoryStore()
  const rpc = make({ delegations: store, callMember: async () => ({ ok: false, text: '', rawError: '网关 429' }) })
  const out = await rpc.delegateCreate({ agent: '甲', task: 'x' })
  await tick()
  const st = await statusOf(rpc, out.task_id)
  check('失败时账本记 failed', st.status === 'failed', JSON.stringify(st))
  check('失败时工单 ok=false', events.some((e) => e[0] === 'finishTicket' && e[2] === false))
}

// ── 3) 参数校验 ──
{
  const rpc = make()
  for (const [label, body] of [
    ['缺 agent', { task: 'x' }],
    ['缺 task', { agent: '甲' }],
  ]) {
    let msg = null
    try {
      await rpc.delegateCreate(body)
    } catch (e) {
      msg = String(e?.message ?? e)
    }
    check(`${label} 会被拒绝`, msg !== null && /不能为空/.test(msg), String(msg))
  }
  let noMember = null
  try {
    await make({ db: fakeDb({ member: false }) }).delegateCreate({ agent: '不存在', task: 'x' })
  } catch (e) {
    noMember = String(e?.message ?? e)
  }
  check('成员不存在会被拒绝', noMember !== null && /没有成员/.test(noMember), String(noMember))
}

// ── 4) 嵌套深度超限（Orca 对齐默认 4 层）──
{
  const rpc3 = make({ delegations: { ...memoryStore(), depthOf: () => 3 } })
  const ok3 = await rpc3.delegateCreate({ agent: '甲', task: 'x', parentAgent: '乙' })
  check('默认上限 4：第 3 层仍允许派活', Boolean(ok3?.task_id), JSON.stringify(ok3))
}
{
  const rpc = make({ delegations: { ...memoryStore(), depthOf: () => 5 } })
  let msg = null
  try {
    await rpc.delegateCreate({ agent: '甲', task: 'x', parentAgent: '乙' })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('嵌套超限会被拒绝', msg !== null && /嵌套派活超限/.test(msg), String(msg))
}

// ── 5) 查询 / 取消 ──
{
  const store = memoryStore()
  store.rows.set('del-1', { id: 'del-1', agent: '甲', status: 'running', result: '', progress: '' })
  const rpc = make({ delegations: store })
  const unknown = await statusOf(rpc, 'nope')
  check('未知 id 查出来是 unknown', unknown.status === 'unknown', JSON.stringify(unknown))
  const out = rpc.delegateCancel({ taskId: 'del-1' })
  check('delegateCancel 返回 ok', out?.ok === true, JSON.stringify(out))
  const canceled = await statusOf(rpc, 'del-1')
  check('取消后状态是 canceled', canceled.status === 'canceled', JSON.stringify(canceled))
  check('缺 taskId 取消会拒绝', rpc.delegateCancel({}).ok === false)
}

console.log(`\n${failures === 0 ? '委派 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
