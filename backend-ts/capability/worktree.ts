/**
 * 任务隔离工作区（worktree 隔离）+ 收割合并
 *
 * ★ 为什么要隔离
 *
 * 以前所有成员都在**同一个工作目录**里干活。后果：
 *   · 前端和后端同时改一个文件 → 互相覆盖 → 谁的改动都丢了
 *   · 一个成员写到一半崩了 → 半成品留在目录里 → 下一个人接手时看到的是垃圾
 *   · "谁改坏���的"根本查不清
 *
 * 隔离之后：每个任务在一个**独立的工作副本**里跑，跑完由 Router 收割合并。
 * 好处不只是"不打架"，更重要的是：
 *   · **失败的任务可以整个丢掉**，不污染主目录
 *   · 每次合并都留下一份清单 → 出问题时能精确回滚
 *
 * ★ 两种隔离模式（按工作区是不是 git 仓库自动选）
 *
 *   ① git 模式：工作区是 git 仓库 → `git worktree add` 起一个独立工作树。
 *      真正的分支级隔离，天然带版本历史。
 *   ② 影子模式：工作区**不是** git 仓库（本项目实测就是这样，
 *      `D:\Agent Project` 没有 .git）→ 复制一份源码到影子目录，
 *      任务在影子目录里跑。
 *
 *   ★ 影子模式的关键取舍：
 *     重目录（node_modules / .m2 / dist …）**不复制** ——
 *     复制一遍要几分钟、几个 G，而它们本来就是只读的依赖。
 *     能建 junction（Windows 目录联接）就建，建不了就跳过并在报告里说明。
 *
 * ★ 收割（harvest）怎么合并
 *
 *   基线 = 任务开始时主目录的文件状态快照
 *   产出 = 影子目录相对基线的变化（新增 / 修改 / 删除）
 *   旁路 = 任务期间**别人**在主目录里做的变化
 *
 *   对每个产出文件：
 *     · 主目录没被动过 → 直接合进去（干净合并）
 *     · 主目录被动过，且内容与影子一致 → 无所谓，跳过
 *     · 主目录被动过，且内容不同 → **冲突**：保留主目录版本，
 *       把影子的版本另存为 `<file>.conflict-<member>`，报告里点名
 *
 *   ★ 为什么冲突不自动覆盖主目录：
 *     主目录里那份可能是别人**刚写好的正确代码**。无声覆盖 = 丢成果。
 *     另存 + 报告 = 冲突可见，人来决定。这是这个项目一直在治的病
 *     （"假成果"、"活干一半就停"）的同一个原则。
 */

import { HEAVY_DIRS } from '../core/ignoreDirs.ts'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { walkFiles } from '../core/walk.ts'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

/** 不进影子目录的目录（重且只读，复制一遍要几分钟几个 G） */

/** 一次收割的结果 */
export interface HarvestResult {
  /** 模式 */
  mode: 'git' | 'shadow'
  /** 影子目录（已被清理） */
  workdir: string
  /** 合回主目录的文件（相对路径） */
  merged: string[]
  /** 新增的文件 */
  added: string[]
  /** 删除的文件 */
  removed: string[]
  /** 冲突文件：主目录版本被保留，影子版本另存 */
  conflicts: Array<{ file: string; keptIn: string }>
  /** 出错信息（不致命，但要如实报告） */
  warnings: string[]
  /** 给用户看的总结 */
  summary: string
  /** 每个改动文件的证据：状态、行数、受限 diff */
  changes: HarvestChange[]
}

export interface HarvestChange {
  file: string
  status: 'added' | 'modified' | 'removed' | 'conflict'
  added: number
  removed: number
  diff: string
}

/** 主目录文件的基线快照：相对路径 → 内容指纹 */
export type Baseline = Map<string, string>

/** 算一个文件的指纹（内容 hash；读不了就退回 mtime+size） */
export function fingerprint(abs: string): string {
  try {
    const st = statSync(abs)
    if (st.isDirectory()) return 'dir'
    const buf = readFileSync(abs)
    return `${buf.length}:${createHash('sha1').update(buf).digest('hex').slice(0, 16)}`
  } catch {
    try {
      const st = statSync(abs)
      return `meta:${st.mtimeMs}:${st.size}`
    } catch {
      return 'gone'
    }
  }
}

/** 递归列出目录下的所有文件（相对路径，跳过重目录）；深度 64 只是防环上限 */
export function listFiles(root: string, skip: ReadonlySet<string> = HEAVY_DIRS, depth = 64): string[] {
  const out: string[] = []
  walkFiles(root, {
    skip,
    depth,
    onFile: (abs) => out.push(relative(root, abs).split(sep).join('/')),
  })
  return out
}


/** 给主目录拍一张基线快照 */
export function takeBaseline(workspace: string): Baseline {
  const base: Baseline = new Map()
  for (const rel of listFiles(workspace)) {
    base.set(rel, fingerprint(join(workspace, rel)))
  }
  return base
}

/** git 仓库根；不在仓库里返回空。用于区分“工作区就是仓库根”和“工作区是仓库子目录”。 */
export function gitTopLevel(workspace: string): string {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: workspace,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
    })
    return String(out ?? '').trim()
  } catch {
    return ''
  }
}

/** 一个已经准备好的隔离工作区 */
export interface IsolatedWorkspace {
  mode: 'git' | 'shadow'
  /** 任务在里面干活的那个目录 */
  dir: string
  /** 主目录 */
  workspace: string
  /** 基线快照（收割时用来算产出） */
  baseline: Baseline
  /** 收工：清理影子目录 / worktree */
  cleanup(): void
  /** 收割：把产出合回主目录 */
  harvest(opts?: { member?: string }): HarvestResult
}

