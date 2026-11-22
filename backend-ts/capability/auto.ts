/**
 * 自动模式（auto）与团队目标（goal）的持久化。
 *
 * 为什么单独一个模块：
 *   server.ts 已经一万多行，再加"自动继续 + 目标 + 触发器"的状态读写会彻底糊在一起。
 *   这里只放纯数据库操作，不依赖 server 的任何运行时（不 import server），
 *   方便单独测试，也避免循环依赖。
 *
 * 存哪里：
 *   · 配置（开关 / 轮数 / 预算）与目标 → 主库 settings 的 JSON 值
 *     `auto.<gid>` / `goal.<gid>`；设置项本来就是"按组隔离"的，天然多团队。
 *   · 运行状态（这一轮是不是自动跑的、第几轮、为什么停）→ work_runs 加列。
 *     账本本来就是"一轮一行"，把自动信息挂在同一行上，重启后能直接恢复。
 */

export interface AutoConfig {
  /** 开：一轮结束后自动接着跑，直到做完 / 超预算 / 到轮数上限 / 需要人决策 */
  enabled: boolean
  /** 最多自动续跑的轮数（不含用户手动发起的那一轮） */
  maxRounds: number
  /** 累计输入 token 预算，超了就停 */
  budgetTokens: number
}

export const DEFAULT_AUTO: AutoConfig = {
  enabled: false,
  maxRounds: 5,
  budgetTokens: 1_200_000,
}

export interface GoalState {
  /** 用户的一句话目标 */
  objective: string
  /** 验收标准（达标条件），自动模式用它判断"还要不要继续" */
  acceptance: string
  /** 这个目标自己的轮数上限；0 = 沿用 AutoConfig.maxRounds */
  maxRounds: number
  /** 同一阻塞条件连续出现多少轮才标记 blocked（默认 3） */
  blockedAfterRounds: number
  /** 当前已经连续多少轮是同一个阻塞条件 */
  blockedRounds: number
  /** 当前阻塞条件签名（未完成任务 id + owner；变了就重新计数） */
  blockedKey: string
  /** open / done / stopped / blocked */
  status: 'open' | 'done' | 'stopped' | 'blocked'
  note: string
  updatedAt: string
}

export const EMPTY_GOAL: GoalState = {
  objective: '',
  acceptance: '',
  maxRounds: 0,
  blockedAfterRounds: 3,
  blockedRounds: 0,
  blockedKey: '',
  status: 'open',
  note: '',
  updatedAt: '',
}

/**
 * 计算下一轮"同一阻塞条件"的连续计数。
 * 条件签名变化或本轮有进展 → 从 1 重新开始。
 */
export function nextBlockedRounds(
  previous: { key: string; rounds: number },
  currentKey: string,
  progressed: boolean,
  threshold: number,
): { key: string; rounds: number; blocked: boolean } {
  if (progressed) return { key: '', rounds: 0, blocked: false }
  const same = Boolean(previous.key) && previous.key === currentKey
  const rounds = same ? Math.max(0, previous.rounds) + 1 : 1
  return { key: currentKey, rounds, blocked: rounds >= Math.max(1, threshold) }
}

export interface TriggerRow {
  id: string
  gid: string
  /** interval = 每 N 分钟；daily = 每天 HH:MM；watch = 监听某个文件/目录的修改 */
  kind: 'interval' | 'daily' | 'watch'
  /** interval: 分钟数（字符串数字）；daily: "09:30" */
  spec: string
  /** 触发时发给团队的那句话 */
  text: string
  enabled: boolean
  lastAt: string
  createdAt: string
}

export interface AutoDb {
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
  exec(sql: string): void
}

function nowIso(): string {
  return new Date().toISOString()
}

/** 给 work_runs 补自动模式需要的列（老库升级用，逐列 try） */
export function ensureAutoSchema(db: AutoDb): void {
  const cols = [
    "ALTER TABLE work_runs ADD COLUMN auto INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE work_runs ADD COLUMN round INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE work_runs ADD COLUMN stop_reason TEXT NOT NULL DEFAULT ''",
  ]
  for (const sql of cols) {
    try {
      db.exec(sql)
    } catch {
      /* 列已存在 */
    }
  }
  try {
    db.exec(`
CREATE TABLE IF NOT EXISTS team_triggers (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  kind TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tt_gid ON team_triggers(gid);
`)
  } catch (e) {
    console.warn('[auto] 建触发器表失败：', String(e))
  }
}

export function parseAuto(raw: unknown): AutoConfig {
  const base = { ...DEFAULT_AUTO }
  try {
    const o = JSON.parse(String(raw ?? '{}')) as Partial<AutoConfig>
    return {
      enabled: Boolean(o.enabled),
      maxRounds: Math.max(1, Math.min(50, Number(o.maxRounds) || base.maxRounds)),
      budgetTokens: Math.max(10_000, Math.min(50_000_000, Number(o.budgetTokens) || base.budgetTokens)),
    }
  } catch {
    return base
  }
}

