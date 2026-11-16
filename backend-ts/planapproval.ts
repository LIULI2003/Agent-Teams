/**
 * 一句话项目的「计划审批」存储。
 *
 * 工作模式先让负责人出一份计划（目标 / 范围 / 假设 / 验收 / 任务图），
 * 存进 pending_plans；用户批准之前不跑任务图、不烧执行 token。
 */

export interface PlanDb {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
}

export interface PendingPlan {
  gid: string
  planId: string
  request: string
  reply: string
  goal: string
  scope: string
  assumptions: string[]
  acceptance: string[]
  contract: string
  tasks: Array<Record<string, unknown>>
  planJson: string
  createdAt: string
}

export function ensurePendingPlanTable(db: PlanDb | null): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS pending_plans (
      gid TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      request TEXT NOT NULL DEFAULT '',
      reply TEXT NOT NULL DEFAULT '',
      goal TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL DEFAULT '',
      assumptions TEXT NOT NULL DEFAULT '[]',
      acceptance TEXT NOT NULL DEFAULT '[]',
      contract TEXT NOT NULL DEFAULT '',
      tasks TEXT NOT NULL DEFAULT '[]',
      plan_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );`)
  } catch {
    /* ignore */
  }
}

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  const s = String(v ?? '').trim()
  if (!s) return []
  return s
    .split(/\r?\n|；|;/)
    .map((x) => x.replace(/^[-*·\d.\s]+/, '').trim())
    .filter(Boolean)
}

function str(v: unknown): string {
  return String(v ?? '').trim()
}

export function savePendingPlan(
  db: PlanDb | null,
  gid: string,
  request: string,
  plan: Record<string, unknown>,
): PendingPlan | null {
  if (!db || !gid) return null
  ensurePendingPlanTable(db)
  const now = new Date().toISOString()
  const planId = `pl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const tasks = Array.isArray(plan.tasks) ? (plan.tasks as Array<Record<string, unknown>>) : []
  const goal = str(plan.goal) || str(plan.reply) || request.slice(0, 300)
  const scope = str(plan.scope)
  const assumptions = arr(plan.assumptions)
  const acceptance = arr(plan.acceptance)
  const contract = str(plan.contract)
  const row: PendingPlan = {
    gid,
    planId,
    request,
    reply: str(plan.reply),
    goal,
    scope,
    assumptions,
    acceptance,
    contract,
    tasks,
    planJson: JSON.stringify(plan),
    createdAt: now,
  }
  try {
    db.prepare(
      `INSERT INTO pending_plans
       (gid,plan_id,request,reply,goal,scope,assumptions,acceptance,contract,tasks,plan_json,created_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
       ON CONFLICT(gid) DO UPDATE SET
         plan_id=excluded.plan_id,
         request=excluded.request,
         reply=excluded.reply,
         goal=excluded.goal,
         scope=excluded.scope,
         assumptions=excluded.assumptions,
         acceptance=excluded.acceptance,
         contract=excluded.contract,
         tasks=excluded.tasks,
         plan_json=excluded.plan_json,
         created_at=excluded.created_at`,
    ).run(
      row.gid,
      row.planId,
      row.request,
      row.reply,
      row.goal,
      row.scope,
      JSON.stringify(row.assumptions),
      JSON.stringify(row.acceptance),
      row.contract,
      JSON.stringify(row.tasks),
      row.planJson,
      row.createdAt,
    )
  } catch {
    return null
  }
  return row
}

export function getPendingPlan(db: PlanDb | null, gid: string): PendingPlan | null {
  if (!db || !gid) return null
  ensurePendingPlanTable(db)
  try {
    const r = db.prepare('SELECT * FROM pending_plans WHERE gid=?1').get(gid) as
      | Record<string, unknown>
      | undefined
    if (!r) return null
    const parseArr = (v: unknown): string[] => {
      try {
        const a = JSON.parse(String(v ?? '[]'))
        return Array.isArray(a) ? a.map(String) : []
      } catch {
        return []
      }
    }
    const parseTasks = (v: unknown): Array<Record<string, unknown>> => {
      try {
        const a = JSON.parse(String(v ?? '[]'))
        return Array.isArray(a) ? (a as Array<Record<string, unknown>>) : []
      } catch {
        return []
      }
    }
    return {
      gid: String(r.gid ?? gid),
      planId: String(r.plan_id ?? ''),
      request: String(r.request ?? ''),
      reply: String(r.reply ?? ''),
      goal: String(r.goal ?? ''),
      scope: String(r.scope ?? ''),
      assumptions: parseArr(r.assumptions),
      acceptance: parseArr(r.acceptance),
      contract: String(r.contract ?? ''),
      tasks: parseTasks(r.tasks),
      planJson: String(r.plan_json ?? '{}'),
      createdAt: String(r.created_at ?? ''),
    }
  } catch {
    return null
  }
}

