/**
 * 审批流（2026-11-22）
 *
 * 解决什么问题：`modes.ts` 的规划/只读模式是"整轮"级别的约束（干脆不给写工具），
 * 但正常干活时也可能出现**单条**危险操作 —— `Remove-Item -Recurse`、`git reset --hard`、
 * `DROP TABLE`、改 `package.json` 里的构建脚本。这些不该让模型自己决定。
 *
 * 设计：
 *   · 判定放在**工具执行前**（`runAgent` 里），不是提示词约束
 *   · 判定分两档：
 *       高危（destructive）—— 删目录 / 重置仓库 / 删表 / 关机：默认**必须**确认
 *       敏感（sensitive）  —— 改构建清单 / .env / 部署脚本：可配置为自动放行
 *   · `ApprovalGate` 由调用方提供（server.ts 接前端的闸门 / 测试用内存实现），
 *     engine 本身不知道"怎么问人"
 *   · **gate 抛异常/超时一律按拒绝处理**（安全默认值）
 *
 * 和 DSH 的对应关系：DSH 有 `@deepseek-ai/dsh-user-approval` 插件 +
 * `approvalRequests` 选项。它也是"工具执行前问一次"，语义一致。
 */

import { isAbsolute as pathIsAbsolute, relative as pathRelative, resolve as pathResolve } from 'node:path'

export type RiskLevel = 'safe' | 'sensitive' | 'destructive'

export interface RiskVerdict {
  level: RiskLevel
  /** 为什么判危险（会展示给用户，要具体） */
  reason: string
  /** 命中的片段（诊断用） */
  hit?: string
}

export interface ApprovalRequest {
  tool: string
  args: Record<string, unknown>
  verdict: RiskVerdict
  /** 当前成员名（谁在申请） */
  agent?: string
}

/**
 * 审批闸门。返回 true = 放行，false = 拒绝。
 *
 * 约定：**任何异常都视为拒绝**（调用方会在 runAgent 里 try/catch）。
 * 实现方可以阻塞（等用户点按钮）也可以立即判定（测试用）。
 */
export interface ApprovalGate {
  ask(req: ApprovalRequest): Promise<boolean>
}

// ── 危险判定 ───────────────────────────────────────────────────────────

/** 高危：破坏性的文件系统 / 仓库 / 数据库 / 电源操作 */
const DESTRUCTIVE: Array<{ re: RegExp; why: string }> = [
  { re: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+/i, why: '递归/强制删除' },
  { re: /Remove-Item[^\n]*-Recurse/i, why: '递归删除目录' },
  { re: /\bdel\s+\/[fsq]/i, why: '强制删除文件' },
  { re: /\brmdir\s+\/s/i, why: '递归删除目录' },
  { re: /\bformat\s+[a-z]:/i, why: '格式化磁盘' },
  { re: /\bgit\s+reset\s+--hard\b/i, why: '硬重置会丢弃未提交改动' },
  { re: /\bgit\s+clean\s+-[a-zA-Z]*[fdx]/i, why: '清理未跟踪文件' },
  { re: /\bgit\s+push\s+[^\n]*--force\b/i, why: '强制推送会覆盖远端历史' },
  { re: /\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i, why: '删除数据库对象' },
  { re: /\bTRUNCATE\s+TABLE\b/i, why: '清空表数据' },
  { re: /\bshutdown\b|\bStop-Computer\b|\breboot\b/i, why: '关机/重启' },
  { re: /\bchmod\s+777\b/i, why: '把权限开到 777' },
  { re: /\bcurl[^\n]*\|\s*(ba)?sh\b/i, why: '下载脚本直接执行' },
]

/** 敏感：改构建/依赖清单、环境变量、部署脚本 —— 不一定要确认，但值得留意 */
const SENSITIVE: Array<{ re: RegExp; why: string }> = [
  { re: /\b(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)\b/i, why: '改动依赖清单' },
  { re: /\b(pom\.xml|build\.gradle(\.kts)?)\b/i, why: '改动构建配置' },
  { re: /(^|[\s\\/])\.env(\.[a-z]+)?\b/i, why: '改动环境变量文件' },
  { re: /\bDockerfile\b|docker-compose\.ya?ml/i, why: '改动部署配置' },
  { re: /\.github[\\/]workflows/i, why: '改动 CI 配置' },
  { re: /\bnpm\s+(install|i|add)\b|\bpnpm\s+add\b|\byarn\s+add\b/i, why: '安装依赖（会改锁文件）' },
]

/** 只读工具永远安全（哪怕参数里带奇怪字样） */
const ALWAYS_SAFE = new Set(['read', 'glob', 'grep', 'board_list', 'mail_read', 'ask_coordinator', 'exit_plan_mode'])

/** 把参数里所有字符串摊平（判定要看命令文本） */
function flattenStrings(v: unknown, out: string[], depth = 0): void {
  if (depth > 4 || v === null || v === undefined) return
  if (typeof v === 'string') {
    out.push(v)
    return
  }
  if (Array.isArray(v)) {
    for (const x of v) flattenStrings(x, out, depth + 1)
    return
  }
  if (typeof v === 'object') {
    for (const x of Object.values(v as Record<string, unknown>)) flattenStrings(x, out, depth + 1)
  }
}

