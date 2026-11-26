/**
 * 工作模式的运行账本（run ledger）。
 *
 * 为什么需要它：
 * 工作模式是"规划 → 派活 → 执行 → 收口"的长流程，中间任何一步都可能被打断：
 *   · 模型超时、引擎退出、worker 崩溃
 *   · 数据库锁冲突把整轮抛错（实测 2026-11-04：`database is locked`）
 *   · 用户手动点停止
 *   · 应用重启
 *
 * 以前这些场景下，**整轮状态全丢**：规划结果、任务分解、每个任务的产出
 * 只存在于内存里的 runTaskGraph 局部变量中。进程一挂就什么都没了。
 * 用户只能重新发一遍同样的消息，于是：
 *   · 重复规划（同一件事拆两遍）
 *   · 重复执行（已完成的活重做一遍，纯烧钱）
 *   · 日志实测：05:42 → 05:47 → 05:59 → 06:07 → 06:14 → 06:15 反复重开同一件事，
 *     "恢复 frontend/vite.config.ts" 被派了两次。
 *
 * 这里把整轮拆解**落库**，让"接着干"成为可能：
 *   · 规划完成 → 建一条 run（status=running），每个任务写一条 item
 *   · 任务完成 → item.done=1，output 记下产出
 *   · 整轮结束 → run.status 置为 done / interrupted
 *   · 用户说"继续" → 找到未完成的 run，只跑没做完的那些任务
 *
 * 表结构说明：
 *   · 不复用历史的 team_runs / team_run_items —— 那两张表的主键是 (run_id, who)，
 *     同一个成员接多个任务会主键冲突（deepseek 接 3 个任务就存不下）。
 *   · 这里用 work_runs / work_run_items，item 以 task_id 为主键。
 */

export interface LedgerTask {
  /** 任务 id（t1/t2/...） */
  id: string
  /** 负责人（成员名） */
  who: string
  /** 任务描述 */
  task: string
  /** 交付物（相对工作区的路径） */
  deliverable: string[]
  /** 依赖的任务 id */
  deps: string[]
  /** 验收命令 */
  verify?: string
}

export interface LedgerState {
  runId: string
  gid: string
  /** 用户的原始诉求（续跑时要重新告诉负责人） */
  request: string
  status: 'running' | 'done' | 'interrupted'
  /** 确定性阶段：plan / execute / verify / merge / done */
  phase: string
  tasks: Array<LedgerTask & { done: boolean; output: string; ticketId: string }>
}

export interface LedgerDb {
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
  exec(sql: string): void
}

