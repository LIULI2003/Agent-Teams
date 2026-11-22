/**
 * 本轮暂存区（round stage）+ 合并确认（P0，2026-11-13）
 *
 * ★ 为什么不再"任务一跑完就写进主目录"
 *
 *   之前的隔离是**任务级**的：每个任务在自己的 worktree/影子目录里写，
 *   跑完立刻由 harvest 合回主目录。问题是：
 *     · 合并在成员说"我做完了"之后立刻发生，没人看过 diff；
 *     · 构建/测试还没跑，坏代码已经落到主目录；
 *     · 多个任务同时收割，出了问题不知道是谁带进来的、也没法整体撤回。
 *   实测后果就是"写完了但跑不起来"——主目录已经被写花，只能人工收拾。
 *
 *   现在加一层**整轮暂存**：
 *     主目录 ──复制──▶ 暂存区（round-<runId>）── 每个任务再隔离一层
 *                          │
 *                          ├─ 这轮所有任务都在暂存区里跑/收割
 *                          ├─ 收口前在暂存区跑 build && test
 *                          └─ 人工确认（或 auto-merge 开关）后才合回主目录
 *
 *   这样：
 *     · 验证不过 → 主目录一个字节都没动；
 *     · 合并前能看到"新增/修改/删除了哪些文件、每个文件 +/- 多少行"；
 *     · 不满意就整轮丢弃，没有半成品残留。
 *
 * ★ 为什么不直接开 git 分支
 *   用户的项目经常不是 git 仓库（实测 `D:\Agent Project` 就没有 .git），
 *   而且 Worktree 的 harvest 已经把"冲突保留主目录版本"这套语义做完了。
 *   暂存区只是一个目录副本，合并时复用同一套 harvest —— 行为一致、可解释。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  copyWorkspace,
  fingerprint,
  harvestShadow,
  listFiles,
  takeBaseline,
  type Baseline,
  type HarvestResult,
} from './worktree.ts'

export interface RoundStage {
  dir: string
  workspace: string
  baseline: Baseline
  /** 复用了上一次的暂存区（续跑） */
  reused: boolean
  warnings: string[]
  cleanup(): void
}

/** 暂存区根目录：放在工作区旁边，避免把副本写进用户项目里 */
export function stageRootFor(workspace: string): string {
  return resolve(join(workspace, '..', '.agentteams-worktrees'))
}

/**
 * 准备整轮暂存区。
 *
 * @param reuse 续跑时复用旧目录：上一轮已收割进暂存区的产出不能丢，
 *              否则"继续"会把已经干完的活再干一遍。
 */
