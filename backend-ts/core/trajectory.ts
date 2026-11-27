/**
 * DSH 会话轨迹（2026-11-27，对齐 DSH 的「事件溯源 + session-query 冷读」）
 *
 * 一个 DSH 会话就是一条 append-only 事件流（session.v4.jsonl[.zstd]）；
 * 轨迹 = 把这条流归一化成「轮次 → 步骤」给界面回放。归一化只做投影，
 * 不改写、不落库 —— 审计口径就是 DSH 自己那份不可变日志。
 *
 * 冷读走 engine/session-query（DSH 的 listSessions / readSession /
 * readTitleSnapshots），**不重新实现格式解析**：格式版本、zstd、断轮修复
 * 都由引擎负责。
 *
 * 为什么另开一个 cordis Context，而不是复用 dshRuntime：
 *   · dshRuntime 是「跑一轮」的运行时，boot 一次带 LLM / 沙箱 / 工具栈；
 *     轨迹只需要 sessions + jsonl persistence，不该把整条引擎拖进只读 RPC；
 *   · bootDshRuntime 是幂等「先到先得」，从只读 RPC 抢先 boot 会丢掉
 *     server 传的 sandboxMode 等启动选项。
 *   所以这里按数据根缓存一个只读 Context（sessions + persistence + sessionQuery）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshSessionsRoot } from './dshSessionsRoot.ts'

type Row = Record<string, any>

/** 一条轨迹步骤（界面按 kind 渲染；未知事件只计数不展开）。 */
export interface TrajectoryStep {
  seq: number
  at: number
  kind: 'user' | 'assistant' | 'tool' | 'plan' | 'compaction' | 'todo' | 'job' | 'system' | 'note' | 'approval'
  /** 原始 DSH 事件类型，排查用（如 tool/call、compaction/summary）。 */
  type: string
  text?: string
  /** 正文被截断时给界面一个提示，不要假装是全文。 */
  truncated?: boolean
  /** user：这条是产品注入的身份/上下文/提醒，不是人打的字。 */
  injected?: boolean
  /** assistant：推理正文（thinking）。 */
  reasoning?: string
  usage?: { input: number; output: number; reasoning: number; total: number }
  /** tool */
  name?: string
  args?: string
  result?: string
  isError?: boolean
  ms?: number
  callId?: string
  /** plan */
  active?: boolean
  /** compaction */
  summary?: string
  /** todo */
  todos?: Array<{ content: string; status: string }>
  /** job */
  jobId?: string
  jobStatus?: string
  jobLabel?: string
  /** approval（2026-11-27）：DSH approval/asked → approval/decided 审计对 */
  approvalId?: string
  approvalOutcome?: string
  approvalTool?: string
  approvalReason?: string
  policy?: string
}

/** 一轮 = turn/start 到 turn/end 之间的事件。 */
export interface TrajectoryTurn {
  turn: number
  startedAt?: number
  endedAt?: number
  ms?: number
  /** turn/end 的 reason.kind（completed / interrupted / error …）。 */
  reason?: string
  steps: TrajectoryStep[]
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
}

export interface TrajectoryStats {
  eventCount: number
  turns: number
  steps: number
  modelSteps: number
  toolCalls: number
  toolErrors: number
  compactions: number
  planModes: number
  /** approval/asked 的条数（审批请求总数）。 */
  approvals: number
  /** approval/decided 里 outcome=rejected 的条数。 */
  approvalRejections: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  /** 最后一次请求的上下文大小（比 input 累加更能说明"当前上下文多大"）。 */
  lastInputTokens: number
  firstAt: number
  lastAt: number
  durationMs: number
  /** 这些会话事件里出现过的沙箱模式（审计用：这一轮是 read-only 还是 danger-full-access）。 */
  sandboxModes: string[]
  otherEvents: Record<string, number>
}

export interface Trajectory {
  session: {
    id: string
    cwd: string
    createdAt: number
    version: number
    parentSession: string
    origin: string
    delegationDepth: number
    live: boolean
    persisted: boolean
    formatStatus: string
  }
  inheritedEventCount: number
  prelude: TrajectoryStep[]
  turns: TrajectoryTurn[]
  stats: TrajectoryStats
  truncated: boolean
}

export interface TrajectorySessionSummary {
  id: string
  cwd: string
  createdAt: number
  lastAt: number
  live: boolean
  persisted: boolean
  formatStatus: string
  parentSession: string
  origin: string
  delegationDepth: number
  title: string
  preview: string
  model: string
  eventCount: number
  turns: number
  toolCalls: number
  toolErrors: number
  inputTokens: number
  outputTokens: number
  error?: string
}

