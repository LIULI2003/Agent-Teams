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
  { id: 'm1', group_id: 'g1', agent_id: null, agent_name: null, role: 1, content: '你好', created_at: '2026-01-02T03:04:05.000Z' },
  { id: 'm2', group_id: 'g1', agent_id: 'a1', agent_name: '甲', role: 2, content: '在的', created_at: '2026-01-02T03:05:00.000Z' },
]

function fakeDb(group = { id: 'g1', name: '测试组', workspace_path: '/ws', kind: 'group', mode: 'team' }) {
  return {
    // 账本/合并模块会调 exec 建表；假库给个空实现，避免刷一堆"建表失败"日志
    exec: () => undefined,
    prepare(sql) {
      return {
        get: () => (sql.includes('FROM groups') ? group : undefined),
        all: () => {
          if (sql.includes('JOIN agents')) return MEMBERS
          if (sql.includes('FROM messages')) return MESSAGES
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

console.log(`\n${failures === 0 ? '会话视图聚合校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
