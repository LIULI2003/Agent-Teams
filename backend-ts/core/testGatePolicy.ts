/**
 * AI 测试关的预算与证据复用策略。
 *
 * 测试关和普通开发任务不同：
 *   · 已有系统验收证据时，不应该排队等 AI 测试员；
 *   · 确实需要 AI 测试时，必须有工具步数和总时长上限；
 *   · 超时属于“无法验证”，不能触发同一测试员再次跑满一个预算。
 */

export interface TestGateEvidence {
  verifyRan?: boolean
}

/** 系统验收命令或 smoke 已实际执行时，直接复用系统结论。 */
export function canReuseTestEvidence(outcome: TestGateEvidence): boolean {
  return outcome.verifyRan === true
}

/**
 * AI 测试关预算。
 *
 * 默认 12 次工具调用、8 分钟；上限分别是 32 步、30 分钟，
 * 防止误配置把整轮重新拖成无限等待。
 */
export function testGateBudget(env: NodeJS.ProcessEnv = process.env): {
  maxSteps: number
  timeoutMs: number
} {
  const rawSteps = Number(env.AT_TEST_STEPS ?? 12)
  const maxSteps = Number.isFinite(rawSteps)
    ? Math.max(1, Math.min(32, Math.round(rawSteps)))
    : 12

  const rawTimeout = Number(env.AT_TEST_TIMEOUT_MS ?? 8 * 60 * 1000)
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.max(30_000, Math.min(30 * 60 * 1000, Math.round(rawTimeout)))
    : 8 * 60 * 1000

  return { maxSteps, timeoutMs }
}
