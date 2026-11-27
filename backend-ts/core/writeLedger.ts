/**
 * 任务级写账本（write ledger，2026-11-27）
 *
 * 为什么要有它：验收门以前只看"工作区快照变没变"（mtime+size、深度 4）。
 * 但模型干活的主流路径是 write / edit / apply_patch —— 谁写了哪个文件，
 * 系统在工具回调里**明明看得到**，却还要去递归扫盘猜。
 *
 * 这里按 (run, task) 记一笔账：
 *   · 每次写文件工具成功 → 记 path + version（同一文件写两次 version=2）；
 *   · 成员调 task_complete → 记完成信号；
 *   · 验收/重派先看账本，有记录就不许判"没干活"，也不许换人。
 *
 * 和 DSH 的 `fs/observed` 思路一致：按文件记录，不递归扫。
 * 账本本身在内存里（一次运行的生命周期），每次写也会作为 `task_write` 事件落库；
 * 续跑时用 `seedWriteLedger()` 从事件回填 —— 崩溃重启后证据还在。
 */
import { appendRunEvent, type LedgerDb } from './runledger.ts'

export interface WriteRecord {
  /** 工作区相对路径（posix 分隔符） */
  path: string
  /** 这个任务里第几次写这个文件（从 1 开始） */
  version: number
  /** 哪个工具写的 */
  tool: string
  at: number
}

export interface TaskWriteLedger {
  /** 记一次写文件；返回写下的记录（调用方拿它落库） */
  record(taskId: string, path: string, tool: string): WriteRecord | null
  /** 记一次完成信号（task_complete） */
  complete(taskId: string): void
  /** 这个任务写过的全部文件（去重、排序） */
  paths(taskId: string): string[]
  /** 这个任务调过 task_complete */
  completed(taskId: string): boolean
  /** 明细（证据面板用） */
  records(taskId: string): WriteRecord[]
}

/** 这些工具名都算"写文件"（DSH / 旧通道的别名都收） */
const WRITE_TOOL_RE = /^(write|write_file|create_file|edit|edit_file|str_replace|str_replace_editor|apply_patch)$/i
const COMPLETE_TOOL_RE = /^task_complete$/i

export function isWriteTool(tool: string): boolean {
  return WRITE_TOOL_RE.test(String(tool ?? ''))
}

export function isCompleteTool(tool: string): boolean {
  return COMPLETE_TOOL_RE.test(String(tool ?? ''))
}

function normalizePath(p: string): string {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
}

/**
 * 从工具参数里抽出"这次写了哪些文件"。
 *
 * 三种工具的参数形状不一样，而且模型经常把路径写在不同的键上：
 *   · write / edit：`file_path`
 *   · str_replace_editor：`path` + `command`（只有 create/str_replace/insert 算写）
 *   · apply_patch：`patch` 正文里的 `*** Add File: x` / `*** Update File: x` / `*** Move to: y`
 */
function writePathsOf(tool: string, argsJson: string): string[] {
  const name = String(tool ?? '')
  if (!isWriteTool(name)) return []
  let args: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(String(argsJson ?? '{}'))
    args = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return []
  }
  const str = (...keys: string[]): string => {
    for (const k of keys) {
      const v = args[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return ''
  }

  if (/^apply_patch$/i.test(name)) {
    const patch = str('patch', 'input', 'patchText', 'patch_text', 'diff')
    return patchPaths(patch)
  }
  if (/^str_replace_editor$/i.test(name)) {
    const cmd = String(args.command ?? '').toLowerCase()
    if (cmd && !/^(create|str_replace|insert)$/.test(cmd)) return []
    const p = str('path', 'file_path')
    return p ? [p] : []
  }
  const p = str('file_path', 'path', 'file', 'filename')
  return p ? [p] : []
}

/** apply_patch 的行格式（Codex patch）：`*** Add File: x` 这类指令行 */
function patchPaths(patch: string): string[] {
  const out: string[] = []
  for (const raw of String(patch ?? '').split(/\r?\n/)) {
    const m = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+)$/i.exec(raw.trim())
    if (m?.[1]) out.push(m[1].trim())
    const mv = /^\*\*\*\s+Move\s+to:\s*(.+)$/i.exec(raw.trim())
    if (mv?.[1]) out.push(mv[1].trim())
  }
  return out
}

interface TaskEntry {
  /** path → 记录（后者覆盖前者的 version） */
  byPath: Map<string, WriteRecord>
  order: string[]
  completed: boolean
}

