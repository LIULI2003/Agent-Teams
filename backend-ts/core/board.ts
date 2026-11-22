/**
 * 共享任务板 + 信箱（board & mailbox）
 *
 * ★ 为什么要有这个
 *
 * 以前的团队协作是"负责人一个人知道全貌"：
 *   · 任务由负责人派给指定成员（`runTaskGraph` 里 owner 是写死的）
 *   · 成员之间**没有直接沟通的通道** —— 要传话只能经过负责人，
 *     或者让用户手动在中间转述（"你把这段话发给 kimi"）
 *   · 成员看不到别人的进度，也不知道自己该接哪个活
 *
 * 真实场景里这会直接卡住：
 *   前端发现后端接口字段对不上 → 想问后端 → 没有通道 →
 *   只能自己猜一个字段名写下去 → 联调时才发现对不上 → 全套返工。
 *
 * ★ 这里的模型
 *
 *   任务板（tickets）：所有成员**都能看见**的一张表。
 *     · 状态：open（待领）→ claimed（已领）→ done / blocked
 *     · 认领是**原子**的：两个人同时领同一个任务，只有一个能领到
 *       （靠 UPDATE ... WHERE status='open' 的 changes 判定，不靠先查后写）
 *     · 每次变更都带 revision：基于旧 revision 的更新会被拒绝（CAS）
 *     · 依赖没完成的卡不能 claim
 *     · 两个在做的任务碰同一批文件会提前警告（只警告，不阻止）
 *   信箱（board_msgs）：成员之间**直接**发消息。
 *     · 每条消息有明确的收件人（recipient）；recipient='*' 是广播
 *     · **已读游标**：每个人一个游标，只注入新消息（跟记忆池一个思路，
 *       避免每轮把整个信箱重发一遍）
 *
 * ★ 为什么要"轮"（poll）而不是直接推送
 *
 * 引擎的会话是常驻的，成员可能在等 30 秒才发下一轮。
 * 如果消息到达时硬插进正在跑的会话，会打乱它的推理。
 * 所以：**消息落库，等成员下一次开口时一起给它** —— 它在下一轮开头
 * 就能看到"谁给我留了话"，比推送更稳，也不打断推理。
 *
 * ★ board_wait（2026-11-17）
 *
 * 任务/消息变化会写 board_events 并唤醒进程内等待者；成员可以
 * `board_wait(after, timeout)` 等下一次变化，不用自己 sleep 轮询。
 */

import { EventEmitter } from 'node:events'

/** 任务板任务的状态 */
export type BoardStatus = 'open' | 'claimed' | 'done' | 'blocked'

/** 看板任务 */
export interface BoardTask {
  id: string
  gid: string
  title: string
  /** 任务详情（要做什么） */
  detail: string
  status: BoardStatus
  /** 谁领的（claimed 才有） */
  claimedBy: string
  claimedAt: string
  /** 依赖的任务 id：这些没完成之前不该动 */
  deps: string[]
  /** 本任务会碰到的文件/目录（用于 in-progress 冲突警告） */
  touchPaths: string[]
  /** 乐观锁版本：每次成功变更 +1 */
  revision: number
  /** 必须产出的文件（相对工作区） */
  deliverable: string[]
  /** 完成时记的结论 */
  result: string
  /** 谁建的 */
  createdBy: string
  createdAt: string
  updatedAt: string
}

/** 信箱消息 */
export interface BoardMsg {
  id: string
  gid: string
  /** 发件人 */
  from: string
  /** 收件人；'*' 表示广播给全组 */
  to: string
  subject: string
  body: string
  createdAt: string
  /** 已读时间；空表示未读 */
  readAt: string
}

/** 两个在做的任务碰了同一批文件：只警告，不阻止。 */
export interface BoardOverlap {
  taskId: string
  title: string
  paths: string[]
}

/** claim/update 的结构化结果；error 保留给模型看，不再只有一个 null。 */
export interface BoardActionResult {
  ok: boolean
  task: BoardTask | null
  error: string
  code: string
  warnings: BoardOverlap[]
}

/** 极简 DB 接口（跟 memoryfeed.ts 一致，便于离线单测） */
export interface BoardDb {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
}

/** 进程内唤醒器：board_wait 用事件而不是定时轮询。 */
const boardBus = new EventEmitter()
boardBus.setMaxListeners(0)
const BOARD_WAIT_MAX_MS = 30_000

