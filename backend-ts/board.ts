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
 *   任务板（board_tasks）：所有成员**都能看见**的一张表。
 *     · 状态：open（待领）→ claimed（已领）→ done / blocked
 *     · 认领是**原子**的：两个人同时领同一个任务，只有一个能领到
 *       （靠 UPDATE ... WHERE status='open' 的 changes 判定，不靠先查后写）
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
 */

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

/** 极简 DB 接口（跟 memoryfeed.ts 一致，便于离线单测） */
export interface BoardDb {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
}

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
    );`)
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
        'created_by,assignee,created_at,updated_at,deps,deliverable,task_key)',
        "VALUES (?1,?2,?3,?4,'task','','','new',?5,'','','','',?6,'',?7,?7,?8,?9,?10)",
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
    )
  } catch {
    return null
  }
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

/** 认领：原子操作（只有还没人领的才能领走） */
export function claimTask(
  db: BoardDb | null,
  gid: string,
  id: string,
  who: string,
): BoardTask | null {
  if (!db || !gid || !id || !who) return null
  ensureBoardTables(db)
  const now = nowIso()
  try {
    const res = db
      .prepare(
        [
          'UPDATE tickets SET assignee=?1, status=?2, claimed_at=?3, updated_at=?3',
          'WHERE gid=?4 AND (task_key=?5 OR id=?5)',
          "AND (assignee IS NULL OR assignee='' OR assignee=?1)",
          "AND status IN ('new','reopened')",
        ].join(' '),
      )
      .run(who, boardToStatus('claimed'), now, gid, id)
    if (Number(res.changes ?? 0) === 0) return getTask(db, gid, id)
  } catch {
    return null
  }
  return getTask(db, gid, id)
}

/** 更新状态与结论 */
export function updateTask(
  db: BoardDb | null,
  gid: string,
  id: string,
  patch: { status?: BoardStatus; result?: string },
): BoardTask | null {
  if (!db || !gid || !id) return null
  ensureBoardTables(db)
  const now = nowIso()
  try {
    if (patch.status) {
      db.prepare(
        'UPDATE tickets SET status=?1, updated_at=?2 WHERE gid=?3 AND (task_key=?4 OR id=?4)',
      ).run(boardToStatus(patch.status), now, gid, id)
    }
    if (patch.result !== undefined) {
      db.prepare(
        'UPDATE tickets SET actual=?1, updated_at=?2 WHERE gid=?3 AND (task_key=?4 OR id=?4)',
      ).run(String(patch.result).slice(0, 4000), now, gid, id)
    }
  } catch {
    return null
  }
  return getTask(db, gid, id)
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
  // 游标只推进到"确实给出去过"的最后一条
  setCursor(db, gid, who, Number(rows[rows.length - 1].rid ?? 0))
  return out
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
          .map((t) => `· ${t.id} ${t.title}${t.deliverable.length ? `（要产出：${t.deliverable.join('、')}）` : ''}`)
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
        open.map((t) => `· ${t.id} ${t.title}${t.deps.length ? `（依赖：${t.deps.join('、')}）` : ''}`).join('\n'),
    )
  }

  // ③ 新消息（增量）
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

  // ④ 告诉他们"有事可以给人发信"（2026-11-07）
  //
  // 实测：board_msgs 里总共只有 1 封（GLM 给 Qwen 的 Blocker 通知）。
  // 不是没这个能力（mail_send / mail_read 对所有开发、测试角色都开着），
  // 而是**没人告诉他们可以这么干** —— 信箱只在有信时才被提起。
  if (parts.length) {
    parts.push(
      '（要问别的成员/交接信息，用 `mail_send`；别人给你留的话会出现在上面）',
    )
  }

  return parts.join('\n\n')
}
