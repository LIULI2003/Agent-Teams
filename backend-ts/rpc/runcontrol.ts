/**
 * 运行控制 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 三个都在"人插手一轮运行"的路径上：
 *   workRun     手动触发一次工作轮（不经过聊天）
 *   runRetry    把某个失败任务再跑一次（带熔断与血缘）
 *   reviewTask  对某个任务的产出做一次人工复核（调模型 + 落检查点）
 *
 * 依赖的是数据库 / 账本 / 调模型函数 —— 都由调用方注入，所以这层只管流程，不碰具体实现。
 */
import { join } from 'node:path'
import { appendRunEvent, findLatestRun, findUnfinishedRun, loadRun, saveCheckpoint } from '../core/runledger.ts'
import { agentKeys } from '../core/dpapi.ts'
import { extractJson } from '../capability/planjson.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface RunControlRpcDeps {
  db: Db | null
  currentGroupId: (body: Row) => string
  /** 某个任务连续失败了几次（熔断判据） */
  taskFailureStreak: (gid: string, taskId: string) => number
  /** 记一条返工欠账 */
  writeTaskFeedback: (gid: string, taskId: string, kind: string, note: string) => void
  /** 调一个成员（DSH 通道） */
  callMember: (...args: unknown[]) => Promise<{
    ok: boolean
    text: string
    agent?: string
    agentId?: string
    elapsedMs?: number
    rawError?: string
  }>
  /** 会话对应的工作区绝对路径 */
  workspaceFor: (gid: string, prefer?: string) => string
  workspacePath: (gid: string) => string
}

