/**
 * 会话视图聚合测试（`rpc/thread.ts`）
 *
 * 用法：node backend-ts/verify-thread-rpc.mjs
 *
 * `thread` 是前端最常调的只读接口：一次返回消息 / 成员 / 工单 / 账本 / 权限 / 流式快照。
 * 2026-11-25 从 server.ts 的 handlers 搬出来时补上这组断言，重点锁三件事：
 *   1. 消息的角色/作者/时间/颜色映射（前端直接拿去渲染，错一位就显示错人）；
 *   2. "解绑的 work 组"必须返回空看板 + unbound 标记（否则删了团队还能看到旧对话）；
 *   3. 权限档位与 sandbox 标记。
 */
import { createThreadRpc } from './rpc/thread.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const MEMBERS = [
  { id: 'a1', name: '甲', color: '#123456', avatar: 'data:image/png;base64,AA' },
  { id: 'a2', name: '乙', color: '', avatar: '' },
]
const MESSAGES = [
  { seq: 1, id: 'm1', group_id: 'g1', agent_id: null, agent_name: null, role: 1, content: '你好', created_at: '2026-01-02T03:04:05.000Z' },
  { seq: 2, id: 'm2', group_id: 'g1', agent_id: 'a1', agent_name: '甲', role: 2, content: '在的', created_at: '2026-01-02T03:05:00.000Z' },
]

function fakeDb(group = { id: 'g1', name: '测试组', workspace_path: '/ws', kind: 'group', mode: 'team' }, pendingQuestion = undefined, ledgerRows = []) {
  return {
    // 账本/合并模块会调 exec 建表；假库给个空实现，避免刷一堆"建表失败"日志
    exec: () => undefined,
    prepare(sql) {
      return {
        get: () => {
          if (sql.includes('FROM groups')) return group
          // 2026-11-26：待审批计划问题也进 thread 快照（刷新后直接上卡）
          if (sql.includes('pending_questions')) return pendingQuestion
          return undefined
        },
        all: () => {
          if (sql.includes('JOIN agents')) return MEMBERS
          if (sql.includes('FROM messages')) return MESSAGES
          // 2026-11-27：工具步骤账本（append-only 的 chat-tool/* 事件）
          if (sql.includes('run_events')) return ledgerRows
          return []
        },
        run: () => ({ changes: 0 }),
      }
    },
  }
}

const make = (over = {}) =>
  createThreadRpc({
    db: over.db ?? fakeDb(),
    convDb: () => null,
    convSessionOf: () => '',
    currentGroupId: () => 'g1',
    listTickets: () => [{ id: 't1', title: '工单' }],
    resolvedPerm: () => 'workspace-write',
    workspaceFor: (_gid, ws) => ws ?? '/ws',
    ...over,
  })

// ── 1) 正常会话 ──
{
  const out = make().thread({})
  check('返回 gid / 组名 / 工作区', out.gid === 'g1' && out.group === '测试组' && out.workDir === '/ws', JSON.stringify({ gid: out.gid, group: out.group, workDir: out.workDir }))
  check('未解绑', out.unbound === false)
  check('成员映射（空色给默认色）', out.members.length === 2 && out.members[1].color === '#000000', JSON.stringify(out.members))
  check('消息 2 条', out.messages.length === 2, String(out.messages.length))

  const [user, ai] = out.messages
  check('用户消息 role=user / 作者=你', user.role === 'user' && user.author === '你', JSON.stringify({ role: user.role, author: user.author }))
  check('用户消息颜色固定', user.color === '#6E8BFF', String(user.color))
  check('AI 消息 role=ai / 作者=成员名', ai.role === 'ai' && ai.author === '甲', JSON.stringify({ role: ai.role, author: ai.author }))
  check('AI 消息颜色取成员色', ai.color === '#123456', String(ai.color))
  check('时间格式是 HH:MM', /^\d{2}:\d{2}$/.test(ai.time), String(ai.time))
  check('首字母已取', ai.initial === '甲'.slice(0, 1).toUpperCase(), String(ai.initial))
  // 2026-11-27：DSH ChatSnapshot 的排序锚点（seq/createdAt），前端投影器拿它排 turn/step
  check('消息带 seq 与 createdAt（排序锚点）', user.seq === 1 && ai.seq === 2 && ai.createdAt === '2026-01-02T03:05:00.000Z', JSON.stringify({ seq: ai.seq, createdAt: ai.createdAt }))

  check('工单透传', out.tickets.length === 1 && out.tickets[0].id === 't1', JSON.stringify(out.tickets))
  // 2026-11-25 产品决策：聊天页签（kind != work）一律只读，不跟随会话权限设置
  check('聊天组强制只读', out.permission === 'read-only' && out.sandbox === true, JSON.stringify({ p: out.permission, s: out.sandbox }))
  check('空闲时不忙', out.busy === false)
}