export function parseGoal(raw: unknown): GoalState {
  try {
    const o = JSON.parse(String(raw ?? '{}')) as Partial<GoalState>
    const status =
      o.status === 'done' || o.status === 'stopped' || o.status === 'blocked' ? o.status : 'open'
    return {
      objective: String(o.objective ?? ''),
      acceptance: String(o.acceptance ?? ''),
      maxRounds: Math.max(0, Math.min(50, Math.round(Number(o.maxRounds) || 0))),
      blockedAfterRounds: Math.max(1, Math.min(20, Math.round(Number(o.blockedAfterRounds) || 3))),
      blockedRounds: Math.max(0, Math.round(Number(o.blockedRounds) || 0)),
      blockedKey: String(o.blockedKey ?? ''),
      status,
      note: String(o.note ?? ''),
      updatedAt: String(o.updatedAt ?? ''),
    }
  } catch {
    return { ...EMPTY_GOAL }
  }
}

/** 标这一轮是不是自动跑的（自动轮次会在聊天里以负责人身份说明） */
export function markRunAuto(db: AutoDb, runId: string, auto: boolean, round: number): void {
  try {
    db.prepare('UPDATE work_runs SET auto=?1, round=?2, updated_at=?3 WHERE id=?4').run(
      auto ? 1 : 0,
      Math.max(0, Math.round(round)),
      nowIso(),
      runId,
    )
  } catch {
    /* 老库没有这些列 */
  }
}

/** 记停止原因（写进这一轮的账本，界面和重启恢复都靠它） */
export function markRunStop(db: AutoDb, runId: string, reason: string): void {
  try {
    db.prepare('UPDATE work_runs SET stop_reason=?1, updated_at=?2 WHERE id=?3').run(
      String(reason ?? '').slice(0, 300),
      nowIso(),
      runId,
    )
  } catch {
    /* ignore */
  }
}

/** 这一轮是不是自动模式发起的 */
export function runIsAuto(db: AutoDb, runId: string): boolean {
  try {
    const row = db.prepare('SELECT auto FROM work_runs WHERE id=?1').get(runId) as { auto?: number } | undefined
    return Number(row?.auto ?? 0) === 1
  } catch {
    return false
  }
}

/** 重启后要自动接上的组：有未完成轮次、且开着自动模式的 gid */
export function listAutoGroupIds(db: AutoDb, getSetting: (k: string) => string): string[] {
  try {
    const rows = db
      .prepare("SELECT DISTINCT gid FROM work_runs WHERE status IN ('running','interrupted')")
      .all() as Array<{ gid?: string }>
    const out: string[] = []
    for (const r of rows) {
      const gid = String(r.gid ?? '')
      if (!gid) continue
      if (parseAuto(getSetting(`auto.${gid}`)).enabled) out.push(gid)
    }
    return out
  } catch {
    return []
  }
}

export function listTriggers(db: AutoDb, gid: string): TriggerRow[] {
  try {
    const rows = db
      .prepare(
        'SELECT id,gid,kind,spec,text,enabled,last_at,created_at FROM team_triggers WHERE gid=?1 ORDER BY created_at',
      )
      .all(gid) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      gid: String(r.gid ?? ''),
      kind:
        String(r.kind ?? 'interval') === 'daily'
          ? 'daily'
          : String(r.kind) === 'watch'
            ? 'watch'
            : 'interval',
      spec: String(r.spec ?? ''),
      text: String(r.text ?? ''),
      enabled: Number(r.enabled ?? 1) === 1,
      lastAt: String(r.last_at ?? ''),
      createdAt: String(r.created_at ?? ''),
    }))
  } catch {
    return []
  }
}

export function addTrigger(
  db: AutoDb,
  gid: string,
  kind: 'interval' | 'daily' | 'watch',
  spec: string,
  text: string,
): string {
  const id = `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const now = nowIso()
  // last_at 从创建时刻算起：别让"刚加的触发器"立刻触发一次（会立刻烧一轮钱）
  db.prepare(
    'INSERT INTO team_triggers (id,gid,kind,spec,text,enabled,last_at,created_at) VALUES (?1,?2,?3,?4,?5,1,?6,?6)',
  ).run(id, gid, kind, spec, String(text ?? '').slice(0, 2000), now)
  return id
}

export function removeTrigger(db: AutoDb, id: string): void {
  db.prepare('DELETE FROM team_triggers WHERE id=?1').run(id)
}

export function touchTrigger(db: AutoDb, id: string): void {
  try {
    db.prepare('UPDATE team_triggers SET last_at=?1 WHERE id=?2').run(nowIso(), id)
  } catch {
    /* ignore */
  }
}

/** 这一条触发器现在该不该触发（纯函数，方便测试） */
export function triggerDue(t: TriggerRow, now: Date): boolean {
  if (!t.enabled) return false
  if (t.kind === 'watch') return false
  const last = Date.parse(t.lastAt || '') || 0
  if (t.kind === 'interval') {
    const min = Math.max(1, Number(t.spec) || 0)
    if (!min) return false
    return now.getTime() - last >= min * 60_000
  }
  // daily：只在这一分钟触发，且当天没触发过
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.spec)
  if (!m) return false
  if (now.getHours() !== Number(m[1]) || now.getMinutes() !== Number(m[2])) return false
  const lastD = last ? new Date(last) : null
  if (
    lastD &&
    lastD.getFullYear() === now.getFullYear() &&
    lastD.getMonth() === now.getMonth() &&
    lastD.getDate() === now.getDate()
  )
    return false
  return true
}
