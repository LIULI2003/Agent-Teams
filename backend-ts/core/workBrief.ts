/**
 * 项目级任务时间线（Work Brief）。
 *
 * DSH 的 Session 日志擅长回答“这一轮模型和工具具体做了什么”，
 * Agent Teams 的账本擅长回答“这个项目分过哪些任务、谁负责、做到哪一步”。
 * 用户追问前几轮任务时，不能只依赖聊天历史：历史可能被压缩，任务边界、
 * 验证证据和未关闭缺陷也不在普通聊天消息里。
 *
 * 本模块把产品独有的账本折成两段稳定上下文：
 *   · 负责人收到的最近轮次时间线；
 *   · 每个执行成员收到的本轮任务地图。
 *
 * 它只读数据库，不调度、不重跑、不修改任务状态。
 */
import type { LedgerDb } from './runledger.ts'

export interface WorkBriefTask {
  id: string
  owner: string
  title: string
  state: string
  done: boolean
  deliverable: string[]
  verify: string
  output: string
  ticketId: string
}

export interface WorkBriefRun {
  id: string
  request: string
  status: string
  phase: string
  createdAt: string
  updatedAt: string
  tasks: WorkBriefTask[]
}

export interface WorkBriefIssue {
  no: number
  title: string
  status: string
  assignee: string
  evidence: string
  updatedAt: string
}

export interface WorkBriefFeedback {
  taskId: string
  kind: string
  detail: string
  createdAt: string
}

export interface WorkBrief {
  gid: string
  currentRunId: string
  runs: WorkBriefRun[]
  issues: WorkBriefIssue[]
  feedback: WorkBriefFeedback[]
}

export interface WorkBriefOptions {
  currentRunId?: string
  maxRuns?: number
  maxTasksPerRun?: number
  maxOutputChars?: number
  maxIssues?: number
  maxFeedback?: number
}

function text(value: unknown, max = 300): string {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

function parsePaths(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'))
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean).slice(0, 12) : []
  } catch {
    return []
  }
}

