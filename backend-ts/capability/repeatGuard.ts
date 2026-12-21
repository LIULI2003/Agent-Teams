/**
 * 重复工具调用守卫（2026-11-27）
 *
 * DSH 的 `repeat-tool-reminder` 包这一版 `engine/` 里没有（bundle-base 依赖有、拷贝没带），
 * 但"同一个工具 + 同一组参数反复调"是实测最常见的烧钱/打转方式（成员卡在同一个 read/grep 上）。
 * 这里按 DSH 的语义做一个**进程内、每轮重置**的守卫：
 *   · 前 `limit` 次放行（默认 3）；
 *   · 第 `limit + 1` 次在 `tools/pre-execute` 直接 deny，把原因写进工具结果教模型换方法；
 *   · `job_output` / `job_list` 豁免（轮询后台任务是正常用法）；
 *   · `limit <= 0` 关闭；`AT_REPEAT_TOOL_LIMIT` 可调。
 *
 * 为什么不用 post-execute 只"提醒"：侧效应已经发生，提醒来得太晚；在 pre-execute deny
 * 能直接省掉第 N+1 次执行和 token。
 */

/** 轮询类工具：同一参数反复调用是正常用法，不参与计数。 */
const EXEMPT = new Set(['job_output', 'job_list'])
const READ_TOOL_RE = /^(?:read|read_file|view|view_file)$/i

/** 稳定序列化：对象 key 排序，避免 `{a,b}` / `{b,a}` 被当成不同签名。 */
function stableStringify(value: unknown, depth = 0): string {
  if (depth > 6) return '"…"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item, depth + 1)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key], depth + 1)}`).join(',')}}`
}

/**
 * 读工具按文件归一化。
 *
 * 同一个文件换 offset/limit 再读，不应被当成“全新调用”无限绕过守卫；
 * 但不同文件、grep 的不同查询仍然各自计数。
 */
function signatureOf(tool: string, args: unknown): string {
  if (!READ_TOOL_RE.test(String(tool ?? ''))) return `${tool}:${stableStringify(args ?? {})}`
  const record = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const value = record.file_path ?? record.path ?? record.file ?? record.filename
  if (typeof value !== 'string' || !value.trim()) return `${tool}:${stableStringify(args ?? {})}`
  const path = value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
  return `read:${path}`
}

export interface RepeatVerdict {
  /** true = 超过上限，应该拒绝这一枪。 */
  repeat: boolean
  /** 这是同一签名在本轮里的第几次（含本次）。 */
  count: number
  limit: number
  signature: string
  /** 给模型的拒绝原因（repeat=false 时为空）。 */
  reason: string
}

export interface RepeatGuard {
  check(tool: string, args: unknown): RepeatVerdict
  /** 本轮用过的不同签名数（测试/诊断用）。 */
  distinct(): number
}

/**
 * 建一个"每轮一个"的守卫实例。turn 结束随 hook 一起释放，不需要手动 reset。
 * @param limit - 同一签名允许的次数；<=0 关闭。
 */
export function createRepeatGuard(limit: number): RepeatGuard {
  const counts = new Map<string, number>()
  const max = Number.isFinite(limit) ? Math.floor(limit) : 3
  return {
    check(tool: string, args: unknown): RepeatVerdict {
      const signature = signatureOf(tool, args)
      if (max <= 0 || EXEMPT.has(tool)) {
        return { repeat: false, count: 0, limit: max, signature, reason: '' }
      }
      const count = (counts.get(signature) ?? 0) + 1
      counts.set(signature, count)
      if (count <= max) return { repeat: false, count, limit: max, signature, reason: '' }
      return {
        repeat: true,
        count,
        limit: max,
        signature,
        reason:
          `重复调用：${tool} 用同一组参数已经第 ${count} 次（上限 ${max}）。` +
          `上一次的结果就在历史里，不要原样重试；换参数/换工具，或直接汇报现状与卡点。`,
      }
    },
    distinct() {
      return counts.size
    },
  }
}

/** 读环境变量（每个 turn 动态读，测试可随时改）。 */
export function repeatToolLimit(): number {
  const raw = Number(process.env.AT_REPEAT_TOOL_LIMIT ?? 3)
  if (!Number.isFinite(raw)) return 3
  return Math.max(0, Math.floor(raw))
}
