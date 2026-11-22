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
import type { AgentTool } from './agent.ts'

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

/** 永远放行（测试 / 用户明确关掉审批时用） */
export const allowAllGate: ApprovalGate = {
  ask: async () => true,
}

/** 永远拒绝（最保守） */
export const denyAllGate: ApprovalGate = {
  ask: async () => false,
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
const ALWAYS_SAFE = new Set(['read', 'glob', 'grep', 'board_list', 'mail_read', 'ask_coordinator'])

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
 */
export function assessRisk(toolName: string, args: Record<string, unknown>): RiskVerdict {
  const name = String(toolName ?? '')
  // 只读工具永远 safe
  if (ALWAYS_SAFE.has(name)) return { level: 'safe', reason: '' }

  const parts: string[] = []
  flattenStrings(args, parts)
  const text = parts.join('\n')

  // 写类工具的"路径"参数也要当文本看（write 一个 .env 是敏感的）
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

/**
 * 给工具集套上审批：危险调用先过 gate。
 *
 * @param tools 原工具集
 * @param gate  审批闸门（不传 = 全放行）
 * @param opts.askSensitive  敏感级是否也要确认（默认 false：只拦 destructive）
 * @param opts.agent         当前成员名（展示给用户）
 */
export function withApproval(
  tools: AgentTool[],
  gate: ApprovalGate | undefined,
  opts: { askSensitive?: boolean; agent?: string } = {},
): AgentTool[] {
  if (!gate) return tools
  const askSensitive = opts.askSensitive === true
  /**
   * 本轮内已被拒绝的操作（key = 工具名 + 命中片段）。
   *
   * 为什么需要：实测模型被拒后会换着法子重试同一种操作
   * （`Remove-Item dist -Recurse` 被拒 → 换成 `rmdir /s /q dist`），
   * 每次都弹一次审批，用户会被轰炸到烦。同一轮里拒绝过的操作直接告知"别重试"，
   * 不再打扰用户。
   */
  const denied = new Set<string>()

  return tools.map((t) => ({
    def: t.def,
    run: async (args) => {
      const verdict = assessRisk(t.def.name, args)
      const needAsk =
        verdict.level === 'destructive' || (askSensitive && verdict.level === 'sensitive')
      if (!needAsk) return t.run(args)

      const key = `${t.def.name}::${verdict.level}::${verdict.hit ?? verdict.reason}`
      if (denied.has(key)) {
        return [
          `【已拒绝过】${t.def.name}：${verdict.reason}`,
          '这一轮里同类操作已经被用户拒绝，不要换个写法再试。',
          '请停下来，把情况告诉用户，让用户决定下一步。',
        ].join('\n')
      }

      let allowed = false
      try {
        allowed = await gate.ask({ tool: t.def.name, args, verdict, agent: opts.agent })
      } catch {
        // ★ 闸门出错 = 拒绝（安全默认值）
        allowed = false
      }
      if (!allowed) {
        denied.add(key)
        return [
          `【审批拒绝】${t.def.name}：${verdict.reason}`,
          verdict.hit ? `命中：${verdict.hit}` : '',
          '用户没有批准这次操作。请换一种不破坏现有内容的方式，或者先问清楚再动手。',
          '**同类的破坏性操作这一轮不要再试**，会被直接拒绝。',
        ]
          .filter(Boolean)
          .join('\n')
      }
      return t.run(args)
    },
  }))
}