function createLedger(): TaskWriteLedger {
  const tasks = new Map<string, TaskEntry>()
  const entryOf = (taskId: string): TaskEntry => {
    const k = String(taskId ?? '')
    let e = tasks.get(k)
    if (!e) {
      e = { byPath: new Map(), order: [], completed: false }
      tasks.set(k, e)
    }
    return e
  }
  return {
    record(taskId, path, tool) {
      const rel = normalizePath(path)
      if (!rel) return null
      const e = entryOf(taskId)
      const prev = e.byPath.get(rel)
      const rec: WriteRecord = { path: rel, version: (prev?.version ?? 0) + 1, tool: String(tool ?? ''), at: Date.now() }
      e.byPath.set(rel, rec)
      if (!prev) e.order.push(rel)
      return rec
    },
    complete(taskId) {
      entryOf(taskId).completed = true
    },
    paths(taskId) {
      const e = tasks.get(String(taskId ?? ''))
      return e ? [...e.order].sort() : []
    },
    completed(taskId) {
      return tasks.get(String(taskId ?? ''))?.completed === true
    },
    records(taskId) {
      const e = tasks.get(String(taskId ?? ''))
      if (!e) return []
      return e.order.map((p) => e.byPath.get(p)).filter(Boolean) as WriteRecord[]
    },
  }
}

/**
 * 一个 run 一份账本（按 runId 取）。
 *
 * 为什么用"按 runId 取"而不是让调用方 new 一个：工具回调在 callMember 深处，
 * 那里只有 opts.taskId/runId，没有 runMode 的局部变量；用 runId 当键可以让
 * 两个地方拿到同一本账。最多留 32 轮，避免长进程里越攒越多。
 */
const LEDGERS = new Map<string, TaskWriteLedger>()
const LEDGER_CAP = 32

export function ledgerFor(runId: string): TaskWriteLedger {
  const key = String(runId ?? '') || 'no-run'
  let led = LEDGERS.get(key)
  if (led) return led
  led = createLedger()
  LEDGERS.set(key, led)
  while (LEDGERS.size > LEDGER_CAP) {
    const oldest = LEDGERS.keys().next().value
    if (oldest === undefined) break
    LEDGERS.delete(oldest)
  }
  return led
}

/** 从 run_events 回填（续跑/重启后恢复"这个任务写过什么"） */
export function seedWriteLedger(
  ledger: TaskWriteLedger,
  events: Array<{ type?: string; taskId?: string; payload?: string }>,
): number {
  let n = 0
  for (const ev of events ?? []) {
    const taskId = String(ev?.taskId ?? '')
    if (!taskId) continue
    if (String(ev?.type ?? '') === 'task_complete') {
      ledger.complete(taskId)
      n += 1
      continue
    }
    if (String(ev?.type ?? '') !== 'task_write') continue
    let p: Record<string, unknown> = {}
    try {
      p = JSON.parse(String(ev?.payload ?? '{}')) as Record<string, unknown>
    } catch {
      p = {}
    }
    const rec = ledger.record(taskId, String(p.path ?? ''), String(p.tool ?? ''))
    if (rec) n += 1
  }
  return n
}

export interface ToolLedgerDeps {
  db: LedgerDb | null
  runId: string
  gid: string
  taskId: string
}

/**
 * 工具回调入口：写文件 → 记账 + 落 `task_write`；task_complete → 记完成 + 落事件。
 *
 * 放在这里而不是 server 里：这段要在 callMember 的工具回调里执行，
 * server.ts 有行数预算（D-1），而且它本身是"纯记账"，正好可以单测。
 * 失败的写（ok=false）不记 —— 账本是"真的落盘了"的证据。
 */
export function recordToolResult(
  deps: ToolLedgerDeps,
  tool: string,
  argsJson: string,
  ok: boolean,
): WriteRecord[] {
  const taskId = String(deps.taskId ?? '')
  if (!taskId) return []
  const led = ledgerFor(deps.runId)
  const out: WriteRecord[] = []
  try {
    if (isCompleteTool(tool)) {
      led.complete(taskId)
      if (deps.db) {
        appendRunEvent(deps.db, deps.runId, deps.gid, 'task_complete', taskId, '成员调用 task_complete')
      }
      return out
    }
    if (!isWriteTool(tool) || ok === false) return out
    for (const p of writePathsOf(tool, argsJson)) {
      const rec = led.record(taskId, p, tool)
      if (!rec) continue
      out.push(rec)
      if (deps.db) {
        appendRunEvent(
          deps.db,
          deps.runId,
          deps.gid,
          'task_write',
          taskId,
          JSON.stringify({ path: rec.path, tool: rec.tool, version: rec.version }),
        )
      }
    }
  } catch {
    /* 记账失败不影响工具本身 */
  }
  return out
}