export function clearPendingPlan(db: PlanDb | null, gid: string): void {
  if (!db || !gid) return
  try {
    ensurePendingPlanTable(db)
    db.prepare('DELETE FROM pending_plans WHERE gid=?1').run(gid)
  } catch {
    /* ignore */
  }
}

/**
 * 细粒度修改待批准计划：只改传入字段，保留原 planId（审批也仍指向它）。
 * tasks 若传入则整体替换；这是“只改计划某一项”的后端入口。
 */
export function revisePendingPlan(
  db: PlanDb | null,
  gid: string,
  patch: {
    goal?: string
    scope?: string
    assumptions?: string[]
    acceptance?: string[]
    contract?: string
    tasks?: Array<Record<string, unknown>>
  },
): PendingPlan | null {
  if (!db || !gid) return null
  const cur = getPendingPlan(db, gid)
  if (!cur) return null
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(cur.planJson) as Record<string, unknown>
  } catch {
    raw = {}
  }
  if (patch.goal !== undefined) raw.goal = patch.goal
  if (patch.scope !== undefined) raw.scope = patch.scope
  if (patch.assumptions !== undefined) raw.assumptions = patch.assumptions
  if (patch.acceptance !== undefined) raw.acceptance = patch.acceptance
  if (patch.contract !== undefined) raw.contract = patch.contract
  if (patch.tasks !== undefined) raw.tasks = patch.tasks
  const now = new Date().toISOString()
  const tasks = Array.isArray(raw.tasks) ? (raw.tasks as Array<Record<string, unknown>>) : []
  const goal = str(raw.goal) || cur.goal
  try {
    db.prepare(
      `UPDATE pending_plans SET goal=?1, scope=?2, assumptions=?3, acceptance=?4,
       contract=?5, tasks=?6, plan_json=?7, created_at=?8 WHERE gid=?9`,
    ).run(
      goal,
      str(raw.scope),
      JSON.stringify(arr(raw.assumptions)),
      JSON.stringify(arr(raw.acceptance)),
      str(raw.contract),
      JSON.stringify(tasks),
      JSON.stringify(raw),
      now,
      gid,
    )
  } catch {
    return null
  }
  return getPendingPlan(db, gid)
}

/** 用户批准计划的短指令；不带这句就走新需求。 */
export function isPlanApprovalText(text: string): boolean {
  return /^(开始|开工|批准|同意|执行计划|按计划执行|开始执行|批准并开始|confirm|approve|start)\s*[。.!！]?$/i.test(
    String(text ?? '').trim(),
  )
}

/** 给聊天区/UI 的摘要文本。 */
export function formatPlanSummary(plan: PendingPlan): string {
  const lines = ['【计划待批准】', `目标：${plan.goal || '（未填写）'}`]
  if (plan.scope) lines.push(`范围：${plan.scope}`)
  if (plan.assumptions.length) {
    lines.push('假设：', ...plan.assumptions.map((x) => `· ${x}`))
  }
  if (plan.acceptance.length) {
    lines.push('验收标准：', ...plan.acceptance.map((x) => `· ${x}`))
  }
  if (plan.tasks.length) {
    lines.push('任务图：')
    for (const t of plan.tasks.slice(0, 12)) {
      const id = String(t.id ?? '?')
      const to = String(t.to ?? t.owner ?? '?')
      const ask = String(t.ask ?? t.title ?? '').slice(0, 100)
      const deps = Array.isArray(t.deps) && t.deps.length ? `（依赖 ${t.deps.join('、')}）` : ''
      lines.push(`· ${id} → ${to}：${ask}${deps}`)
    }
  }
  lines.push('', '批准后才开始执行；回复「开始」或点「批准并开始」。要改计划直接说哪里要改。')
  return lines.join('\n')
}