/**
 * 判定一次工具调用有多危险。
 *
 * 纯函数、不联网、可单测。
 *
 * `opts.root`（2026-11-25 加）：agent 的工作区根目录。传了就会额外做**路径判定** ——
 * 之前只看命令字符串，所以 `write ../Release/data/agentteams.db` 这种"写到工作区外
 * 甚至写到应用数据库"的操作会被判成 safe，一路放行。
 */
export function assessRisk(
  toolName: string,
  args: Record<string, unknown>,
  opts?: { root?: string },
): RiskVerdict {
  const name = String(toolName ?? '')
  // ① 读类工具：读工作区外 / 应用数据目录 → sensitive（2026-11-25 补）
  //    背景：chatCwd() 的注释写着"不能读项目文件"，但读取类工具原来没有任何路径限制 ——
  //    注释和实际行为不一致。这里把它变成"会问你一声"，而不是静默放行。
  const readRisk = assessReadPath(name, args, opts?.root)
  if (readRisk) return readRisk
  // 只读工具永远 safe
  if (ALWAYS_SAFE.has(name)) return { level: 'safe', reason: '' }

  const parts: string[] = []
  flattenStrings(args, parts)
  const text = parts.join('\n')

  // ① 写类工具的目标路径：出工作区 / 落到应用数据目录 → 高危
  const pathRisk = assessWritePath(name, args, opts?.root)
  if (pathRisk) return pathRisk

  // ② 命令/参数文本里的破坏性模式
  for (const rule of DESTRUCTIVE) {
    const m = text.match(rule.re)
    if (m) return { level: 'destructive', reason: rule.why, hit: String(m[0]).slice(0, 120) }
  }
  for (const rule of SENSITIVE) {
    const m = text.match(rule.re)
    if (m) return { level: 'sensitive', reason: rule.why, hit: String(m[0]).slice(0, 120) }
  }
  return { level: 'safe', reason: '' }
}

/** 写类工具名（会落盘的那些） */
const WRITE_TOOLS = new Set([
  'write',
  'write_file',
  'edit',
  'str_replace_editor',
  'apply_patch',
  'create_file',
  'notebook_edit',
])

/** 读类工具名（不会落盘，但会泄露内容） */
const READ_TOOLS = new Set(['read', 'read_file', 'list_dir', 'view', 'cat'])

/**
 * 读类工具的路径判定：
 *   · 读 **应用数据目录**（`Release/data`：数据库 / 别的团队会话库 / 备份）→ sensitive
 *   · 传了 root 且路径解析后**跑出 root** → sensitive
 * 返回 null 表示"看不出来"，交给后续规则。
 */
function assessReadPath(name: string, args: Record<string, unknown>, root?: string): RiskVerdict | null {
  if (!READ_TOOLS.has(name)) return null
  const raw = targetPath(args)
  if (!raw) return null
  const lower = raw.replace(/\\/g, '/').toLowerCase()
  if (/(^|\/)release\/data(\/|$)/.test(lower)) {
    return { level: 'sensitive', reason: '读应用数据目录（含数据库与别的团队会话库）', hit: raw.slice(0, 120) }
  }
  if (!root) return null
  if (!/^([a-zA-Z]:[\\/]|[\\/]|.*\.\.)/.test(raw)) return null
  try {
    const resolved = pathResolve(root, raw)
    const rel = pathRelative(root, resolved)
    if (rel.startsWith('..') || pathIsAbsolute(rel)) {
      return { level: 'sensitive', reason: '读工作区之外的文件', hit: raw.slice(0, 120) }
    }
  } catch {
    /* 解析失败就不判定 */
  }
  return null
}

/** 从 args 里抠目标路径 */
function targetPath(args: Record<string, unknown>): string {
  for (const k of ['path', 'file_path', 'filePath', 'file', 'target', 'filename']) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

/**
 * 写类工具的路径判定：
 *   · 解析后落在**应用数据目录**（`Release/data`）里 → destructive（可能是数据库/别的团队数据）
 *   · 传了 root 且路径解析后**跑出 root** → destructive（越界写）
 * 只看"能不能证明危险"，证明不了就返回 null 交给后续规则。
 */
function assessWritePath(name: string, args: Record<string, unknown>, root?: string): RiskVerdict | null {
  if (!WRITE_TOOLS.has(name)) return null
  const raw = targetPath(args)
  if (!raw) return null
  const norm = raw.replace(/\\/g, '/')
  const lower = norm.toLowerCase()

  // 应用自己的数据目录：数据库、头像、备份、各团队会话库都在这里
  if (/(^|\/)release\/data(\/|$)/.test(lower) || /(^|\/)data\/agentteams\.db$/.test(lower)) {
    return { level: 'destructive', reason: '写应用数据目录（可能覆盖数据库或别的团队数据）', hit: raw.slice(0, 120) }
  }

  if (!root) return null
  // 绝对路径 / 含 .. 的路径才需要解析，避免把普通相对路径算错
  if (!/^([a-zA-Z]:[\\/]|[\\/]|.*\.\.)/.test(raw)) return null
  try {
    const resolved = pathResolve(root, raw)
    const rel = pathRelative(root, resolved)
    if (rel.startsWith('..') || pathIsAbsolute(rel)) {
      return { level: 'destructive', reason: '写到工作区之外', hit: raw.slice(0, 120) }
    }
  } catch {
    /* 解析失败就不判定 */
  }
  return null
}
