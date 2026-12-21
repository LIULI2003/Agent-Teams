/**
 * 计划审批的工作区有效性判断。
 *
 * 计划卡生成后，只有**项目内容**变化才需要作废重规划：
 *   · 源码、配置、文档、锁文件等发生变化 → 旧计划可能已过期；
 *   · Agent Teams 自己的 AGENTS.md / .agentctx / .agentteams、构建产物、
 *     日志、数据库、缓存发生变化 → 不代表用户项目变了。
 *
 * 这层必须由所有团队共用，不能依赖某个工作区的路径、成员数或运行状态。
 * 否则一个团队里的后台数据库写入会让另一个团队刚弹出的计划卡也“过期”。
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

/**
 * 指纹版本前缀。
 *
 * 旧版本只保存 16 位裸 hash，算法没有版本标记。新版本必须识别这种历史值，
 * 否则升级后所有已经弹出的计划卡都会被误判成“已变化”。
 */
export const PLAN_WORKSPACE_HASH_PREFIX = 'pw2:'

const SKIP_DIRS = new Set([
  '.agentctx',
  '.agentteams',
  '.cache',
  '.git',
  '.gradle',
  '.idea',
  '.mvn',
  '.next',
  '.nuxt',
  '.npm-cache',
  '.parcel-cache',
  '.pnpm-store',
  '.turbo',
  '.venv',
  '.vscode',
  '.yarn',
  '__pycache__',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'playwright-report',
  'target',
  'temp',
  'test-results',
  'tmp',
  'venv',
])

const SKIP_FILES = new Set([
  '.DS_Store',
  '.read-manifest',
  'AGENTS.md',
  'Thumbs.db',
])

const SKIP_FILE_RE =
  /(?:\.(?:bak|db|db-shm|db-wal|log|mv\.db|pid|swp|temp|tmp)|~)$/i
const SKIP_RELATIVE_RE = /(?:^|\/)tests\/last-run\.(?:json|log)$/i

const MAX_FILES = 12000
const MAX_DEPTH = 16
const MAX_INLINE_BYTES = 512 * 1024
const MAX_TOTAL_INLINE_BYTES = 64 * 1024 * 1024

function slash(p: string): string {
  return String(p ?? '').replace(/\\/g, '/')
}

function shouldSkipFile(rel: string): boolean {
  const name = rel.split('/').pop() || ''
  return SKIP_FILES.has(name) || SKIP_FILE_RE.test(name) || SKIP_RELATIVE_RE.test(rel)
}

/**
 * 生成计划评审用的工作区指纹。
 *
 * 返回 `pw2:<sha256>`。即使目录里只有脚手架文件，也会返回根路径的稳定指纹，
 * 而不是空串；空串会让后续新出现的项目文件完全绕过过期检查。
 */
export function workspacePlanFingerprint(workspace: string): string {
  const root = resolve(String(workspace ?? '').trim() || '.')
  const h = createHash('sha256')
  h.update(`root\0${slash(process.platform === 'win32' ? root.toLowerCase() : root)}\0`)
  let count = 0
  let inlinedBytes = 0

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || count >= MAX_FILES) return
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (count >= MAX_FILES) return
      const full = join(dir, name)
      let st
      try {
        st = lstatSync(full)
      } catch {
        continue
      }
      // 不跟随符号链接，避免工作区之外的文件影响判断或形成环。
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        walk(full, depth + 1)
        continue
      }
      if (!st.isFile()) continue
      const rel = slash(relative(root, full))
      if (!rel || shouldSkipFile(rel)) continue

      const contentHashed =
        st.size <= MAX_INLINE_BYTES && inlinedBytes + st.size <= MAX_TOTAL_INLINE_BYTES
      if (contentHashed) {
        try {
          const buf = readFileSync(full)
          const digest = createHash('sha256').update(buf).digest('hex')
          h.update(`${rel}\0${st.size}\0${digest}\0`)
          inlinedBytes += buf.length
          count += 1
          continue
        } catch {
          // 读不到内容时退回 stat 指纹，不中断整棵树。
        }
      }
      h.update(`${rel}\0${st.size}\0${Math.trunc(st.mtimeMs)}\0`)
      count += 1
    }
  }

  walk(root, 1)
  return `${PLAN_WORKSPACE_HASH_PREFIX}${h.digest('hex').slice(0, 24)}`
}

/**
 * 判断一份已批准计划是否真的因项目文件变化而过期。
 *
 * 两个值必须都是当前版本的指纹才比较；旧库里没有版本前缀的裸 hash 视为
 * “历史算法不可比较”，直接放行，保证升级后已经弹出的计划卡仍可执行。
 */
export function planReviewWorkspaceChanged(expected: string, current: string): boolean {
  const a = String(expected ?? '')
  const b = String(current ?? '')
  if (!a || !b) return false
  if (!a.startsWith(PLAN_WORKSPACE_HASH_PREFIX) || !b.startsWith(PLAN_WORKSPACE_HASH_PREFIX)) {
    return false
  }
  return a !== b
}
