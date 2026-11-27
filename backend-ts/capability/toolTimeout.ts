/**
 * 工具调用超时策略（2026-11-27）
 *
 * DSH 的 `tool-call-timeout-policy` 是 `tools/execute` 的包装：给每次工具执行一个预算，
 * 超时用 abort 信号让工具尽力停下。engine 这一版没有这个包（bundle-base 依赖里有），
 * 这里按同样的接缝自写一个最小版：
 *
 *   · 优先用工具定义自己声明的 `timeoutMs`（协同超时）；
 *   · 否则用 `AT_TOOL_TIMEOUT_MS`（默认 10 分钟；0 关闭；本轮动态读，测试可改）；
 *   · **豁免**会等人/等子任务/轮询后台 job 的工具（它们"慢"是正常的，不是卡死）。
 *
 * 为什么默认 10 分钟：长构建必须走 run_in_background（任务契约里已经写死），
 * 前台单条命令超过 10 分钟基本就是卡住；再长就该人工看。
 */

/** 慢是正常语义的工具：不套超时（等人/等子 agent/轮询后台任务）。 */
export const TOOL_TIMEOUT_EXEMPT = new Set([
  'ask_user_question',
  'exit_plan_mode',
  'job_output',
  'job_list',
  'subagent',
  'subagent_fork',
  'subagent_control',
  'workflow',
])

export interface ToolTimeoutDecision {
  /** 预算毫秒；0 = 不设超时。 */
  budgetMs: number
  /** 这个值为 true 时预算来自工具定义自己的 timeoutMs。 */
  declared: boolean
}

/**
 * 算一次工具调用的超时预算。
 * @param tool - 工具名。
 * @param declared - 工具定义声明的 `timeoutMs`（可选）。
 */
export function toolTimeoutBudget(tool: string, declared?: number): ToolTimeoutDecision {
  const name = String(tool ?? '')
  if (TOOL_TIMEOUT_EXEMPT.has(name)) return { budgetMs: 0, declared: false }
  const own = Number(declared)
  if (Number.isFinite(own) && own > 0) return { budgetMs: Math.floor(own), declared: true }
  const raw = Number(process.env.AT_TOOL_TIMEOUT_MS ?? 600_000)
  if (!Number.isFinite(raw) || raw <= 0) return { budgetMs: 0, declared: false }
  return { budgetMs: Math.floor(raw), declared: false }
}

/** 给模型的超时说明（写进工具错误结果，教它换后台）。 */
export function toolTimeoutMessage(tool: string, budgetMs: number): string {
  return (
    `工具执行超时（${tool} 超过 ${Math.round(budgetMs / 1000)}s 未结束）。` +
    `长命令请用 pwsh 的 run_in_background（拿 jobId，用 job_output 收尾），` +
    `或调大 AT_TOOL_TIMEOUT_MS；不要原样重试。`
  )
}
