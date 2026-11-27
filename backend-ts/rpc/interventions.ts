/**
 * 全局待处理中心 RPC（2026-11-27，照 CrewVela 的 InterventionCenter）
 *
 * 解决的问题：审批、成员提问、待合并/验证未过的改动散在三个表里，
 * 用户切到别的团队就**看不到别的团队还有活等他**。CrewVela 把这些聚合成一个
 * 跨项目的"待处理"中心（kind / severity / recommended_action / snooze / dismiss）。
 *
 * 这一版只做**只读聚合**：不新建业务表、不复制状态，直接把三张表的 pending 行
 * 翻译成统一条目，附带定位信息（gid / source / sourceId），由前端调用现有的
 * `approvalDecide` / `questionAnswer` / `mergeApply` 处理。为什么不做服务端 resolve：
 * 这三个动作的副作用（唤醒整轮、重开任务、合并暂存区）都已经有实现，
 * 在这里再写一份必然漂移；中心的价值是"看得见 + 跳得过去"。
 */

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}
import { evaluateQuiescence } from '../core/governance.ts'

export interface InterventionsRpcDeps {
  db: Db | null
}

export type InterventionKind = 'approval_required' | 'agent_input_required' | 'merge_pending' | 'merge_blocked' | 'retry_exhausted' | 'semantic_review' | 'dependency_blocked'
export type InterventionSeverity = 'critical' | 'high' | 'medium' | 'low'
export type InterventionAction = 'approve' | 'respond' | 'review' | 'retry'

/** 一条待处理（跨团队；字段和 CrewVela 的 InterventionRecord 对齐，去掉他们项目/任务的专有字段） */
export interface InterventionItem {
  id: string
  /** 去重指纹：同一条待办的多次轮询只显示一次 */
  fingerprint: string
  kind: InterventionKind
  severity: InterventionSeverity
  recommendedAction: InterventionAction
  gid: string
  groupName: string
  title: string
  summary: string
  source: 'approval' | 'question' | 'merge' | 'run' | 'governance' | 'dependency'
  sourceId: string
  createdAt: string
}

const SEVERITY_RANK: Record<InterventionSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }

function str(v: unknown): string {
  return String(v ?? '').trim()
}

function clip(v: unknown, n: number): string {
  const s = str(v).replace(/\s+/g, ' ')
  return s.length > n ? `${s.slice(0, n)}…` : s
}

