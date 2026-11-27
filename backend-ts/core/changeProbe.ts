/**
 * 变更探针（ChangeProbe，2026-11-27）
 *
 * 验收门以前靠 `snapshotWorkspace()`：mtime+size 快照、**深度写死 4 层**。
 * 三个真实问题：
 *   ① `backend/src/main/java/com/x/Foo.java` 是第 6 层 —— 改了也看不见（Java 项目必踩）；
 *   ② 只比 mtime：同一个 Git 提交里被 checkout 出来的文件、被脚本整文件重写的文件、
 *     `touch` 出来的文件，都可能是"内容没变但 mtime 变了"（虚报）；
 *   ③ 全量递归 + 固定深度：大仓慢，深目录又漏。
 *
 * 现在换成"按工作区自动选策略"的探针，深度不再是产品参数：
 *   1. **有 .git**：`git status --porcelain -z` + `git diff --name-status -z`。
 *      任意深度、自带忽略规则、最快，外部脚本/格式化工具改的也能看到。
 *   2. **没有 git、但工具写过文件**：任务级写账本（write/edit/apply_patch 记录 path+version）。
 *      不扫盘，按文件记录（和 DSH 的 fs/observed 思路一致）。
 *   3. **没有 git、也没走工具**（纯 shell 副作用）：内容哈希清单。
 *      `.agentteams/state/manifest-<hash>.json`，遍历不设固定深度（64 层只是防环上限），
 *      跳过 node_modules/.git/target/dist/.cache，比较 sha256 而不是 mtime。
 *
 * 边界：
 *   · 探针是**任务级基线**：`openChangeProbe()` 在读任务开始前调用一次（拍基线），
 *     任务结束后调 `changedFiles()` 问"这段时间到底变了什么"。
 *   · 同一任务 id 的 manifest 基线会落盘复用（进程崩溃后续跑同一任务不必重拍）。
 *   · 极端大仓可以在 `.agentteams/config.json` 里配 `scan.ignoreGlobs`；
 *     不再有 depth 参数 —— 想少扫就只能加忽略规则。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { SKIP_DIRS } from './ignoreDirs.ts'
import { walkFiles } from './walk.ts'

export type ChangeProbeKind = 'git' | 'ledger' | 'manifest'

export interface ChangeProbe {
  /**
   * 下一次 `changedFiles()` 会用哪条路（有写账本的非 git 工作区会从 manifest 切到 ledger）。
   * 只用于日志/证据展示，调度逻辑不应依赖它。
   */
  readonly kind: ChangeProbeKind
  /** 任务开始后真正变化的文件（工作区相对路径，posix 分隔符，已排序去重） */
  changedFiles(): Promise<string[]>
  hasChanges(): Promise<boolean>
}

export interface ChangeProbeOptions {
  /**
   * 任务级写账本：非 git 工作区里，只要有记录就**不扫盘**。
   * git 工作区始终以 git 为准（它比账本更全：外部脚本写的也能看到）。
   */
  taskWrites?: () => string[]
  /** 任务 id：写进 manifest 文件头，同一任务续跑时复用这份基线 */
  taskId?: string
  /** 覆盖 `scan.ignoreGlobs`（默认读工作区 `.agentteams/config.json`） */
  ignoreGlobs?: string[]
}

/** 遍历安全上限：只防符号链接/异常目录成环，不是"产品深度参数" */
const MAX_WALK_DEPTH = 64
/** 单文件哈希上限：更大的文件（镜像/压缩包）退化成 size+mtime 指纹，避免读几个 GB */
const MAX_HASH_BYTES = 16 * 1024 * 1024
/** 探针自己的状态目录：写清单本身不能算"任务改了文件" */
const PROBE_STATE_DIR = '.agentteams'

// ── 通用小工具 ──────────────────────────────────────────────────
function toPosix(p: string): string {
  return String(p ?? '').replace(/\\/g, '/')
}

function normalizeRel(p: string): string {
  return toPosix(p).replace(/^\.\//, '').replace(/^\/+/, '')
}

function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex')
}

function dedupeSorted(paths: Iterable<string>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    const rel = normalizeRel(raw)
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    out.push(rel)
  }
  return out.sort()
}