// ── 2) 解绑的 work 组：不返回旧看板 ──
{
  const db = fakeDb({ id: 'g2', name: '解绑组', workspace_path: '', kind: 'work', mode: 'work' })
  const out = make({ db }).thread({})
  check('解绑组 unbound=true', out.unbound === true, String(out.unbound))
  check('解绑组不带工单', Array.isArray(out.tickets) && out.tickets.length === 0, JSON.stringify(out.tickets))
  check('解绑组不带流式内容', out.stream === '', JSON.stringify(out.stream))
  check('解绑组不带步骤', Array.isArray(out.steps) && out.steps.length === 0)
  check('解绑组不显示工作区', out.workDir === '', JSON.stringify(out.workDir))
}

// ── 3) 没有数据库要报错（由 /cmd 包成 ok:false）──
{
  let msg = null
  try {
    make({ db: null }).thread({})
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('没有数据库时报错', msg !== null && /数据库/.test(msg), String(msg))
}

// ── 4) 工作区组按会话设置；全权限时 sandbox=false ──
{
  const db = fakeDb({ id: 'g3', name: '工作组', workspace_path: '/ws', kind: 'work', mode: 'work' })
  const out = make({ db }).thread({})
  check('工作区组按会话设置', out.permission === 'workspace-write' && out.sandbox === true, JSON.stringify({ p: out.permission, s: out.sandbox }))
  const full = make({ db, resolvedPerm: () => 'danger-full-access' }).thread({})
  check('工作区组全权限 sandbox=false', full.permission === 'danger-full-access' && full.sandbox === false, JSON.stringify({ p: full.permission, s: full.sandbox }))
}

// ── 5) 计划草稿 + 待审批计划问题进快照（2026-11-26：刷新/重连后直接上卡）──
{
  const work = { id: 'g4', name: '计划组', workspace_path: '/ws', kind: 'work', mode: 'work' }
  const pendingQ = { id: 'q-plan-1', gid: 'g4', kind: 'plan-review', status: 'pending', detail: '# 计划：加登录页' }
  const out = make({ db: fakeDb(work, pendingQ) }).thread({})
  check('thread 带待审批计划问题', out.pendingPlanQuestion?.id === 'q-plan-1' && out.pendingPlanQuestion?.kind === 'plan-review', JSON.stringify(out.pendingPlanQuestion))
  check('没有草稿时 planDraft=null', out.planDraft === null, JSON.stringify(out.planDraft))
  const unbound = make({ db: fakeDb({ id: 'g5', name: '解绑', workspace_path: '', kind: 'work' }, pendingQ) }).thread({})
  check('解绑组不返回待审批问题', unbound.pendingPlanQuestion === null && unbound.planDraft === null, JSON.stringify({ q: unbound.pendingPlanQuestion, d: unbound.planDraft }))
}

// ── 6) 工具步骤账本：进程重启后历史工具行还在（2026-11-27，照 DSH 的 append-only 事件）──
{
  const started = (callId, name, target, at) => ({
    type: 'chat-tool/start',
    payload: JSON.stringify({
      agent: '甲',
      name,
      label: name,
      target,
      ok: null,
      ms: 0,
      ts: '',
      startedAt: at,
      callId,
      detail: '',
      tail: '',
    }),
  })
  const ended = (callId, name, target, at, ok, ms, tail) => ({
    type: 'chat-tool/end',
    payload: JSON.stringify({
      agent: '甲',
      name,
      label: name,
      target,
      ok,
      ms,
      ts: '',
      startedAt: at,
      callId,
      detail: '',
      tail,
    }),
  })
  const ledger = [
    started('c1', 'read', 'a.ts', 1000),
    ended('c1', 'read', 'a.ts', 1000, true, 1200, 'READ OK'),
    started('c2', 'pwsh', 'npm test', 2000),
    ended('c2', 'pwsh', 'npm test', 2000, false, 300, 'FAIL'),
    started('c3', 'edit', 'b.ts', 3000), // 只有 start：进程重启/取消，没有结果
  ]
  const out = make({ db: fakeDb({ id: 'g6', name: '账本组', workspace_path: '/ws', kind: 'work', mode: 'work' }, undefined, ledger) }).thread({})
  check('账本里的历史工具行回到 thread', Array.isArray(out.steps) && out.steps.length === 3, JSON.stringify(out.steps?.map((s) => s.name)))
  check('按开始时间排序', out.steps.map((s) => s.callId).join(',') === 'c1,c2,c3', out.steps.map((s) => s.callId).join(','))
  check('end 覆盖 ok / ms / tail', out.steps[0].ok === true && out.steps[0].ms === 1200 && out.steps[0].tail === 'READ OK', JSON.stringify(out.steps[0]))
  check('失败工具也保留', out.steps[1].ok === false && out.steps[1].tail === 'FAIL', JSON.stringify(out.steps[1]))
  check('只有 start 的工具在非 live 时标中断', out.steps[2].ok === false && String(out.steps[2].detail).includes('中断'), JSON.stringify(out.steps[2]))
}

console.log(`\n${failures === 0 ? '会话视图聚合校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