export function createInterventionsRpc(deps: InterventionsRpcDeps) {
  const { db } = deps

  const groupNameMap = (): Map<string, string> => {
    const map = new Map<string, string>()
    if (!db) return map
    try {
      const rows = db.prepare('SELECT id, name FROM groups').all() as Row[]
      for (const r of rows) {
        const id = str(r.id)
        if (id) map.set(id, str(r.name) || id)
      }
    } catch {
      /* 空库/老库：名字退回 gid */
    }
    return map
  }

  const approvalItems = (names: Map<string, string>, limit: number): InterventionItem[] => {
    try {
      const rows = db!
        .prepare(
          "SELECT id, gid, kind, title, payload, requested_by, created_at FROM approvals WHERE status='pending' ORDER BY created_at DESC LIMIT ?1",
        )
        .all(limit) as Row[]
      return rows.map((r) => {
        const gid = str(r.gid)
        const id = str(r.id)
        return {
          id: `approval:${id}`,
          fingerprint: `approval:${id}`,
          kind: 'approval_required',
          severity: 'high',
          recommendedAction: 'approve',
          gid,
          groupName: names.get(gid) ?? gid,
          title: `待批准：${clip(r.title || r.kind, 80)}`,
          summary: `${str(r.requested_by) ? `${str(r.requested_by)} 发起` : '工具需要确认'}${str(r.payload) ? `；${clip(r.payload, 160)}` : ''}`,
          source: 'approval',
          sourceId: id,
          createdAt: str(r.created_at),
        }
      })
    } catch {
      return []
    }
  }

  const questionItems = (names: Map<string, string>, limit: number): InterventionItem[] => {
    try {
      const rows = db!
        .prepare(
          "SELECT id, gid, kind, question, asked_by, created_at FROM pending_questions WHERE status='pending' ORDER BY created_at DESC LIMIT ?1",
        )
        .all(limit) as Row[]
      return rows.map((r) => {
        const gid = str(r.gid)
        const id = str(r.id)
        return {
          id: `input:${id}`,
          fingerprint: `input:${id}`,
          kind: 'agent_input_required',
          severity: 'high',
          recommendedAction: 'respond',
          gid,
          groupName: names.get(gid) ?? gid,
          title: `等待回复：${clip(r.question || r.kind, 90)}`,
          summary: str(r.asked_by) ? `${str(r.asked_by)} 需要你回答后才能继续` : '成员提问后暂停，等你回答',
          source: 'question',
          sourceId: id,
          createdAt: str(r.created_at),
        }
      })
    } catch {
      return []
    }
  }

  const mergeItems = (names: Map<string, string>, limit: number): InterventionItem[] => {
    try {
      const rows = db!
        .prepare(
          "SELECT id, gid, status, summary, note, created_at FROM pending_merges WHERE status IN ('pending','blocked') ORDER BY created_at DESC LIMIT ?1",
        )
        .all(limit) as Row[]
      return rows.map((r) => {
        const gid = str(r.gid)
        const id = str(r.id)
        const blocked = str(r.status) === 'blocked'
        return {
          id: `merge:${id}`,
          fingerprint: `merge:${id}:${str(r.status)}`,
          kind: blocked ? 'merge_blocked' : 'merge_pending',
          severity: blocked ? 'high' : 'medium',
          recommendedAction: 'review',
          gid,
          groupName: names.get(gid) ?? gid,
          title: `${blocked ? '验证未过 · 待处理' : '待合并'}：${clip(r.summary, 80)}`,
          summary: clip(r.note || '这一轮的改动还在隔离区，确认后才合入主目录', 200),
          source: 'merge',
          sourceId: id,
          createdAt: str(r.created_at),
        }
      })
    } catch {
      return []
    }
  }

  /**
   * 重试耗尽的任务（`work_run_items.state='failed'`）：调度器已经按 maxAttempts 停手，
   * 再怎么等也不会自己好，必须有人决定"改需求 / 换人 / 放弃"。CrewVela 把这类定为
   * critical + retry。
   */
  const failedTaskItems = (names: Map<string, string>, limit: number): InterventionItem[] => {
    try {
      const rows = db!
        .prepare(
          `SELECT i.task_id AS task_id, i.who AS who, i.task AS task, i.updated_at AS updated_at, r.gid AS gid
           FROM work_run_items i JOIN work_runs r ON r.id = i.run_id
           WHERE i.state='failed' ORDER BY i.updated_at DESC LIMIT ?1`,
        )
        .all(limit) as Row[]
      return rows.map((r) => {
        const gid = str(r.gid)
        const taskId = str(r.task_id)
        return {
          id: `retry:${gid}:${taskId}`,
          fingerprint: `retry:${gid}:${taskId}:${str(r.updated_at)}`,
          kind: 'retry_exhausted' as const,
          severity: 'critical' as const,
          recommendedAction: 'retry' as const,
          gid,
          groupName: names.get(gid) ?? gid,
          title: `重试耗尽：${clip(r.task, 80) || taskId}`,
          summary: `${str(r.who) || '成员'} 连续失败后已停止自动重试，需要你决定改需求、换人还是放弃`,
          source: 'run' as const,
          sourceId: taskId,
          createdAt: str(r.updated_at),
        }
      })
    } catch {
      return []
    }
  }

  /**
   * 静默期收口确认（照 CrewVela `evaluate_quiescence`）：一轮已经停了（done/interrupted），
   * 但"该不该算完成"没人拍板。规则在 `core/governance.ts`：
   *   · 还有 pending 审批/提问/合并 → 已有条目，这里不重复；
   *   · 全部失败 → critical「本轮全部失败」；
   *   · 正常完成 / 有待复核 → high「待确认收口」。
   * 用 `settings` 的 `gov.ack.<gid>` 记住"人已经确认过这个指纹"，同一状态只提醒一次。
   */
  const governanceItems = (
    names: Map<string, string>,
    limit: number,
    existing: InterventionItem[],
  ): InterventionItem[] => {
    try {
      const runs = db!
        .prepare(
          "SELECT id AS run_id, gid, status, updated_at FROM work_runs WHERE status IN ('done','interrupted') ORDER BY updated_at DESC LIMIT ?1",
        )
        .all(limit) as Row[]
      const latestByGid = new Map<string, Row>()
      for (const r of runs) {
        const gid = str(r.gid)
        if (gid && !latestByGid.has(gid)) latestByGid.set(gid, r)
      }
      const out: InterventionItem[] = []
      for (const [gid, run] of latestByGid) {
        if (existing.some((x) => x.gid === gid)) continue
        const rows = db!.prepare('SELECT state FROM work_run_items WHERE run_id=?1').all(str(run.run_id)) as Row[]
        const states = rows.map((x) => str(x.state)).filter(Boolean)
        const res = evaluateQuiescence({
          taskStates: states,
          pendingQuestions: 0,
          pendingApprovals: 0,
          mergeBlocked: false,
        })
        if (res.disposition === 'clear_to_complete') continue
        try {
          const ack = db!.prepare('SELECT value FROM settings WHERE key=?1').get(`gov.ack.${gid}`) as
            | { value?: string }
            | undefined
          if (String(ack?.value ?? '') === res.fingerprint) continue
        } catch {
          /* 没有 settings 表：照常提醒 */
        }
        // 暂缓：同一指纹、未到期 → 不提醒（到期后自动回来）
        try {
          const sn = db!.prepare('SELECT value FROM settings WHERE key=?1').get(`gov.snooze.${gid}`) as
            | { value?: string }
            | undefined
          const [fp, untilRaw] = String(sn?.value ?? '').split('|')
          if (fp === res.fingerprint && Number(untilRaw) > Date.now()) continue
        } catch {
          /* 没有 settings 表：照常提醒 */
        }
        const allFailed = res.reason === 'all_failed'
        out.push({
          id: `gov:${gid}:${str(run.run_id)}`,
          fingerprint: res.fingerprint,
          kind: 'semantic_review',
          severity: allFailed ? 'critical' : 'high',
          recommendedAction: 'review',
          gid,
          groupName: names.get(gid) ?? gid,
          title: allFailed
            ? `本轮全部失败，待你决定（${states.length} 个任务）`
            : `本轮已结束，待确认收口（${states.length} 个任务）`,
          summary: allFailed
            ? '没有任何任务交付成功：不装完成。请决定改需求、换人还是放弃。'
            : `静默期检查：${res.reason}。确认结果可接受后点「已复核」；不满意就回原团队继续。`,
          source: 'governance',
          sourceId: str(run.run_id),
          createdAt: str(run.updated_at),
        })
      }
      return out
    } catch {
      return []
    }
  }

  /**
   * 依赖阻塞：任务本身没跑（或被跳过），因为上游 blocked/failed。
   * 调度器把这类任务也落成 `blocked`，deps 里有上游 id —— 用它反查谁连坐了谁。
   * CrewVela 把这类定为 medium + 打开项目。
   */
  const dependencyBlockedItems = (names: Map<string, string>, limit: number): InterventionItem[] => {
    try {
      const rows = db!
        .prepare(
          `SELECT i.run_id AS run_id, i.task_id AS task_id, i.state AS state, i.deps AS deps,
                  i.task AS task, i.who AS who, i.updated_at AS updated_at, r.gid AS gid
           FROM work_run_items i JOIN work_runs r ON r.id = i.run_id
           ORDER BY i.updated_at DESC LIMIT ?1`,
        )
        .all(limit * 3) as Row[]
      const stateOf = new Map<string, string>()
      for (const r of rows) stateOf.set(`${str(r.run_id)}:${str(r.task_id)}`, str(r.state))
      const out: InterventionItem[] = []
      for (const r of rows) {
        const state = str(r.state)
        if (state !== 'blocked' && state !== 'ready') continue
        let deps: string[] = []
        try {
          const parsed = JSON.parse(str(r.deps) || '[]')
          deps = Array.isArray(parsed) ? parsed.map((x) => str(x)) : []
        } catch {
          deps = []
        }
        const dead = deps.filter((d) => {
          const s = stateOf.get(`${str(r.run_id)}:${d}`)
          return s === 'blocked' || s === 'failed' || s === 'cancelled'
        })
        if (!dead.length) continue
        const gid = str(r.gid)
        out.push({
          id: `dep:${gid}:${str(r.run_id)}:${str(r.task_id)}`,
          fingerprint: `dep:${gid}:${str(r.run_id)}:${str(r.task_id)}`,
          kind: 'dependency_blocked',
          severity: 'medium',
          recommendedAction: 'review',
          gid,
          groupName: names.get(gid) ?? gid,
          title: `依赖阻塞：${clip(r.task, 80) || str(r.task_id)}`,
          summary: `上游 ${dead.join('、')} 未完成，这个任务没有启动；解除上游后说「继续」即可`,
          source: 'dependency',
          sourceId: str(r.task_id),
          createdAt: str(r.updated_at),
        })
      }
      return out
    } catch {
      return []
    }
  }

  return {
    /**
     * 跨团队待处理列表。
     *
     * body: { limit?: number, gid?: string }。`gid` 只是可选的"只看这个团队"，
     * 默认不传 = 全看（中心的意义就是切了团队也还能看到别的团队在等人）。
     */
    interventionList: (body?: { limit?: number; gid?: string }) => {
      const empty = { approval: 0, question: 0, merge: 0, run: 0 }
      if (!db) {
        return { ok: false, error: '数据库不可用', items: [] as InterventionItem[], counts: empty, total: 0 }
      }
      const limit = Math.max(1, Math.min(300, Math.round(Number(body?.limit ?? 100) || 100)))
      const only = str(body?.gid)
      const names = groupNameMap()
      const base = [
        ...approvalItems(names, limit),
        ...questionItems(names, limit),
        ...mergeItems(names, limit),
        ...failedTaskItems(names, limit),
        ...dependencyBlockedItems(names, limit),
      ]
      const all = [...base, ...governanceItems(names, limit, base)]
      const filtered = only ? all.filter((x) => x.gid === only) : all
      filtered.sort(
        (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.createdAt.localeCompare(a.createdAt),
      )
      const items = filtered.slice(0, limit)
      return {
        ok: true,
        items,
        counts: {
          approval: items.filter((x) => x.source === 'approval').length,
          question: items.filter((x) => x.source === 'question').length,
          merge: items.filter((x) => x.source === 'merge').length,
          run: items.filter((x) => x.source === 'run').length,
          governance: items.filter((x) => x.source === 'governance').length,
          dependency: items.filter((x) => x.source === 'dependency').length,
        },
        total: filtered.length,
      }
    },

    /**
     * 「已复核」：记下这个指纹，同一状态不再提醒（下一次任务状态变化会换指纹）。
     * 只写 settings，不动任何业务表 —— 治理确认是"人看过了"，不是"批准了某个动作"。
     */
    interventionDismiss: (body?: { gid?: string; fingerprint?: string; snoozeMinutes?: number }) => {
      const gid = str(body?.gid)
      const fingerprint = str(body?.fingerprint)
      const snooze = Math.max(0, Math.min(10080, Math.round(Number(body?.snoozeMinutes ?? 0) || 0)))
      if (!db || !gid || !fingerprint) return { ok: false, error: '缺少 gid 或 fingerprint' }
      try {
        if (snooze > 0) {
          // 暂缓：记到什么时候，不用改业务状态
          const until = Date.now() + snooze * 60_000
          db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?1,?2)').run(
            `gov.snooze.${gid}`,
            `${fingerprint}|${until}`,
          )
          return { ok: true, gid, fingerprint, snoozedUntil: until }
        }
        db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?1,?2)').run(`gov.ack.${gid}`, fingerprint)
        return { ok: true, gid, fingerprint }
      } catch {
        return { ok: false, error: '写入确认状态失败' }
      }
    },
  }
}
