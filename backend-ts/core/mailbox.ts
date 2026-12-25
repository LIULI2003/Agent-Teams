/**
 * 文件邮箱（CLI-first 唯一事实源）
 *
 * ★ 为什么要有这个
 *
 * 成员切到原生 CLI（codex/claude/...）后，拿不到 DSH 的 `mail_send` / `mail_read` /
 * `board_*` 工具，也没法调产品 RPC。CLI 唯一能和编排器对齐的通道就是**工作区里的文件**：
 * 编排器把任务写进 `.agentteams/team/tasks/<id>.json`，成员 CLI 干完把结果写进
 * `.agentteams/team/outbox/<id>.json`，成员之间经 `inbox/<member>.jsonl` 传话。
 *
 * 这套文件协议就是 CLI-first 模式下「可观测、可恢复、可验收」的地基：进程崩了、CLI
 * 换了、重跑一遍，文件还在，状态能读回来。
 *
 * ★ 边界（重要）
 *
 * - 本模块只做**文件读写**，不调度、不调模型、不判业务对错（除了 outbox 收口的
 *   「有没有文件」这类硬事实）。
 * - 只允许写 `workspace` 下固定的 `.agentteams/team/`，不碰外面；调用方传错
 *   workspace 由上层校验，这里 fail-closed。
 * - inbox 是「追加写」：本进程内由编排器串行写；CLI 只写自己的 outbox，不写别人
 *   inbox（见设计 §10.2）。
 *
 * 目录布局（设计 §4）：
 *
 *   .agentteams/team/
 *     run.json                 # 本轮元信息：goal、plan、contract、status
 *     tasks/<taskId>.json      # 派单（编排器单写；返工时 attempt +1）
 *     inbox/<member>.jsonl     # 收件箱：每条一行 JSON
 *     inbox/<member>.ack.jsonl # 插话确认账：每行一个 ts（已处理的 steer 不再重复生效）
 *     outbox/<taskId>.json     # 结果：status/summary/files/questions
 *     board.md                 # 给人看的进度板（每步重写）
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

/** 工作区根下的邮箱目录（相对路径，斜杠统一正斜杠）。 */
export const MAILBOX_DIR = '.agentteams/team'

export type OutboxStatus = 'done' | 'blocked' | 'question'
export type InboxType = 'task' | 'handoff' | 'feedback' | 'answer' | 'question' | 'note' | 'steer'

/** run.json：本轮元信息。 */
export interface TeamRunMeta {
  goal: string
  plan: string
  contract: string
  status: string
  startedAt: string
  updatedAt: string
  [key: string]: unknown
}

/** tasks/<taskId>.json：派单（不可变，返工时 attempt +1）。 */
export interface TeamTask {
  taskId: string
  owner: string
  role: string
  ask: string
  deliverable: string[]
  deps: string[]
  verify: string
  phase: string
  attempt: number
  createdAt: string
  [key: string]: unknown
}

/** outbox/<taskId>.json：成员干完（或暂停提问）时写。 */
export interface OutboxResult {
  taskId: string
  status: OutboxStatus
  summary: string
  files: string[]
  handoff: string
  questions: string[]
  verify: string
  /** 这一次尝试的 dispatch 凭证（R3）：必须和编排器当前的 dispatch 一致 */
  dispatchId?: string
  [key: string]: unknown
}

/** inbox/<member>.jsonl 里的一行。 */
export interface InboxMsg {
  ts: string
  from: string
  to: string
  taskId: string
  type: InboxType
  body: string
  [key: string]: unknown
}

/**
 * 插话条目（type='steer'）：用户临时想到的点子，直接投给某个正在干活的成员。
 *
 * mode 决定它什么时候生效：
 *   · 'steer' —— 立刻：成员在**下一个工具步**读到它就改方向；
 *   · 'queue' —— 排队：等这一轮跑完，编排器在下一轮组装提示词时带上它。
 */
export interface SteerMsg extends InboxMsg {
  type: 'steer'
  mode?: 'steer' | 'queue'
}