/** 建表（幂等） */
export function ensureBoardTables(db: BoardDb | null): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS board_tasks (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      claimed_by TEXT NOT NULL DEFAULT '',
      claimed_at TEXT NOT NULL DEFAULT '',
      deps TEXT NOT NULL DEFAULT '[]',
      deliverable TEXT NOT NULL DEFAULT '[]',
      result TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bt_gid ON board_tasks(gid, status);
    CREATE TABLE IF NOT EXISTS board_msgs (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      sender TEXT NOT NULL DEFAULT '',
      recipient TEXT NOT NULL DEFAULT '*',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_bm_gid ON board_msgs(gid, recipient, created_at);
    CREATE TABLE IF NOT EXISTS board_cursor (
      gid TEXT NOT NULL,
      who TEXT NOT NULL,
      last_rowid INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (gid, who)
    );
    CREATE TABLE IF NOT EXISTS board_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gid TEXT NOT NULL,
      kind TEXT NOT NULL,
      task_id TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_be_gid ON board_events(gid, id);`)
    // ★ 任务已并入 tickets：这里补齐看板要用的列（老库可能缺）
    try {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name?: string }>).map((r) =>
          String(r.name ?? ''),
        ),
      )
      for (const ddl of [
        'deps TEXT',
        'deliverable TEXT',
        'task_key TEXT',
        'claimed_at TEXT',
        'blocked_reason TEXT',
        "revision INTEGER NOT NULL DEFAULT 1",
        "touch_paths TEXT NOT NULL DEFAULT '[]'",
      ]) {
        const name = ddl.split(' ')[0]
        if (cols.has(name)) continue
        try {
          db.exec(`ALTER TABLE tickets ADD COLUMN ${ddl}`)
        } catch {
          /* 列已存在/表被锁：都不影响主流程 */
        }
      }
    } catch {
      /* PRAGMA 不可用就跳过 */
    }
  } catch {
    /* 建表失败就走老路（没有看板），不影响主流程 */
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function safeArr(v: unknown): string[] {
  try {
    const a = JSON.parse(String(v ?? '[]'))
    return Array.isArray(a) ? a.map((x) => String(x ?? '')).filter(Boolean) : []
  } catch {
    return []
  }
}

/** 记一条看板事件，并唤醒 board_wait 的等待者。 */
function recordBoardEvent(
  db: BoardDb,
  gid: string,
  kind: 'task' | 'mail',
  taskId = '',
  actor = '',
  detail = '',
): void {
  try {
    db.prepare(
      'INSERT INTO board_events (gid,kind,task_id,actor,detail,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
    ).run(gid, kind, taskId, actor, detail.slice(0, 300), nowIso())
  } catch {
    /* 事件表写不进去不影响主流程；等待者会超时 */
  }
  try {
    boardBus.emit(`board:${gid}`)
  } catch {
    /* listener 异常不能反向影响任务板 */
  }
}

function lastBoardEventId(db: BoardDb, gid: string): number {
  try {
    const row = db
      .prepare('SELECT COALESCE(MAX(id),0) AS id FROM board_events WHERE gid=?1')
      .get(gid) as { id?: number } | undefined
    return Number(row?.id ?? 0) || 0
  } catch {
    return 0
  }
}

function boardEventsSince(
  db: BoardDb,
  gid: string,
  afterId: number,
  limit = 20,
): Array<{ id: number; kind: string; taskId: string; actor: string; detail: string; createdAt: string }> {
  try {
    const rows = db
      .prepare(
        'SELECT id,kind,task_id,actor,detail,created_at FROM board_events WHERE gid=?1 AND id>?2 ORDER BY id ASC LIMIT ?3',
      )
      .all(gid, Math.max(0, afterId), Math.max(1, Math.min(50, limit))) as Array<
      Record<string, unknown>
    >
    return rows.map((r) => ({
      id: Number(r.id ?? 0) || 0,
      kind: String(r.kind ?? ''),
      taskId: String(r.task_id ?? ''),
      actor: String(r.actor ?? ''),
      detail: String(r.detail ?? ''),
      createdAt: String(r.created_at ?? ''),
    }))
  } catch {
    return []
  }
}

/** 统一路径写法：相对、小写、正斜杠、去 ./。 */
function normalizeTouchPath(value: string): string {
  return String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function touchPathOverlap(a: string, b: string): boolean {
  if (!a || !b) return false
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
}

/**
 * 两个仍在进行中的任务碰同一批文件 → 警告。
 * 只警告，不阻止：文件是否真的冲突由成员自己判断。
 */
export function touchConflicts(
  db: BoardDb | null,
  gid: string,
  paths: string[],
  excludeTaskId = '',
): BoardOverlap[] {
  if (!db || !gid || !paths.length) return []
  ensureBoardTables(db)
  const wanted = paths.map(normalizeTouchPath).filter(Boolean)
  if (!wanted.length) return []
  try {
    const rows = db
      .prepare(
        "SELECT task_key,id,title,touch_paths FROM tickets WHERE gid=?1 AND kind='task' AND status IN ('new','assigned','fixing','reopened')",
      )
      .all(gid) as Array<Record<string, unknown>>
    const out: BoardOverlap[] = []
    for (const r of rows) {
      const id = String(r.task_key ?? '').trim() || String(r.id ?? '')
      if (!id || id === excludeTaskId) continue
      const mine = wanted
      const theirs = safeArr(r.touch_paths).map(normalizeTouchPath)
      const hit = new Set<string>()
      for (const a of mine) for (const b of theirs) if (touchPathOverlap(a, b)) hit.add(b)
      if (hit.size) out.push({ taskId: id, title: String(r.title ?? ''), paths: [...hit] })
    }
    return out
  } catch {
    return []
  }
}


/**
 * ★ 任务唯一真相 = tickets 表（2026-11-05 收敛）
 *
 * 之前有三套并行：board_tasks / tickets / delegations，同一件活在三个地方各有一份，
 * 状态互不同步；用户看工单、模型看看板，两边数字永远对不上。
 *
 * 现在：board.ts 只做「tickets 的视图层」——
 *   · publishTask / claimTask / updateTask / listBoard / tasksOf 全部读写 tickets
 *   · board_tasks 不再写入（历史数据由迁移脚本并进 tickets）
 *   · board_msgs / board_cursor（信箱）保持原样：那是通信，不是任务
 */

function statusToBoard(s: string): BoardStatus {
  const v = String(s ?? '')
  if (v === 'closed' || v === 'verify') return 'done'
  if (v === 'assigned' || v === 'fixing') return 'claimed'
  if (v === 'blocked' || v === 'rejected') return 'blocked'
  return 'open'
}

function boardToStatus(s: BoardStatus): string {
  if (s === 'claimed') return 'assigned'
  if (s === 'done') return 'verify'
  if (s === 'blocked') return 'blocked'
  return 'new'
}

function nextNo(db: BoardDb, gid: string): number {
  try {
    const row = db.prepare('SELECT COALESCE(MAX(no),0) AS n FROM tickets WHERE gid=?1').get(gid) as
      | { n?: number }
      | undefined
    return Number(row?.n ?? 0) + 1
  } catch {
    return 1
  }
}

function rowToTask(r: Record<string, unknown>): BoardTask {
  return {
    id: String(r.task_key ?? '').trim() || String(r.id ?? ''),
    title: String(r.title ?? ''),
    detail: String(r.repro ?? ''),
    status: statusToBoard(String(r.status ?? 'new')),
    claimedBy: String(r.assignee ?? ''),
    claimedAt: String(r.claimed_at ?? ''),
    deps: safeArr(r.deps),
    touchPaths: safeArr(r.touch_paths),
    revision: Math.max(1, Number(r.revision ?? 1) || 1),
    deliverable: safeArr(r.deliverable),
    result: String(r.actual ?? ''),
    createdBy: String(r.created_by ?? ''),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  }
}

/** 新建一张任务卡（写 tickets，status='new' 表示待领） */
export function publishTask(
  db: BoardDb | null,
  gid: string,
  t: {
    id?: string
    title: string
    detail?: string
    deps?: string[]
    deliverable?: string[]
    touchPaths?: string[]
    createdBy?: string
  },
): BoardTask | null {
  if (!db || !gid || !String(t.title ?? '').trim()) return null
  ensureBoardTables(db)
  const now = nowIso()
  const taskKey =
    String(t.id ?? '').trim() || 'bt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
  const ticketId = 'tk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
  const no = nextNo(db, gid)
  try {
    db.prepare(
      [
        'INSERT INTO tickets (id,gid,no,title,kind,severity,side,status,repro,expected,actual,evidence,impact,',
        'created_by,assignee,created_at,updated_at,deps,deliverable,task_key,revision,touch_paths)',
        "VALUES (?1,?2,?3,?4,'task','','','new',?5,'','','','',?6,'',?7,?7,?8,?9,?10,1,?11)",
      ].join(' '),
    ).run(
      ticketId,
      gid,
      no,
      String(t.title).slice(0, 120),
      String(t.detail ?? ''),
      String(t.createdBy ?? ''),
      now,
      JSON.stringify(t.deps ?? []),
      JSON.stringify(t.deliverable ?? []),
      taskKey,
      JSON.stringify(t.touchPaths ?? []),
    )
  } catch {
    return null
  }
  recordBoardEvent(db, gid, 'task', taskKey, String(t.createdBy ?? ''), `publish: ${String(t.title).slice(0, 60)}`)
  return getTask(db, gid, taskKey)
}

/** 按 task_key 或 id 取一张卡 */
export function getTask(db: BoardDb | null, gid: string, id: string): BoardTask | null {
  if (!db || !gid || !id) return null
  ensureBoardTables(db)
  try {
    const row = db
      .prepare('SELECT * FROM tickets WHERE gid=?1 AND (task_key=?2 OR id=?2) LIMIT 1')
      .get(gid, id) as Record<string, unknown> | undefined
    return row ? rowToTask(row) : null
  } catch {
    return null
  }
}

/** 依赖里的任务是否都已完成；返回未完成的 id。 */
function unmetDeps(db: BoardDb, gid: string, task: BoardTask): string[] {
  return task.deps.filter((dep) => {
    const t = getTask(db, gid, dep)
    return !t || t.status !== 'done'
  })
}

/**
 * 认领：依赖检查 + revision CAS + 原子 UPDATE。
 *
 * expectedRevision 不传时用当前 revision（仍然防止两个并发写同时成功；
 * 传了就能拒绝“我基于旧副本做的决定”）。
 */
export function claimTaskResult(
  db: BoardDb | null,
  gid: string,
  id: string,
  who: string,
  expectedRevision?: number,
): BoardActionResult {
  const fail = (code: string, error: string, task: BoardTask | null = null): BoardActionResult => ({
    ok: false,
    task,
    code,
    error,
    warnings: [],
  })
  if (!db || !gid || !id || !who) return fail('bad-request', '任务 id / 成员名为空')
  ensureBoardTables(db)
  const cur = getTask(db, gid, id)
  if (!cur) return fail('not-found', `找不到任务 ${id}`)
  if (cur.status === 'claimed' && cur.claimedBy && cur.claimedBy !== who) {
    return fail('already-claimed', `任务 ${cur.id} 已被 ${cur.claimedBy} 领走`, cur)
  }
  if (cur.status !== 'open') {
    return fail('not-open', `任务 ${cur.id} 当前状态是 ${cur.status}，不能认领`, cur)
  }
  const unmet = unmetDeps(db, gid, cur)
  if (unmet.length) {
    return fail('deps-unmet', `依赖还没完成：${unmet.join('、')}；等它们 done 再领 ${cur.id}`, cur)
  }
  const expected = Number.isFinite(expectedRevision)
    ? Math.max(1, Number(expectedRevision))
    : cur.revision
  const now = nowIso()
  try {
    const res = db
      .prepare(
        [
          'UPDATE tickets SET assignee=?1, status=?2, claimed_at=?3, updated_at=?3, revision=revision+1',
          'WHERE gid=?4 AND (task_key=?5 OR id=?5)',
          "AND status IN ('new','reopened')",
          "AND (assignee IS NULL OR assignee='' OR assignee=?1)",
          'AND revision=?6',
        ].join(' '),
      )
      .run(who, boardToStatus('claimed'), now, gid, id, expected)
    if (Number(res.changes ?? 0) === 0) {
      const latest = getTask(db, gid, id)
      if (latest && latest.revision !== expected) {
        return fail(
          'stale-revision',
          `任务 ${id} 已被别人改过：你基于 revision ${expected}，当前是 ${latest.revision}；重新 board_list 后再操作`,
          latest,
        )
      }
      if (latest?.claimedBy && latest.claimedBy !== who) {
        return fail('already-claimed', `任务 ${id} 已被 ${latest.claimedBy} 领走`, latest)
      }
      return fail('not-open', `任务 ${id} 当前状态不能再认领`, latest)
    }
  } catch {
    return fail('db-error', '认领失败：数据库写入异常')
  }
  const task = getTask(db, gid, id)
  if (!task) return fail('db-error', '认领后读回任务失败')
  recordBoardEvent(db, gid, 'task', task.id, who, `claim: revision=${task.revision}`)
  return { ok: true, task, code: 'ok', error: '', warnings: touchConflicts(db, gid, task.touchPaths, task.id) }
}

/** 兼容旧调用：只要 task，不要结构化错误。 */
export function claimTask(
  db: BoardDb | null,
  gid: string,
  id: string,
  who: string,
  expectedRevision?: number,
): BoardTask | null {
  return claimTaskResult(db, gid, id, who, expectedRevision).task
}

/**
 * 更新状态/结论：owner 检查 + revision CAS。
 * 只允许 done / blocked；需要重新打开用 reopen 语义（board_publish 新卡或 force）。
 */
export function updateTaskResult(
  db: BoardDb | null,
  gid: string,
  id: string,
  patch: {
    status?: BoardStatus
    result?: string
    expectedRevision?: number
    who?: string
    force?: boolean
  },
): BoardActionResult {
  const fail = (code: string, error: string, task: BoardTask | null = null): BoardActionResult => ({
    ok: false,
    task,
    code,
    error,
    warnings: [],
  })
  if (!db || !gid || !id) return fail('bad-request', '任务 id 为空')
  ensureBoardTables(db)
  const cur = getTask(db, gid, id)
  if (!cur) return fail('not-found', `找不到任务 ${id}`)
  const status = patch.status ? String(patch.status) : ''
  if (status && status !== 'done' && status !== 'blocked') {
    return fail('bad-status', `只能更新为 done 或 blocked，收到 ${status}`, cur)
  }
  const who = String(patch.who ?? '')
  if (who && cur.claimedBy && cur.claimedBy !== who && !patch.force) {
    return fail('not-owner', `任务 ${cur.id} 是 ${cur.claimedBy} 的，${who} 不能改`, cur)
  }
  const expected = Number.isFinite(patch.expectedRevision)
    ? Math.max(1, Number(patch.expectedRevision))
    : cur.revision
  const sets: string[] = ['updated_at=?1', 'revision=revision+1']
  const args: unknown[] = [nowIso()]
  if (status) {
    sets.push(`status=?${args.length + 1}`)
    args.push(boardToStatus(status as BoardStatus))
  }
  if (patch.result !== undefined) {
    sets.push(`actual=?${args.length + 1}`)
    args.push(String(patch.result).slice(0, 4000))
  }
  // 固定参数顺序：updated_at 在 args[0]，其余依次；WHERE 用最后三个。
  const gidIdx = args.length + 1
  const idIdx = args.length + 2
  const revIdx = args.length + 3
  args.push(gid, id, expected)
  try {
    const res = db
      .prepare(
        `UPDATE tickets SET ${sets.join(', ')} WHERE gid=?${gidIdx} AND (task_key=?${idIdx} OR id=?${idIdx}) AND revision=?${revIdx}`,
      )
      .run(...args)
    if (Number(res.changes ?? 0) === 0) {
      const latest = getTask(db, gid, id)
      if (latest && latest.revision !== expected) {
        return fail(
          'stale-revision',
          `任务 ${id} 已被别人改过：你基于 revision ${expected}，当前是 ${latest.revision}；重新 board_list 后再操作`,
          latest,
        )
      }
      return fail('db-error', `更新任务 ${id} 失败`, latest)
    }
  } catch {
    return fail('db-error', '更新失败：数据库写入异常')
  }
  const task = getTask(db, gid, id)
  if (!task) return fail('db-error', '更新后读回任务失败')
  recordBoardEvent(db, gid, 'task', task.id, who, `update: ${status || 'note'} revision=${task.revision}`)
  return { ok: true, task, code: 'ok', error: '', warnings: [] }
}

/** 兼容旧调用：只要 task。 */
export function updateTask(
  db: BoardDb | null,
  gid: string,
  id: string,
  patch: { status?: BoardStatus; result?: string; expectedRevision?: number; who?: string; force?: boolean },
): BoardTask | null {
  return updateTaskResult(db, gid, id, patch).task
}

/** 一块板子：所有任务（按编号倒序） */
export function listBoard(db: BoardDb | null, gid: string, limit = 20): BoardTask[] {
  if (!db || !gid) return []
  ensureBoardTables(db)
  try {
    const rows = db
      .prepare("SELECT * FROM tickets WHERE gid=?1 AND kind='task' ORDER BY no DESC LIMIT ?2")
      .all(gid, Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>
    return rows.map(rowToTask)
  } catch {
    return []
  }
}

/** 某个人的任务 */
export function tasksOf(db: BoardDb | null, gid: string, who: string): BoardTask[] {
  if (!db || !gid || !who) return []
  ensureBoardTables(db)
  try {
    const rows = db
      .prepare(
        "SELECT * FROM tickets WHERE gid=?1 AND assignee=?2 AND kind='task' ORDER BY no DESC LIMIT 50",
      )
      .all(gid, who) as Array<Record<string, unknown>>
    return rows.map(rowToTask)
  } catch {
    return []
  }
}

/** 发一条消息 */
export function postMsg(
  db: BoardDb | null,
  gid: string,
  m: { from: string; to?: string; subject?: string; body: string },
): BoardMsg | null {
  if (!db || !gid || !m.body?.trim()) return null
  ensureBoardTables(db)
  const id = `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const now = nowIso()
  const to = m.to?.trim() || '*'
  try {
    db.prepare(
      `INSERT INTO board_msgs (id,gid,sender,recipient,subject,body,created_at,read_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,'')`,
    ).run(id, gid, String(m.from ?? ''), to, String(m.subject ?? '').slice(0, 120), String(m.body ?? '').slice(0, 4000), now)
  } catch {
    return null
  }
  recordBoardEvent(db, gid, 'mail', '', String(m.from ?? ''), `mail -> ${to}`)
  return { id, gid, from: m.from, to, subject: m.subject ?? '', body: m.body, createdAt: now, readAt: '' }
}

/** ★ 某人的已读游标 */
function cursorOf(db: BoardDb, gid: string, who: string): number {
  try {
    const r = db.prepare('SELECT last_rowid FROM board_cursor WHERE gid=?1 AND who=?2').get(gid, who) as
      | { last_rowid?: number }
      | undefined
    return Number(r?.last_rowid ?? 0) || 0
  } catch {
    return 0
  }
}

function setCursor(db: BoardDb, gid: string, who: string, rowid: number): void {
  if (!Number.isFinite(rowid) || rowid <= 0) return
  try {
    db.prepare(
      'INSERT INTO board_cursor (gid,who,last_rowid) VALUES (?1,?2,?3) ON CONFLICT(gid,who) DO UPDATE SET last_rowid=excluded.last_rowid',
    ).run(gid, who, rowid)
  } catch {
    /* 记不住就当没记，下轮重来（不会丢消息，只是多给一次） */
  }
}

/**
 * ★ 取新消息（收件人是本人或是广播），并推进已读游标。
 *
 * 用 rowid 做游标：插入顺序严格单调，同毫秒写入也不会乱序。
 */
export function newMsgs(
  db: BoardDb | null,
  gid: string,
  who: string,
  limit = 5,
  opts?: { peek?: boolean },
): BoardMsg[] {
  if (!db || !gid || !who) return []
  ensureBoardTables(db)
  const cur = cursorOf(db, gid, who)
  let rows: Array<Record<string, unknown>> = []
  try {
    rows = db
      .prepare(
        `SELECT rowid AS rid, id,sender,recipient,subject,body,created_at,read_at
         FROM board_msgs WHERE gid=?1 AND (recipient=?2 OR recipient='*') AND rowid > ?3
         ORDER BY rowid ASC LIMIT ?4`,
      )
      .all(gid, who, cur, limit) as Array<Record<string, unknown>>
  } catch {
    return []
  }
  if (!rows.length) return []
  const out: BoardMsg[] = rows.map((r) => ({
    id: String(r.id ?? ''),
    gid,
    from: String(r.sender ?? ''),
    to: String(r.recipient ?? '*'),
    subject: String(r.subject ?? ''),
    body: String(r.body ?? ''),
    createdAt: String(r.created_at ?? ''),
    readAt: String(r.read_at ?? ''),
  }))
  // peek 只是看一眼：不动游标、不标记已读（照 Orca 的 --peek）
  if (opts?.peek) return out
  const lastRid = Number(rows[rows.length - 1].rid ?? 0)
  // 游标只推进到"确实给出去过"的最后一条
  setCursor(db, gid, who, lastRid)
  // ★ B 档第 1 条：投递出去就落 read_at/已读时间，界面上能看出"发出去≠读到"。
  try {
    db.prepare(
      `UPDATE board_msgs SET read_at=?1
       WHERE gid=?2 AND rowid<=?3 AND (recipient=?4 OR recipient='*') AND read_at=''`,
    ).run(nowIso(), gid, lastRid, who)
  } catch {
    /* 标记失败不影响投递 */
  }
  return out
}

/**
 * 显式确认（B 档第 1 条，照 Orca 的 delivery ack）。
 *
 * 有些成员想"先拿到手、处理完再确认"，这里给它一个按 id 确认的入口。
 * 返回实际更新了多少条，方便调用方判断是不是已经确认过。
 */
export function ackMsgs(db: BoardDb | null, gid: string, who: string, ids: string[]): number {
  if (!db || !gid || !who || !ids?.length) return 0
  ensureBoardTables(db)
  let n = 0
  try {
    const stmt = db.prepare(
      "UPDATE board_msgs SET read_at=?1 WHERE gid=?2 AND id=?3 AND (recipient=?4 OR recipient='*') AND read_at=''",
    )
    for (const id of ids) {
      const r = stmt.run(nowIso(), gid, String(id), who)
      n += Number((r as { changes?: number }).changes ?? 0)
    }
  } catch {
    /* ignore */
  }
  return n
}

/** 任务从非 board 入口变更（例如自动派单）时，也要唤醒 board_wait。 */
export function notifyBoardChange(
  db: BoardDb | null,
  gid: string,
  kind: 'task' | 'mail' = 'task',
  taskId = '',
  actor = '',
  detail = '',
): void {
  if (!db || !gid) return
  try {
    ensureBoardTables(db)
    recordBoardEvent(db, gid, kind, taskId, actor, detail)
  } catch {
    /* ignore */
  }
}

/** board_wait 的返回：没有变化时 changed=false，不是错误。 */
export interface BoardWaitResult {
  changed: boolean
  lastEventId: number
  events: Array<{ id: number; kind: string; taskId: string; actor: string; detail: string; createdAt: string }>
}

/**
 * 等下一次任务/消息变化，不轮询。
 *
 * afterId 传上次拿到的 lastEventId；事件表跨进程保留，内存唤醒只负责
 * 低延迟。超时返回 changed=false，调用方可以重新 board_list。
 */
export function waitBoardChange(
  db: BoardDb | null,
  gid: string,
  afterId = 0,
  timeoutMs = 20_000,
): Promise<BoardWaitResult> {  const empty = (changed: boolean, id: number): BoardWaitResult => ({
    changed,
    lastEventId: id,
    events: changed ? boardEventsSince(db as BoardDb, gid, afterId) : [],
  })
  if (!db || !gid) return Promise.resolve(empty(false, 0))
  ensureBoardTables(db)
  const after = Math.max(0, Number(afterId) || 0)
  const waitMs = Math.max(1_000, Math.min(BOARD_WAIT_MAX_MS, Number(timeoutMs) || 20_000))
  const current = lastBoardEventId(db, gid)
  if (current > after) return Promise.resolve(empty(true, current))

  return new Promise((resolve) => {
    let done = false
    const channel = `board:${gid}`
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (changed: boolean) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      boardBus.off(channel, onEvent)
      resolve(empty(changed, lastBoardEventId(db, gid)))
    }
    const onEvent = () => finish(true)
    boardBus.once(channel, onEvent)
    timer = setTimeout(() => finish(false), waitMs)
    if (timer.unref) timer.unref()
    // 检查/挂监听之间如果刚好有事件，这里补一次，避免丢唤醒。
    if (lastBoardEventId(db, gid) > after) finish(true)
  })
}