/**
 * 准备一个隔离工作区。
 *
 * @param workspace 主工作目录
 * @param taskId 任务 id（用作 worktree 分支名 / 影子目录名）
 * @param root 影子目录的存放根（默认放在主目录旁边，避免把垃圾写进项目里）
 */
export function prepareIsolated(
  workspace: string,
  taskId: string,
  root?: string,
): IsolatedWorkspace {
  const ws = resolve(workspace)
  const baseline = takeBaseline(ws)
  const safeId = String(taskId ?? 'task').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40)
  // ★ 工作区可能是某个 git 仓库的子目录。此时 git worktree 拿到的是仓库根，
  //   任务会写进根目录而不是用户选的工作区；这种情况退回影子模式。
  const gitTop = gitTopLevel(ws)
  const git = !!gitTop && resolve(gitTop).toLowerCase() === ws.toLowerCase()

  if (git) {
    // ── git 模式：真 worktree ──
    const holder = resolve(root ?? join(ws, '..', '.agentteams-worktrees'))
    mkdirSync(holder, { recursive: true })
    const dir = join(holder, `${safeId}-${Date.now().toString(36)}`)
    const branch = `at/${safeId}-${Date.now().toString(36)}`
    try {
      execFileSync('git', ['worktree', 'add', '-b', branch, dir], {
        cwd: ws,
        stdio: 'ignore',
        timeout: 60000,
      })
    } catch (e) {
      // 建不起来就退影子模式（宁可弱隔离，也不能不隔离）
      const msg = `git worktree 建立失败（${String((e as Error)?.message ?? e).slice(0, 120)}），改用影子模式`
      return prepareShadow(ws, baseline, holder, safeId, [msg])
    }
    return {
      mode: 'git',
      dir,
      workspace: ws,
      baseline,
      cleanup() {
        try {
          execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: ws, stdio: 'ignore', timeout: 30000 })
        } catch {
          /* 清理失败就留着（不该影响主流程） */
        }
        try {
          execFileSync('git', ['branch', '-D', branch], { cwd: ws, stdio: 'ignore', timeout: 15000 })
        } catch {
          /* ignore */
        }
      },
      harvest: (opts) => harvestShadow(ws, dir, baseline, 'git', opts),
    }
  }

  // ── 影子模式 ──
  const holder = resolve(root ?? join(ws, '..', '.agentteams-worktrees'))
  mkdirSync(holder, { recursive: true })
  return prepareShadow(ws, baseline, holder, safeId, [])
}

/** 影子模式：复制源码到独立目录 */
function prepareShadow(
  ws: string,
  baseline: Baseline,
  holder: string,
  safeId: string,
  warnings: string[],
): IsolatedWorkspace {
  const dir = join(holder, `${safeId}-${Date.now().toString(36)}-shadow`)
  warnings.push(...copyWorkspace(ws, dir))
  return {
    mode: 'shadow',
    dir,
    workspace: ws,
    baseline,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    },
    harvest: (opts) => harvestShadow(ws, dir, baseline, 'shadow', opts),
  }
}

/**
 * 把工作区复制成一个独立目录（跳过重目录，能建联接就建）。
 *
 * 抽出来给两个地方用：
 *   · 任务隔离的影子模式
 *   · 整轮暂存区（P0，2026-11-13）：一整轮先在暂存区里跑，人工确认后才合回主目录
 *
 * 返回 warnings（复制不完整 / 依赖目录没联接上），由调用方如实上报。
 */