export function prepareRoundStage(
  workspace: string,
  runId: string,
  opts?: { reuse?: boolean },
): RoundStage {
  const ws = resolve(workspace)
  const safe = String(runId || 'run').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)
  const root = stageRootFor(ws)
  mkdirSync(root, { recursive: true })
  const dir = join(root, `round-${safe}`)
  // 基线放在暂存区**外面**：放进目录里会被当成"本轮新增的文件"，
  // 而且续跑时版本号对不上。这个文件是"主目录开跑时长什么样"的唯一凭据，
  // 服务器重启后合并冲突判定全靠它。
  const baselineFile = join(root, `round-${safe}.baseline.json`)
  const warnings: string[] = []
  let reused = false
  if (existsSync(dir) && opts?.reuse) {
    reused = true
  } else {
    if (existsSync(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch (e) {
        warnings.push(`旧暂存区清不掉（继续覆盖）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
    warnings.push(...copyWorkspace(ws, dir))
  }
  // 基线必须是**主目录在本轮开始时的状态**：
  // 合并时用它判"哪些是这轮改的""主目录是不是被人动过（冲突）"。
  let baseline: Baseline | null = null
  if (reused) {
    try {
      const obj = JSON.parse(readFileSync(baselineFile, 'utf8')) as Record<string, unknown>
      const m: Baseline = new Map()
      for (const [k, v] of Object.entries(obj)) m.set(k, String(v))
      if (m.size) baseline = m
    } catch {
      /* 旧基线丢了：下面重新拍（冲突判定会退化，warnings 里说明） */
    }
    if (!baseline) warnings.push('续跑时没找到原来的基线快照，冲突判定按当前主目录重算')
  }
  if (!baseline) {
    baseline = takeBaseline(ws)
    try {
      writeFileSync(baselineFile, JSON.stringify(Object.fromEntries(baseline.entries())), 'utf8')
    } catch {
      /* 写不了也不影响本轮；只是重启后判冲突会退化 */
    }
  }
  return {
    dir,
    workspace: ws,
    baseline,
    reused,
    warnings,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* 文件被占用：留着不影响下次（下次会先清） */
      }
      try {
        rmSync(baselineFile, { force: true })
      } catch {
        /* ignore */
      }
    },
  }
}

// ─────────────────────────── diff ───────────────────────────

export interface DiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted'
  /** 新增行数（估算：大文件按行集合差） */
  add: number
  /** 删除行数 */
  del: number
  /** 预览片段（统一 diff 风格，最多十几行） */
  preview: string
  /** 二进制/太大 → 没有行统计 */
  binary?: boolean
}

export interface RoundDiff {
  files: DiffFile[]
  added: number
  modified: number
  deleted: number
  totalAdd: number
  totalDel: number
  /** 主目录在本轮期间被改过、且暂存区也改了 → 合并会冲突 */
  conflicts: string[]
  /** 给聊天/日志看的摘要 */
  summary: string
}

function isProbablyBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

function readText(abs: string, maxBytes = 400_000): string | null {
  try {
    const st = statSync(abs)
    if (!st.isFile() || st.size > maxBytes) return null
    const buf = readFileSync(abs)
    if (isProbablyBinary(buf)) return null
    const s = buf.toString('utf8')
    // 替换符太多 → 不是 UTF-8 文本，别硬算行
    const bad = (s.match(/\uFFFD/g) || []).length
    if (bad > s.length * 0.05) return null
    return s
  } catch {
    return null
  }
}

interface LineDiff {
  add: number
  del: number
  preview: string
}

/** 小文件的 LCS diff（带上下文，给聊天看的那几行） */
function lcsLineDiff(aText: string, bText: string): LineDiff {
  const a = aText.split(/\r?\n/)
  const b = bText.split(/\r?\n/)
  const cap = 350
  if (a.length > cap || b.length > cap) return setLineDiff(a, b)
  const n = a.length
  const m = b.length
  // dp[i][j] = a[i:] 与 b[j:] 的 LCS 长度
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  type Op = { t: ' ' | '+' | '-'; s: string }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ t: ' ', s: a[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ t: '-', s: a[i] })
      i++
    } else {
      ops.push({ t: '+', s: b[j] })
      j++
    }
  }
  while (i < n) ops.push({ t: '-', s: a[i++] })
  while (j < m) ops.push({ t: '+', s: b[j++] })
  let add = 0
  let del = 0
  for (const op of ops) {
    if (op.t === '+') add++
    else if (op.t === '-') del++
  }
  // 只保留"变化附近 2 行"的片段，最多 18 行
  const keep = new Set<number>()
  ops.forEach((op, idx) => {
    if (op.t === ' ') return
    for (let k = Math.max(0, idx - 2); k <= Math.min(ops.length - 1, idx + 2); k++) keep.add(k)
  })
  const lines: string[] = []
  let last = -2
  for (let idx = 0; idx < ops.length && lines.length < 18; idx++) {
    if (!keep.has(idx)) continue
    if (idx !== last + 1) lines.push('…')
    const op = ops[idx]
    lines.push(`${op.t}${op.s}`.slice(0, 240))
    last = idx
  }
  return { add, del, preview: lines.join('\n') }
}

/** 大文件：按行集合差估算（不追求精确，够判断"改了多少"） */
function setLineDiff(a: string[], b: string[]): LineDiff {
  const count = (arr: string[]): Map<string, number> => {
    const mp = new Map<string, number>()
    for (const l of arr) mp.set(l, (mp.get(l) ?? 0) + 1)
    return mp
  }
  const ca = count(a)
  const cb = count(b)
  let add = 0
  let del = 0
  const addedLines: string[] = []
  for (const [l, n] of cb) {
    const old = ca.get(l) ?? 0
    if (n > old) {
      add += n - old
      if (addedLines.length < 8 && l.trim()) addedLines.push(l)
    }
  }
  for (const [l, n] of ca) {
    const now = cb.get(l) ?? 0
    if (n > now) del += n - now
  }
  return { add, del, preview: addedLines.map((l) => `+${l.slice(0, 240)}`).join('\n') }
}

function previewFor(baseAbs: string | null, stageAbs: string | null): LineDiff {
  const before = baseAbs ? readText(baseAbs) : ''
  const after = stageAbs ? readText(stageAbs) : ''
  if (before === null || after === null) return { add: 0, del: 0, preview: '' }
  return lcsLineDiff(before ?? '', after ?? '')
}

/** 统计本轮暂存区相对主目录改了什么 */
export function diffRound(stage: RoundStage): RoundDiff {
  const ws = stage.workspace
  const dir = stage.dir
  const stageFiles = new Set(listFiles(dir))
  const files: DiffFile[] = []
  const conflicts: string[] = []

  for (const rel of stageFiles) {
    const stageAbs = join(dir, rel)
    const stageFp = fingerprint(stageAbs)
    const baseFp = stage.baseline.get(rel)
    if (baseFp === stageFp) continue // 没动过
    const mainAbs = join(ws, rel)
    const mainExists = existsSync(mainAbs)
    const mainFp = mainExists ? fingerprint(mainAbs) : ''
    const mainChanged = mainExists && mainFp !== baseFp
    if (mainChanged && mainFp !== stageFp) conflicts.push(rel)

    const status: DiffFile['status'] = baseFp === undefined ? 'added' : 'modified'
    const d =
      status === 'added'
        ? previewFor(null, stageAbs)
        : previewFor(mainExists ? mainAbs : join(dir, rel), stageAbs)
    const binary = (d.add === 0 && d.del === 0 && !d.preview) || false
    files.push({ path: rel, status, add: d.add, del: d.del, preview: d.preview, binary })
  }

  // 删除：基线里有、暂存区里没了
  for (const rel of stage.baseline.keys()) {
    if (stageFiles.has(rel)) continue
    const mainAbs = join(ws, rel)
    const mainExists = existsSync(mainAbs)
    if (mainExists && fingerprint(mainAbs) !== stage.baseline.get(rel)) {
      // 主目录在任务期间被人改过 → harvest 不会删（那是别人的成果）
      conflicts.push(rel)
    }
    const before = mainExists ? readText(mainAbs) : ''
    const lines = String(before ?? '').split(/\r?\n/).length
    files.push({
      path: rel,
      status: 'deleted',
      add: 0,
      del: before === null ? 0 : lines,
      preview: '',
      binary: before === null,
    })
  }

  files.sort((a, b) => a.path.localeCompare(b.path))
  const added = files.filter((f) => f.status === 'added').length
  const modified = files.filter((f) => f.status === 'modified').length
  const deleted = files.filter((f) => f.status === 'deleted').length
  const totalAdd = files.reduce((s, f) => s + f.add, 0)
  const totalDel = files.reduce((s, f) => s + f.del, 0)

  const summaryLines: string[] = []
  summaryLines.push(
    `本轮改动（暂存在隔离区，主目录还没动）：新增 ${added} · 修改 ${modified} · 删除 ${deleted}` +
      (totalAdd || totalDel ? `，合计 +${totalAdd} / -${totalDel} 行` : ''),
  )
  for (const f of files.slice(0, 30)) {
    const mark = f.status === 'added' ? '+' : f.status === 'deleted' ? '-' : '~'
    const stat = f.add || f.del ? ` (+${f.add} / -${f.del})` : ''
    summaryLines.push(`  ${mark} ${f.path}${stat}`)
  }
  if (files.length > 30) summaryLines.push(`  …（另有 ${files.length - 30} 个文件）`)
  if (conflicts.length) {
    summaryLines.push(`⚠ 冲突 ${conflicts.length} 个（主目录这期间也被改过）：${conflicts.slice(0, 8).join('、')}`)
    summaryLines.push('  合并时保留主目录版本，暂存区的版本另存为 <文件>.conflict-<成员>。')
  }
  return {
    files,
    added,
    modified,
    deleted,
    totalAdd,
    totalDel,
    conflicts,
    summary: summaryLines.join('\n'),
  }
}

/** 聊天里那一段：摘要 + 前几个文件的 diff 片段 */
export function formatDiffForChat(diff: RoundDiff, maxPreviewFiles = 4): string {
  const lines = [diff.summary]
  const shown = diff.files.filter((f) => f.preview).slice(0, maxPreviewFiles)
  for (const f of shown) {
    lines.push(`\n── ${f.path} ──`)
    lines.push(f.preview)
  }
  if (diff.files.length > shown.length + 30) lines.push('\n（diff 片段只展示前几个文件，完整清单见上）')
  return lines.join('\n')
}

// ─────────────────────────── 合并 ───────────────────────────

export interface MergeApplyResult {
  ok: boolean
  summary: string
  conflicts: string[]
  added: string[]
  merged: string[]
  removed: string[]
  warnings: string[]
}

/**
 * 把暂存区合回主目录（复用任务级 harvest 的冲突语义）。
 *
 * 成功与否都要清掉暂存区：已经合过了，留着只会让下一次 copy 变慢。
 * 合并结果如实返回，由上层写进聊天。
 */
export function applyRound(stage: RoundStage): MergeApplyResult {
  let h: HarvestResult
  try {
    h = harvestShadow(stage.workspace, stage.dir, stage.baseline, 'shadow')
  } catch (e) {
    return {
      ok: false,
      summary: `合并失败：${String((e as Error)?.message ?? e).slice(0, 300)}`,
      conflicts: [],
      added: [],
      merged: [],
      removed: [],
      warnings: [],
    }
  }
  stage.cleanup()
  const summary = [
    `已合并回主目录：新增 ${h.added.length} · 修改 ${h.merged.length} · 删除 ${h.removed.length}`,
    h.added.length ? `  + ${h.added.slice(0, 10).join('、')}` : '',
    h.merged.length ? `  ~ ${h.merged.slice(0, 10).join('、')}` : '',
    h.removed.length ? `  - ${h.removed.slice(0, 10).join('、')}` : '',
    h.conflicts.length
      ? `  ⚠ 冲突 ${h.conflicts.length} 个（主目录版本保留）：${h.conflicts.map((c) => c.file).join('、')}`
      : '',
    ...h.warnings.slice(0, 3).map((w) => `  · ${w}`),
  ]
    .filter(Boolean)
    .join('\n')
  return {
    ok: true,
    summary,
    conflicts: h.conflicts.map((c) => c.file),
    added: h.added,
    merged: h.merged,
    removed: h.removed,
    warnings: h.warnings,
  }
}

/** 丢弃暂存区（用户选择"不要这轮改动"） */
export function discardRound(stage: RoundStage): void {
  stage.cleanup()
}

// ─────────────────────────── 待合并记录（DB） ───────────────────────────

export interface PendingMerge {
  id: string
  gid: string
  runId: string
  status: 'pending' | 'applied' | 'discarded' | 'blocked'
  summary: string
  /** diff 的 JSON（RoundDiff） */
  diff: string
  /** 基线快照（路径 → 指纹）。合并冲突判定离不开它，必须跟着记录一起落库 */
  baseline: string
  stageDir: string
  workspace: string
  createdAt: string
  decidedAt: string
  note: string
  /** 验证门结构化报告（VerifyReport JSON）；旧记录为空字符串 */
  report: string
}

export interface MergeDb {
  prepare(sql: string): {
    run(...args: unknown[]): { changes?: number | bigint }
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
  }
  exec(sql: string): void
}

const MERGE_SQL = `
CREATE TABLE IF NOT EXISTS pending_merges (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  run_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  summary TEXT NOT NULL DEFAULT '',
  diff TEXT NOT NULL DEFAULT '',
  baseline TEXT NOT NULL DEFAULT '{}',
  stage_dir TEXT NOT NULL DEFAULT '',
  workspace TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  report TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pm_gid ON pending_merges(gid, created_at);
`

const ensuredMergeDbs = new WeakSet<object>()

export function ensureMergeTables(db: MergeDb): void {
  // thread 每次轮询都会查 pending merges；建表/补列只做一次即可，避免每 2 秒
  // 对同一个连接跑一遍 CREATE + 两个必然失败的 ALTER。
  if (ensuredMergeDbs.has(db as object)) return
  try {
    db.exec(MERGE_SQL)
    // 老库（先有表、后加的列）：逐列补，失败当"已存在"
    try {
      db.exec("ALTER TABLE pending_merges ADD COLUMN baseline TEXT NOT NULL DEFAULT '{}'")
    } catch {
      /* 列已存在 */
    }
    try {
      db.exec("ALTER TABLE pending_merges ADD COLUMN report TEXT NOT NULL DEFAULT ''")
    } catch {
      /* 列已存在 */
    }
    ensuredMergeDbs.add(db as object)
  } catch (e) {
    console.warn('[merge] 建表失败：', String(e))
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

export function savePendingMerge(
  db: MergeDb,
  rec: {
    gid: string
    runId: string
    status?: PendingMerge['status']
    summary: string
    diff: RoundDiff | string
    baseline?: Baseline | string
    stageDir: string
    workspace: string
    note?: string
    /** 结构化验证报告（直接存 JSON；不传则空） */
    report?: unknown
  },
): PendingMerge {
  ensureMergeTables(db)
  const id = `mg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const baselineJson =
    typeof rec.baseline === 'string'
      ? rec.baseline
      : JSON.stringify(Object.fromEntries((rec.baseline ?? new Map()).entries()))
  const reportJson =
    rec.report === undefined || rec.report === null || rec.report === ''
      ? ''
      : typeof rec.report === 'string'
        ? rec.report
        : JSON.stringify(rec.report)
  const full: PendingMerge = {
    id,
    gid: rec.gid,
    runId: rec.runId,
    status: rec.status ?? 'pending',
    summary: String(rec.summary ?? '').slice(0, 20_000),
    diff: typeof rec.diff === 'string' ? rec.diff : JSON.stringify(rec.diff),
    baseline: baselineJson,
    stageDir: rec.stageDir,
    workspace: rec.workspace,
    createdAt: nowIso(),
    decidedAt: '',
    note: String(rec.note ?? '').slice(0, 1000),
    report: reportJson.slice(0, 200_000),
  }
  db.prepare(
    `INSERT INTO pending_merges
       (id,gid,run_id,status,summary,diff,baseline,stage_dir,workspace,created_at,decided_at,note,report)
     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'',?11,?12)`,
  ).run(
    full.id,
    full.gid,
    full.runId,
    full.status,
    full.summary,
    full.diff,
    full.baseline,
    full.stageDir,
    full.workspace,
    full.createdAt,
    full.note,
    full.report,
  )
  return full
}

function rowToPending(r: Record<string, unknown> | undefined): PendingMerge | null {
  if (!r) return null
  return {
    id: String(r.id ?? ''),
    gid: String(r.gid ?? ''),
    runId: String(r.run_id ?? ''),
    status: String(r.status ?? 'pending') as PendingMerge['status'],
    summary: String(r.summary ?? ''),
    diff: String(r.diff ?? ''),
    baseline: String(r.baseline ?? '{}'),
    stageDir: String(r.stage_dir ?? ''),
    workspace: String(r.workspace ?? ''),
    createdAt: String(r.created_at ?? ''),
    decidedAt: String(r.decided_at ?? ''),
    note: String(r.note ?? ''),
    report: String(r.report ?? ''),
  }
}

/** 更新一条待合并记录的验证结果/状态（重跑验证、旧记录补报告都用它） */
export function updatePendingMerge(
  db: MergeDb,
  id: string,
  patch: { status?: PendingMerge['status']; note?: string; report?: unknown },
): boolean {
  if (!id) return false
  ensureMergeTables(db)
  const sets: string[] = []
  const args: unknown[] = []
  if (patch.status) {
    sets.push('status = ?')
    args.push(patch.status)
  }
  if (patch.note !== undefined) {
    sets.push('note = ?')
    args.push(String(patch.note).slice(0, 1000))
  }
  if (patch.report !== undefined) {
    const reportJson =
      patch.report === null || patch.report === ''
        ? ''
        : typeof patch.report === 'string'
          ? patch.report
          : JSON.stringify(patch.report)
    sets.push('report = ?')
    args.push(String(reportJson).slice(0, 200_000))
  }
  if (!sets.length) return false
  args.push(id)
  const r = db.prepare(`UPDATE pending_merges SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  return Number(r.changes ?? 0) > 0
}

/** 最近一条"待确认"的合并（一个会话同时只该有一条） */
export function latestPendingMerge(db: MergeDb, gid: string): PendingMerge | null {
  try {
    ensureMergeTables(db)
    const r = db
      .prepare("SELECT * FROM pending_merges WHERE gid=?1 AND status IN ('pending','blocked') ORDER BY created_at DESC LIMIT 1")
      .get(gid) as Record<string, unknown> | undefined
    return rowToPending(r)
  } catch {
    return null
  }
}

export function listMergeHistory(db: MergeDb, gid: string, limit = 10): PendingMerge[] {
  try {
    ensureMergeTables(db)
    const rows = db
      .prepare('SELECT * FROM pending_merges WHERE gid=?1 ORDER BY created_at DESC LIMIT ?2')
      .all(gid, limit) as Array<Record<string, unknown>>
    return rows.map((r) => rowToPending(r)).filter((x): x is PendingMerge => Boolean(x))
  } catch {
    return []
  }
}

export function decideMerge(
  db: MergeDb,
  id: string,
  status: 'applied' | 'discarded' | 'blocked',
  note = '',
): void {
  try {
    db.prepare('UPDATE pending_merges SET status=?1, decided_at=?2, note=?3 WHERE id=?4').run(
      status,
      nowIso(),
      String(note ?? '').slice(0, 1000),
      id,
    )
  } catch (e) {
    console.warn('[merge] 状态写库失败：', String(e))
  }
}

/** 本轮是不是还在等人工确认（用于新消息进来时提醒"先处理上一轮"） */
export function hasPendingMerge(db: MergeDb, gid: string): boolean {
  return Boolean(latestPendingMerge(db, gid))
}

/** DB 里记的暂存目录还在不在（服务器重启后可能被手动清掉） */
export function stageAlive(rec: PendingMerge): boolean {
  try {
    return Boolean(rec.stageDir) && existsSync(rec.stageDir)
  } catch {
    return false
  }
}

/** 把历史记录里的暂存目录删掉（清理遗留） */
export function removeStageDir(dir: string): void {
  if (!dir) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

/**
 * 从待合并记录还原一个"可合并的暂存区"。
 *
 * 基线（主目录开跑时的指纹）必须跟着记录一起落库 —— 没有它，
 * 服务器重启后就判不出"主目录这期间有没有被人改过"，冲突会变成静默覆盖。
 */
export function roundFromRecord(rec: PendingMerge): RoundStage | null {
  if (!stageAlive(rec)) return null
  const baseline: Baseline = new Map()
  try {
    const obj = JSON.parse(rec.baseline || '{}') as Record<string, unknown>
    for (const [k, v] of Object.entries(obj)) baseline.set(k, String(v))
  } catch {
    /* 基线坏了：冲突判定退化为"全部按暂存区为准"，下面会给出提示 */
  }
  return {
    dir: rec.stageDir,
    workspace: rec.workspace,
    baseline,
    reused: true,
    warnings: baseline.size ? [] : ['基线快照缺失，冲突判定不可用'],
    cleanup() {
      removeStageDir(rec.stageDir)
    },
  }
}

/** 执行一次"确认合并"，并把记录状态推进 */
export function applyPendingMerge(db: MergeDb, rec: PendingMerge): MergeApplyResult {
  const round = roundFromRecord(rec)
  if (!round) {
    decideMerge(db, rec.id, 'blocked', '暂存区不存在')
    return {
      ok: false,
      summary: `这轮改动找不到暂存目录了（可能已被清理）：${rec.stageDir}`,
      conflicts: [],
      added: [],
      merged: [],
      removed: [],
      warnings: [],
    }
  }
  const r = applyRound(round)
  decideMerge(db, rec.id, r.ok ? 'applied' : 'blocked', `${r.summary.slice(0, 400)}`)
  return r
}

/** 丢弃一条待合并记录（连同暂存区） */
export function discardPendingMerge(db: MergeDb, rec: PendingMerge): void {
  removeStageDir(rec.stageDir)
  decideMerge(db, rec.id, 'discarded', '用户选择丢弃')
}

/** 从 diff JSON 里取文件数（给 UI/摘要用，坏 JSON 返回 0） */
export function diffFileCount(raw: string): number {
  try {
    const d = JSON.parse(String(raw ?? '{}')) as { files?: unknown[] }
    return Array.isArray(d.files) ? d.files.length : 0
  } catch {
    return 0
  }
}

/** 供测试/调试：返回暂存区文件数 */
export function stageFileCount(dir: string): number {
  try {
    return listFiles(dir).length
  } catch {
    return 0
  }
}
