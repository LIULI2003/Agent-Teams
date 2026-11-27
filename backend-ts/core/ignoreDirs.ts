/**
 * 忽略目录清单（2026-11-25 合并）
 *
 * 以前两份清单各自维护，15 项完全重复：
 *   · `capability/verify.ts` 的 `SKIP_DIRS` —— 探测项目类型（找 package.json / pom.xml）时跳过
 *   · `capability/worktree.ts` 的 `HEAVY_DIRS` —— 复制影子目录时跳过（重且只读）
 *
 * 共同的那 15 项提到 `BUILD_DIRS`；两边各自独有的项保持原样，语义不变：
 *   · SKIP 多一个 `.cache`（构建缓存里不会有工程描述文件）和 `.agentteams-worktrees`（自己的影子目录）；
 *   · HEAVY 多出包管理器缓存（`.m2` / `.pnpm*` / `.npm-cache`）、测试产物（`test-results` /
 *     `playwright-report` / `.pytest_cache`）和 `.agentctx`（身份卡目录，成员只读）。
 *
 * 以后新增"构建产物类目录"只改 `BUILD_DIRS` 一处，两边自动同步。
 */

/** 构建产物 / 依赖目录：两边都要跳过 */
export const BUILD_DIRS: readonly string[] = [
  'node_modules',
  '.git',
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
  '.gradle',
  '.idea',
  '.vscode',
]

/** 探测项目类型时跳过（verify） */
export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ...BUILD_DIRS,
  '.cache',
  '.agentteams-worktrees',
  // 2026-11-27：产品自己的状态目录（契约/报告/变更清单）。
  // 不能被当成"任务改了文件"，也不该被复制进影子目录/暂存区。
  '.agentteams',
])

/** 复制影子目录时跳过（worktree）：再加重缓存与测试产物 */
export const HEAVY_DIRS: ReadonlySet<string> = new Set([
  ...BUILD_DIRS,
  '.m2',
  '.npm-cache',
  '.pnpm-store',
  '.pnpm',
  '.pytest_cache',
  'test-results',
  'playwright-report',
  '.agentctx',
  '.agentteams',
])