export function copyWorkspace(src: string, dst: string): string[] {
  const warnings: string[] = []
  mkdirSync(dst, { recursive: true })
  const ws = resolve(src)
  try {
    cpSync(ws, dst, {
      recursive: true,
      filter: (p) => {
        if (p === ws) return true
        return !HEAVY_DIRS.has(basename(p))
      },
      force: true,
      errorOnExist: false,
    })
  } catch (e) {
    warnings.push(`源码复制不完整：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
  // 重目录能建联接就建（省磁盘，行为跟主目录一致）
  for (const heavy of HEAVY_DIRS) {
    // ★ 唯独 .git 不能联接：联过去等于任务在副本里执行 git 命令也会动到主仓库的
    //   index/分支（暂存区里跑 `git add` 会把主目录的暂存区搞乱）。
    //   副本里没有 .git 时 git 命令会直接报"不是仓库"，比悄悄改主仓库安全。
    if (heavy === '.git') continue
    const from = join(ws, heavy)
    if (!existsSync(from)) continue
    const to = join(dst, heavy)
    if (existsSync(to)) continue
    try {
      // Windows 目录联接（不需要管理员权限）
      execFileSync('cmd.exe', ['/d', '/s', '/c', `mklink /J "${to}" "${from}"`], {
        stdio: 'ignore',
        timeout: 20000,
      })
    } catch {
      // 建不了就算了：任务里没有依赖照样能写代码
      warnings.push(`依赖目录 ${heavy} 没有联接过去（该目录下不可写）`)
    }
  }
  return warnings
}

/**
 * ★ 收割：把影子目录的产出合回主目录
 *
 * 冲突判定：主目录在任务期间也变了的文件 —— 保留主目录版本，
 * 影子版本另存为 `.conflict-<成员>`，报告里点名。
 */
export /** 生成一个受限的 per-file diff；二进制/读不了就返回空 diff，不阻塞 harvest。 */
function buildChange(
  rel: string,
  oldAbs: string,
  newAbs: string,
  status: HarvestChange['status'],
): HarvestChange {
  const CAP = 20 * 1024
  const read = (p: string): string | null => {
    try {
      if (!existsSync(p)) return null
      const st = statSync(p)
      if (!st.isFile() || st.size > 2 * 1024 * 1024) return null
      const s = readFileSync(p, 'utf8')
      return s.includes('\u0000') ? null : s
    } catch {
      return null
    }
  }
  const oldText = read(oldAbs)
  const newText = read(newAbs)
  let diff = ''
  if (status === 'added') {
    diff = `--- /dev/null\n+++ b/${rel}\n` + (newText ?? '').split('\n').map((l) => `+${l}`).join('\n')
  } else if (status === 'removed') {
    diff = `--- a/${rel}\n+++ /dev/null\n` + (oldText ?? '').split('\n').map((l) => `-${l}`).join('\n')
  } else if (oldText !== null && newText !== null) {
    try {
      diff = execFileSync('git', ['diff', '--no-index', '--unified=3', '--', oldAbs, newAbs], {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 5000,
        maxBuffer: 2 * 1024 * 1024,
      })
    } catch (e) {
      const out = (e as { stdout?: string | Buffer }).stdout
      diff = typeof out === 'string' ? out : out ? out.toString('utf8') : ''
    }
  }
  if (diff.length > CAP) diff = `${diff.slice(0, CAP)}\n…（diff 已截断）\n`
  const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length
  const removed = diff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length
  return { file: rel, status, added, removed, diff }
}

export function harvestShadow(
  workspace: string,
  workdir: string,
  baseline: Baseline,
  mode: 'git' | 'shadow',
  opts?: { member?: string },
): HarvestResult {
  const ws = resolve(workspace)
  const who = opts?.member ? String(opts.member).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 30) : 'task'
  const warnings: string[] = []
  const merged: string[] = []
  const added: string[] = []
  const removed: string[] = []
  const conflicts: Array<{ file: string; keptIn: string }> = []
  const changes: HarvestChange[] = []

  // 影子目录现在有什么
  const nowFiles = new Set(listFiles(workdir))
  // 主目录现在有什么
  const mainFiles = new Set(listFiles(ws))

  // ── ① 新增 / 修改 ──
  for (const rel of nowFiles) {
    const srcAbs = join(workdir, rel)
    const dstAbs = join(ws, rel)
    const newFp = fingerprint(srcAbs)
    const baseFp = baseline.get(rel)
    if (baseFp === newFp) continue // 没变化

    const mainFp = mainFiles.has(rel) ? fingerprint(dstAbs) : ''
    const mainChanged = mainFp !== '' && mainFp !== baseFp
    const mainMissing = !mainFiles.has(rel)

    if (mainChanged && mainFp !== newFp) {
      // ★ 冲突：主目录被人改过且内容不同 → 保留主目录，影子另存
      const alt = `${dstAbs}.conflict-${who}`
      try {
        writeFileSync(alt, readFileSync(srcAbs))
        conflicts.push({ file: rel, keptIn: relative(ws, alt).split(sep).join('/') })
        changes.push(buildChange(rel, dstAbs, srcAbs, 'conflict'))
      } catch (e) {
        warnings.push(`冲突文件 ${rel} 另存失败：${String((e as Error)?.message ?? e).slice(0, 100)}`)
      }
      continue
    }

    try {
      changes.push(buildChange(rel, dstAbs, srcAbs, mainMissing ? 'added' : 'modified'))
      mkdirSync(dirname(dstAbs), { recursive: true })
      writeFileSync(dstAbs, readFileSync(srcAbs))
      if (mainMissing) added.push(rel)
      else merged.push(rel)
    } catch (e) {
      warnings.push(`写入 ${rel} 失败：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }

  // ── ② 删除：影子目录里没了、基线里有 → 主目录也删掉 ──
  for (const rel of baseline.keys()) {
    if (nowFiles.has(rel)) continue
    const dstAbs = join(ws, rel)
    if (!mainFiles.has(rel)) continue
    const mainFp = fingerprint(dstAbs)
    // 主目录在任务期间被人改过 → 别删（那是别人的成果）
    if (mainFp !== baseline.get(rel)) {
      conflicts.push({ file: rel, keptIn: '（主目录版本已更新，未删除）' })
      continue
    }
    try {
      changes.push(buildChange(rel, dstAbs, '', 'removed'))
      rmSync(dstAbs, { force: true })
      removed.push(rel)
    } catch (e) {
      warnings.push(`删除 ${rel} 失败：${String((e as Error)?.message ?? e).slice(0, 100)}`)
    }
  }

  return {
    mode,
    workdir,
    merged,
    added,
    removed,
    conflicts,
    warnings,
    summary: buildSummary({ merged, added, removed, conflicts, warnings, mode }),
    changes,
  }
}

/** 收割总结（给用户看的那一段） */
export function buildSummary(r: {
  merged: string[]
  added: string[]
  removed: string[]
  conflicts: Array<{ file: string; keptIn: string }>
  warnings: string[]
  mode: 'git' | 'shadow'
}): string {
  const lines: string[] = []
  lines.push(
    `隔离模式：${r.mode === 'git' ? 'git worktree（分支级隔离）' : '影子工作区（目录级隔离）'}`,
  )
  if (r.added.length) lines.push(`新增 ${r.added.length} 个：${r.added.slice(0, 8).join('、')}`)
  if (r.merged.length) lines.push(`修改 ${r.merged.length} 个：${r.merged.slice(0, 8).join('、')}`)
  if (r.removed.length) lines.push(`删除 ${r.removed.length} 个：${r.removed.slice(0, 8).join('、')}`)
  if (!r.added.length && !r.merged.length && !r.removed.length) {
    lines.push('这次没有文件层面的产出（只改了对话里的结论，或产出在影子目录之外）')
  }
  if (r.conflicts.length) {
    lines.push(`冲突 ${r.conflicts.length} 个（主目录版本已保留，未覆盖）：`)
    for (const c of r.conflicts.slice(0, 8)) lines.push(`  · ${c.file} → 另一份在 ${c.keptIn}`)
  }
  if (r.warnings.length) {
    lines.push(`注意：`)
    for (const w of r.warnings.slice(0, 5)) lines.push(`  · ${w}`)
  }
  return lines.join('\n')
}

// ═══════════════════════════════════════════════════════════════════
// 任务级 git worktree（Orca 对齐 P0，2026-12-06）
//
// 上面那套 shadow/harvest 是"工作区不是 git 仓库"时的兜底；这一段是
// **工作区是 git 仓库**时的主路径：每个任务一个真正的 `git worktree`，
// 独立分支、独立 checkout，跑完走 diff → 合并门 → 清理。
//
// 为什么不复用影子模式：影子模式靠"拍基线 + 文件指纹"判断改动，
// 并发合并只能把冲突文件另存一份；git worktree 有真实的提交、祖先关系和
// 三方合并，冲突由 git 准确指出，也不会把主工作区写成半成品。
//
// 边界（与方案一致）：
//   · 工作区不是 git 仓库根 → 抛 not-a-git-repo，由调度层降级回共享工作区；
//   · 主工作区不干净 → 默认拒绝（dirty-workspace）；显式 dirty:'stash'
//     时用 `git stash create` 做临时基线，不动工作区、不丢改动；
//   · 合并冲突 → 返回冲突文件并 `git merge --abort`，主工作区保持原样，
//     任务由调度层标 blocked，worktree 保留给人处理；
//   · 这不是安全沙箱：CLI 仍能写工作区外的绝对路径，靠审批/权限兜底。
//
// 两个实现取舍（和方案文字不同，原因写在代码里）：
//   · ignore 规则写进 `.git/info/exclude` 而不是用户受版本管理的 `.gitignore`：
//     往 `.gitignore` 追加一行会让主工作区立刻变脏，合并门的"要求干净"就得
//     为这一行开特例；exclude 是仓库本地的，效果完全一样。
//   · 合并用 `git merge --no-ff --no-commit` 而不是 `git apply --3way`：
//     冲突时能先拿到冲突文件清单再 abort，主工作区不会留下冲突标记。
// ═══════════════════════════════════════════════════════════════════

/** 一个任务的隔离工作树 */
export interface WorktreeRef {
  runId: string
  taskId: string
  /** worktree 绝对路径 */
  path: string
  /** 分支名：at/<runId 后 8 位>/<taskId 截断> */
  branch: string
  /** run 开始时的 HEAD；同轮所有 worktree 共用同一个起点 */
  baseRef: string
  /** 主工作区（git 仓库根） */
  workspace: string
  /** 建树时的非致命问题（共享目录没联接上等），由调度层写进 trace */
  warnings: string[]
}

export type WorktreeFileStatus = 'added' | 'modified' | 'removed'

export interface WorktreeFileChange {
  file: string
  status: WorktreeFileStatus
  added: number
  removed: number
}

export interface WorktreeDiff {
  files: WorktreeFileChange[]
  /** 给 review 看的补丁全文；合并时会在 worktree 里重新生成，不依赖这份 */
  patch: string
  patchTruncated: boolean
}

export interface MergeWorktreeResult {
  ok: boolean
  /** 冲突文件（相对路径）；ok=false 且为空表示是别的原因失败，看 error */
  conflicts: string[]
  /** 合并进主工作区的文件（相对路径） */
  merged: string[]
  /** 本次合并产生的提交（worktree 里的任务提交或主工作区的合并提交） */
  commit: string
  warnings: string[]
  error?: string
}

export interface DiscardWorktreeResult {
  ok: boolean
  kept: boolean
  warnings: string[]
}

export interface ListedWorktree {
  path: string
  branch: string
  runId?: string
  taskId?: string
  /** 有未提交改动（新建的 worktree 是 false） */
  dirty: boolean
  head?: string
  main: boolean
}

export type WorktreeErrorCode =
  | 'not-a-git-repo'
  | 'git-unavailable'
  | 'dirty-workspace'
  | 'base-missing'
  | 'path-exists'
  | 'worktree-missing'
  | 'worktree-failed'

/** 带错误码的失败，调度层按 code 决定降级（not-a-git-repo）还是标 blocked（dirty-workspace） */
export class WorktreeError extends Error {
  code: WorktreeErrorCode
  detail: string
  /** dirty-workspace 时带上被改动/未跟踪的文件，便于写进 trace */
  files: string[]

  constructor(code: WorktreeErrorCode, message: string, extra?: { detail?: string; files?: string[] }) {
    super(message)
    this.name = 'WorktreeError'
    this.code = code
    this.detail = extra?.detail ?? ''
    this.files = extra?.files ?? []
  }
}

export interface WorktreeOptions {
  /** run 开始时的 HEAD；不传则现取（主工作区脏时按 dirty 策略处理） */
  baseRef?: string
  /** 共享目录（相对仓库根的单层目录名），默认 node_modules,.cache */
  share?: string[]
  /** 主工作区有未提交改动时：reject=拒绝（默认）/ stash=用 git stash create 当临时基线 */
  dirty?: 'reject' | 'stash'
}

export interface MergeWorktreeOptions {
  /** 合并提交说明；默认 at: <runId>/<taskId> */
  message?: string
  /** 只合并不提交（留在暂存区），默认提交 */
  noCommit?: boolean
  /** 跳过"主工作区必须干净"的检查（不建议，排障用） */
  allowDirty?: boolean
}

export interface DiscardWorktreeOptions {
  /** 保留 worktree 供排查（失败保留由调度层的 keep 开关传进来） */
  keep?: boolean
}

interface GitRun {
  ok: boolean
  out: string
  err: string
}

/** 跑一条 git 命令；不抛错，把退出码/输出折算成结果对象 */
function runGit(cwd: string, args: string[], timeoutMs = 30_000): GitRun {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    })
    return { ok: true, out: String(out ?? ''), err: '' }
  } catch (e) {
    const err = e as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string }
    const text = (v?: string | Buffer): string => (typeof v === 'string' ? v : v ? v.toString('utf8') : '')
    return { ok: false, out: text(err.stdout), err: text(err.stderr) || String(err.message ?? '') }
  }
}