function queryRuns(db: LedgerDb, gid: string, limit: number): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT id,request,status,phase,created_at,updated_at
       FROM work_runs
       WHERE gid=?1
       ORDER BY updated_at DESC
       LIMIT ?2`,
    )
    .all(gid, limit) as Array<Record<string, unknown>>
}

function queryRun(db: LedgerDb, runId: string): Record<string, unknown> | undefined {
  return db
    .prepare(
      `SELECT id,request,status,phase,created_at,updated_at
       FROM work_runs WHERE id=?1`,
    )
    .get(runId) as Record<string, unknown> | undefined
}

function queryTasks(
  db: LedgerDb,
  runId: string,
  limit: number,
  maxOutputChars: number,
): WorkBriefTask[] {
  const rows = db
    .prepare(
      `SELECT task_id,who,task,deliverable,verify,output,ticket_id,done,state
       FROM work_run_items
       WHERE run_id=?1
       ORDER BY rowid ASC
       LIMIT ?2`,
    )
    .all(runId, limit) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    id: String(row.task_id ?? ''),
    owner: String(row.who ?? ''),
    title: text(row.task, 220),
    state: String(row.state ?? (Number(row.done) ? 'done' : 'ready')),
    done: Number(row.done ?? 0) === 1,
    deliverable: parsePaths(row.deliverable),
    verify: text(row.verify, 180),
    output: text(row.output, maxOutputChars),
    ticketId: String(row.ticket_id ?? ''),
  }))
}

/**
 * 收集最近轮次。当前 run 即使排在限制之外也会被补进结果，
 * 保证“继续”和当前任务追问始终基于本轮事实。
 */
export function buildWorkBrief(
  db: LedgerDb | null,
  gid: string,
  options: WorkBriefOptions = {},
): WorkBrief {
  const empty: WorkBrief = {
    gid: String(gid ?? ''),
    currentRunId: String(options.currentRunId ?? ''),
    runs: [],
    issues: [],
    feedback: [],
  }
  if (!db || !gid) return empty

  const maxRuns = Math.max(1, Math.min(12, Math.round(Number(options.maxRuns) || 5)))
  const maxTasksPerRun = Math.max(1, Math.min(32, Math.round(Number(options.maxTasksPerRun) || 12)))
  const maxOutputChars = Math.max(0, Math.min(1200, Math.round(Number(options.maxOutputChars) || 360)))
  const maxIssues = Math.max(0, Math.min(30, Math.round(Number(options.maxIssues) || 8)))
  const maxFeedback = Math.max(0, Math.min(30, Math.round(Number(options.maxFeedback) || 8)))
  const currentRunId = String(options.currentRunId ?? '')

  try {
    const rows = queryRuns(db, gid, maxRuns)
    if (currentRunId && !rows.some((row) => String(row.id ?? '') === currentRunId)) {
      const current = queryRun(db, currentRunId)
      if (current) rows.unshift(current)
    }
    const runs: WorkBriefRun[] = rows.slice(0, currentRunId ? Math.max(maxRuns, 1) : maxRuns).map((row) => {
      const id = String(row.id ?? '')
      return {
        id,
        request: text(row.request, 500),
        status: String(row.status ?? ''),
        phase: String(row.phase ?? ''),
        createdAt: String(row.created_at ?? ''),
        updatedAt: String(row.updated_at ?? ''),
        tasks: queryTasks(db, id, maxTasksPerRun, maxOutputChars),
      }
    })

    const issueRows = maxIssues
      ? (db
          .prepare(
            `SELECT no,title,status,assignee,evidence,updated_at
             FROM tickets
             WHERE gid=?1 AND status NOT IN ('closed','rejected')
             ORDER BY updated_at DESC
             LIMIT ?2`,
          )
          .all(gid, maxIssues) as Array<Record<string, unknown>>)
      : []
    const feedbackRows = maxFeedback
      ? (db
          .prepare(
            `SELECT task_id,kind,detail,created_at
             FROM task_feedback
             WHERE gid=?1 AND COALESCE(consumed_at,'')=''
             ORDER BY created_at DESC
             LIMIT ?2`,
          )
          .all(gid, maxFeedback) as Array<Record<string, unknown>>)
      : []

    return {
      gid: String(gid),
      currentRunId,
      runs,
      issues: issueRows.map((row) => ({
        no: Number(row.no ?? 0) || 0,
        title: text(row.title, 220),
        status: String(row.status ?? ''),
        assignee: String(row.assignee ?? ''),
        evidence: text(row.evidence, 280),
        updatedAt: String(row.updated_at ?? ''),
      })),
      feedback: feedbackRows.map((row) => ({
        taskId: String(row.task_id ?? ''),
        kind: String(row.kind ?? ''),
        detail: text(row.detail, 320),
        createdAt: String(row.created_at ?? ''),
      })),
    }
  } catch {
    return empty
  }
}

/** 负责人规划/追问使用的任务时间线提示；控制在紧凑预算内。 */
export function formatWorkBrief(brief: WorkBrief, maxChars = 5200): string {
  if (!brief.runs.length && !brief.issues.length && !brief.feedback.length) return ''
  const limit = Math.max(200, Number.isFinite(Number(maxChars)) ? Math.round(Number(maxChars)) : 5200)
  const lines: string[] = [
    '【项目任务时间线 —— 应用账本事实，优先于可能已被压缩的聊天记忆】',
    '回答“之前做了什么/为什么失败/现在做到哪”时，以 run/task id、状态和验证证据为准；不要把未验证的交付说成已验收。',
  ]
  for (const [index, run] of brief.runs.entries()) {
    const current = brief.currentRunId && run.id === brief.currentRunId
    lines.push(
      `${current ? '▶ 当前轮' : '· 历史轮'} ${run.id} | ${run.status}/${run.phase} | ${run.updatedAt || run.createdAt}`,
      `  请求：${run.request || '(空)'}`,
    )
    const tasks = run.tasks
    for (const task of tasks) {
      lines.push(`  - ${task.id} [${task.state}] ${task.owner}: ${task.title}`)
      if (task.deliverable.length) lines.push(`    产物：${task.deliverable.join('、')}`)
      if (task.verify) lines.push(`    验收：${task.verify}`)
      if (task.output) lines.push(`    证据：${task.output}`)
    }
    if (index >= 3 && !current) break
  }
  if (brief.issues.length) {
    lines.push('【未关闭的问题/缺陷】')
    for (const issue of brief.issues) {
      lines.push(`- #${issue.no || '?'} [${issue.status}] ${issue.assignee}: ${issue.title}`)
      if (issue.evidence) lines.push(`  证据：${issue.evidence}`)
    }
  }
  if (brief.feedback.length) {
    lines.push('【尚未消费的返工欠账】')
    for (const item of brief.feedback) {
      lines.push(`- ${item.taskId} / ${item.kind}: ${item.detail}`)
    }
  }
  lines.push(
    '【使用边界】',
    '· 用户说“继续”时，当前轮未完成的任务优先；已完成任务不得静默重做。',
    '· 历史问答应明确区分：已交付、已验证、待复核、阻塞；只有系统证据才能称为通过。',
    '· 这里只给结构化事实摘要；需要旧代码细节时仍应读取当前文件或对应会话事件。',
  )
  const body = lines.join('\n')
  return body.length <= limit ? body : `${body.slice(0, Math.max(0, limit - 24)).trimEnd()}\n…（任务时间线已截断）`
}

/** 给执行成员的本轮任务地图，帮助它们理解依赖和边界，不扩散其他项目历史。 */
export function renderRunTaskMap(
  tasks: Array<{
    id: string
    owner: string
    title: string
    deps?: string[]
    deliverable?: string[]
    phase?: string
    milestone?: string
  }>,
  maxChars = 1800,
): string {
  if (!tasks.length) return ''
  const lines = ['【本轮任务地图 —— 只做当前任务，地图用于判断依赖与交接】']
  for (const task of tasks) {
    const scope = [
      task.phase === 'test' ? '测试' : '开发',
      task.milestone ? `阶段 ${task.milestone}` : '',
      task.deps?.length ? `依赖 ${task.deps.join('、')}` : '',
    ].filter(Boolean).join(' · ')
    lines.push(
      `- ${task.id} → ${task.owner}：${text(task.title, 100)}` +
        `${scope ? `（${scope}）` : ''}`,
    )
    if (task.deliverable?.length) lines.push(`  产物：${task.deliverable.join('、')}`)
  }
  lines.push('不要替其他成员重写其产物；发现跨任务冲突时用 mail_send 说明，不要自行扩大任务范围。')
  const body = lines.join('\n')
  return body.length <= maxChars ? body : `${body.slice(0, Math.max(0, maxChars - 24)).trimEnd()}\n…（任务地图已截断）`
}