export interface RunCheckpoint {
  runId: string
  phase: 'plan' | 'execute' | 'verify' | 'merge' | 'done'
  taskId?: string
  attempt?: number
  status: string
  workspaceHash?: string
  verifyReport?: string
  output?: string
  changes?: unknown
  updatedAt?: string
}

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS work_runs (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  request TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  phase TEXT NOT NULL DEFAULT 'execute',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wr_gid ON work_runs(gid, updated_at);
CREATE TABLE IF NOT EXISTS work_run_items (
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  who TEXT NOT NULL,
  task TEXT NOT NULL,
  deliverable TEXT NOT NULL DEFAULT '[]',
  deps TEXT NOT NULL DEFAULT '[]',
  verify TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  ticket_id TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, task_id)
);
CREATE TABLE IF NOT EXISTS run_checkpoints (
  run_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  task_id TEXT NOT NULL DEFAULT '',
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  workspace_hash TEXT NOT NULL DEFAULT '',
  verify_report TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  changes TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, phase, task_id, attempt)
);
CREATE TABLE IF NOT EXISTS run_idempotency (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  gid TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  task_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_re_run ON run_events(run_id, id);
`

function nowIso(): string {
  return new Date().toISOString()
}

/** 建表（幂等）。老库没这两张表时补上。 */
export function ensureLedgerTables(db: LedgerDb): void {
  try {
    db.exec(TABLE_SQL)
    try {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(run_checkpoints)').all() as Array<{ name?: string }>).map(
          (r) => String(r.name ?? ''),
        ),
      )
      if (!cols.has('changes')) db.exec("ALTER TABLE run_checkpoints ADD COLUMN changes TEXT NOT NULL DEFAULT '[]'")
      const runCols = new Set(
        (db.prepare('PRAGMA table_info(work_runs)').all() as Array<{ name?: string }>).map((r) =>
          String(r.name ?? ''),
        ),
      )
      if (!runCols.has('phase')) db.exec("ALTER TABLE work_runs ADD COLUMN phase TEXT NOT NULL DEFAULT 'execute'")
    } catch {
      /* 老库/表被锁：读的时候按空处理 */
    }
  } catch (e) {
    console.warn('[ledger] 建表失败：', String(e))
  }
}

/**
 * 写一个检查点。相同 (run, phase, task, attempt) 覆盖为最新状态。
 * 这不是完整的 Temporal 状态机，只是让恢复时知道"这个任务上次做到哪、验收到没有"。
 */
export function saveCheckpoint(db: LedgerDb, c: RunCheckpoint): void {
  if (!db || !c.runId) return
  try {
    ensureLedgerTables(db)
    db.prepare(
      `INSERT INTO run_checkpoints
       (run_id,phase,task_id,attempt,status,workspace_hash,verify_report,output,changes,updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
       ON CONFLICT(run_id,phase,task_id,attempt) DO UPDATE SET
         status=excluded.status,
         workspace_hash=excluded.workspace_hash,
         verify_report=excluded.verify_report,
         output=excluded.output,
         changes=excluded.changes,
         updated_at=excluded.updated_at`,
    ).run(
      c.runId,
      c.phase,
      String(c.taskId ?? ''),
      Math.max(0, Math.round(Number(c.attempt) || 0)),
      String(c.status ?? ''),
      String(c.workspaceHash ?? '').slice(0, 200),
      String(c.verifyReport ?? '').slice(0, 8000),
      String(c.output ?? '').slice(0, 4000),
      JSON.stringify(c.changes ?? []).slice(0, 30000),
      c.updatedAt ?? nowIso(),
    )
  } catch (e) {
    console.warn('[ledger] 写检查点失败：', String(e))
  }
}

/** 读一个幂等键；没有就返回 null。 */
export function getIdempotent(db: LedgerDb, key: string): string | null {
  if (!db || !key) return null
  try {
    ensureLedgerTables(db)
    const row = db.prepare('SELECT value FROM run_idempotency WHERE key=?1').get(key) as
      | { value?: string }
      | undefined
    return row?.value ? String(row.value) : null
  } catch {
    return null
  }
}

/** 写一个幂等键；已存在则保留第一个结果。 */
export function putIdempotent(db: LedgerDb, key: string, value: string): void {
  if (!db || !key) return
  try {
    ensureLedgerTables(db)
    db.prepare(
      'INSERT OR IGNORE INTO run_idempotency (key,value,created_at) VALUES (?1,?2,?3)',
    ).run(key, String(value ?? ''), nowIso())
  } catch {
    /* ignore */
  }
}

/**
 * 一个任务/工单级幂等键：runId:taskId:attempt 或业务自定义。
 * 给崩溃恢复用，避免同一件事重复建单/重复写同一份结果。
 */
export function runIdempotencyKey(runId: string, taskId: string, attempt = 1): string {
  return `${runId || 'no-run'}:${taskId || 'no-task'}:${Math.max(1, Math.round(attempt) || 1)}`
}

/** 读一轮的所有检查点（按时间正序），给恢复/证据面板用。 */
export function listCheckpoints(db: LedgerDb, runId: string): RunCheckpoint[] {
  if (!db || !runId) return []
  try {
    ensureLedgerTables(db)
    const rows = db
      .prepare(
        'SELECT run_id,phase,task_id,attempt,status,workspace_hash,verify_report,output,changes,updated_at FROM run_checkpoints WHERE run_id=?1 ORDER BY updated_at ASC',
      )
      .all(runId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      runId: String(r.run_id ?? ''),
      phase: String(r.phase ?? 'execute') as RunCheckpoint['phase'],
      taskId: String(r.task_id ?? ''),
      attempt: Number(r.attempt ?? 0) || 0,
      status: String(r.status ?? ''),
      workspaceHash: String(r.workspace_hash ?? ''),
      verifyReport: String(r.verify_report ?? ''),
      output: String(r.output ?? ''),
      changes: (() => {
        try {
          return JSON.parse(String(r.changes ?? '[]'))
        } catch {
          return []
        }
      })(),
      updatedAt: String(r.updated_at ?? ''),
    }))
  } catch {
    return []
  }
}

/** 开启一轮：写 run 头 + 每个任务一条 item */
export function openRun(
  db: LedgerDb,
  gid: string,
  request: string,
  runId: string,
  tasks: LedgerTask[],
): void {
  if (!db) return
  try {
    ensureLedgerTables(db)
    const now = nowIso()
    db.prepare(
      "INSERT OR REPLACE INTO work_runs (id,gid,request,status,phase,created_at,updated_at) VALUES (?1,?2,?3,'running','execute',?4,?4)",
    ).run(runId, gid, String(request ?? '').slice(0, 4000), now)
    for (const t of tasks) {
      // ★ 续跑时不能用 REPLACE 把已完成的任务重置成未完成。
      //
      // 以前这里是 INSERT OR REPLACE：续跑会先 openRun 再跑，
      // 于是上一轮 done=1 的任务被重置成 0 → 下次再"继续"时
      // 它又被当成没做过 → 已经干完的活被反复重做（纯烧钱）。
      //
      // 现在改成"不存在才插入；已存在只更新描述，保留 done 状态"。
      db.prepare(
        `INSERT INTO work_run_items
           (run_id,task_id,who,task,deliverable,deps,verify,output,ticket_id,done,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'','',0,?8)
         ON CONFLICT(run_id,task_id) DO UPDATE SET
           who=excluded.who, task=excluded.task, deliverable=excluded.deliverable,
           deps=excluded.deps, verify=excluded.verify, updated_at=excluded.updated_at`,
      ).run(
        runId,
        t.id,
        t.who,
        String(t.task ?? ''),
        JSON.stringify(t.deliverable ?? []),
        JSON.stringify(t.deps ?? []),
        String(t.verify ?? ''),
        now,
      )
    }
  } catch (e) {
    // 账本写不进去不能影响主流程（这一轮照样能跑，只是不能续跑）
    console.warn('[ledger] 开启轮次失败：', String(e))
  }
}

/**
 * 往已有的一轮里追加任务（失败自动重编排用，P1，2026-11-13）。
 *
 * 替代任务也是这一轮的一部分：它们必须进账本，
 * 否则收口/续跑时看不到"还有替代任务没做完"，中断后也无从恢复。
 */
export function appendRunTasks(db: LedgerDb, runId: string, tasks: LedgerTask[]): void {
  if (!db || !tasks.length) return
  try {
    ensureLedgerTables(db)
    const now = nowIso()
    for (const t of tasks) {
      db.prepare(
        `INSERT INTO work_run_items
           (run_id,task_id,who,task,deliverable,deps,verify,output,ticket_id,done,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'','',0,?8)
         ON CONFLICT(run_id,task_id) DO UPDATE SET
           who=excluded.who, task=excluded.task, deliverable=excluded.deliverable,
           deps=excluded.deps, verify=excluded.verify, updated_at=excluded.updated_at`,
      ).run(
        runId,
        t.id,
        t.who,
        String(t.task ?? ''),
        JSON.stringify(t.deliverable ?? []),
        JSON.stringify(t.deps ?? []),
        String(t.verify ?? ''),
        now,
      )
    }
    // 这一轮重新进入 running：替代任务还没跑完，不能被当成已完成
    db.prepare("UPDATE work_runs SET status='running', updated_at=?1 WHERE id=?2").run(now, runId)
  } catch (e) {
    console.warn('[ledger] 追加任务失败：', String(e))
  }
}

/** 记一个任务的产出 */
export function markTask(
  db: LedgerDb,
  runId: string,
  taskId: string,
  done: boolean,
  output = '',
  ticketId = '',
): void {
  if (!db) return
  try {
    db.prepare(
      'UPDATE work_run_items SET done=?1, output=?2, ticket_id=?3, updated_at=?4 WHERE run_id=?5 AND task_id=?6',
    ).run(done ? 1 : 0, String(output ?? '').slice(0, 8000), String(ticketId ?? ''), nowIso(), runId, taskId)
  } catch (e) {
    console.warn('[ledger] 标记任务失败：', String(e))
  }
}

/** 结束一轮 */
export function closeRun(db: LedgerDb, runId: string, status: 'done' | 'interrupted'): void {
  if (!db) return
  try {
    db.prepare('UPDATE work_runs SET status=?1, phase=?2, updated_at=?3 WHERE id=?4').run(
      status,
      status === 'done' ? 'done' : 'interrupted',
      nowIso(),
      runId,
    )
    // 2026-11-25：这一轮结束了，但它下面还挂着 `status='running'` 的检查点
    // （进程崩在 markTask 之前、或被中断）。留着会让人误以为任务还在跑，
    // 也让"running"这个状态失去意义。收尾成 interrupted。
    try {
      db.prepare("UPDATE run_checkpoints SET status='interrupted', updated_at=?1 WHERE run_id=?2 AND status='running'").run(
        nowIso(),
        runId,
      )
    } catch {
      /* 老库没有 run_checkpoints */
    }
  } catch (e) {
    console.warn('[ledger] 结束轮次失败：', String(e))
  }
}

/** 设置 Flow 阶段（plan / execute / verify / merge / done）。 */
export function setRunPhase(db: LedgerDb, runId: string, phase: string): void {
  if (!db || !runId) return
  try {
    db.prepare('UPDATE work_runs SET phase=?1, updated_at=?2 WHERE id=?3').run(
      String(phase ?? 'execute'),
      nowIso(),
      runId,
    )
  } catch (e) {
    console.warn('[ledger] 设置阶段失败：', String(e))
  }
}

/** 追加一条运行事件（replay 用）；不影响主流程。 */
export function appendRunEvent(
  db: LedgerDb,
  runId: string,
  gid: string,
  type: string,
  taskId = '',
  payload: unknown = '',
): void {
  if (!db || !runId) return
  try {
    ensureLedgerTables(db)
    db.prepare(
      'INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
    ).run(
      runId,
      gid,
      String(type ?? ''),
      String(taskId ?? ''),
      typeof payload === 'string' ? payload.slice(0, 4000) : JSON.stringify(payload ?? '').slice(0, 4000),
      nowIso(),
    )
  } catch {
    /* ignore */
  }
}

export interface RunEvent {
  id: number
  runId: string
  gid: string
  type: string
  taskId: string
  payload: string
  createdAt: string
}

/**
 * 用 task 检查点校正账本：检查点已 done、但 work_run_items 还是未完成
 * （典型：任务跑完、markTask 前进程崩了）→ 补成 done，避免重复执行。
 * @returns 修正的任务数
 */
export function reconcileRunCheckpoints(db: LedgerDb, runId: string): number {
  if (!db || !runId) return 0
  try {
    ensureLedgerTables(db)
    const rows = db
      .prepare(
        "SELECT task_id,status,output FROM run_checkpoints WHERE run_id=?1 AND phase='execute' AND task_id<>'' AND status='done'",
      )
      .all(runId) as Array<Record<string, unknown>>
    let fixed = 0
    for (const r of rows) {
      const taskId = String(r.task_id ?? '')
      if (!taskId) continue
      const res = db
        .prepare('UPDATE work_run_items SET done=1, output=CASE WHEN output=\'\' THEN ?1 ELSE output END WHERE run_id=?2 AND task_id=?3 AND done=0')
        .run(`[检查点恢复] ${String(r.output ?? '').slice(0, 1500)}`, runId, taskId)
      fixed += Number(res.changes ?? 0)
    }
    return fixed
  } catch {
    return 0
  }
}

/** 启动时对所有未完成 run 做一次检查点校正。 */
export function recoverRunCheckpoints(db: LedgerDb): { runs: number; tasks: number } {
  if (!db) return { runs: 0, tasks: 0 }
  let runs = 0
  let tasks = 0
  try {
    ensureLedgerTables(db)
    const rows = db
      .prepare("SELECT id FROM work_runs WHERE status IN ('running','interrupted')")
      .all() as Array<{ id?: string }>
    for (const r of rows) {
      const id = String(r.id ?? '')
      if (!id) continue
      runs += 1
      tasks += reconcileRunCheckpoints(db, id)
    }
  } catch {
    /* ignore */
  }
  return { runs, tasks }
}

/** 读一轮事件流。 */
export function listRunEvents(db: LedgerDb, runId: string, limit = 500): RunEvent[] {
  if (!db || !runId) return []
  try {
    ensureLedgerTables(db)
    const rows = db
      .prepare('SELECT id,run_id,gid,type,task_id,payload,created_at FROM run_events WHERE run_id=?1 ORDER BY id ASC LIMIT ?2')
      .all(runId, Math.max(1, Math.min(2000, limit))) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id ?? 0) || 0,
      runId: String(r.run_id ?? ''),
      gid: String(r.gid ?? ''),
      type: String(r.type ?? ''),
      taskId: String(r.task_id ?? ''),
      payload: String(r.payload ?? ''),
      createdAt: String(r.created_at ?? ''),
    }))
  } catch {
    return []
  }
}

/** 读一轮完整状态 */
export function loadRun(db: LedgerDb, runId: string): LedgerState | null {
  if (!db) return null
  try {
    const head = db.prepare('SELECT id,gid,request,status,phase FROM work_runs WHERE id=?1').get(runId) as
      | { id?: string; gid?: string; request?: string; status?: string; phase?: string }
      | undefined
    if (!head?.id) return null
    const rows = db
      .prepare('SELECT task_id,who,task,deliverable,deps,verify,output,ticket_id,done FROM work_run_items WHERE run_id=?1 ORDER BY rowid')
      .all(runId) as Array<Record<string, unknown>>
    return {
      runId: String(head.id),
      gid: String(head.gid ?? ''),
      request: String(head.request ?? ''),
      status: (head.status as LedgerState['status']) ?? 'running',
      phase: String(head.phase ?? 'execute'),
      tasks: rows.map((r) => ({
        id: String(r.task_id ?? ''),
        who: String(r.who ?? ''),
        task: String(r.task ?? ''),
        deliverable: safeArr(r.deliverable),
        deps: safeArr(r.deps),
        verify: String(r.verify ?? '') || undefined,
        done: Number(r.done ?? 0) === 1,
        output: String(r.output ?? ''),
        ticketId: String(r.ticket_id ?? ''),
      })),
    }
  } catch (e) {
    console.warn('[ledger] 读取轮次失败：', String(e))
    return null
  }
}

/**
 * 找这个会话里**还有活没干完**的那一轮。
 *
 * 只认 status='running' 或 'interrupted' 的 run —— 'done' 的不再管。
 * 优先取最近更新的那条。
 */
export function findUnfinishedRun(db: LedgerDb, gid: string): LedgerState | null {
  if (!db) return null
  try {
    ensureLedgerTables(db)
    const row = db
      .prepare(
        "SELECT id FROM work_runs WHERE gid=?1 AND status IN ('running','interrupted') ORDER BY updated_at DESC LIMIT 1",
      )
      .get(gid) as { id?: string } | undefined
    if (!row?.id) return null
    const st = loadRun(db, String(row.id))
    if (!st) return null
    // 全部做完的不算"未完成"（避免把收尾没跑完的旧轮次翻出来重跑）
    if (st.tasks.length && st.tasks.every((t) => t.done)) return null
    return st
  } catch (e) {
    console.warn('[ledger] 查找未完成轮次失败：', String(e))
    return null
  }
}

/** 最近一轮（不管做完没做完）—— 任务图用来展示，跑完也不清空 */
export function findLatestRun(db: LedgerDb, gid: string): LedgerState | null {
  if (!db) return null
  try {
    ensureLedgerTables(db)
    const row = db
      .prepare('SELECT id FROM work_runs WHERE gid=?1 ORDER BY updated_at DESC LIMIT 1')
      .get(gid) as { id?: string } | undefined
    if (!row?.id) return null
    return loadRun(db, String(row.id))
  } catch (e) {
    console.warn('[ledger] 查找最近轮次失败：', String(e))
    return null
  }
}

function safeArr(v: unknown): string[] {
  try {
    const a = JSON.parse(String(v ?? '[]'))
    return Array.isArray(a) ? a.map((x) => String(x ?? '')).filter(Boolean) : []
  } catch {
    return []
  }
}
