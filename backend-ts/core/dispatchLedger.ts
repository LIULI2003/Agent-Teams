/**
 * Dispatch 账本（Orca 对齐 R3，2026-12-06）
 *
 * ★ 为什么需要它
 *
 * 一次任务尝试 = 一个 dispatch（`taskId + attempt + dispatchId`）。完成权属于
 * **那一次 dispatch**，不属于任务本身：任务被重试、换人、续跑之后，旧尝试晚到的
 * 结论（outbox / 任务结束回调）不能覆盖新结果。
 *
 * 以前这个栅栏只在内存里（server 的 `activeDispatch` Map）：进程重启就没了，
 * 看门狗也拿不到"谁在跑、心跳停了多久"。R3 把它落成 `run_dispatches` 表的
 * **唯一事实源**：
 *   · 开跑 → 插一行 `started`，同任务旧的 started 行标 `stale`；
 *   · 心跳 → 每 15s 更新 `last_heartbeat_at`；
 *   · 结束 → 只有 id 匹配且仍 `started` 才能收口（迟到 close 不覆盖）；
 *   · 重启 → `currentDispatch()` 从表里读回当前 dispatch。
 *
 * 默认关闭（`AT_DISPATCH_DB=0`），接线时灰度打开；表本身在 schema.sql 里，
 * 空库也有，不依赖运行时创建。
 */
import type { DatabaseSync } from 'node:sqlite'

export type DispatchStatus = 'started' | 'succeeded' | 'failed' | 'blocked' | 'stale'

export interface DispatchRecord {
  id: string
  runId: string
  taskId: string
  attempt: number
  member: string
  worktree: string
  status: DispatchStatus
  startedAt: string
  endedAt: string
  lastHeartbeatAt: string
  resultJson: string
}

export interface OpenDispatchInput {
  id: string
  runId: string
  taskId: string
  attempt: number
  member: string
  /** 任务 worktree 绝对路径；没启用 worktree 时为空 */
  worktree?: string
}

function nowIso(): string {
  return new Date().toISOString()
}

interface DispatchRow {
  id: string
  run_id: string
  task_id: string
  attempt: number
  member: string
  worktree: string
  status: string
  started_at: string
  ended_at: string
  last_heartbeat_at: string
  result_json: string
}

function toRecord(row: DispatchRow): DispatchRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskId: String(row.task_id),
    attempt: Number(row.attempt) || 0,
    member: String(row.member ?? ''),
    worktree: String(row.worktree ?? ''),
    status: String(row.status ?? 'started') as DispatchStatus,
    startedAt: String(row.started_at ?? ''),
    endedAt: String(row.ended_at ?? ''),
    lastHeartbeatAt: String(row.last_heartbeat_at ?? ''),
    resultJson: String(row.result_json ?? ''),
  }
}

