/**
 * 统一人工确认（approval）索引。
 *
 * 计划、合并、blocked、高危操作各自有业务表；这里只做统一入口：
 *   · 一条待确认记录（kind + refId + 标题 + payload）
 *   · 状态机 pending → approved / rejected / expired
 *   · 审批历史
 *
 * 真正执行动作仍由既有业务逻辑负责（planApprove / mergeApply / 继续），
 * 避免把审批和业务事务揉在一起。
 */

export interface ApprovalDb {
  exec(sql: string): void
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
}

export type ApprovalKind = 'plan' | 'merge' | 'blocked' | 'destructive'
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired'

export interface Approval {
  id: string
  gid: string
  kind: ApprovalKind
  refId: string
  title: string
  payload: string
  /** 风险审查结果（JSON）；没有审查为空 */
  review: string
  status: ApprovalStatus
  requestedBy: string
  decidedBy: string
  createdAt: string
  decidedAt: string
  expiresAt: string
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000

export function ensureApprovalTable(db: ApprovalDb | null): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '',
      review TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      requested_by TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_ap_gid ON approvals(gid, status, created_at);`)
    try {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(approvals)').all() as Array<{ name?: string }>).map((r) => String(r.name ?? '')),
      )
      if (!cols.has('review')) db.exec("ALTER TABLE approvals ADD COLUMN review TEXT NOT NULL DEFAULT ''")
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

function rowToApproval(r: Record<string, unknown>): Approval {
  return {
    id: String(r.id ?? ''),
    gid: String(r.gid ?? ''),
    kind: String(r.kind ?? 'destructive') as ApprovalKind,
    refId: String(r.ref_id ?? ''),
    title: String(r.title ?? ''),
    payload: String(r.payload ?? ''),
    review: String(r.review ?? ''),
    status: String(r.status ?? 'pending') as ApprovalStatus,
    requestedBy: String(r.requested_by ?? ''),
    decidedBy: String(r.decided_by ?? ''),
    createdAt: String(r.created_at ?? ''),
    decidedAt: String(r.decided_at ?? ''),
    expiresAt: String(r.expires_at ?? ''),
  }
}

export function createApproval(
  db: ApprovalDb | null,
  input: {
    gid: string
    kind: ApprovalKind
    refId: string
    title: string
    payload?: string
    requestedBy?: string
    ttlMs?: number
  },
): Approval | null {
  if (!db || !input.gid || !input.refId) return null
  ensureApprovalTable(db)
  try {
    const existing = db
      .prepare("SELECT * FROM approvals WHERE gid=?1 AND kind=?2 AND ref_id=?3 AND status='pending' LIMIT 1")
      .get(input.gid, input.kind, input.refId) as Record<string, unknown> | undefined
    if (existing) return rowToApproval(existing)
    const now = nowIso()
    const ttl = Number(input.ttlMs ?? DEFAULT_TTL_MS)
    const expires = ttl > 0 ? new Date(Date.now() + ttl).toISOString() : ''
    const id = `ap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    db.prepare(
      `INSERT INTO approvals
       (id,gid,kind,ref_id,title,payload,status,requested_by,decided_by,created_at,decided_at,expires_at)
       VALUES (?1,?2,?3,?4,?5,?6,'pending',?7,'',?8,'',?9)`,
    ).run(
      id,
      input.gid,
      input.kind,
      input.refId,
      String(input.title ?? '').slice(0, 300),
      String(input.payload ?? '').slice(0, 20000),
      String(input.requestedBy ?? ''),
      now,
      expires,
    )
    const row = db.prepare('SELECT * FROM approvals WHERE id=?1').get(id) as
      | Record<string, unknown>
      | undefined
    return row ? rowToApproval(row) : null
  } catch {
    return null
  }
}

