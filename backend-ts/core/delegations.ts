/**
 * 委派记录（delegate_to_agent 的后端账本）
 *
 * 2026-11-25 从 `server.ts` 搬出来：这一段是"同一件派出去的活"的第二份存储
 * （审计 #3 点过名）。搬出来不是为了合并 —— `delegations` 和 `tickets` 语义不同
 * （委派是异步子任务，有 parent/depth 嵌套；工单有编号和状态机），
 * 合并会让工单编号跳号、让委派出现在工单板上。所以这里保留这张表，
 * 但把它关进一个模块：谁读写委派、长什么样、怎么补列，只有这一个地方。
 *
 * 要查一条委派为什么卡住：`get(id)` 看 status/result/progress；
 * 想知道某个成员在第几层嵌套：`depthOf(gid, name)`。
 */

export type DelegationRow = {
  id: string
  gid: string
  parent: string
  agent: string
  task: string
  status: string
  result: string
  progress: string
  depth?: number
  created_at: string
  updated_at: string
}

/** 结构上够用即可（server.ts 传进来的是 node:sqlite 的 DatabaseSync）。 */
type Db = {
  exec: (sql: string) => unknown
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface Delegations {
  /** 建表（幂等；老库自动补 depth 列） */
  ensureTable: () => void
  /** 新开一条委派（running） */
  create: (row: {
    id: string
    gid: string
    parent: string
    agent: string
    task: string
    depth: number
    now: string
  }) => void
  get: (id: string) => DelegationRow | null
  /** 只允许改 status / result / progress（其余字段是账本，不该被就地改） */
  set: (id: string, patch: Partial<Pick<DelegationRow, 'status' | 'result' | 'progress'>>) => void
  /** 某成员当前在跑的那次派活处在第几层（根协调者直接派 = 1） */
  depthOf: (gid: string, agent: string) => number
}

export function createDelegations(getDb: () => Db | null): Delegations {
  const ensureTable = (): void => {
    const db = getDb()
    if (!db) return
    db.exec(`CREATE TABLE IF NOT EXISTS delegations (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      parent TEXT NOT NULL,
      agent TEXT NOT NULL,
      task TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT '',
      progress TEXT NOT NULL DEFAULT '',
      depth INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_del_gid ON delegations(gid, created_at);`)
    // 老库补列（嵌套深度是后加的）
    try {
      const cols = db.prepare('PRAGMA table_info(delegations)').all() as Array<{ name?: string }>
      if (!cols.some((c) => String(c.name) === 'depth')) {
        db.exec('ALTER TABLE delegations ADD COLUMN depth INTEGER NOT NULL DEFAULT 1')
      }
    } catch {
      /* 补列失败不影响主流程 */
    }
  }

  const create = (row: {
    id: string
    gid: string
    parent: string
    agent: string
    task: string
    depth: number
    now: string
  }): void => {
    const db = getDb()
    if (!db) return
    ensureTable()
    db.prepare(
      "INSERT INTO delegations (id,gid,parent,agent,task,status,result,progress,depth,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,'running','','',?6,?7,?7)",
    ).run(row.id, row.gid, row.parent, row.agent, row.task, row.depth, row.now)
  }

  const get = (id: string): DelegationRow | null => {
    const db = getDb()
    if (!db || !id) return null
    ensureTable()
    const row = db.prepare('SELECT * FROM delegations WHERE id=?1').get(id) as DelegationRow | undefined
    return row ?? null
  }

  const set = (
    id: string,
    patch: Partial<Pick<DelegationRow, 'status' | 'result' | 'progress'>>,
  ): void => {
    const db = getDb()
    if (!db || !id) return
    const cur = get(id)
    if (!cur) return
    const next = {
      status: patch.status ?? cur.status,
      result: patch.result !== undefined ? String(patch.result).slice(0, 8000) : cur.result,
      progress: patch.progress !== undefined ? String(patch.progress).slice(0, 2000) : cur.progress,
    }
    db.prepare('UPDATE delegations SET status=?1, result=?2, progress=?3, updated_at=?4 WHERE id=?5').run(
      next.status,
      next.result,
      next.progress,
      new Date().toISOString(),
      id,
    )
  }

  const depthOf = (gid: string, agent: string): number => {
    const db = getDb()
    if (!db || !gid || !agent) return 0
    ensureTable()
    let depth = 0
    let cur = agent
    const seen = new Set<string>()
    while (cur && depth < 12 && !seen.has(cur)) {
      seen.add(cur)
      const row = db
        .prepare(
          "SELECT parent FROM delegations WHERE gid=?1 AND agent=?2 AND status='running' ORDER BY created_at DESC LIMIT 1",
        )
        .get(gid, cur) as { parent?: string } | undefined
      if (!row) break
      depth += 1
      cur = String(row.parent ?? '').trim()
    }
    return depth
  }

  return { ensureTable, create, get, set, depthOf }
}

/**
 * 回收"卡住的委派"：把 running 且**很久没更新**的委派标成 failed。
 *
 * 为什么需要（2026-11-25 实测）：真实库里有条委派 `status='running'` 挂了 **481 小时**
 * （2026-11-05 建，任务只是"只回复两个字：收到"）—— 那是服务在委派执行中途重启，
 * 没有人再回来把它收尾。后果：
 *   · `get_delegation_status` 永远返回 running，调用方一直等；
 *   · 面板上一直转圈；
 *   · 这条记录永远算不进"成功/失败"统计。
 *
 * 和 `expireApprovals` 一个思路：启动时扫一次，把无主的 running 收掉。
 * 判据用 `updated_at`（执行中会持续写 progress），默认 30 分钟没动静就算卡住。
 */
export function reapStaleDelegations(getDb: () => Db | null, olderThanMs = 30 * 60 * 1000): number {
  const db = getDb()
  if (!db) return 0
  try {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString()
    // 注意占位符必须显式编号：裸 `?` 会占用下一个序号，导致 ?1 与它冲突、绑定数不匹配（异常被吞）。
    const res = db
      .prepare(
        "UPDATE delegations SET status='failed', result=?2, updated_at=?1 WHERE status='running' AND updated_at < ?1",
      )
      .run(cutoff, '服务重启时这条委派还没结束，已标记失败（需要的话重新派一次）')
    return Number((res as { changes?: number })?.changes ?? 0)
  } catch {
    return 0
  }
}
