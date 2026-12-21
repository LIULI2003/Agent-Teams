/**
 * 委派 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 *   delegateCreate  把一件活异步派给某个成员（写 delegations 账本 + 派工单 + 跑一轮 + 回收结果）
 *   delegateStatus  查一次委派的进度/结果
 *   delegateCancel  取消（还没跑完的）委派
 *
 * 账本本身在 `core/delegations.ts`；这里是"编排"那一层 —— 所以依赖多（调模型、记账、派工单、
 * 幂等回执都在里面），这是设计上无法避免的：它本来就是"把五件事串起来"的入口。
 */
import { rt } from '../core/runtime.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface DelegateRpcDeps {
  db: Db | null
  currentGroupId: (body: Row) => string
  /** 委派账本（core/delegations.ts 的实例） */
  delegations: {
    ensureTable: () => void
    create: (row: {
      id: string
      gid: string
      parent: string
      agent: string
      task: string
      depth: number
      now: string
    }) => void
    get: (id: string) => Record<string, unknown> | null
    set: (id: string, patch: Record<string, unknown>) => void
    depthOf: (gid: string, agent: string) => number
  }
  /** 调一个成员（DSH 通道） */
  callMember: (...args: unknown[]) => Promise<{
    ok: boolean
    text: string
    agent?: string
    agentId?: string
    elapsedMs?: number
    usage?: { input: number; output: number; reasoning?: number } | null
    rawError?: string
  }>
  /** 解一个成员的 api_key */
  decryptOne: (blob: string) => Promise<string | null>
  /** 成员本轮可用的输出预算 */
  outputBudget: (agent: string) => number
  /** 权限档位（read-only / workspace-write / danger-full-access） */
  resolvedPerm: (agent: string) => string
  /** 工作区绝对路径 */
  workspaceFor: (gid: string, prefer?: string) => string
  /** 委派要落一张工单（返回票号） */
  createDispatchTicket: (...args: unknown[]) => string
  finishDispatchTicket: (...args: unknown[]) => void
  /** 往运行轨迹里推一步 */
  pushDispatchStep: (...args: unknown[]) => void
  /** 记账 */
  recordUsage: (...args: unknown[]) => void
  /** 写一条记忆池 */
  memoryAdd: (...args: unknown[]) => void
  /** 审计日志 */
  auditLog: (op: string, detail: string) => void
  /** 幂等回执包装 */
  withIdempotency: <T>(gid: string, op: string, requestId: unknown, run: () => Promise<T> | T) => Promise<T>
}