/** outbox 收口的结构化结论（编排器用它判交付/换人）。 */
export interface CollectOutcome {
  ok: boolean
  status: OutboxStatus | 'missing'
  summary: string
  files: string[]
  handoff: string
  questions: string[]
  /** 成员没写 outbox（设计 §10.4：判失败）。 */
  missingOutbox: boolean
  /** deliverable 里缺的文件（相对工作区）。 */
  missingFiles: string[]
  /** outbox 里写的 dispatchId（没写为空） */
  dispatchId: string
  /** 旧 dispatch 迟到写 outbox（或缺少必填 dispatchId）→ 结论作废 */
  stale: boolean
  /** stale 的原因（写 trace 用） */
  dispatchError: string
}

function nowIso(): string {
  return new Date().toISOString()
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => String(x ?? '')).filter(Boolean)
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function writeJson(file: string, value: unknown): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** 邮箱根目录（绝对路径）。 */
export function mailboxRoot(workspace: string): string {
  return join(workspace, MAILBOX_DIR)
}

/** 建齐邮箱目录，返回根目录；建不出返回 ''。 */
export function ensureMailbox(workspace: string): string {
  const root = mailboxRoot(workspace)
  try {
    for (const sub of ['tasks', 'inbox', 'outbox']) {
      mkdirSync(join(root, sub), { recursive: true })
    }
    return root
  } catch {
    return ''
  }
}

/* --------------------------------- run.json --------------------------------- */

export function writeRun(workspace: string, meta: Partial<TeamRunMeta>): boolean {
  ensureMailbox(workspace)
  const prev = readRun(workspace)
  const next: TeamRunMeta = {
    goal: '',
    plan: '',
    contract: '',
    status: '',
    startedAt: '',
    updatedAt: nowIso(),
    ...prev,
    ...meta,
    updatedAt: nowIso(),
  }
  return writeJson(join(mailboxRoot(workspace), 'run.json'), next)
}

export function readRun(workspace: string): TeamRunMeta | null {
  return readJson<TeamRunMeta>(join(mailboxRoot(workspace), 'run.json'))
}

/* --------------------------------- 派单 --------------------------------- */

/** 写派单（编排器单写）。返回是否落盘成功。 */
export function writeTask(workspace: string, task: TeamTask): boolean {
  ensureMailbox(workspace)
  return writeJson(join(mailboxRoot(workspace), 'tasks', `${task.taskId}.json`), task)
}

export function readTask(workspace: string, taskId: string): TeamTask | null {
  return readJson<TeamTask>(join(mailboxRoot(workspace), 'tasks', `${taskId}.json`))
}

/** 列出所有派单（按文件名排序，稳定可预期）。 */
export function listTasks(workspace: string): TeamTask[] {
  const dir = join(mailboxRoot(workspace), 'tasks')
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => readJson<TeamTask>(join(dir, f)))
      .filter((t): t is TeamTask => Boolean(t?.taskId))
  } catch {
    return []
  }
}

/** 返工：attempt +1 并重写（设计 §4「返工时追加 attempt」）。 */
export function bumpAttempt(workspace: string, taskId: string): TeamTask | null {
  const task = readTask(workspace, taskId)
  if (!task) return null
  task.attempt = Math.max(0, Number(task.attempt) || 0) + 1
  return writeTask(workspace, task) ? task : null
}

/* --------------------------------- 收件箱 --------------------------------- */

