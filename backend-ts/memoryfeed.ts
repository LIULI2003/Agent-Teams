/**
 * 记忆池增量注入
 *
 * ★ 为什么不能"每轮取最近 N 条"
 *
 * harness 的会话历史每轮都会重发，所以**每轮都带的静态内容会被反复计费**：
 * 第 1 轮注入的 6 条记忆、第 2 轮注入的 6 条、第 3 轮注入的 6 条…
 * 全都留在历史里各算一次账。跑 10 轮 ≈ 同一批记忆被付 10 次（约 12KB）。
 *
 * ★ 增量怎么做
 *
 * 每个成员记一个游标（"我已经注入到哪一条了"），只注入游标之后新增的记忆。
 * 游标用 memory_pool 的 **rowid**：
 *   · rowid 是插入顺序，严格单调递增 —— 同毫秒写入也不会乱序；
 *   · 比 created_at 稳（系统时钟回拨不会让新记忆排到旧记忆后面被跳过）。
 * 游标只推进到"确实注入过"的那一条，所以**不会漏**（超出的留给下一轮）。
 *
 * 游标存在 memory_cursor 表里（不是内存 Map）—— 重启后不会把老记忆重新塞一遍。
 */

export interface MemoryRow {
  rid: number
  id: string
  author: string
  kind: string
  title: string
  content: string
  at: string
}

/** 建表：记忆游标（按会话 + 成员） */
export function ensureCursorTable(db: { exec: (sql: string) => unknown } | null): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_cursor (
      gid TEXT NOT NULL,
      who TEXT NOT NULL,
      last_rowid INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (gid, who)
    );`)
  } catch {
    /* 建不了就退回"每次都取最近 N 条"的老行为 */
  }
}

/** 某成员的记忆游标（已注入到哪一条） */
export function cursorOf(
  db: { prepare: (sql: string) => { get: (...a: unknown[]) => unknown } } | null,
  gid: string,
  who: string,
): number {
  if (!db) return 0
  ensureCursorTable(db as never)
  try {
    const row = db
      .prepare('SELECT last_rowid FROM memory_cursor WHERE gid=?1 AND who=?2')
      .get(gid, who) as { last_rowid?: number } | undefined
    return Number(row?.last_rowid ?? 0) || 0
  } catch {
    return 0
  }
}

/** 推进某成员的记忆游标 */
export function setCursor(
  db: {
    prepare: (sql: string) => { run: (...a: unknown[]) => unknown }
  } | null,
  gid: string,
  who: string,
  lastRowid: number,
): void {
  if (!db || !Number.isFinite(lastRowid) || lastRowid <= 0) return
  ensureCursorTable(db as never)
  try {
    db.prepare(
      'INSERT INTO memory_cursor (gid,who,last_rowid) VALUES (?1,?2,?3) ON CONFLICT(gid,who) DO UPDATE SET last_rowid=excluded.last_rowid',
    ).run(gid, who, lastRowid)
  } catch {
    /* 记不住就当没记，下轮重来（不会丢内容，只是多付一次） */
  }
}

/** 游标之后新增的记忆（按插入顺序） */
export function newSince(
  db: {
    prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] }
  } | null,
  gid: string,
  who: string,
  limit = 6,
): MemoryRow[] {
  if (!db) return []
  ensureCursorTable(db as never)
  const cursor = cursorOf(db as never, gid, who)
  try {
    const rows = db
      .prepare(
        'SELECT rowid AS rid, id, author, kind, title, content, created_at FROM memory_pool WHERE gid=?1 AND rowid > ?2 ORDER BY rowid ASC LIMIT ?3',
      )
      .all(gid, cursor, limit) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      rid: Number(r.rid ?? 0),
      id: String(r.id ?? ''),
      author: String(r.author ?? ''),
      kind: String(r.kind ?? ''),
      title: String(r.title ?? ''),
      content: String(r.content ?? ''),
      at: String(r.created_at ?? ''),
    }))
  } catch {
    return []
  }
}

/**
 * 记忆池摘要：只拼"上次注入之后新增的"，团队共享。
 *
 * @param who 收件成员 —— 每人一个游标（别人注入过的你不一定注入过）
 */
export function memoryHint(
  db: {
    prepare: (sql: string) => { all: (...a: unknown[]) => unknown[]; run: (...a: unknown[]) => unknown }
  } | null,
  gid: string,
  who: string,
  limit = 6,
): string {
  const items = newSince(db as never, gid, who, limit)
  if (!items.length) return ''
  // 游标只推进到"确实注入过"的最后一条
  setCursor(db as never, gid, who, items[items.length - 1].rid)
  const body = items
    .map(
      (m) =>
        `· [${m.kind}] ${m.author}：${m.title}\n  ${String(m.content ?? '')
          .replace(/\s+/g, ' ')
          .slice(0, 200)}`,
    )
    .join('\n')
  return `【记忆池·新增 ${items.length} 条，团队共享】\n${body}`
}
