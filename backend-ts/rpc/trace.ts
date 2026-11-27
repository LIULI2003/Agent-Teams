/**
 * 会话轨迹 RPC（2026-11-27，对齐 DSH 的「事件溯源 + session-query 冷读」）
 *
 * 三个只读入口：
 *   trajectorySessions  最近的 DSH 会话（按工作区过滤、带预览/模型/工具计数）
 *   trajectoryGet       一个会话的完整轨迹（轮次 → 步骤，回放用）
 *   trajectorySearch    字面量搜索历史会话的事件正文
 *
 * 数据源是 engine/session-session-persistence-jsonl 落盘的**不可变会话日志**，
 * 通过 engine/session-query 冷读。不碰产品的 messages/run_events，也不写库 ——
 * 这里就是审计视角：DSH 记了什么，界面就能看到什么。
 */
import { exportTrajectory, listTrajectorySessions, readTrajectory, searchTrajectory } from '../core/trajectory.ts'

export interface TraceRpcDeps {
  /** 会话落盘根覆盖（测试 / 自定义 AT_DSH_SESSIONS 时传）。 */
  sessionsRoot?: () => string
}

export function createTraceRpc(deps: TraceRpcDeps = {}) {
  const rootOf = (): string | undefined => deps.sessionsRoot?.()

  return {
    trajectorySessions: async (body: Record<string, unknown>) => {
      const result = await listTrajectorySessions({
        ...(rootOf() ? { root: rootOf() } : {}),
        limit: Number(body.limit) || undefined,
        cwd: body.cwd ? String(body.cwd) : undefined,
        includeSubagents: body.includeSubagents === true,
      })
      return {
        ok: true,
        root: result.root,
        scanned: result.scanned,
        truncated: result.truncated,
        sessions: result.sessions,
      }
    },

    trajectoryGet: async (body: Record<string, unknown>) => {
      const sessionId = String(body.sessionId ?? body.id ?? '').trim()
      if (!sessionId) throw new Error('缺少 sessionId')
      const trajectory = await readTrajectory(sessionId, {
        ...(rootOf() ? { root: rootOf() } : {}),
        maxSteps: Number(body.maxSteps) || undefined,
      })
      return { ok: true, trajectory }
    },

    trajectorySearch: async (body: Record<string, unknown>) => {
      const result = await searchTrajectory(String(body.text ?? body.query ?? ''), {
        ...(rootOf() ? { root: rootOf() } : {}),
        limitSessions: Number(body.limitSessions) || undefined,
        perSession: Number(body.perSession) || undefined,
        cwd: body.cwd ? String(body.cwd) : undefined,
      })
      return { ok: true, ...result }
    },

    /** 导出审计副本（Markdown + JSONL），给「轨迹」页的导出按钮用。 */
    trajectoryExport: async (body: Record<string, unknown>) => {
      const sessionId = String(body.sessionId ?? body.id ?? '').trim()
      if (!sessionId) throw new Error('缺少 sessionId')
      const result = await exportTrajectory(sessionId, {
        ...(rootOf() ? { root: rootOf() } : {}),
        ...(body.outDir ? { outDir: String(body.outDir) } : {}),
      })
      return { ok: true, ...result }
    },
  }
}
