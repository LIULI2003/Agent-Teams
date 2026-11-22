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

import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

/** 不进影子目录的目录（重且只读，复制一遍要几分钟几个 G） */
const HEAVY_DIRS = new Set([
  'node_modules',
  '.git',
  '.m2',
  '.npm-cache',
  '.pnpm-store',
  '.pnpm',
  'dist',
  'build',
  'target',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.gradle',
  '.idea',
  '.vscode',
  'test-results',
  'playwright-report',
  '.agentctx',
])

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

/** 递归列出目录下的所有文件（相对路径，跳过重目录） */
export function listFiles(root: string, skip: Set<string> = HEAVY_DIRS, depth = 8): string[] {
  const out: string[] = []
  const walk = (dir: string, level: number): void => {
    if (level > depth) return
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
        name: string
        isDirectory(): boolean
      }>
    } catch {
      return
    }
    for (const e of entries) {
      if (skip.has(e.name)) continue
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        walk(abs, level + 1)
        continue
      }
      out.push(relative(root, abs).split(sep).join('/'))
    }
  }
  walk(root, 0)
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

/** 工作区是不是 git 仓库 */
export function isGitRepo(workspace: string): boolean {
  return !!gitTopLevel(workspace)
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
