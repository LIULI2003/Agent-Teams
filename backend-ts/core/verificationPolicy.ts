/**
 * 验证分层：开发任务只做定向检查，完整构建和完整测试套件留给最终验证。
 *
 * 这层是纯判断，计划校验、执行提示词和验证缓存共用同一套命令分类，
 * 避免一处说“可以缓存”、另一处又把同一命令跑一遍。
 */

const FULL_BUILD_PATTERNS = [
  /(?:^|\s)(?:npm|pnpm|yarn)\b[^\n]*\b(?:run\s+)?build\b/i,
  /(?:^|\s)(?:npx\s+)?vite\s+build\b/i,
  /(?:^|\s)mvn\b[^\n]*\b(?:package|install|verify)\b/i,
  /(?:^|\s)(?:gradle|gradlew)\b[^\n]*\b(?:build|assemble)\b/i,
  /(?:^|\s)dotnet\s+build\b/i,
  /(?:^|\s)cargo\s+build\b/i,
  /(?:^|\s)go\s+build\b/i,
]

const FULL_TEST_PATTERNS = [
  /(?:^|\s)(?:npx\s+)?vitest\s+run\s*$/i,
  /(?:^|\s)(?:npx\s+)?playwright\s+test\s*$/i,
  /(?:^|\s)mvn\b[^\n]*\btest\s*$/i,
  /(?:^|\s)(?:gradle|gradlew)\b[^\n]*\btest\s*$/i,
  /(?:^|\s)dotnet\s+test\b[^\n]*$/i,
  /(?:^|\s)go\s+test\s+\.\/\.\.\./i,
]

function normalizedCommand(command: string): string {
  return String(command ?? '').replace(/\s+/g, ' ').trim()
}

/** 命令是否会执行一次项目级完整构建。 */
export function isFullBuildCommand(command: string): boolean {
  const cmd = normalizedCommand(command)
  return Boolean(cmd) && FULL_BUILD_PATTERNS.some((pattern) => pattern.test(cmd))
}

/**
 * 命令是否会执行整套测试。
 *
 * 带明确文件或测试名的命令（如 `npm test -- src/card.test.ts`）仍算定向检查。
 */
export function isFullTestSuiteCommand(command: string): boolean {
  const cmd = normalizedCommand(command)
  if (!cmd) return false
  if (
    /(?:^|\s)(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::[\w-]+)?\s+(?:--\s+)?[^\n]*(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:src|tests?)[\\/]|\s-t\s+\S+)/i.test(cmd)
    || /(?:^|\s)(?:npx\s+)?(?:vitest|playwright|jest)\b[^\n]*\s(?:src|tests?)[\\/]\S+/i.test(cmd)
    || /(?:^|\s)mvn\b[^\n]*\s-Dtest=/i.test(cmd)
    || /(?:^|\s)dotnet\s+test\b[^\n]*\s--filter\b/i.test(cmd)
  ) {
    return false
  }
  if (/(?:^|\s)(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::[\w-]+)?(?:\s|$)/i.test(cmd)) {
    return true
  }
  return FULL_TEST_PATTERNS.some((pattern) => pattern.test(cmd))
}

/** 给计划校验返回用户能直接执行的修正建议。 */
export function verificationPlanIssue(
  phase: string | undefined,
  command: string,
): string {
  if (String(phase || 'dev') === 'test') return ''
  if (isFullBuildCommand(command)) {
    return '开发任务不能重复跑完整构建；请改为定向检查，完整构建放到唯一最终验证任务'
  }
  if (isFullTestSuiteCommand(command)) {
    return '开发任务不能重复跑整套测试；请只跑受影响文件或单个测试，整套回归放到最终验证'
  }
  return ''
}

/** 让规划提示词和执行提示词保持同一套分层规则。 */
export function verificationPolicyPrompt(): string {
  return [
    '验证分层（必须遵守）：',
    '1. 开发任务只跑受影响范围的轻量检查，例如 node --check、单文件 lint、单个测试文件或一个确定接口断言。',
    '2. 不要在每个开发任务里重复 npm run build、整套 npm test、全文 e2e 或等价的项目级构建。',
    '3. 完整构建和整套回归只在唯一的最终验证任务执行一次；相同源码状态下，后续系统验收应复用成功结果。',
    '4. 验证失败只返工受影响任务，不重跑无关页面、模块和已经通过的检查。',
  ].join('\n')
}