export function createDelegateRpc(deps: DelegateRpcDeps) {
  const {
    db,
    currentGroupId,
    delegations,
    callMember,
    decryptOne,
    outputBudget,
    resolvedPerm,
    workspaceFor,
    createDispatchTicket,
    finishDispatchTicket,
    pushDispatchStep,
    recordUsage,
    memoryAdd,
    auditLog,
    withIdempotency,
  } = deps

  return {
    delegateCreate: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      // ★ B 档第 3 条：带 requestId 就幂等 —— 同一个请求重放不会开出第二张工单
      const create = async () => {
      const agentName = String(body.agent ?? '').trim()
      const task = String(body.task ?? '').trim()
      if (!agentName || !task) throw new Error('agent 与 task 都不能为空')
      const parentName = String(body.parentAgent ?? '').trim()
  
      // 找成员
      const member = db
        .prepare(
          `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey
           FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
           WHERE ga.group_id=?1 AND a.name=?2`,
        )
        .get(gid, agentName) as
        | { id: string; name: string; model: string; baseUrl: string; apiKey: string }
        | undefined
      if (!member) throw new Error(`团队里没有成员「${agentName}」`)
  
      // 工作区与权限沿用当前会话
      const group = db
        .prepare('SELECT COALESCE(workspace_path,\'\') AS ws, COALESCE(kind,\'group\') AS kind FROM groups WHERE id=?1')
        .get(gid) as { ws?: string; kind?: string } | undefined
      const workspace = workspaceFor(gid, group?.ws)
      const permission = resolvedPerm(gid)
      const channel: 'sdk' | 'headless' = group?.kind === 'work' ? 'headless' : 'sdk'
      const maxTokens = outputBudget(group?.kind)
  
      // key 解密
      let key = String(member.apiKey ?? '')
      if (key && !key.startsWith('sk-')) {
        try {
          key = (await decryptOne(key)) ?? key
        } catch {
          /* 用原值 */
        }
      }
  
      const id = `del-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const now = new Date().toISOString()
      // ★ A 档第 2 条（照 Orca 的 dispatch depth）：限制嵌套派活层数。
      //   调用者如果是"被派的成员"，它的深度 = 它自己那次派活所处的层级 + 1。
      //   默认上限 4（与 Orca 对齐：负责人 → 成员 → 成员 → 成员）；可用 AT_DELEGATE_MAX_DEPTH 调。
      const maxDepth = Math.max(1, Number(process.env.AT_DELEGATE_MAX_DEPTH ?? 4) || 4)
      const callerDepth = parentName ? delegations.depthOf(gid, parentName) : 0
      if (parentName && callerDepth >= maxDepth) {
        throw new Error(
          `嵌套派活超限：${parentName} 已经在第 ${callerDepth} 层，最多 ${maxDepth} 层。请自己做，或把结果交回上一层。`,
        )
      }
      delegations.ensureTable()
      delegations.create({
        id,
        gid,
        parent: parentName,
        agent: agentName,
        task,
        depth: callerDepth + 1,
        now,
      })
  
      const ticketId = createDispatchTicket(
        gid,
            parentName || '负责人',
        agentName,
        task,
        { taskKey: id },
        rt(gid).steps,
      )
      auditLog('delegateCreate', `id=${id} agent=${agentName}`)
  
      // 异步跑，不阻塞工具调用
      const startedAt = Date.now()
      void (async () => {
        try {
          const res = await callMember(
            gid,
            workspace,
            permission,
            { ...member, apiKey: key },
            task,
            maxTokens,
            channel,
            true,
            false,
            // 团队任务：带上角色身份块（2026-11-26）
            true,
            // ★ 2026-11-26：委派用独立会话。
            //   以前不传 sessionTag，恰好落在成员"工作区"那条无 tag 会话上；
            //   现在任务轮默认复用这条会话（AT_TASK_SESSION=member），委派再挤进来
            //   就会跟同一成员的调度任务并发跑同一个 DSH 会话 —— 上下文互相踩。
            { sessionTag: `delegate-${id}` },
          )
          const ok = Boolean(res.ok && String(res.text || '').trim())
          // token 记账：MCP 委派这条路径以前完全不记账，
          // 但它照样真实调用了模型、照样花钱 —— 面板上却看不到。
          try {
            const u = res.usage
            recordUsage(
              gid,
              agentName,
              u && u.input > 0 ? u.input : Math.round((String(task).length + 200) / 4),
              u && u.output > 0 ? u.output : Math.round(String(res.text || '').length / 4),
              u?.reasoning ?? 0,
            )
          } catch {
            /* 记账失败不影响主流程 */
          }
          delegations.set(id, { status: ok ? 'completed' : 'failed', result: String(res.text || res.error || '') })
          finishDispatchTicket(ticketId, ok, String(res.text || '').slice(0, 800))
          // 交付单独记一条：跟上面的「派活」不是一回事
          pushDispatchStep(
            rt(gid).steps,
            parentName || '负责人',
            agentName,
            ok,
            Date.now() - startedAt,
            String(res.text || res.error || '').slice(0, 400),
            ticketId,
            0,
            String(res.text || res.error || ''),
          )
          try {
            memoryAdd(gid, agentName, ok ? '总结' : '问题', `委派：${task.slice(0, 40)}`, String(res.text || '').slice(-600))
          } catch {
            /* ignore */
          }
        } catch (e) {
          delegations.set(id, { status: 'failed', result: String((e as Error)?.message ?? e) })
          finishDispatchTicket(ticketId, false, String((e as Error)?.message ?? e))
          pushDispatchStep(
            rt(gid).steps,
            parentName || '负责人',
            agentName,
            false,
            Date.now() - startedAt,
            String((e as Error)?.message ?? e),
            ticketId,
            0,
            String((e as Error)?.message ?? e),
          )
        }
      })()
  
      return { task_id: id, agent: agentName, status: 'running' }
      }
      return await withIdempotency(gid, 'delegateCreate', body.requestId, create)
    },

    delegateStatus: async (body) => {
      const ids = Array.isArray(body.taskIds) ? (body.taskIds as unknown[]).map(String) : []
      const waitMs = typeof body.waitMs === 'number' ? Math.min(60000, Math.max(0, body.waitMs)) : -1
      const read = () =>
        ids.map((id) => {
          const row = delegations.get(id)
          return row
            ? {
                task_id: row.id,
                agent: row.agent,
                status: row.status,
                result: row.result,
                progress: row.progress,
              }
            : { task_id: id, agent: '', status: 'unknown', result: '', progress: '' }
        })
      const done = (list: Array<{ status: string }>) =>
        list.every((x) => ['completed', 'failed', 'canceled'].includes(x.status))
      let list = read()
      if (waitMs >= 0 && !done(list)) {
        const deadline = waitMs === 0 ? Number.POSITIVE_INFINITY : Date.now() + waitMs
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 400))
          list = read()
          if (done(list)) break
        }
      }
      return { tasks: list }
    },

    delegateCancel: (body) => {
      const id = String(body.taskId ?? '').trim()
      if (!id) return { ok: false, reason: '缺少 task_id' }
      delegations.set(id, { status: 'canceled' })
      return { ok: true, task_id: id }
    },
  }
}