export function createRunControlRpc(deps: RunControlRpcDeps) {
  const { db, currentGroupId, taskFailureStreak, writeTaskFeedback, callMember, workspaceFor, workspacePath } = deps

  return {
    workRun: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      // 优先"还没跑完的轮次"；没有的话就展示最近一轮（跑完了也保留在任务图里）
      let st = findUnfinishedRun(db as never, gid)
      if (!st) st = findLatestRun(db as never, gid)
      if (!st) return { ok: true, run: null }
      // 推导"当前进行中的任务"：依赖全完成、自己没完成的那批里排最前的一个
      const doneSet = new Set(st.tasks.filter((t) => t.done).map((t) => t.id))
      let running = ''
      for (const t of st.tasks) {
        if (t.done) continue
        const depsOk = (t.deps ?? []).every((d) => doneSet.has(String(d).replace(/^file:/, '')) || doneSet.has(d))
        if (depsOk) { running = t.id; break }
      }
      const tasks = st.tasks.map((t, i) => {
        const depsArr = (t.deps ?? []).map((d) => String(d).replace(/^file:/, ''))
        let status = t.done ? 'done' : 'pending'
        if (t.id === running) status = 'running'
        return {
          id: t.id,
          seq: i,
          who: t.who,
          title: t.task.slice(0, 80),
          deps: depsArr,
          status,
          output: String(t.output ?? '').trim().slice(-300),
          verify: String(t.verify ?? ''),
        }
      })
      const doneCount = tasks.filter((t) => t.status === 'done').length
      return {
        ok: true,
        run: {
          runId: st.runId,
          request: st.request.slice(0, 140),
          status: st.status,
          done: doneCount,
          total: tasks.length,
          tasks,
        },
      }
    },

    runRetry: (body) => {
      const gid = currentGroupId(body)
      if (!db) throw new Error('数据库不可用')
      const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
      const taskId = String(body.taskId ?? '')
      if (!runId || !taskId) throw new Error('缺少 runId/taskId')
      const st = loadRun(db as never, runId)
      if (!st || st.gid !== gid) throw new Error('找不到这一轮')
      if (st.status === 'running' && r.gid === gid && r.busy) throw new Error('这一轮还在跑，先停止再重试')
      const row = st.tasks.find((t) => t.id === taskId)
      if (!row) throw new Error('找不到这个任务')
      // ★ A 档第 5/6 条：熔断 + 决策闸门
      //   · 连续失败达到阈值 → 拒绝继续重试（照 Orca 的 circuit_broken），
      //     除非显式 force（人工确认过）。
      //   · 有未决闸门 → 先回答闸门，否则重试也没意义。
      const streak = taskFailureStreak(runId, taskId)
      const maxFailures = Math.max(1, Number(process.env.AT_TASK_MAX_FAILURES ?? 3) || 3)
      if (streak >= maxFailures && body.force !== true) {
        appendRunEvent(
          db as never,
          runId,
          gid,
          'task_circuit_broken',
          taskId,
          `连续失败 ${streak} 次（上限 ${maxFailures}），已熔断`,
        )
        throw new Error(
          `这个任务已经连续失败 ${streak} 次（上限 ${maxFailures}），已熔断。` +
            `先看证据改任务，或者显式强制重试。`,
        )
      }
      //   记下"上一次是哪次 dispatch 的结果产生了这次重试"，账本里能追溯。
      //   取这个任务最近一条 task_end 里的 dispatch 编号。
      let retryOf = ''
      try {
        const lastEnd = db
          .prepare(
            "SELECT payload FROM run_events WHERE run_id=?1 AND task_id=?2 AND type='task_end' ORDER BY id DESC LIMIT 1",
          )
          .get(runId, taskId) as { payload?: string } | undefined
        const m = /dispatch=([^\s]+)/.exec(String(lastEnd?.payload ?? ''))
        retryOf = m ? m[1] : ''
      } catch {
        /* 读不到就算了，不阻断重试 */
      }
      db.prepare("UPDATE work_run_items SET done=0, output='' WHERE run_id=?1 AND task_id=?2").run(runId, taskId)
      // ★ 人工重试也进统一返工通道：把上一次失败的结论带过去，
      //   免得成员重跑时"完全不知道上次为什么没过"。
      try {
        const lastEnd = db
          .prepare(
            "SELECT payload FROM run_events WHERE run_id=?1 AND task_id=?2 AND type='task_end' ORDER BY id DESC LIMIT 1",
          )
          .get(runId, taskId) as { payload?: string } | undefined
        const prev = String(lastEnd?.payload ?? '').trim()
        if (prev) {
          writeTaskFeedback(gid, runId, taskId, 'retry', `上一次执行结果：${prev.slice(0, 1200)}`)
        }
      } catch {
        /* 读不到就不写 */
      }
      appendRunEvent(
        db as never,
        runId,
        gid,
        'run_retry',
        taskId,
        retryOf ? `manual retry from run panel retryOf=${retryOf}` : 'manual retry from run panel',
      )
      return { ok: true, runId, taskId, retryOf }
    },

    reviewTask: async (body) => {
      const gid = currentGroupId(body)
      if (!db) throw new Error('数据库不可用')
      const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
      const taskId = String(body.taskId ?? '')
      const st = loadRun(db as never, runId)
      const task = st?.tasks.find((t) => t.id === taskId)
      if (!st || !task) throw new Error('找不到这个任务')
      const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
        | { host?: string | null }
        | undefined
      if (!hostRow?.host) throw new Error('这个团队没有负责人')
      const host = db
        .prepare(
          `SELECT id,name,model,base_url AS baseUrl,api_key AS apiKey,
                  COALESCE(thinking,'low') AS thinking, COALESCE(context_window,131072) AS contextWindow
           FROM agents WHERE id=?1`,
        )
        .get(String(hostRow.host)) as
        | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
        | undefined
      if (!host) throw new Error('找不到负责人配置')
      let key = host.apiKey
      try {
        const ks = await agentKeys([{ id: host.id, api_key: host.apiKey }], host.apiKey)
        key = ks.get(host.id) ?? host.apiKey
      } catch {
        /* ignore */
      }
      const member = {
        id: host.id,
        name: host.name,
        model: host.model,
        baseUrl: host.baseUrl,
        apiKey: key,
        thinking: host.thinking,
        contextWindow: Number(host.contextWindow) || 131072,
      }
      const workspace = workspaceFor(gid, String(body.workspacePath || ''))
      const prompt =
        `Review this task before execution. Do not execute anything. Look for destructive commands, ` +
        `data loss, privilege escalation, and dangerous verify commands. Return exactly one JSON object:\n` +
        `{"safe":true|false,"risks":["..."],"suggestions":["..."]}\n\n` +
        `Task ${task.id} / owner ${task.who}:\n${task.task}\n\nDeliverable: ${task.deliverable.join(', ')}\n` +
        `Verify: ${task.verify || ''}`
      const res = await callMember(
        gid,
        workspace,
        'read-only',
        member,
        prompt,
        1800,
        'sdk',
        false,
        true,
        false,
        { maxSteps: 6, sessionTag: `task-review-${runId}-${taskId}` },
      )
      const parsed = extractJson(String(res.text ?? '')) as Record<string, unknown> | null
      if (parsed) {
        try {
          saveCheckpoint(db as never, {
            runId,
            phase: 'review',
            taskId,
            status: parsed.safe === false ? 'risky' : 'safe',
            output: JSON.stringify(parsed).slice(0, 3000),
          })
        } catch {
          /* ignore */
        }
      }
      return { ok: !!res.ok, review: parsed ?? null, raw: String(res.text ?? '').slice(0, 3000) }
    },
  }
}