export interface TrajectoryMatch {
  seq: number
  type: string
  at: number
  snippet: string
}

export interface TrajectorySearchHit {
  id: string
  cwd: string
  createdAt: number
  title: string
  matches: TrajectoryMatch[]
}

/**
 * 导出一个会话的审计副本（2026-11-27，抄 DSH `session-log-export` 的两个纯函数）：
 *   · Markdown：`formatSessionMarkdown(events)` —— 按轮次整理成可读审计稿；
 *   · JSONL：`serializeSessionLog(header, events)` —— 原始事件流，一行一条。
 * 文件写到 `Release/data/exports/`（派生导出物，不碰会话日志本身）。
 *
 * @param sessionId - DSH 会话 id。
 * @param options - root / outDir（测试用临时目录）。
 */
export async function exportTrajectory(
  sessionId: string,
  options: { root?: string; outDir?: string } = {},
): Promise<{ sessionId: string; markdownPath: string; jsonlPath: string; events: number; markdownChars: number }> {
  const id = String(sessionId ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
    throw new Error(`会话 id 不合法：${id.slice(0, 40)}`)
  }
  const root = String(options.root ?? dshSessionsRoot())
  const { ctx } = await openTrajectoryArchive(root)
  let read: any
  try {
    read = await ctx.sessionQuery.readSession(id)
  } catch (error: any) {
    throw new Error(`找不到会话 ${id}（${String(error?.message ?? error).slice(0, 120)}）`)
  }
  const { formatSessionMarkdown, serializeSessionLog } = await import(
    '../../engine/session-query-session-log-export/lib/index.js'
  )
  const events = read?.events ?? []
  const header = read?.session ?? {}
  const markdown = formatSessionMarkdown(events)
  const jsonl = serializeSessionLog(header, events)
  const outDir =
    String(options.outDir ?? '').trim() ||
    join(String(process.env.AT_ROOT ?? process.cwd()), 'Release', 'data', 'exports')
  mkdirSync(outDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const safe = id.replace(/[^A-Za-z0-9._-]+/g, '_')
  const markdownPath = join(outDir, `${safe}-${stamp}.md`)
  const jsonlPath = join(outDir, `${safe}-${stamp}.jsonl`)
  writeFileSync(markdownPath, markdown.endsWith('\n') ? markdown : `${markdown}\n`, 'utf8')
  writeFileSync(jsonlPath, jsonl.endsWith('\n') ? jsonl : `${jsonl}\n`, 'utf8')
  return {
    sessionId: id,
    markdownPath,
    jsonlPath,
    events: events.length,
    markdownChars: markdown.length,
  }
}

/** 冷读归档：一个数据根一个只读 Context。 */
export interface TrajectoryArchive {
  root: string
  ctx: any
  /** 是否挂上了 SQLite FTS5 检索后端（false = 内存扫描回退） */
  fts?: boolean
}

const DEFAULT_TEXT_MAX = 4000
const DEFAULT_TOOL_TEXT_MAX = 8000
const DEFAULT_STEP_MAX = 2000
const MAX_LIST_LIMIT = 100

const archives = new Map<string, Promise<TrajectoryArchive>>()

/**
 * 打开（并缓存）某个数据根的只读归档 Context。
 * @param root - DSH 会话落盘根；缺省用产品数据目录。
 */
export function openTrajectoryArchive(root = dshSessionsRoot()): Promise<TrajectoryArchive> {
  const key = String(root)
  const cached = archives.get(key)
  if (cached) return cached
  const task = (async (): Promise<TrajectoryArchive> => {
    const [{ Context }, { default: SessionStore }, Persistence, QueryModule] = await Promise.all([
      import('../../engine/cordis/lib/index.js'),
      import('../../engine/core-session/lib/index.js'),
      import('../../engine/session-session-persistence-jsonl/lib/index.js'),
      import('../../engine/session-query-session-query/lib/index.js'),
    ])
    const ctx: any = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(Persistence, { root: key })
    // 优先挂 SQLite FTS5 后端（2026-11-27）：长期记忆检索走 DSH 的索引，
    // 不再是"逐会话扫事件"。索引文件放在会话根下（派生缓存，不是会话数据本身）；
    // node:sqlite 不可用/打开失败时回退到纯内存的 SessionQueryEngine。
    let ftsMounted = false
    try {
      const { default: SqliteQueryEngine } = await import('../../engine/session-query-session-query-sqlite/lib/index.js')
      await ctx.plugin(SqliteQueryEngine, {
        path: join(key, 'session-query.sqlite'),
        openAt: 'first-search',
      })
      ftsMounted = true
    } catch {
      ftsMounted = false
    }
    if (!ftsMounted) {
      await ctx.plugin(QueryModule.default ?? QueryModule, {})
    }
    // 触发一次列举：数据根不存在/不可读时在这里就失败，别等第一条 RPC 才炸
    await ctx.sessionQuery.listSessions()
    return { root: key, ctx, fts: ftsMounted }
  })().catch((error) => {
    archives.delete(key)
    throw error
  })
  archives.set(key, task)
  return task
}

/** 释放归档 Context（测试收尾 / 换数据根时用）。 */
export async function closeTrajectoryArchive(root?: string): Promise<void> {
  const keys = root === undefined ? [...archives.keys()] : [String(root)]
  for (const key of keys) {
    const task = archives.get(key)
    if (!task) continue
    archives.delete(key)
    try {
      const archive = await task
      await archive.ctx.fiber.dispose()
    } catch {
      /* 释放失败不改变调用方结果 */
    }
  }
}

/** 把事件里的 data 解成对象：DSH 的事件 data 有的是对象，有的是 JSON 字符串。 */
function decodeData(raw: unknown): Row {
  if (raw === null || raw === undefined) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? (parsed as Row) : {}
    } catch {
      return {}
    }
  }
  return typeof raw === 'object' ? (raw as Row) : {}
}