/**
 * ★ 提示词片段：看板 + 信箱
 *
 * ★ 为什么只给"相关的"，不给全部
 *   看板可能有几十张卡，信箱可能有几十条消息。全量注入 = 每轮都付一遍钱
 *   （harness 每轮重发历史）。所以：
 *   · 看板只给**待领的前 5 个** + **自己领的**
 *   · 信箱只给**新的前 5 条**
 *
 * @param who 收件成员
 */
export function boardHint(db: BoardDb | null, gid: string, who: string): string {
  if (!db || !gid || !who) return ''
  ensureBoardTables(db)
  const parts: string[] = []

  // ① 我领到的活
  const mine = tasksOf(db, gid, who).filter((t) => t.status === 'claimed')
  if (mine.length) {
    parts.push(
      `【看板·你领的活 ${mine.length} 个】\n` +
        mine
          .slice(0, 5)
          .map(
            (t) =>
              `· ${t.id} ${t.title}（revision ${t.revision}${t.deliverable.length ? `，要产出：${t.deliverable.join('、')}` : ''}${t.touchPaths.length ? `，会改：${t.touchPaths.join('、')}` : ''}）`,
          )
          .join('\n'),
    )
  }

  // ② 还能领的活（团队共享 —— 这就是"所有人在同一块看板上领任务"）
  const open = listBoard(db, gid, 20)
    .filter((t) => t.status === 'open')
    .slice(0, 5)
  if (open.length) {
    parts.push(
      `【看板·待领 ${open.length} 个（可领的先做）】\n` +
        open
          .map(
            (t) =>
              `· ${t.id} ${t.title}（revision ${t.revision}${t.deps.length ? `，依赖：${t.deps.join('、')}` : ''}${t.touchPaths.length ? `，会改：${t.touchPaths.join('、')}` : ''}）`,
          )
          .join('\n'),
    )
  }

  // ③ 文件冲突提醒（只提醒，不阻止）
  try {
    const overlaps = new Map<string, BoardOverlap>()
    for (const t of [...mine, ...open]) {
      for (const w of touchConflicts(db, gid, t.touchPaths, t.id)) {
        const key = `${w.taskId}|${w.paths.join(',')}`
        if (!overlaps.has(key)) overlaps.set(key, w)
      }
    }
    if (overlaps.size) {
      parts.push(
        `【看板·文件冲突提醒】\n` +
          [...overlaps.values()]
            .slice(0, 5)
            .map((w) => `· ${w.taskId}「${w.title}」也在改：${w.paths.join('、')}`)
            .join('\n') +
          '\n（先和对方对一下，别直接覆盖）',
      )
    }
  } catch {
    /* 冲突检查失败不影响看板提示 */
  }

  // ④ 新消息（增量）
  const msgs = newMsgs(db, gid, who, 5)
  if (msgs.length) {
    parts.push(
      `【信箱·新消息 ${msgs.length} 条】\n` +
        msgs
          .map(
            (m) =>
              `· 来自 ${m.from}${m.subject ? `「${m.subject}」` : ''}：${m.body.replace(/\s+/g, ' ').slice(0, 300)}`,
          )
          .join('\n'),
    )
  }

  // ⑤ 告诉他们"有事可以给人发信"（2026-11-07）
  //
  // 实测：board_msgs 里总共只有 1 封（GLM 给 Qwen 的 Blocker 通知）。
  // 不是没这个能力（mail_send / mail_read 对所有开发、测试角色都开着），
  // 而是**没人告诉他们可以这么干** —— 信箱只在有信时才被提起。
  if (parts.length) {
    parts.push(
      '（要问别的成员/交接信息，用 `mail_send`；别人给你留的话会出现在上面；' +
        '等新任务/新消息用 `board_wait(after, timeout_ms)`，不要 sleep 轮询）\n\n' +
        // ★ 2026-11-19 实测事故：kimi 把"不要 sleep 轮询"套到了"等后端启动"上，
        //   在思维里反复纠结（"They said don't sleep poll but for app startup loop
        //   with Start-Sleep is okay?"），整整 916 秒一次工具都没调、一个文件没写。
        //   这里把适用范围写死，别再让它自己裁决。
        '【"不要 sleep 轮询"只针对等任务/等消息】等进程启动、等端口可连、等编译/构建跑完，' +
        '**允许**用 `Start-Sleep` 轮询或 `job_output(wait)` 限时等待（单次别超过 120 秒）；' +
        '这类"等外部进程"的循环不算违规，不要为它纠结。',
    )
  }

  return parts.join('\n\n')
}
