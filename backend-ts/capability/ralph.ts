/**
 * 轻量 Ralph 运行状态。
 *
 * 每轮一个全新模型会话（sessionTag=ralph-<runId>-<round>），
 * 只带不可变 objective + 上一轮有界报告；到 complete / blocked / maxRounds 停止。
 * 真正的执行循环在 server.ts，因为要复用 callMember / 密钥 / 工作区。
 */

export interface RalphDb {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
}

export interface RalphRun {
  id: string
  gid: string
  objective: string
  /** 指定 worker；空 = 团队负责人 */
  agentId: string
  maxRounds: number
  rounds: number
  status: 'running' | 'complete' | 'blocked' | 'stopped' | 'error'
  lastReport: string
  createdAt: string
  updatedAt: string
}

export function ensureRalphTable(db: RalphDb | null): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ralph_runs (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      objective TEXT NOT NULL DEFAULT '',
      agent_id TEXT NOT NULL DEFAULT '',
      max_rounds INTEGER NOT NULL DEFAULT 8,
      rounds INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      last_report TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`)
    try {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(ralph_runs)').all() as Array<{ name?: string }>).map((r) =>
          String(r.name ?? ''),
        ),
      )
      if (!cols.has('agent_id')) db.exec("ALTER TABLE ralph_runs ADD COLUMN agent_id TEXT NOT NULL DEFAULT ''")
    } catch {
      /* ignore */
    }
  } catch {
    /* ignore */
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function row(r: Record<string, unknown>): RalphRun {
  return {
    id: String(r.id ?? ''),
    gid: String(r.gid ?? ''),
    objective: String(r.objective ?? ''),
    agentId: String(r.agent_id ?? ''),
    maxRounds: Number(r.max_rounds ?? 8) || 8,
    rounds: Number(r.rounds ?? 0) || 0,
    status: String(r.status ?? 'running') as RalphRun['status'],
    lastReport: String(r.last_report ?? ''),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  }
}

export function createRalph(
  db: RalphDb | null,
  gid: string,
  objective: string,
  maxRounds: number,
  agentId = '',
): RalphRun | null {
  if (!db || !gid || !objective.trim()) return null
  ensureRalphTable(db)
  const id = `rl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const now = nowIso()
  try {
    db.prepare(
      'INSERT INTO ralph_runs (id,gid,objective,agent_id,max_rounds,rounds,status,last_report,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,0,\'running\',\'\',?6,?6)',
    ).run(
      id,
      gid,
      objective.slice(0, 6000),
      String(agentId ?? ''),
      Math.max(1, Math.min(50, Math.round(maxRounds) || 8)),
      now,
    )
    return getRalph(db, id)
  } catch {
    return null
  }
}

export function getRalph(db: RalphDb | null, id: string): RalphRun | null {
  if (!db || !id) return null
  ensureRalphTable(db)
  try {
    const r = db.prepare('SELECT * FROM ralph_runs WHERE id=?1').get(id) as
      | Record<string, unknown>
      | undefined
    return r ? row(r) : null
  } catch {
    return null
  }
}

export function updateRalph(
  db: RalphDb | null,
  id: string,
  patch: { rounds?: number; status?: RalphRun['status']; lastReport?: string },
): RalphRun | null {
  if (!db || !id) return null
  ensureRalphTable(db)
  const cur = getRalph(db, id)
  if (!cur) return null
  try {
    db.prepare(
      'UPDATE ralph_runs SET rounds=?1, status=?2, last_report=?3, updated_at=?4 WHERE id=?5',
    ).run(
      Math.max(0, Math.round(Number(patch.rounds ?? cur.rounds) || 0)),
      String(patch.status ?? cur.status),
      String(patch.lastReport ?? cur.lastReport).slice(0, 8000),
      nowIso(),
      id,
    )
    return getRalph(db, id)
  } catch {
    return null
  }
}

export function listRalph(db: RalphDb | null, gid: string): RalphRun[] {
  if (!db || !gid) return []
  ensureRalphTable(db)
  try {
    const rows = db
      .prepare('SELECT * FROM ralph_runs WHERE gid=?1 ORDER BY created_at DESC LIMIT 20')
      .all(gid) as Array<Record<string, unknown>>
    return rows.map(row)
  } catch {
    return []
  }
}