/** 消息 content（字符串或 block 数组）里的正文；推理块单独取出。 */
function messageText(content: unknown): { text: string; reasoning: string } {
  if (typeof content === 'string') return { text: content.trim(), reasoning: '' }
  if (!Array.isArray(content)) return { text: '', reasoning: '' }
  const texts: string[] = []
  const thoughts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Row
    if (typeof b.text !== 'string') continue
    if (b.type === 'reasoning') thoughts.push(b.text)
    else if (b.type === 'text') texts.push(b.text)
  }
  return { text: texts.join('\n').trim(), reasoning: thoughts.join('\n').trim() }
}

/** 产品注入的"假用户消息"标记：身份块 / system-reminder / 运行时上下文。 */
function looksInjected(text: string): boolean {
  const head = text.slice(0, 400)
  return (
    head.includes('【你的身份】') ||
    head.includes('<system-reminder>') ||
    head.startsWith('Current runtime context') ||
    head.startsWith('【系统提示】')
  )
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, max)}…（截断 ${text.length - max} 字）`, truncated: true }
}

/** 事件 → 可搜索的语义正文（轨迹搜索和步骤正文共用同一套抽取）。 */
function eventText(event: Row): string {
  const data = decodeData(event?.data)
  switch (event?.type) {
    case 'user/message':
    case 'assistant/message':
    case 'system/message':
    case 'developer/message': {
      const msg = data.message ?? data
      const parsed = messageText(msg?.content)
      return parsed.text || parsed.reasoning
    }
    case 'tool/result':
      return messageText(data.message?.content).text
    case 'tool/call':
      return `${String(data.name ?? '')} ${String(data.arguments ?? '')}`.trim()
    case 'compaction/summary':
      return messageText(data.summary).text
    case 'todo/write':
      return Array.isArray(data.todos)
        ? data.todos.map((todo: Row) => `${String(todo?.status ?? '')} ${String(todo?.content ?? '')}`).join('\n')
        : ''
    case 'job/registered':
      return String(data.label ?? '')
    case 'approval/policy':
      return `approval policy ${String(data.policy ?? '')}`
    case 'approval/asked':
      return `${String(data.toolName ?? '')} ${String(data.reason ?? '')}`
    case 'approval/decided':
      return String(data.outcome ?? '')
    default:
      return ''
  }
}

/** 单会话概要：列表页用，不做完整归一化（避免为一个预览建几百个步骤对象）。 */
function summarizeEvents(record: Row, events: Row[]): TrajectorySessionSummary {
  let turns = 0
  let toolCalls = 0
  let toolErrors = 0
  let inputTokens = 0
  let outputTokens = 0
  let lastAt = 0
  let model = ''
  let preview = ''
  let fallback = ''
  for (const event of events) {
    const at = Number(event?.time) || 0
    if (at > lastAt) lastAt = at
    const data = decodeData(event?.data)
    switch (event?.type) {
      case 'turn/start':
        turns += 1
        break
      case 'turn/end':
        if (turns === 0) turns += 1
        break
      case 'tool/call':
        toolCalls += 1
        break
      case 'tool/result': {
        if (data.error || data.message?.isError === true) toolErrors += 1
        break
      }
      case 'assistant/message': {
        const usage = data.usage ?? {}
        inputTokens += Math.max(0, Number(usage.inputTokens) || 0)
        outputTokens += Math.max(0, Number(usage.outputTokens) || 0)
        if (!fallback) fallback = messageText(data.message?.content).text
        break
      }
      case 'request/header': {
        if (!model) model = String(data.header?.config?.model ?? '')
        break
      }
      case 'user/message': {
        const text = messageText(data.message?.content ?? data.content).text
        if (!text) break
        if (!fallback) fallback = text
        if (!preview && !looksInjected(text)) preview = text
        break
      }
      default:
        break
    }
  }
  const header = record?.header ?? {}
  const picked = preview || fallback
  return {
    id: String(header.id ?? ''),
    cwd: String(header.cwd ?? ''),
    createdAt: Number(header.createdAt) || 0,
    lastAt,
    live: record?.live === true,
    persisted: record?.persisted === true,
    formatStatus: String(record?.formatStatus ?? ''),
    parentSession: String(header.parentSession ?? ''),
    origin: String(header.origin ?? ''),
    delegationDepth: Number(header.delegationDepth) || 0,
    title: '',
    preview: picked ? clip(picked.replace(/\s+/g, ' ').trim(), 160).text : '',
    model,
    eventCount: Array.isArray(events) ? events.length : 0,
    turns,
    toolCalls,
    toolErrors,
    inputTokens,
    outputTokens,
  }
}

/** 批量取标题：没挂 session-title 插件时全部为空，回落首条用户消息做预览。 */
async function readTitles(query: any, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length || typeof query?.readTitleSnapshots !== 'function') return out
  try {
    const results = await query.readTitleSnapshots(ids)
    for (const item of results ?? []) {
      if (item?.status !== 'fulfilled') continue
      const title = String(item?.value?.title?.title ?? '').trim()
      if (title) out.set(String(item.sessionId), title)
    }
  } catch {
    /* 标题是增强信息，取不到不影响轨迹 */
  }
  return out
}

/**
 * 列出最近的 DSH 会话（冷读）。
 * @param options - root / limit / cwd（只列该工作区的会话）/ includeSubagents。
 */
export async function listTrajectorySessions(options: {
  root?: string
  limit?: number
  cwd?: string
  includeSubagents?: boolean
} = {}): Promise<{
  root: string
  scanned: number
  truncated: boolean
  sessions: TrajectorySessionSummary[]
}> {
  const root = String(options.root ?? dshSessionsRoot())
  const { ctx } = await openTrajectoryArchive(root)
  const query = ctx.sessionQuery
  const limit = Math.max(1, Math.min(MAX_LIST_LIMIT, Number(options.limit) || 20))
  let records: Row[] = await query.listSessions()
  if (options.cwd) {
    // 工作区路径按 Windows 语义大小写不敏感地比；引擎的 cwd 过滤器是精确匹配，
    // 这里在列完再筛一次，避免 D:\\Agent Project 和 d:\\agent project 各算一个。
    const want = String(options.cwd).toLowerCase()
    records = records.filter((record) => String(record?.header?.cwd ?? '').toLowerCase() === want)
  }
  if (!options.includeSubagents) {
    records = records.filter((record) => !record?.header?.parentSession && record?.header?.origin !== 'subagent')
  }
  records = records
    .slice()
    .sort((a, b) => (Number(b?.header?.createdAt) || 0) - (Number(a?.header?.createdAt) || 0))
  const page = records.slice(0, limit)
  const titles = await readTitles(query, page.map((record) => String(record?.header?.id ?? '')))
  const sessions: TrajectorySessionSummary[] = []
  for (const record of page) {
    const id = String(record?.header?.id ?? '')
    try {
      const read = await query.readSession(id)
      const summary = summarizeEvents(record, read?.events ?? []) as TrajectorySessionSummary
      summary.title = titles.get(id) ?? ''
      sessions.push(summary)
    } catch (error: any) {
      sessions.push({
        id,
        cwd: String(record?.header?.cwd ?? ''),
        createdAt: Number(record?.header?.createdAt) || 0,
        lastAt: 0,
        live: record?.live === true,
        persisted: record?.persisted === true,
        formatStatus: String(record?.formatStatus ?? ''),
        parentSession: String(record?.header?.parentSession ?? ''),
        origin: String(record?.header?.origin ?? ''),
        delegationDepth: Number(record?.header?.delegationDepth) || 0,
        title: titles.get(id) ?? '',
        preview: '',
        model: '',
        eventCount: 0,
        turns: 0,
        toolCalls: 0,
        toolErrors: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: `读取失败：${String(error?.message ?? error).slice(0, 160)}`,
      })
    }
  }
  return { root, scanned: records.length, truncated: records.length > page.length, sessions }
}

/**
 * 把一个会话的完整事件流归一化成可回放的轨迹。
 * @param sessionId - DSH 会话 id（不是产品会话键）。
 * @param options - root / maxSteps / maxText / maxToolText。
 */
export async function readTrajectory(
  sessionId: string,
  options: { root?: string; maxSteps?: number; maxText?: number; maxToolText?: number } = {},
): Promise<Trajectory> {
  const id = String(sessionId ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
    throw new Error(`会话 id 不合法：${id.slice(0, 40)}`)
  }
  const root = String(options.root ?? dshSessionsRoot())
  const { ctx } = await openTrajectoryArchive(root)
  let read: any
  try {
    read = await ctx.sessionQuery.readSession(id)
  } catch (error: any) {
    throw new Error(`找不到会话 ${id}（${String(error?.message ?? error).slice(0, 120)}）`)
  }
  const header = read?.session ?? {}
  const record: Row = { header, live: false, persisted: true, formatStatus: 'current' }
  return normalizeTrajectory(record, read?.events ?? [], {
    inheritedEventCount: Number(read?.inheritedEventCount) || 0,
    ...options,
  })
}

/**
 * 纯归一化：事件流 → 轮次/步骤。
 * 不读磁盘、不碰引擎，测试可以直接喂 fixture。
 */
export function normalizeTrajectory(
  record: Row,
  events: Row[],
  options: { maxSteps?: number; maxText?: number; maxToolText?: number; inheritedEventCount?: number } = {},
): Trajectory {
  const maxText = Math.max(200, Number(options.maxText) || DEFAULT_TEXT_MAX)
  const maxToolText = Math.max(200, Number(options.maxToolText) || DEFAULT_TOOL_TEXT_MAX)
  const maxSteps = Math.max(10, Number(options.maxSteps) || DEFAULT_STEP_MAX)
  const header = record?.header ?? {}

  const prelude: TrajectoryStep[] = []
  const turns: TrajectoryTurn[] = []
  const byTurn = new Map<number, TrajectoryTurn>()
  const tools = new Map<string, TrajectoryStep>()
  const jobs = new Map<string, TrajectoryStep>()
  const compactions = new Map<string, TrajectoryStep>()
  const approvalsById = new Map<string, TrajectoryStep>()
  const otherEvents: Record<string, number> = {}
  let steps = 0
  let truncated = false
  let systemTaken = false
  let firstAt = 0
  let lastAt = 0
  let modelSteps = 0
  let toolCalls = 0
  let toolErrors = 0
  let compactionsCount = 0
  let planModes = 0
  let approvals = 0
  let approvalRejections = 0
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let lastInputTokens = 0

  const ensureTurn = (raw: unknown): TrajectoryTurn | null => {
    const turn = Number(raw)
    if (!Number.isFinite(turn) || turn <= 0) return null
    let holder = byTurn.get(turn)
    if (!holder) {
      holder = { turn, steps: [], inputTokens: 0, outputTokens: 0, reasoningTokens: 0 }
      byTurn.set(turn, holder)
      turns.push(holder)
    }
    return holder
  }

  /** 取事件应挂到哪：优先 data.turn，其次当前最后一轮；都没有就进 prelude。 */
  let openTurn: TrajectoryTurn | null = null
  const holderOf = (data: Row): TrajectoryTurn | null => {
    if (data.turn !== undefined) {
      const holder = ensureTurn(data.turn)
      if (holder) openTurn = holder
      return holder
    }
    return openTurn
  }

  const addStep = (holder: TrajectoryTurn | null, step: TrajectoryStep): TrajectoryStep | null => {
    if (steps >= maxSteps) {
      truncated = true
      return null
    }
    steps += 1
    if (holder) holder.steps.push(step)
    else prelude.push(step)
    return step
  }

  for (const event of events) {
    const at = Number(event?.time) || 0
    if (at && (!firstAt || at < firstAt)) firstAt = at
    if (at > lastAt) lastAt = at
    const type = String(event?.type ?? '')
    const data = decodeData(event?.data)
    switch (type) {
      case 'turn/start': {
        const holder = ensureTurn(data.turn)
        if (holder) {
          openTurn = holder
          if (!holder.startedAt || (at && at < holder.startedAt)) holder.startedAt = at
        }
        break
      }
      case 'turn/end': {
        const holder = ensureTurn(data.turn)
        if (holder) {
          holder.endedAt = at || holder.endedAt
          if (holder.startedAt && holder.endedAt) holder.ms = Math.max(0, holder.endedAt - holder.startedAt)
          const reason = data.reason ?? {}
          holder.reason = String(reason.kind ?? reason.code ?? '')
          if (openTurn === holder) openTurn = null
        }
        break
      }
      case 'step/start':
        modelSteps += 1
        break
      case 'user/message': {
        const text = messageText(data.message?.content ?? data.content).text
        if (!text) break
        const clipped = clip(text, maxText)
        addStep(holderOf(data), {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'user',
          type,
          text: clipped.text,
          truncated: clipped.truncated,
          injected: looksInjected(text),
        })
        break
      }
      case 'developer/message': {
        const text = messageText(data.message?.content ?? data.content).text
        if (!text) break
        const holder = holderOf(data)
        // developer/message 是运行方注入的，归到 system 类并标记注入
        if (holder) {
          // 轮次内：作为一条 system 步骤保留（审计要看"这一轮被塞了什么"）
          const clipped = clip(text, maxText)
          addStep(holder, { seq: Number(event?.seq) || 0, at, kind: 'system', type, text: clipped.text, truncated: clipped.truncated, injected: true })
        } else {
          otherEvents[type] = (otherEvents[type] ?? 0) + 1
        }
        break
      }
      case 'system/message': {
        const text = messageText(data.message?.content ?? data.content).text
        const holder = holderOf(data)
        if (!text || systemTaken) {
          if (!text) otherEvents[type] = (otherEvents[type] ?? 0) + 1
          break
        }
        systemTaken = true
        const clipped = clip(text, maxText)
        addStep(holder, {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'system',
          type,
          text: clipped.text,
          truncated: clipped.truncated,
          injected: true,
        })
        break
      }
      case 'assistant/message': {
        const holder = holderOf(data)
        const message = data.message ?? {}
        const content = messageText(message.content)
        const usage = data.usage ?? {}
        const inTok = Math.max(0, Number(usage.inputTokens) || 0)
        const outTok = Math.max(0, Number(usage.outputTokens) || 0)
        const reTok = Math.max(0, Number(usage.reasoningTokens) || 0)
        inputTokens += inTok
        outputTokens += outTok
        reasoningTokens += reTok
        if (inTok) lastInputTokens = inTok
        if (holder) {
          holder.inputTokens += inTok
          holder.outputTokens += outTok
          holder.reasoningTokens += reTok
        }
        if (!content.text && !content.reasoning) break
        const clipped = clip(content.text, maxText)
        const thought = clip(content.reasoning, maxText)
        addStep(holder, {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'assistant',
          type,
          text: clipped.text,
          truncated: clipped.truncated || thought.truncated,
          reasoning: thought.text,
          usage: { input: inTok, output: outTok, reasoning: reTok, total: inTok + outTok },
        })
        break
      }
      case 'tool/call': {
        const holder = holderOf(data)
        toolCalls += 1
        const args = clip(String(data.arguments ?? ''), Math.max(400, Math.min(maxToolText, 2000)))
        const step: TrajectoryStep = {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'tool',
          type,
          name: String(data.name ?? ''),
          callId: String(data.callId ?? ''),
          args: args.text,
        }
        const created = addStep(holder, step)
        if (created && step.callId) tools.set(step.callId, created)
        break
      }
      case 'tool/result': {
        const message = data.message ?? {}
        const callId = String(message.toolCallId ?? data.callId ?? '')
        const isError = message.isError === true || Boolean(data.error)
        if (isError) toolErrors += 1
        const resultText = messageText(message.content).text
        const clipped = clip(resultText, maxToolText)
        const step = callId ? tools.get(callId) : undefined
        if (step) {
          step.result = clipped.text
          step.truncated = Boolean(step.truncated) || clipped.truncated
          step.isError = isError
          step.ms = step.at && at ? Math.max(0, at - step.at) : undefined
        }
        break
      }
      case 'plan/mode': {
        planModes += 1
        addStep(holderOf(data), {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'plan',
          type,
          active: data.active === true,
        })
        break
      }
      case 'compaction/start': {
        compactionsCount += 1
        const step: TrajectoryStep = {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'compaction',
          type,
          text: '上下文压缩开始',
        }
        const created = addStep(holderOf(data), step)
        const id = String(data.compactionId ?? '')
        if (created && id) compactions.set(id, created)
        break
      }
      case 'compaction/summary': {
        const id = String(data.compactionId ?? '')
        const summary = clip(messageText(data.summary).text, maxToolText)
        const step = id ? compactions.get(id) : undefined
        if (step) {
          step.summary = summary.text
          step.truncated = Boolean(step.truncated) || summary.truncated
        }
        break
      }
      case 'compaction/end': {
        const id = String(data.compactionId ?? '')
        const step = id ? compactions.get(id) : undefined
        if (step) step.ms = step.at && at ? Math.max(0, at - step.at) : undefined
        break
      }
      case 'todo/write': {
        const todos = Array.isArray(data.todos)
          ? data.todos.slice(0, 50).map((todo: Row) => ({
              content: String(todo?.content ?? '').slice(0, 300),
              status: String(todo?.status ?? ''),
            }))
          : []
        addStep(holderOf(data), { seq: Number(event?.seq) || 0, at, kind: 'todo', type, todos })
        break
      }
      case 'job/registered': {
        const step: TrajectoryStep = {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'job',
          type,
          jobId: String(data.jobId ?? ''),
          jobStatus: 'running',
          jobLabel: String(data.label ?? '').slice(0, 400),
        }
        const created = addStep(holderOf(data), step)
        if (created && step.jobId) jobs.set(step.jobId, created)
        break
      }
      case 'job/settled': {
        const step = jobs.get(String(data.jobId ?? ''))
        if (step) {
          step.jobStatus = String(data.status ?? (data.ok === true ? 'done' : 'failed'))
          step.ms = step.at && at ? Math.max(0, at - step.at) : undefined
        }
        break
      }
      // 审批审计（2026-11-27，DSH interaction-user-approval）
      case 'approval/policy': {
        addStep(holderOf(data), {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'approval',
          type,
          policy: String(data.policy ?? ''),
          text: `审批策略：${String(data.policy ?? '')}`,
        })
        break
      }
      case 'approval/asked': {
        approvals += 1
        const step: TrajectoryStep = {
          seq: Number(event?.seq) || 0,
          at,
          kind: 'approval',
          type,
          approvalId: String(data.id ?? ''),
          approvalTool: String(data.toolName ?? ''),
          approvalReason: String(data.reason ?? ''),
          approvalOutcome: 'pending',
          callId: String(data.callId ?? ''),
          text: `等待审批：${String(data.toolName ?? '')}`,
        }
        const created = addStep(holderOf(data), step)
        if (created && step.approvalId) approvalsById.set(step.approvalId, created)
        break
      }
      case 'approval/decided': {
        const step = approvalsById.get(String(data.id ?? ''))
        const outcome = String(data.outcome ?? '')
        if (outcome === 'rejected') approvalRejections += 1
        if (step) {
          step.approvalOutcome = outcome
          step.ms = step.at && at ? Math.max(0, at - step.at) : undefined
          step.isError = outcome !== 'allowed-once'
        }
        break
      }
      // 这些是请求/存储层噪音：只计数，不进轨迹（否则界面全是 4k 的 tools 列表）
      case 'request/header':
      case 'request/context':
      case 'agent/inbox/spliced':
      case 'session/end-seed':
      case 'step/end':
      case 'sandbox/mode':
        otherEvents[type] = (otherEvents[type] ?? 0) + 1
        break
      default:
        otherEvents[type] = (otherEvents[type] ?? 0) + 1
        break
    }
    if (truncated) break
  }

  // sandbox/mode 不进步骤，但审计需要知道"这一轮是什么权限跑的"：记在 stats 里
  const sandboxModes = new Set<string>()
  for (const event of events) {
    if (event?.type !== 'sandbox/mode') continue
    const data = decodeData(event?.data)
    if (data.mode) sandboxModes.add(String(data.mode))
  }

  return {
    session: {
      id: String(header.id ?? ''),
      cwd: String(header.cwd ?? ''),
      createdAt: Number(header.createdAt) || 0,
      version: Number(header.version) || 0,
      parentSession: String(header.parentSession ?? ''),
      origin: String(header.origin ?? ''),
      delegationDepth: Number(header.delegationDepth) || 0,
      live: record?.live === true,
      persisted: record?.persisted === true,
      formatStatus: String(record?.formatStatus ?? ''),
    },
    inheritedEventCount: Number(options.inheritedEventCount) || 0,
    prelude,
    turns,
    stats: {
      eventCount: events.length,
      turns: turns.length,
      steps,
      modelSteps,
      toolCalls,
      toolErrors,
      compactions: compactionsCount,
      planModes,
      approvals,
      approvalRejections,
      inputTokens,
      outputTokens,
      reasoningTokens,
      lastInputTokens,
      firstAt,
      lastAt,
      durationMs: firstAt && lastAt ? Math.max(0, lastAt - firstAt) : 0,
      sandboxModes: [...sandboxModes],
      otherEvents,
    },
    truncated,
  }
}

function makeSnippet(text: string, index: number, needleLength: number): string {
  const flat = text.replace(/\s+/g, ' ')
  const start = Math.max(0, index - 60)
  const end = Math.min(flat.length, index + needleLength + 60)
  const head = start > 0 ? '…' : ''
  const tail = end < flat.length ? '…' : ''
  return `${head}${flat.slice(start, end)}${tail}`
}

/**
 * 在最近的会话里做字面量搜索（DSH 的语义文本抽取，大小写不敏感）。
 * 冷读每个候选会话，扫事件正文；不建索引（session-query-sqlite 是后续升级）。
 */
export async function searchTrajectory(
  text: string,
  options: { root?: string; limitSessions?: number; perSession?: number; cwd?: string } = {},
): Promise<{ root: string; query: string; scanned: number; truncated: boolean; hits: TrajectorySearchHit[] }> {
  const query = String(text ?? '').trim()
  if (!query) throw new Error('搜索词不能为空')
  if (query.length > 200) throw new Error('搜索词太长（最多 200 字）')
  const root = String(options.root ?? dshSessionsRoot())
  const { ctx, fts } = await openTrajectoryArchive(root)
  const limitSessions = Math.max(1, Math.min(MAX_LIST_LIMIT, Number(options.limitSessions) || 30))
  const perSession = Math.max(1, Math.min(10, Number(options.perSession) || 3))

  // 优先走 DSH 的 SQLite FTS5 检索（2026-11-27）：按最强匹配事件给会话排序，
  // 返回带上下文的 snippet；没有 node:sqlite 时自动回退到下面的逐会话扫描。
  if (fts && typeof ctx.sessionQuery?.searchSessions === 'function') {
    try {
      const page = await ctx.sessionQuery.searchSessions({
        query,
        limit: Math.min(limitSessions, 20),
        ...(options.cwd ? { sessionFilters: [{ kind: 'cwd', values: [String(options.cwd)] }] } : {}),
      })
      const want = options.cwd ? String(options.cwd).toLowerCase() : ''
      const hits: TrajectorySearchHit[] = (page?.items ?? [])
        .filter((item: any) => !want || String(item?.header?.cwd ?? '').toLowerCase() === want)
        .map((item: any) => {
          const best = item?.bestMatch ?? {}
          return {
            id: String(item?.header?.id ?? ''),
            cwd: String(item?.header?.cwd ?? ''),
            createdAt: Number(item?.header?.createdAt) || 0,
            title: '',
            // FTS 的 snippet 可能带高亮控制符（\u0002…\u0003），剥掉再给界面
            matches: [
              {
                seq: Number(best.seq) || 0,
                type: String(best.type ?? ''),
                at: Number(best.time) || 0,
                snippet: String(best.snippet ?? '').replace(/[\u0000-\u001f]/g, ''),
              },
            ].filter((match) => match.snippet !== ''),
          }
        })
        .filter((hit: TrajectorySearchHit) => hit.matches.length > 0)
      return {
        root,
        query,
        scanned: hits.length,
        truncated: Boolean(page?.nextCursor),
        hits,
      }
    } catch {
      // 索引损坏/被占用：回退到扫描（结果语义一致，只是慢）
    }
  }

  let records: Row[] = await ctx.sessionQuery.listSessions()
  if (options.cwd) {
    const want = String(options.cwd).toLowerCase()
    records = records.filter((record) => String(record?.header?.cwd ?? '').toLowerCase() === want)
  }
  records = records
    .slice()
    .sort((a, b) => (Number(b?.header?.createdAt) || 0) - (Number(a?.header?.createdAt) || 0))
  const page = records.slice(0, limitSessions)
  const titles = await readTitles(ctx.sessionQuery, page.map((record) => String(record?.header?.id ?? '')))
  const needle = query.toLowerCase()
  const hits: TrajectorySearchHit[] = []
  for (const record of page) {
    const id = String(record?.header?.id ?? '')
    let read: any
    try {
      read = await ctx.sessionQuery.readSession(id)
    } catch {
      continue
    }
    const matches: TrajectoryMatch[] = []
    for (const event of read?.events ?? []) {
      const haystack = eventText(event)
      if (!haystack) continue
      // 折叠空白后再定位：makeSnippet 返回的是折叠后的文本，索引必须同一坐标系
      const flat = haystack.replace(/\s+/g, ' ')
      const index = flat.toLowerCase().indexOf(needle)
      if (index < 0) continue
      matches.push({
        seq: Number(event?.seq) || 0,
        type: String(event?.type ?? ''),
        at: Number(event?.time) || 0,
        snippet: makeSnippet(flat, index, query.length),
      })
      if (matches.length >= perSession) break
    }
    if (!matches.length) continue
    hits.push({
      id,
      cwd: String(record?.header?.cwd ?? ''),
      createdAt: Number(record?.header?.createdAt) || 0,
      title: titles.get(id) ?? '',
      matches,
    })
  }
  return { root, query, scanned: page.length, truncated: records.length > page.length, hits }
}
