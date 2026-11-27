/**
 * 忽略目录清单单测（`core/ignoreDirs.ts`）
 *
 * 用法：node backend-ts/verify-ignore-dirs.mjs
 *
 * 2026-11-25 合并了两份各自维护的清单（15 项重复）。合并最容易出的事故是
 * **悄悄少了一项** —— 那会让影子目录把 node_modules 复制一遍（几 GB），
 * 或者让项目探测去翻构建产物。所以这里把两边原有成员逐项钉死。
 */
import { BUILD_DIRS, HEAVY_DIRS, SKIP_DIRS } from './core/ignoreDirs.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 合并前 verify.ts 的 SKIP_DIRS（17 项）
const OLD_SKIP = [
  'node_modules', '.git', 'dist', 'build', 'target', 'out', 'coverage', '.next', '.nuxt',
  '.venv', 'venv', '__pycache__', '.gradle', '.idea', '.vscode', '.cache', '.agentteams-worktrees',
]
// 合并前 worktree.ts 的 HEAVY_DIRS（23 项）
const OLD_HEAVY = [
  'node_modules', '.git', '.m2', '.npm-cache', '.pnpm-store', '.pnpm', 'dist', 'build', 'target',
  'out', 'coverage', '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.pytest_cache', '.gradle',
  '.idea', '.vscode', 'test-results', 'playwright-report', '.agentctx',
]

const missingSkip = OLD_SKIP.filter((d) => !SKIP_DIRS.has(d))
const missingHeavy = OLD_HEAVY.filter((d) => !HEAVY_DIRS.has(d))
check('SKIP_DIRS 没丢任何一项', missingSkip.length === 0, JSON.stringify(missingSkip))
check('HEAVY_DIRS 没丢任何一项', missingHeavy.length === 0, JSON.stringify(missingHeavy))
// 2026-11-27：两边各新增 `.agentteams`（产品状态目录：契约/报告/变更清单）。
// 它必须被跳过 —— 否则变更清单会被当成"任务改了文件"，还会被复制进暂存区。
check('SKIP_DIRS 新增 .agentteams（17 → 18 项）', SKIP_DIRS.size === OLD_SKIP.length + 1 && SKIP_DIRS.has('.agentteams'), String(SKIP_DIRS.size))
check('HEAVY_DIRS 新增 .agentteams（23 → 24 项）', HEAVY_DIRS.size === OLD_HEAVY.length + 1 && HEAVY_DIRS.has('.agentteams'), String(HEAVY_DIRS.size))

check('基础清单 15 项', BUILD_DIRS.length === 15, String(BUILD_DIRS.length))
check('两份清单都包含基础清单', BUILD_DIRS.every((d) => SKIP_DIRS.has(d) && HEAVY_DIRS.has(d)))

// 各自独有的项必须只在各自那一边
check('SKIP 独有 .cache', SKIP_DIRS.has('.cache') && !HEAVY_DIRS.has('.cache'))
check('SKIP 独有 .agentteams-worktrees', SKIP_DIRS.has('.agentteams-worktrees') && !HEAVY_DIRS.has('.agentteams-worktrees'))
for (const d of ['.m2', '.pnpm', '.npm-cache', 'test-results', 'playwright-report', '.agentctx']) {
  check(`HEAVY 独有 ${d}`, HEAVY_DIRS.has(d) && !SKIP_DIRS.has(d))
}

console.log(`\n${failures === 0 ? '忽略目录清单校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