export function listApprovals(
  db: ApprovalDb | null,
  gid: string,
  status?: ApprovalStatus,
  limit = 50,
): Approval[] {
  if (!db || !gid) return []
  ensureApprovalTable(db)
  try {
    const rows = status
      ? (db
          .prepare('SELECT * FROM approvals WHERE gid=?1 AND status=?2 ORDER BY created_at DESC LIMIT ?3')
          .all(gid, status, Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>)
      : (db
          .prepare('SELECT * FROM approvals WHERE gid=?1 ORDER BY created_at DESC LIMIT ?2')
          .all(gid, Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>)
    return rows.map(rowToApproval)
  } catch {
    return []
  }
}

export function getApproval(
  db: ApprovalDb | null,
  gid: string,
  refId: string,
  kind?: ApprovalKind,
): Approval | null {
  if (!db || !gid || !refId) return null
  ensureApprovalTable(db)
  try {
    const row = kind
      ? (db
          .prepare('SELECT * FROM approvals WHERE gid=?1 AND ref_id=?2 AND kind=?3 ORDER BY created_at DESC LIMIT 1')
          .get(gid, refId, kind) as Record<string, unknown> | undefined)
      : (db
          .prepare('SELECT * FROM approvals WHERE gid=?1 AND ref_id=?2 ORDER BY created_at DESC LIMIT 1')
          .get(gid, refId) as Record<string, unknown> | undefined)
    return row ? rowToApproval(row) : null
  } catch {
    return null
  }
}

/** 计划/合并内容被修改时同步 pending 审批的展示内容。 */
export function updateApproval(
  db: ApprovalDb | null,
  gid: string,
  kind: ApprovalKind,
  refId: string,
  payload: string,
  title?: string,
): boolean {
  if (!db || !gid || !refId) return false
  ensureApprovalTable(db)
  try {
    const res = db
      .prepare(
        "UPDATE approvals SET payload=?1, title=COALESCE(?2,title) WHERE gid=?3 AND kind=?4 AND ref_id=?5 AND status='pending'",
      )
      .run(String(payload ?? '').slice(0, 20000), title ? String(title).slice(0, 300) : null, gid, kind, refId)
    return Number(res.changes ?? 0) > 0
  } catch {
    return false
  }
}

/** 记录计划风险审查结果；只影响 pending 审批的展示。 */
export function updateApprovalReview(
  db: ApprovalDb | null,
  gid: string,
  refId: string,
  review: string,
  kind: ApprovalKind = 'plan',
): boolean {
  if (!db || !gid || !refId) return false
  ensureApprovalTable(db)
  try {
    const res = db
      .prepare(
        "UPDATE approvals SET review=?1 WHERE gid=?2 AND kind=?3 AND ref_id=?4 AND status='pending'",
      )
      .run(String(review ?? '').slice(0, 12000), gid, kind, refId)
    return Number(res.changes ?? 0) > 0
  } catch {
    return false
  }
}

/** 决定一个 pending 审批；只有 pending 能改，过期/已决定会返回错误。 */
export function decideApproval(
  db: ApprovalDb | null,
  gid: string,
  refId: string,
  kind: ApprovalKind,
  decision: 'approved' | 'rejected',
  who = 'user',
): { ok: boolean; approval: Approval | null; error: string } {
  if (!db || !gid || !refId) return { ok: false, approval: null, error: '参数为空' }
  ensureApprovalTable(db)
  const now = nowIso()
  try {
    const res = db
      .prepare(
        `UPDATE approvals SET status=?1, decided_by=?2, decided_at=?3
         WHERE gid=?4 AND kind=?5 AND ref_id=?6 AND status='pending'`,
      )
      .run(decision, String(who ?? 'user'), now, gid, kind, refId)
    const row = getApproval(db, gid, refId, kind)
    if (Number(res.changes ?? 0) === 0) {
      if (row?.status === 'pending' && row.expiresAt && row.expiresAt < now) {
        db.prepare("UPDATE approvals SET status='expired' WHERE id=?1").run(row.id)
        return { ok: false, approval: getApproval(db, gid, refId, kind), error: '审批已过期' }
      }
      return { ok: false, approval: row, error: `审批当前状态是 ${row?.status ?? 'unknown'}` }
    }
    return { ok: true, approval: getApproval(db, gid, refId, kind), error: '' }
  } catch {
    return { ok: false, approval: null, error: '审批写入失败' }
  }
}

/** 把过期的 pending 标成 expired；thread/列表读取前调用。 */
export function expireApprovals(db: ApprovalDb | null, gid?: string): number {
  if (!db) return 0
  ensureApprovalTable(db)
  try {
    const now = nowIso()
    const res = gid
      ? db
          .prepare("UPDATE approvals SET status='expired' WHERE status='pending' AND expires_at<>'' AND expires_at<?1 AND gid=?2")
          .run(now, gid)
      : db
          .prepare("UPDATE approvals SET status='expired' WHERE status='pending' AND expires_at<>'' AND expires_at<?1")
          .run(now)
    return Number(res.changes ?? 0)
  } catch {
    return 0
  }
}