/** 工作区必须是 git 仓库根：子目录会让 worktree checkout 到仓库其他目录，行为不可预期 */
function repoRootOf(workspace: string): string {
  const ws = resolve(String(workspace ?? '').trim() || '.')
  if (!existsSync(ws)) throw new WorktreeError('not-a-git-repo', `工作区不存在：${ws}`)
  const top = runGit(ws, ['rev-parse', '--show-toplevel'], 8000)
  if (!top.ok) {
    throw new WorktreeError('not-a-git-repo', `工作区不是 git 仓库：${ws}`, { detail: top.err.trim().slice(0, 200) })
  }
  const root = resolve(top.out.trim())
  if (!samePath(root, ws)) {
    throw new WorktreeError('not-a-git-repo', `工作区是 git 仓库的子目录（仓库根：${root}）`, {
      detail: '任务级 worktree 只支持"仓库根 = 工作区"，否则 checkout 会覆盖仓库里的其他目录',
    })
  }
  return root
}

function samePath(a: string, b: string): boolean {
  const x = resolve(a)
  const y = resolve(b)
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

/** 分支/目录名只留安全字符；run 取后 8 位，task 取前 24 位（方案 5.3） */
function shortRunId(raw: string): string {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
  return clean ? clean.slice(-8) : 'run'
}

function shortTaskId(raw: string): string {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
  return clean ? clean.slice(0, 24) : 'task'
}

const MAX_WORKTREE_PATH = 120

/** 固定路径 <repo>/.agentteams/wt/<run8>/<task>；太长时给 task 加短哈希压到 120 字符内 */
function worktreePathFor(repo: string, runId: string, taskId: string): string {
  const base = join(repo, '.agentteams', 'wt', shortRunId(runId))
  let task = shortTaskId(taskId)
  let full = join(base, task)
  if (full.length > MAX_WORKTREE_PATH) {
    const hash = createHash('sha1').update(`${runId}\u0000${taskId}`).digest('hex').slice(0, 6)
    const room = Math.max(4, MAX_WORKTREE_PATH - base.length - hash.length - 2)
    task = `${task.slice(0, room)}-${hash}`
    full = join(base, task)
  }
  return full
}

/** 主工作区的未提交改动（porcelain v1 的原始行） */
function statusPorcelain(repo: string): string[] {
  const r = runGit(repo, ['status', '--porcelain', '--untracked-files=normal'], 15_000)
  if (!r.ok) throw new WorktreeError('git-unavailable', `git status 失败：${r.err.trim().slice(0, 200)}`)
  return r.out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

/**
 * 保证 `.agentteams/` 被忽略。
 *
 * 写仓库本地的 `.git/info/exclude`，不动用户的 `.gitignore`：
 * 后者是受版本管理的文件，追加一行就会让主工作区变脏，合并门不得不开特例。
 */
function ensureExcludeRule(repo: string): string[] {
  const warnings: string[] = []
  const probe = runGit(repo, ['check-ignore', '-q', '.agentteams/wt/probe'], 8000)
  if (probe.ok) return warnings
  const loc = runGit(repo, ['rev-parse', '--git-path', 'info/exclude'], 8000)
  if (!loc.ok) {
    warnings.push(`无法定位 .git/info/exclude：${loc.err.trim().slice(0, 120)}`)
    return warnings
  }
  const excludeFile = resolve(repo, loc.out.trim())
  try {
    mkdirSync(dirname(excludeFile), { recursive: true })
    const old = existsSync(excludeFile) ? readFileSync(excludeFile, 'utf8') : ''
    if (!/^\.agentteams\/?$/m.test(old)) {
      const entry = '# Agent Teams 任务隔离区（git worktree）\n.agentteams/\n'
      const next = old && !old.endsWith('\n') ? `${old}\n${entry}` : `${old}${entry}`
      writeFileSync(excludeFile, next, 'utf8')
    }
  } catch (e) {
    warnings.push(`隔离区 ignore 规则写入失败：${String((e as Error)?.message ?? e).slice(0, 120)}`)
  }
  const verify = runGit(repo, ['check-ignore', '-q', '.agentteams/wt/probe'], 8000)
  if (!verify.ok) warnings.push('隔离区没有被 git 忽略（worktree 目录会出现在主工作区 status 里）')
  return warnings
}

/**
 * 默认共享目录。
 *
 * 共享目录的环境开关解析放在 R2 的调度接线里一起做：R1 这个模块不读环境变量，
 * 免得开关只落地一半（代码读了、文档/调度还没接）。
 */
function defaultShareDirs(): string[] {
  return ['node_modules', '.cache']
}

function isIgnoredPath(repo: string, rel: string): boolean {
  return runGit(repo, ['check-ignore', '-q', '--', rel], 8000).ok
}

/**
 * 把主仓库的重目录（node_modules/.cache…）以 junction/symlink 接进 worktree。
 * 只接 **gitignored** 的目录：受版本管理的目录必须由 checkout 产生，不能指回主仓库。
 */
function linkSharedDirs(repo: string, worktreePath: string, share: string[]): string[] {
  const warnings: string[] = []
  for (const raw of share) {
    const name = String(raw ?? '').trim().replace(/[\\/]+$/, '')
    if (!name) continue
    if (/^[\\/]/.test(name) || name.includes('..') || /[\\/]/.test(name)) {
      warnings.push(`共享目录 ${name} 必须是工作区下的单层目录名，已跳过`)
      continue
    }
    const from = join(repo, name)
    if (!existsSync(from)) continue
    if (!isIgnoredPath(repo, name)) {
      warnings.push(`共享目录 ${name} 不在 git 忽略清单里，不联接（受版本管理的目录必须由 checkout 产生）`)
      continue
    }
    const to = join(worktreePath, name)
    if (existsSync(to)) continue
    try {
      symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (e) {
      warnings.push(`共享目录 ${name} 联接失败（任务内没有依赖可用）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }
  return warnings
}

function resolveBaseRef(repo: string, ref: string): string {
  const raw = String(ref ?? '').trim()
  if (!raw || raw.startsWith('-')) throw new WorktreeError('base-missing', `基线不是有效提交：${ref}`)
  const r = runGit(repo, ['rev-parse', '--verify', `${raw}^{commit}`], 8000)
  if (!r.ok) throw new WorktreeError('base-missing', `基线不是有效提交：${raw}`, { detail: r.err.trim().slice(0, 200) })
  return r.out.trim()
}

function resolveBase(repo: string, opts: WorktreeOptions): { baseRef: string; warnings: string[] } {
  const warnings: string[] = []
  if (opts.baseRef) return { baseRef: resolveBaseRef(repo, opts.baseRef), warnings }
  const dirty = statusPorcelain(repo)
  if (dirty.length) {
    if (opts.dirty === 'stash') {
      const stash = runGit(repo, ['stash', 'create'], 30_000)
      const sha = stash.out.trim()
      if (!stash.ok || !sha) {
        throw new WorktreeError('dirty-workspace', '主工作区有未提交改动，git stash create 也没能生成临时基线', {
          files: dirty.slice(0, 20),
          detail: stash.err.trim().slice(0, 200),
        })
      }
      warnings.push(`主工作区有 ${dirty.length} 处未提交改动，已用 git stash create 作为临时基线（工作区改动未动）`)
      return { baseRef: sha, warnings }
    }
    throw new WorktreeError('dirty-workspace', `主工作区有 ${dirty.length} 处未提交改动，默认拒绝建 worktree（可用 dirty:'stash' 生成临时基线）`, {
      files: dirty.slice(0, 20),
    })
  }
  const head = runGit(repo, ['rev-parse', '--verify', 'HEAD^{commit}'], 8000)
  if (!head.ok) throw new WorktreeError('base-missing', '仓库还没有任何提交，无法确定 worktree 基线', { detail: head.err.trim().slice(0, 200) })
  return { baseRef: head.out.trim(), warnings }
}

/**
 * 为一个任务准备 git worktree。
 *
 * 幂等：同一个 runId/taskId 重复调用直接复用已注册的 worktree（重试/续跑）；
 * 同名旧分支会在建树前删掉 —— 旧尝试的结果不能活到新一轮。
 */
export async function ensureWorktree(
  workspace: string,
  runId: string,
  taskId: string,
  opts: WorktreeOptions = {},
): Promise<WorktreeRef> {
  const repo = repoRootOf(workspace)
  const idRun = String(runId ?? '').trim() || 'run'
  const idTask = String(taskId ?? '').trim() || 'task'
  const branch = `at/${shortRunId(idRun)}/${shortTaskId(idTask)}`
  const path = worktreePathFor(repo, idRun, idTask)
  const warnings = ensureExcludeRule(repo)

  const existing = listWorktreesSync(repo).find((w) => samePath(w.path, path))
  if (existing) {
    if (existing.branch !== branch) {
      throw new WorktreeError('path-exists', `worktree 路径已被另一分支占用：${path}`, {
        detail: `现有分支 ${existing.branch}，期望 ${branch}`,
      })
    }
    const head = runGit(path, ['rev-parse', '--verify', 'HEAD^{commit}'], 8000)
    return {
      runId: idRun,
      taskId: idTask,
      path,
      branch,
      baseRef: opts.baseRef ? resolveBaseRef(repo, opts.baseRef) : head.ok ? head.out.trim() : '',
      workspace: repo,
      warnings,
    }
  }

  const base = resolveBase(repo, opts)
  warnings.push(...base.warnings)
  if (existsSync(path)) {
    throw new WorktreeError('path-exists', `worktree 目录已存在但不能用：${path}`, { detail: '它不是 git 注册的 worktree，请先清理' })
  }
  mkdirSync(dirname(path), { recursive: true })
  const stale = runGit(repo, ['rev-parse', '--verify', `refs/heads/${branch}`], 8000)
  if (stale.ok) runGit(repo, ['branch', '-D', branch], 15_000)
  const added = runGit(repo, ['worktree', 'add', '-b', branch, path, base.baseRef], 120_000)
  if (!added.ok) {
    throw new WorktreeError('worktree-failed', `git worktree add 失败：${added.err.trim().slice(0, 240)}`, {
      detail: `branch=${branch} base=${base.baseRef}`,
    })
  }
  warnings.push(...linkSharedDirs(repo, path, opts.share ?? defaultShareDirs()))
  return { runId: idRun, taskId: idTask, path, branch, baseRef: base.baseRef, workspace: repo, warnings }
}

/** 任务台账：worktree 相对基线改了哪些文件、补丁是什么（不清理，不改主工作区） */
export async function diffWorktree(ref: WorktreeRef, opts: { maxPatchBytes?: number } = {}): Promise<WorktreeDiff> {
  const wt = resolve(ref.path)
  if (!existsSync(wt)) throw new WorktreeError('worktree-missing', `worktree 不存在：${wt}`)
  const stage = runGit(wt, ['add', '-A'], 120_000)
  if (!stage.ok) throw new WorktreeError('git-unavailable', `git add -A 失败：${stage.err.trim().slice(0, 200)}`)
  const base = ref.baseRef || 'HEAD'
  const names = runGit(wt, ['diff', '--cached', '--name-status', '--no-renames', base], 60_000)
  const nums = runGit(wt, ['diff', '--cached', '--numstat', '--no-renames', base], 60_000)
  if (!names.ok || !nums.ok) {
    throw new WorktreeError('git-unavailable', `git diff 失败：${(names.err || nums.err).trim().slice(0, 200)}`)
  }
  const counts = new Map<string, { added: number; removed: number }>()
  for (const line of nums.out.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const file = parts.slice(2).join('\t')
    if (!file) continue
    counts.set(file, {
      added: parts[0] === '-' ? 0 : Number(parts[0]) || 0,
      removed: parts[1] === '-' ? 0 : Number(parts[1]) || 0,
    })
  }
  const files: WorktreeFileChange[] = []
  for (const line of names.out.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const file = parts.slice(1).join('\t')
    if (!file) continue
    const code = parts[0] ?? ''
    const status: WorktreeFileStatus = code.startsWith('A') ? 'added' : code.startsWith('D') ? 'removed' : 'modified'
    const c = counts.get(file) ?? { added: 0, removed: 0 }
    files.push({ file, status, added: c.added, removed: c.removed })
  }
  files.sort((a, b) => a.file.localeCompare(b.file))
  const patchRun = runGit(wt, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames', '--binary', base], 60_000)
  let patch = patchRun.ok ? patchRun.out : ''
  const cap = Math.max(1024, opts.maxPatchBytes ?? 2 * 1024 * 1024)
  let patchTruncated = false
  if (patch.length > cap) {
    patch = `${patch.slice(0, cap)}\n…（patch 已截断；合并时会在 worktree 里重新生成）\n`
    patchTruncated = true
  }
  return { files, patch, patchTruncated }
}

function commitArgs(message: string): string[] {
  return ['-c', 'user.name=Agent Teams', '-c', 'user.email=agentteams@local', 'commit', '-m', message, '--no-verify', '--no-gpg-sign']
}

/**
 * 把 worktree 的产出合回主工作区。
 *
 * 流程：worktree 里 add -A → 提交 → 主工作区 merge --no-ff --no-commit → 提交合并。
 * 冲突时不自动解决：收集冲突文件后 `merge --abort`，主工作区保持原样，worktree 保留。
 */
export async function mergeWorktree(ref: WorktreeRef, opts: MergeWorktreeOptions = {}): Promise<MergeWorktreeResult> {
  const repo = repoRootOf(ref.workspace || resolve(ref.path, '..', '..', '..', '..'))
  if (!existsSync(ref.path)) throw new WorktreeError('worktree-missing', `worktree 不存在：${ref.path}`)
  const changes = await diffWorktree(ref)
  const warnings: string[] = []
  if (!changes.files.length) return { ok: true, conflicts: [], merged: [], commit: '', warnings }

  const message = opts.message ?? `at: ${ref.runId}/${ref.taskId}`
  // 重试/二次合并时工作树可能已经提交过（比如上次是主工作区脏被拒）：
  // 工作区干净就直接复用 HEAD，避免 "nothing to commit" 把重试卡死。
  const wtDirty = runGit(ref.path, ['status', '--porcelain'], 15_000)
  let sha = ''
  if (wtDirty.ok && wtDirty.out.trim() === '') {
    const head = runGit(ref.path, ['rev-parse', 'HEAD'], 8000)
    sha = head.ok ? head.out.trim() : ''
  } else {
    const committed = runGit(ref.path, commitArgs(message), 60_000)
    if (!committed.ok) {
      return { ok: false, conflicts: [], merged: [], commit: '', warnings, error: `worktree-commit-failed：${committed.err.trim().slice(0, 200)}` }
    }
    const shaRun = runGit(ref.path, ['rev-parse', 'HEAD'], 8000)
    sha = shaRun.ok ? shaRun.out.trim() : ''
  }
  if (!sha) return { ok: false, conflicts: [], merged: [], commit: '', warnings, error: 'worktree-commit-failed：拿不到提交号' }

  if (!opts.allowDirty) {
    const dirty = statusPorcelain(repo).filter((line) => {
      const file = line.slice(3).trim()
      return !file.startsWith('.agentteams/') && !file.startsWith('.agentteams\\')
    })
    if (dirty.length) {
      return { ok: false, conflicts: [], merged: [], commit: sha, warnings, error: `workspace-dirty：主工作区有 ${dirty.length} 处未提交改动，先处理再合并` }
    }
  }

  const merged = runGit(repo, ['-c', 'user.name=Agent Teams', '-c', 'user.email=agentteams@local', 'merge', '--no-ff', '--no-commit', sha], 120_000)
  if (!merged.ok) {
    const unmerged = runGit(repo, ['diff', '--name-only', '--diff-filter=U'], 15_000)
    const conflicts = unmerged.ok ? unmerged.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : []
    const abort = runGit(repo, ['merge', '--abort'], 30_000)
    if (!abort.ok) warnings.push(`merge --abort 失败，主工作区可能停在合并中：${abort.err.trim().slice(0, 120)}`)
    return {
      ok: false,
      conflicts,
      merged: [],
      commit: sha,
      warnings,
      error: conflicts.length
        ? `conflict：${conflicts.length} 个文件冲突（已 abort，主工作区保持原样）`
        : `merge-failed：${merged.err.trim().slice(0, 240)}`,
    }
  }

  const staged = runGit(repo, ['diff', '--cached', '--name-only', 'HEAD'], 15_000)
  const mergedFiles = staged.ok ? staged.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : []
  if (opts.noCommit) return { ok: true, conflicts: [], merged: mergedFiles, commit: '', warnings }

  const final = runGit(repo, commitArgs(`merge: ${message}`), 60_000)
  if (!final.ok) {
    warnings.push(`合并已暂存但提交失败：${final.err.trim().slice(0, 160)}`)
    return { ok: false, conflicts: [], merged: mergedFiles, commit: '', warnings, error: 'merge-commit-failed' }
  }
  const head = runGit(repo, ['rev-parse', 'HEAD'], 8000)
  return { ok: true, conflicts: [], merged: mergedFiles, commit: head.ok ? head.out.trim() : sha, warnings }
}

/** 丢弃 worktree + 分支；keep=true 时原样保留（失败保留由 R2 的调度开关决定） */
export async function discardWorktree(ref: WorktreeRef, opts: DiscardWorktreeOptions = {}): Promise<DiscardWorktreeResult> {
  if (opts.keep) return { ok: true, kept: true, warnings: [] }
  const repo = repoRootOf(ref.workspace || resolve(ref.path, '..', '..', '..', '..'))
  const warnings: string[] = []
  const abs = resolve(ref.path)
  if (existsSync(abs)) {
    const removed = runGit(repo, ['worktree', 'remove', '--force', abs], 60_000)
    if (!removed.ok) {
      warnings.push(`git worktree remove 失败：${removed.err.trim().slice(0, 160)}`)
      try {
        rmSync(abs, { recursive: true, force: true })
      } catch (e) {
        warnings.push(`目录也删不掉：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
  }
  const branch = runGit(repo, ['branch', '-D', ref.branch], 15_000)
  if (!branch.ok && !/not found/i.test(branch.err)) warnings.push(`分支删除失败：${branch.err.trim().slice(0, 160)}`)
  runGit(repo, ['worktree', 'prune'], 30_000)
  return { ok: !existsSync(abs), kept: false, warnings }
}

/** 列出仓库里所有 worktree（含主工作区），带任务归属和 dirty 状态 */
export async function listWorktrees(workspace: string): Promise<ListedWorktree[]> {
  return listWorktreesSync(repoRootOf(workspace))
}

/**
 * 从一个**遗留 worktree 目录**恢复出合并门要的 ref（R6）。
 *
 * 进程重启后 Outcome 已经不在内存里，合并门只剩目录和分支；baseRef 用
 * `git merge-base HEAD <branch>` 反推（任务第一次提交的父提交）。
 */
export async function worktreeRefFromPath(workspace: string, worktreePath: string, branch: string): Promise<WorktreeRef> {
  const repo = repoRootOf(workspace)
  const b = String(branch ?? '').trim()
  if (!b) throw new WorktreeError('base-missing', '缺少 worktree 分支')
  const base = runGit(repo, ['merge-base', 'HEAD', b], 15_000)
  if (!base.ok) throw new WorktreeError('base-missing', `无法从分支反推基线：${b}`, { detail: base.err.trim().slice(0, 200) })
  const parts = b.replace(/^refs\/heads\//, '').split('/')
  return {
    runId: parts[0] === 'at' ? parts[1] ?? '' : '',
    taskId: parts[0] === 'at' ? parts.slice(2).join('/') : '',
    path: resolve(worktreePath),
    branch: b.replace(/^refs\/heads\//, ''),
    baseRef: base.out.trim(),
    workspace: repo,
    warnings: [],
  }
}

export interface WorktreeGcResult {
  removed: string[]
  warnings: string[]
}

/**
 * 清理过期 worktree（R6）。
 *
 * 只清 `.agentteams/wt/` 下、带 `at/` 分支的受管工作树：
 *   · 目录修改时间早于 maxAgeMs（默认 7 天）→ remove --force + branch -D；
 *   · 目录已不存在但 git 还登记着的 → prune；
 *   · 主工作区永远不动。
 */
export async function gcWorktrees(
  workspace: string,
  opts: { maxAgeMs?: number; now?: number } = {},
): Promise<WorktreeGcResult> {
  const repo = repoRootOf(workspace)
  const maxAge = Math.max(60_000, Number(opts.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000))
  const now = Number(opts.now ?? Date.now())
  const removed: string[] = []
  const warnings: string[] = []
  for (const wt of listWorktreesSync(repo)) {
    if (wt.main || !wt.taskId) continue
    let mtime = 0
    try {
      mtime = statSync(wt.path).mtimeMs
    } catch {
      /* 目录没了：交给下面的 prune */
    }
    if (mtime && now - mtime < maxAge) continue
    const r = await discardWorktree(
      {
        runId: wt.runId ?? '',
        taskId: wt.taskId,
        path: wt.path,
        branch: wt.branch,
        baseRef: 'HEAD',
        workspace: repo,
        warnings: [],
      },
      { keep: false },
    )
    if (r.ok) removed.push(wt.path)
    for (const w of r.warnings) warnings.push(w)
  }
  runGit(repo, ['worktree', 'prune'], 30_000)
  return { removed, warnings }
}

function listWorktreesSync(repo: string): ListedWorktree[] {
  const r = runGit(repo, ['worktree', 'list', '--porcelain'], 15_000)
  if (!r.ok) throw new WorktreeError('not-a-git-repo', `git worktree list 失败：${r.err.trim().slice(0, 200)}`)
  const out: ListedWorktree[] = []
  for (const block of r.out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean)
    if (!lines.length) continue
    let path = ''
    let head = ''
    let branch = ''
    let detached = false
    for (const line of lines) {
      if (line.startsWith('worktree ')) path = line.slice(9).trim()
      else if (line.startsWith('HEAD ')) head = line.slice(5).trim()
      else if (line.startsWith('branch ')) branch = line.slice(7).trim().replace(/^refs\/heads\//, '')
      else if (line === 'detached') detached = true
    }
    if (!path) continue
    const abs = resolve(path)
    let runId: string | undefined
    let taskId: string | undefined
    const parts = branch.split('/')
    if (!detached && parts[0] === 'at' && parts.length >= 3) {
      runId = parts[1]
      taskId = parts.slice(2).join('/')
    }
    let dirty = false
    if (existsSync(abs)) {
      const st = runGit(abs, ['status', '--porcelain'], 15_000)
      dirty = st.ok && st.out.trim().length > 0
    }
    out.push({ path: abs, branch, runId, taskId, dirty, head, main: samePath(abs, repo) })
  }
  return out
}