/** 建表（幂等）。schema.sql 里也有；运行时再兜一次，老库不用手工迁移。 */
export function ensureDispatchTable(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS run_dispatches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  member TEXT NOT NULL,
  worktree TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'started',
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL DEFAULT '',
  last_heartbeat_at TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_dispatch_run_task ON run_dispatches(run_id, task_id, started_at);
`)
}

/**
 * 开一次 dispatch。
 *
 * 同 run/task 下旧的 `started` 行会被标成 `stale` —— 新一次尝试开始后，
 * 旧的结论就不能再结单（R3 的栅栏口径）。
 */
export function openDispatch(db: DatabaseSync, input: OpenDispatchInput): boolean {
  try {
    ensureDispatchTable(db)
    const at = nowIso()
    db.prepare(
      `UPDATE run_dispatches SET status='stale', ended_at=?1
       WHERE run_id=?2 AND task_id=?3 AND status='started' AND id<>?4`,
    ).run(at, input.runId, input.taskId, input.id)
    db.prepare(
      `INSERT OR REPLACE INTO run_dispatches
       (id, run_id, task_id, attempt, member, worktree, status, started_at, ended_at, last_heartbeat_at, result_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'started', ?7, '', ?7, '')`,
    ).run(
      input.id,
      input.runId,
      input.taskId,
      Math.max(0, Math.round(Number(input.attempt) || 0)),
      input.member,
      input.worktree ?? '',
      at,
    )
    return true
  } catch {
    return false
  }
}

/** 心跳：只续还活着的这次 dispatch（旧 dispatch 迟到的心跳不生效）。 */
export function heartbeatDispatch(db: DatabaseSync, id: string, at = nowIso()): boolean {
  try {
    const r = db.prepare("UPDATE run_dispatches SET last_heartbeat_at=?1 WHERE id=?2 AND status='started'").run(at, id)
    return Number(r.changes ?? 0) > 0
  } catch {
    return false
  }
}

/**
 * 收口。只有 id 匹配且仍是 started 才能改状态 —— 旧 dispatch 的迟到结论
 * 在这里被丢弃（返回 false，调用方记 trace）。
 */
export function closeDispatch(
  db: DatabaseSync,
  id: string,
  status: Exclude<DispatchStatus, 'started'>,
  result?: unknown,
): boolean {
  try {
    const payload = result === undefined ? '' : JSON.stringify(result).slice(0, 4000)
    const r = db
      .prepare("UPDATE run_dispatches SET status=?1, ended_at=?2, result_json=?3 WHERE id=?4 AND status='started'")
      .run(status, nowIso(), payload, id)
    return Number(r.changes ?? 0) > 0
  } catch {
    return false
  }
}

export function getDispatch(db: DatabaseSync, id: string): DispatchRecord | null {
  try {
    const row = db.prepare('SELECT * FROM run_dispatches WHERE id=?1').get(id) as DispatchRow | undefined
    return row ? toRecord(row) : null
  } catch {
    return null
  }
}

/** 当前生效的 dispatch：同 run/task 最新的一行（stale 也返回，调用方看 status）。 */
export function currentDispatch(db: DatabaseSync, runId: string, taskId: string): DispatchRecord | null {
  try {
    const row = db
      .prepare(
        'SELECT * FROM run_dispatches WHERE run_id=?1 AND task_id=?2 ORDER BY started_at DESC, rowid DESC LIMIT 1',
      )
      .get(runId, taskId) as DispatchRow | undefined
    return row ? toRecord(row) : null
  } catch {
    return null
  }
}

/** 这个 dispatchId 是不是当前那次（旧尝试晚到的结论据此丢弃）。 */
export function isCurrentDispatch(db: DatabaseSync, runId: string, taskId: string, id: string): boolean {
  const cur = currentDispatch(db, runId, taskId)
  return Boolean(cur && cur.id === id)
}

/** 进程重启后给看门狗用：列出本轮所有 dispatch（按开始时间倒序）。 */
export function listDispatches(db: DatabaseSync, runId: string, taskId?: string): DispatchRecord[] {
  try {
    const rows = taskId
      ? (db
          .prepare('SELECT * FROM run_dispatches WHERE run_id=?1 AND task_id=?2 ORDER BY started_at DESC, rowid DESC')
          .all(runId, taskId) as unknown as DispatchRow[])
      : (db.prepare('SELECT * FROM run_dispatches WHERE run_id=?1 ORDER BY started_at DESC, rowid DESC').all(runId) as unknown as DispatchRow[])
    return rows.map(toRecord)
  } catch {
    return []
  }
}

/** 心跳停了的活跃 dispatch（watchdog 只读这张表，R3）。 */
export interface StalledDispatch {
  id: string
  gid: string
  runId: string
  taskId: string
  member: string
  status: DispatchStatus
  idleMs: number
  lastHeartbeatAt: string
}

/**
 * 查"还挂在 started、但心跳停了"的 dispatch。
 *
 * 只认 **work_runs.status='running'** 的 run：进程重启后旧轮次会被标成
 * interrupted，不会因为陈年 started 行一直报卡死。
 */
export function stalledDispatches(
  db: DatabaseSync,
  olderThanMs: number,
  now = Date.now(),
): StalledDispatch[] {
  try {
    const rows = db
      .prepare(
        `SELECT d.*, COALESCE(r.gid,'') AS gid
         FROM run_dispatches d JOIN work_runs r ON r.id = d.run_id
         WHERE d.status='started' AND r.status='running'`,
      )
      .all() as unknown as Array<DispatchRow & { gid?: string }>
    return rows
      .map((row) => {
        const rec = toRecord(row)
        const last = Date.parse(rec.lastHeartbeatAt || rec.startedAt)
        const idleMs = Number.isFinite(last) ? Math.max(0, now - last) : Number.MAX_SAFE_INTEGER
        return { ...rec, gid: String(row.gid ?? ''), idleMs }
      })
      .filter((x) => x.idleMs >= Math.max(1, olderThanMs))
  } catch {
    return []
  }
}