/** 追加一条收件箱消息（每条一行 JSON）。 */
export function appendInbox(
  workspace: string,
  member: string,
  msg: Omit<InboxMsg, 'ts'>,
): boolean {
  ensureMailbox(workspace)
  const line: InboxMsg = { ts: nowIso(), ...msg }
  try {
    appendFileSync(join(mailboxRoot(workspace), 'inbox', `${member}.jsonl`), `${JSON.stringify(line)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** 读某个成员的收件箱（坏行跳过，不因一行坏 JSON 全丢）。 */
export function readInbox(workspace: string, member: string): InboxMsg[] {
  const file = join(mailboxRoot(workspace), 'inbox', `${member}.jsonl`)
  try {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line): InboxMsg | null => {
        try {
          return JSON.parse(line) as InboxMsg
        } catch {
          return null
        }
      })
      .filter((m): m is InboxMsg => Boolean(m?.ts))
  } catch {
    return []
  }
}

/** 澄清路由（§7）：outbox 是 question 时，把问题投进负责人 inbox，返回问题列表。 */
export function routeQuestion(workspace: string, task: TeamTask, lead: string): string[] {
  const out = readOutbox(workspace, task.taskId)
  const questions = strArr(out?.questions)
  if (out?.status === 'question' && questions.length && lead) {
    for (const q of questions) {
      appendInbox(workspace, lead, { from: task.owner, to: lead, taskId: task.taskId, type: 'question', body: q })
    }
  }
  return questions
}

/** 读成员收件箱里某任务的最新一条 answer（负责人回传后重启用）。 */
export function readAnswerFor(workspace: string, member: string, taskId: string): string | null {
  const answers = readInbox(workspace, member).filter((m) => m.type === 'answer' && m.taskId === taskId)
  const last = answers[answers.length - 1]
  return last ? String(last.body ?? '') : null
}

/* --------------------------------- 插话（steer） --------------------------------- */

/**
 * 用户插话：投进某个成员的收件箱（type=steer）。
 *
 * 为什么落文件而不是走消息通道：CLI 成员没有会话记忆、也不认产品 RPC ——
 * 工作区里的文件是它唯一的对齐通道（见本文件头部「为什么要有这个」）。
 *
 * - mode='steer'：立刻生效 —— 成员在下一个工具步读到它就调整方向；
 * - mode='queue'：排队 —— 等这一轮跑完，编排器在下一轮组装提示词时带上它。
 */
export function appendSteer(
  workspace: string,
  member: string,
  body: string,
  opts?: { taskId?: string; mode?: 'steer' | 'queue' },
): boolean {
  const text = String(body ?? '').trim()
  if (!text) return false
  return appendInbox(workspace, member, {
    from: 'user',
    to: member,
    taskId: String(opts?.taskId ?? ''),
    type: 'steer',
    body: text,
    mode: opts?.mode === 'queue' ? 'queue' : 'steer',
  })
}

/** 读某成员收件箱里的全部插话条目。 */
export function readSteers(workspace: string, member: string): SteerMsg[] {
  return readInbox(workspace, member).filter((m) => m.type === 'steer') as SteerMsg[]
}

/**
 * 读某成员已确认过的插话时间戳。
 *
 * ack 文件：inbox/<member>.ack.jsonl，每行一个时间戳字符串。
 * 兼容两种写法：纯文本行（CLI 用 shell 追加最省事）和 JSON 行（{"ts":"..."}）。
 */
export function readSteerAcks(workspace: string, member: string): string[] {
  const file = join(mailboxRoot(workspace), 'inbox', `${member}.ack.jsonl`)
  try {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        if (!line.startsWith('{')) return line
        try {
          const obj = JSON.parse(line) as { ts?: unknown }
          return String(obj?.ts ?? '')
        } catch {
          return ''
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/** 还没被确认的插话（成员没 ack 的都算待处理）。 */
export function readPendingSteers(workspace: string, member: string): SteerMsg[] {
  const acked = new Set(readSteerAcks(workspace, member))
  return readSteers(workspace, member).filter((m) => !acked.has(String(m.ts ?? '')))
}

/**
 * 确认一条插话：把它的 ts 追加进 ack 文件（每行一个 ts）。
 *
 * 谁写都行：编排器投递完排队插话时写一条，CLI 成员读完插话自己写一条。
 */
export function ackSteer(workspace: string, member: string, ts: string): boolean {
  const stamp = String(ts ?? '').trim()
  if (!stamp) return false
  ensureMailbox(workspace)
  try {
    appendFileSync(join(mailboxRoot(workspace), 'inbox', `${member}.ack.jsonl`), `${stamp}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/* --------------------------------- 结果收口 --------------------------------- */

/** 写结果（成员 CLI 干完或想暂停提问时写）。 */
export function writeOutbox(workspace: string, out: OutboxResult): boolean {
  ensureMailbox(workspace)
  return writeJson(join(mailboxRoot(workspace), 'outbox', `${out.taskId}.json`), out)
}

export function readOutbox(workspace: string, taskId: string): OutboxResult | null {
  return readJson<OutboxResult>(join(mailboxRoot(workspace), 'outbox', `${taskId}.json`))
}

/**
 * 收口：进程退出后读 outbox + 校验产出文件（设计 §5.4 / §9 结果收口）。
 *
 * - 没 outbox → ok=false，missingOutbox=true（判失败）。
 * - 有 outbox 但 deliverable 有缺 → ok=false，missingFiles 列出缺口。
 * - status=question / blocked → ok=false（不是「交付」，等答案/换人，编排器另走）。
 * - ★ R3 dispatch 栅栏：传了 expectedDispatchId 时，outbox 的 dispatchId 必须一致；
 *   不一致（旧尝试迟到写）或必填却缺失 → stale=true、ok=false，结论作废。
 */
export function collectOutcome(
  workspace: string,
  task: TeamTask,
  opts?: { expectedDispatchId?: string; requireDispatchId?: boolean },
): CollectOutcome {
  const out = readOutbox(workspace, task.taskId)
  const missingOutbox = !out
  if (!out) {
    return {
      ok: false,
      status: 'missing',
      summary: '',
      files: [],
      handoff: '',
      questions: [],
      missingOutbox: true,
      missingFiles: strArr(task.deliverable),
      dispatchId: '',
      stale: false,
      dispatchError: '',
    }
  }
  const dispatchId = String(out.dispatchId ?? '')
  const expected = String(opts?.expectedDispatchId ?? '')
  let stale = false
  let dispatchError = ''
  if (expected && dispatchId && dispatchId !== expected) {
    stale = true
    dispatchError = `outbox 是旧 dispatch ${dispatchId} 写的，当前 ${expected}`
  } else if (opts?.requireDispatchId && !dispatchId) {
    stale = true
    dispatchError = 'outbox 缺少 dispatchId（AT_DISPATCH_DB=1 时必填）'
  }
  if (stale) {
    return {
      ok: false,
      status: out.status,
      summary: String(out.summary ?? ''),
      files: strArr(out.files),
      handoff: String(out.handoff ?? ''),
      questions: strArr(out.questions),
      missingOutbox: false,
      missingFiles: [],
      dispatchId,
      stale,
      dispatchError,
    }
  }
  const files = strArr(out.files)
  const missingFiles = strArr(task.deliverable).filter(
    (rel) => !files.includes(rel) || !existsSync(join(workspace, rel)),
  )
  const done = out.status === 'done' && missingFiles.length === 0
  return {
    ok: done,
    status: out.status,
    summary: String(out.summary ?? ''),
    files,
    handoff: String(out.handoff ?? ''),
    questions: strArr(out.questions),
    missingOutbox: false,
    missingFiles,
    dispatchId,
    stale: false,
    dispatchError: '',
  }
}

/* --------------------------------- 进度板 --------------------------------- */

/** 给人看的进度板（每步重写）。 */
export function writeBoard(workspace: string, lines: string[]): boolean {
  ensureMailbox(workspace)
  try {
    writeFileSync(join(mailboxRoot(workspace), 'board.md'), `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function readBoard(workspace: string): string {
  try {
    return readFileSync(join(mailboxRoot(workspace), 'board.md'), 'utf8')
  } catch {
    return ''
  }
}

/* ------------------------- 带版本号的共享黑板（P0-2，2026-12-22）------------------------- */

/**
 * 结构化共享黑板（`.agentteams/team/board.json`）。
 *
 * 为什么需要它：现在成员之间靠「编排器转述 + 文件邮箱」间接对齐，`.agentteams/team/`
 * 里只有编排器在写（`appendInbox` 的注释就写了「CLI 只写自己的 outbox，不写别人 inbox」）。
 * 成员**不能**把自己的状态写进一块公共区域 —— 所以「成员之间怎么协作」只能靠负责人转述。
 *
 * 这里补一块**成员可写**的黑板，并给写操作加版本号（乐观锁）：
 *   · 读 -> 改 -> 带 expectedVersion 写；version 对不上说明别人先改过了，返回 conflict；
 *   · 调用方重读重试（CAS 语义），不会把别人的改动覆盖掉。
 *
 * 边界（诚实说明）：文件系统上是「先读 version、再写」的两步，不是真正的原子 CAS
 * （Windows 上没有 O_EXCL 级别的保证）。**同一个编排器进程内串行写时是安全的**；
 * 跨进程并发是 best-effort，冲突会被检测到并拒绝，不会静默覆盖。
 */
export interface BoardState {
  version: number
  /** 成员或编排器写下的条目（按时间顺序追加） */
  entries: BoardEntry[]
  updatedAt: string
  [key: string]: unknown
}

export interface BoardEntry {
  /** 谁写的（成员名或 'orchestrator'） */
  by: string
  /** 写的是什么（一句话） */
  text: string
  /** 关联任务（可选） */
  taskId?: string
  /** 写入时的板版本（记账用） */
  at: string
}

const BOARD_JSON = 'board.json'

export function readBoardState(workspace: string): BoardState {
  const st = readJson<BoardState>(join(mailboxRoot(workspace), BOARD_JSON))
  if (st && typeof st.version === 'number' && Array.isArray(st.entries)) return st
  return { version: 0, entries: [], updatedAt: nowIso() }
}

export interface BoardWriteResult {
  ok: boolean
  /** 版本冲突（别人先改了）—— 调用方应重读后重试 */
  conflict?: boolean
  /** 当前板上的版本（成功=写入后的新版本；冲突=别人写到的版本） */
  version: number
  error?: string
}

/**
 * 带版本号的写（CAS 语义）。
 *
 * @param expectedVersion 调用方读到的版本；传 `undefined` 表示「不校验版本」（强制写）。
 * @param mutate 给出旧状态，返回要写的条目列表（**只追加**，不删除旧条目）。
 *
 * 成功：version+1、写盘、返回 { ok:true, version }。
 * 冲突：当前 version ≠ expectedVersion → 不写盘，返回 { ok:false, conflict:true, version:当前 }。
 */
export function writeBoardState(
  workspace: string,
  mutate: (cur: BoardState) => BoardEntry[],
  expectedVersion?: number,
): BoardWriteResult {
  ensureMailbox(workspace)
  const cur = readBoardState(workspace)
  if (expectedVersion !== undefined && cur.version !== expectedVersion) {
    return { ok: false, conflict: true, version: cur.version }
  }
  let entries: BoardEntry[]
  try {
    entries = mutate(cur)
  } catch (e) {
    return { ok: false, version: cur.version, error: String((e as Error)?.message ?? e) }
  }
  const next: BoardState = {
    ...cur,
    version: cur.version + 1,
    entries: [...(cur.entries || []), ...entries],
    updatedAt: nowIso(),
  }
  const ok = writeJson(join(mailboxRoot(workspace), BOARD_JSON), next)
  return ok ? { ok: true, version: next.version } : { ok: false, version: cur.version, error: 'write failed' }
}

/** 追加一条黑板条目（CAS 包装）。别人先改过就返回 conflict，交给调用方重试。 */
export function appendBoardEntry(
  workspace: string,
  entry: Omit<BoardEntry, 'at'>,
  expectedVersion?: number,
): BoardWriteResult {
  return writeBoardState(workspace, () => [{ ...entry, at: nowIso() }], expectedVersion)
}