// ── 配置：scan.ignoreGlobs ───────────────────────────────────────
function readScanConfig(workspace: string): string[] {
  try {
    const p = join(workspace, PROBE_STATE_DIR, 'config.json')
    if (!existsSync(p)) return []
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
    const scan = (raw?.scan ?? {}) as Record<string, unknown>
    const list = Array.isArray(scan.ignoreGlobs) ? scan.ignoreGlobs : []
    return list.map((x) => String(x ?? '').trim()).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 极简 glob：`*` 单段、`**` 任意段、`?` 单字符。
 * 不带 `/` 的模式按"任意层的文件名"匹配（`*.log` 能命中 `logs/a.log`），
 * 带 `/` 的按工作区相对路径整段匹配（`vendor/**`）。
 */
function globToRegExp(pattern: string): RegExp {
  const pat = toPosix(pattern).replace(/^\.\//, '')
  const body = globBody(pat)
  return new RegExp(pat.includes('/') ? `^${body}$` : `^(?:.*/)?${body}$`)
}

function globBody(pat: string): string {
  let out = ''
  for (let i = 0; i < pat.length; i += 1) {
    const ch = pat[i]
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        // `**/` 吃掉任意层（含 0 层）；`**` 结尾就是任意字符
        if (pat[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if (ch === '/') {
      out += '/'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return out
}

function matchesAnyGlob(rel: string, globs: string[]): boolean {
  for (const g of globs) {
    try {
      if (globToRegExp(g).test(rel)) return true
      // `vendor/` / `vendor` 这种目录写法：目录本身和里面所有文件都算命中
      if (rel === toPosix(g).replace(/\/+$/, '') || rel.startsWith(toPosix(g).replace(/\/+$/, '') + '/')) {
        return true
      }
    } catch {
      /* 写坏的 glob 当它不存在，不能让探针整轮失败 */
    }
  }
  return false
}

// ── 策略 1：git ─────────────────────────────────────────────────
function git(workspace: string, args: string[]): string {
  return execFileSync('git', ['-C', workspace, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function gitRoot(workspace: string): string {
  try {
    const root = git(workspace, ['rev-parse', '--show-toplevel']).trim()
    return root ? resolve(root) : ''
  } catch {
    return ''
  }
}

/** 工作区相对路径前缀（仓库根 == 工作区时为空串） */
function prefixUnder(root: string, workspace: string): string {
  const rel = toPosix(relative(root, workspace)).replace(/\/+$/, '')
  return rel === '.' || rel === '' ? '' : rel
}

function addGitPath(out: Set<string>, raw: string, prefix: string): void {
  const norm = normalizeRel(raw)
  if (!norm) return
  if (prefix) {
    if (norm === prefix) return
    if (!norm.startsWith(prefix + '/')) return
    out.add(norm.slice(prefix.length + 1))
    return
  }
  out.add(norm)
}

/**
 * 当前工作区里"和 HEAD / 索引不一致"的文件（含未跟踪文件）。
 * 路径统一成工作区相对路径；`.agentteams/` 自己的状态不参与（清单/报告是系统写的）。
 */
function listGitChanges(workspace: string, root: string): string[] {
  const prefix = prefixUnder(root, workspace)
  const pathspec = prefix ? ['--', prefix] : []
  const out = new Set<string>()
  const status = (() => {
    try {
      return git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', ...pathspec])
    } catch {
      return ''
    }
  })()
  const parts = status.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i]
    if (!rec) continue
    const xy = rec.slice(0, 2)
    const path = rec.slice(3)
    // 重命名/复制：下一条记录是原路径，跳过
    if (xy[0] === 'R' || xy[0] === 'C') i += 1
    addGitPath(out, path, prefix)
  }
  // 已跟踪文件的改动（staged + unstaged 一次拿全；HEAD 不存在时退回索引/工作区两次）
  let headOk = true
  try {
    const raw = git(root, ['diff', '--name-status', '-z', 'HEAD', ...pathspec])
    addNameStatus(out, raw, prefix)
  } catch {
    headOk = false
  }
  if (!headOk) {
    for (const args of [
      ['diff', '--name-status', '-z', '--cached', ...pathspec],
      ['diff', '--name-status', '-z', ...pathspec],
    ]) {
      try {
        addNameStatus(out, git(root, args), prefix)
      } catch {
        /* 空仓库 / 索引损坏：status 已经能覆盖大部分情况 */
      }
    }
  }
  return [...out].filter((p) => !p.startsWith(`${PROBE_STATE_DIR}/`))
}

function addNameStatus(out: Set<string>, raw: string, prefix: string): void {
  const fields = raw.split('\0')
  for (let i = 0; i < fields.length; i += 1) {
    const st = fields[i]
    if (!st) continue
    if (st[0] === 'R' || st[0] === 'C') {
      addGitPath(out, fields[i + 1] ?? '', prefix)
      addGitPath(out, fields[i + 2] ?? '', prefix)
      i += 2
    } else {
      addGitPath(out, fields[i + 1] ?? '', prefix)
      i += 1
    }
  }
}

// ── 策略 3：内容哈希清单 ─────────────────────────────────────────
function manifestPath(workspace: string): string {
  const key = sha256(toPosix(resolve(workspace)).toLowerCase()).slice(0, 12)
  return join(workspace, PROBE_STATE_DIR, 'state', `manifest-${key}.json`)
}

function fileHash(abs: string): string {
  try {
    const st = statSync(abs)
    if (!st.isFile()) return ''
    if (st.size > MAX_HASH_BYTES) return `big:${st.size}:${Math.round(st.mtimeMs)}`
    return sha256(readFileSync(abs))
  } catch {
    // 刚好被删 / 无权限：这一轮当它不存在（下次扫描自然消失）
    return ''
  }
}

function collectManifest(workspace: string, ignoreGlobs: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const skip = new Set<string>([...SKIP_DIRS, PROBE_STATE_DIR])
  walkFiles(workspace, {
    skip,
    depth: MAX_WALK_DEPTH,
    onFile: (abs) => {
      const rel = normalizeRel(relative(workspace, abs))
      if (!rel || matchesAnyGlob(rel, ignoreGlobs)) return
      const hash = fileHash(abs)
      if (hash) out.set(rel, hash)
    },
  })
  return out
}

function diffManifest(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = []
  for (const [rel, hash] of after) if (before.get(rel) !== hash) changed.push(rel)
  for (const rel of before.keys()) if (!after.has(rel)) changed.push(rel)
  return dedupeSorted(changed)
}

function saveManifest(workspace: string, files: Map<string, string>, taskId: string): void {
  try {
    const p = manifestPath(workspace)
    mkdirSync(join(workspace, PROBE_STATE_DIR, 'state'), { recursive: true })
    const body = JSON.stringify({
      version: 1,
      workspace: resolve(workspace),
      taskId: taskId || '',
      createdAt: new Date().toISOString(),
      files: Object.fromEntries(files),
    })
    writeFileSync(p, body, 'utf8')
  } catch {
    /* 清单只是加速/续跑复用；写不进去不影响本次探针 */
  }
}

function loadManifest(workspace: string, taskId: string): Map<string, string> | null {
  if (!taskId) return null
  try {
    const raw = JSON.parse(readFileSync(manifestPath(workspace), 'utf8')) as Record<string, unknown>
    if (String(raw?.taskId ?? '') !== taskId) return null
    const files = raw?.files
    if (!files || typeof files !== 'object') return null
    const out = new Map<string, string>()
    for (const [rel, hash] of Object.entries(files as Record<string, unknown>)) {
      const k = normalizeRel(rel)
      if (k) out.set(k, String(hash ?? ''))
    }
    return out
  } catch {
    return null
  }
}

// ── 对外：选策略 + 拍基线 ───────────────────────────────────────
/**
 * 给一个工作区选探针并**立刻拍基线**（任务开始前调用）。
 *
 * 优先级：git → 写账本（读的时候才知道有没有记录）→ 内容哈希清单。
 * 没有 git 时一定会先扫一遍清单：不扫就没有"任务开始前"的基准，
 * 后面 shell 产生的副作用就无从判断。想少扫请配 `scan.ignoreGlobs`。
 */
export function openChangeProbe(workspace: string, opts: ChangeProbeOptions = {}): ChangeProbe {
  const ws = resolve(workspace)
  const readWrites = (): string[] => {
    try {
      return dedupeSorted(opts.taskWrites?.() ?? [])
    } catch {
      return []
    }
  }

  let baseKind: 'git' | 'manifest' = 'manifest'
  /** 基线的"快照函数"：调用时重新读当前状态，和基线比对 */
  let snapshot: (() => string[]) | null = null

  const root = existsSync(join(ws, '.git')) ? gitRoot(ws) : ''
  if (root) {
    baseKind = 'git'
    const baseline = new Set(listGitChanges(ws, root))
    snapshot = () => listGitChanges(ws, root).filter((p) => !baseline.has(p))
  } else {
    const ignoreGlobs = [...(opts.ignoreGlobs ?? readScanConfig(ws))]
    const taskId = String(opts.taskId ?? '')
    const baseline = loadManifest(ws, taskId) ?? collectManifest(ws, ignoreGlobs)
    saveManifest(ws, baseline, taskId)
    snapshot = () => diffManifest(baseline, collectManifest(ws, ignoreGlobs))
  }

  const changedFiles = async (): Promise<string[]> => {
    // git 工作区：git 比账本更全（外部脚本改的也能看到），永远用 git
    if (baseKind === 'git') return snapshot ? snapshot() : []
    // 非 git：工具写过文件就先信账本 —— 不扫盘，也天然支持任意深度
    const writes = readWrites()
    if (writes.length) return writes
    return snapshot ? dedupeSorted(snapshot()) : []
  }

  return {
    get kind(): ChangeProbeKind {
      if (baseKind === 'git') return 'git'
      return readWrites().length ? 'ledger' : 'manifest'
    },
    changedFiles,
    async hasChanges(): Promise<boolean> {
      return (await changedFiles()).length > 0
    },
  }
}
