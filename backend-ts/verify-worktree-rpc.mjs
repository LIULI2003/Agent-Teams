/**
 * Worktree / 合并门 RPC 验收（Orca 对齐 R6）
 *
 * 用临时 git 仓库 + 真 worktree 覆盖 FlowBoard 需要的五个动作：
 *   worktreeList（任务/分支/改动文件数）、worktreeDiff（文件列表 + patch）、
 *   worktreeMerge（合回主工作区并清理）、worktreeDiscard、worktreeGc（过期清理）。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-worktree-rpc.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ensureWorktree } from './capability/worktree.ts'
import { createWorktreesRpc } from './rpc/worktrees.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-wt-rpc-'))
const repo = path.join(tmp, 'repo')
const git = (args, cwd = repo) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
try {
  fs.mkdirSync(repo, { recursive: true })
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'AT Test'])
  git(['config', 'user.email', 'at@example.test'])
  git(['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n', 'utf8')
  git(['add', '-A'])
  git(['commit', '-m', 'init'])

  const rpc = createWorktreesRpc({ workspaceOf: () => repo })
  const wt = await ensureWorktree(repo, 'run-rpc', 't1')
  fs.writeFileSync(path.join(wt.path, 'a.txt'), 'a changed\n', 'utf8')

  const list = await rpc.worktreeList({ groupId: 'g1' })
  const item = (list.worktrees || []).find((w) => w.taskId === 't1')
  check('worktreeList：列出任务/分支/改动文件数', list.ok === true && Boolean(item) && item.branch === wt.branch && item.files === 1, JSON.stringify(list.worktrees))

  const diff = await rpc.worktreeDiff({ groupId: 'g1', path: wt.path, branch: wt.branch })
  check('worktreeDiff：返回文件与 patch', diff.ok === true && diff.files.some((f) => f.file === 'a.txt') && diff.patch.includes('a changed'), JSON.stringify(diff.files))

  const merged = await rpc.worktreeMerge({ groupId: 'g1', path: wt.path, branch: wt.branch })
  check(
    'worktreeMerge：合回主工作区并清理',
    merged.ok === true && fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'a changed\n' && !fs.existsSync(wt.path),
    JSON.stringify({ merged, exists: fs.existsSync(wt.path), content: fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') }),
  )
  check('合并后列表不再显示', (await rpc.worktreeList({ groupId: 'g1' })).worktrees.length === 0)

  const wt2 = await ensureWorktree(repo, 'run-rpc', 't2')
  const discarded = await rpc.worktreeDiscard({ groupId: 'g1', path: wt2.path, branch: wt2.branch })
  check('worktreeDiscard：目录和分支清掉', discarded.ok === true && !fs.existsSync(wt2.path))

  const wt3 = await ensureWorktree(repo, 'run-rpc', 'old')
  const old = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000)
  fs.utimesSync(wt3.path, old, old)
  const gc = await rpc.worktreeGc({ groupId: 'g1', maxAgeDays: 7 })
  check('worktreeGc：清理过期树', gc.ok === true && gc.removed.includes(wt3.path) && !fs.existsSync(wt3.path), JSON.stringify(gc))

  let err = ''
  try {
    await rpc.worktreeList({})
  } catch (e) {
    err = String(e?.message ?? e)
  }
  check('缺 groupId 给出中文错误', /groupId/.test(err), err)
  let err2 = ''
  try {
    await createWorktreesRpc({ workspaceOf: () => '' }).worktreeList({ groupId: 'g2' })
  } catch (e) {
    err2 = String(e?.message ?? e)
  }
  check('团队没有工作区时明确失败', /工作区/.test(err2), err2)
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    /* ignore */
  }
}

console.log(`\n${failures === 0 ? 'Worktree RPC 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
