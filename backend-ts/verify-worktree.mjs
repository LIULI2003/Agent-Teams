/**
 * 任务级 git worktree 验收（Orca 对齐 P0 / R1）
 *
 * 对应 Orca 对齐方案第五节（该方案已落地，文档随仓库瘦身清掉）：先证明"两个任务同时改同一文件 →
 * 各自 worktree 成功 → 合并冲突可识别 → 清理干净"，再接调度。
 *
 * 用真 git + 临时仓库，不碰产品库、不依赖网络：
 *   ① 建树：路径/分支/baseRef/ignore 规则，以及同一任务重复 ensure 的幂等；
 *   ② 并行：两个 worktree 改同一文件，第一个合并成功、第二个冲突被识别，
 *      主工作区保留先到的版本、不残留冲突标记，冲突的 worktree 保留；
 *   ③ 合并：新增/修改/删除能正确传播；没改动不产生空提交；
 *   ④ 边界：非 git 工作区、主工作区脏（拒绝 / stash 临时基线）、无效 baseRef；
 *   ⑤ 依赖：node_modules 联接进 worktree；受版本管理的目录不联接；
 *   ⑥ 清理：正常丢弃、keep 保留、长 id 路径不超 120 字符。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-worktree.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { runTaskGraph } from './core/orchestrator.ts'
import {
  WorktreeError,
  diffWorktree,
  discardWorktree,
  ensureWorktree,
  gcWorktrees,
  listWorktrees,
  mergeWorktree,
  worktreeRefFromPath,
} from './capability/worktree.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const TMP = []
function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-worktree-'))
  TMP.push(dir)
  return dir
}

function git(cwd, args) {
  try {
    return { ok: true, out: String(execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })), err: '' }
  } catch (e) {
    return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message ?? '') }
  }
}

function mustGit(cwd, args) {
  const r = git(cwd, args)
  if (!r.ok) throw new Error(`git ${args.join(' ')} 失败：${r.err.trim().slice(0, 200)}`)
  return r.out
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

const read = (file) => fs.readFileSync(file, 'utf8')
const rev = (cwd, ref = 'HEAD') => mustGit(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
const statusClean = (repo) => mustGit(repo, ['status', '--porcelain']).trim() === ''
const samePath = (a, b) => {
  const x = path.resolve(a)
  const y = path.resolve(b)
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}
const branchExists = (repo, branch) => git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]).ok
const isWorktreeError = (e, code) => e instanceof WorktreeError && e.code === code
const errorOf = (promise) => promise.then(() => null, (e) => e)

function makeRepo(name, files) {
  const dir = path.join(tmpDir(), name)
  fs.mkdirSync(dir, { recursive: true })
  mustGit(dir, ['init', '-b', 'main'])
  mustGit(dir, ['config', 'user.name', 'AT Test'])
  mustGit(dir, ['config', 'user.email', 'at@example.test'])
  mustGit(dir, ['config', 'core.autocrlf', 'false'])
  write(path.join(dir, '.gitignore'), 'node_modules/\n.cache/\n')
  for (const [rel, content] of Object.entries(files || {})) write(path.join(dir, rel), content)
  mustGit(dir, ['add', '-A'])
  mustGit(dir, ['commit', '-m', 'init'])
  return dir
}

try {
  // ── ① 建树 / 幂等 / diff / 合并 / 清理 ──
  const repoA = makeRepo('a', { 'README.md': '# demo\nline\n', 'src/app.js': 'export const v = 1\n' })
  const startA = rev(repoA)
  const t1 = await ensureWorktree(repoA, 'run-20261206-a1', 'task-1')
  check(
    '建树：路径在 <repo>/.agentteams/wt/<run8>/<task> 下',
    t1.path.startsWith(path.join(repoA, '.agentteams', 'wt')) && fs.existsSync(t1.path),
    t1.path,
  )
  check('建树：分支已注册且形如 at/...', t1.branch.startsWith('at/') && branchExists(repoA, t1.branch), t1.branch)
  check('建树：baseRef 等于 run 开始时的 HEAD', t1.baseRef === startA, `${t1.baseRef} != ${startA}`)
  check('建树：隔离区被 git 忽略（主工作区 status 干净）', git(repoA, ['check-ignore', '-q', '.agentteams/wt/probe']).ok && statusClean(repoA))
  check('建树：没有偷偷改用户的 .gitignore', read(path.join(repoA, '.gitignore')) === 'node_modules/\n.cache/\n')

  const again = await ensureWorktree(repoA, 'run-20261206-a1', 'task-1')
  check('重复 ensure 幂等：同路径、同分支、同基线', samePath(again.path, t1.path) && again.branch === t1.branch && again.baseRef === t1.baseRef)

  const listA = await listWorktrees(repoA)
  const foundA = listA.find((w) => samePath(w.path, t1.path))
  check('listWorktrees：能找到任务 worktree 且初始 dirty=false', !!foundA && foundA.taskId === 'task-1' && foundA.dirty === false, JSON.stringify(foundA))

  write(path.join(t1.path, 'README.md'), '# demo\nline\nmore\n')
  const listDirty = await listWorktrees(repoA)
  check('listWorktrees：worktree 有改动时 dirty=true', listDirty.find((w) => samePath(w.path, t1.path))?.dirty === true)

  const d1 = await diffWorktree(t1)
  check(
    'diffWorktree：修改文件带增删行数',
    d1.files.length === 1 && d1.files[0].file === 'README.md' && d1.files[0].status === 'modified' && d1.files[0].added === 1 && d1.files[0].removed === 0,
    JSON.stringify(d1.files),
  )
  check('diffWorktree：patch 里有新增行', d1.patch.includes('+more') && d1.patch.includes('README.md'))

  const m1 = await mergeWorktree(t1)
  check('mergeWorktree：合并成功并产生提交', m1.ok === true && !!m1.commit && m1.merged.includes('README.md'), m1.error ?? '')
  check('mergeWorktree：主工作区内容正确且干净', read(path.join(repoA, 'README.md')).includes('more') && statusClean(repoA))
  check('mergeWorktree：任务 worktree 合并后还在（由调用方决定清理）', fs.existsSync(t1.path))

  const discard1 = await discardWorktree(t1)
  check('discardWorktree：目录和分支都清掉', discard1.ok === true && !fs.existsSync(t1.path) && !branchExists(repoA, t1.branch), discard1.warnings.join('; '))
  check('discardWorktree：listWorktrees 里不再出现', !(await listWorktrees(repoA)).some((w) => samePath(w.path, t1.path)))

  // ── ② 并行同文件：先到者合入，后到者冲突且不污染主工作区 ──
  const repoB = makeRepo('b', { 'conflict.txt': 'line1\nline2\n' })
  const baseB = rev(repoB)
  const wa = await ensureWorktree(repoB, 'run-b', 'a', { baseRef: baseB })
  const wb = await ensureWorktree(repoB, 'run-b', 'b', { baseRef: baseB })
  check('同轮两个任务：路径不同、基线相同', !samePath(wa.path, wb.path) && wa.baseRef === baseB && wb.baseRef === baseB)
  write(path.join(wa.path, 'conflict.txt'), 'line1\nA\n')
  write(path.join(wb.path, 'conflict.txt'), 'line1\nB\n')
  const ma = await mergeWorktree(wa)
  check('并行：先完成的合并成功', ma.ok === true, ma.error ?? '')
  const mb = await mergeWorktree(wb)
  check('并行：同文件后完成的冲突被识别', mb.ok === false && mb.conflicts.includes('conflict.txt'), mb.error ?? '')
  check('并行：主工作区保留先合并的版本（不静默覆盖）', read(path.join(repoB, 'conflict.txt')) === 'line1\nA\n')
  check('并行：冲突没有把主工作区写成半成品', statusClean(repoB) && !fs.existsSync(path.join(repoB, '.git', 'MERGE_HEAD')))
  check('并行：冲突的 worktree 保留，等人处理', fs.existsSync(wb.path) && branchExists(repoB, wb.branch))

  // ── ③ 删除传播 / 空改动 ──
  const repoC = makeRepo('c', { 'keep.txt': 'v1\n', 'gone.txt': 'bye\n' })
  const wc = await ensureWorktree(repoC, 'run-c', 'del')
  write(path.join(wc.path, 'keep.txt'), 'v2\n')
  fs.rmSync(path.join(wc.path, 'gone.txt'))
  const dc = await diffWorktree(wc)
  check(
    'diffWorktree：删除/修改状态正确',
    dc.files.some((f) => f.file === 'gone.txt' && f.status === 'removed') && dc.files.some((f) => f.file === 'keep.txt' && f.status === 'modified'),
    JSON.stringify(dc.files),
  )
  const mc = await mergeWorktree(wc)
  check('mergeWorktree：删除会传播到主工作区', mc.ok && !fs.existsSync(path.join(repoC, 'gone.txt')) && read(path.join(repoC, 'keep.txt')) === 'v2\n', mc.error ?? '')

  const wc2 = await ensureWorktree(repoC, 'run-c', 'empty')
  const dc2 = await diffWorktree(wc2)
  const headBefore = rev(repoC)
  const mc2 = await mergeWorktree(wc2)
  check('无改动：diff 为空、merge 不产生空提交', dc2.files.length === 0 && mc2.ok && mc2.commit === '' && rev(repoC) === headBefore)

  // ── ④ 主工作区脏：先拒绝，恢复后同一 worktree 能重试 ──
  const repoD = makeRepo('d', { 'd.txt': 'base\n' })
  const wd = await ensureWorktree(repoD, 'run-d', 't')
  write(path.join(wd.path, 'd.txt'), 'from-worktree\n')
  write(path.join(repoD, 'd.txt'), 'local-edit\n')
  const md = await mergeWorktree(wd)
  check('主工作区脏：拒绝合并并说明原因', md.ok === false && /workspace-dirty/.test(md.error ?? ''), md.error ?? '')
  check('主工作区脏：本地改动没被覆盖', read(path.join(repoD, 'd.txt')) === 'local-edit\n')
  mustGit(repoD, ['checkout', '--', 'd.txt'])
  const md2 = await mergeWorktree(wd)
  check('主工作区恢复后：同一 worktree 重试成功（复用已提交的 HEAD）', md2.ok === true && read(path.join(repoD, 'd.txt')) === 'from-worktree\n', md2.error ?? '')

  // ── ⑤ 非 git 工作区：明确失败，调度层好降级 ──
  const plain = path.join(tmpDir(), 'plain')
  fs.mkdirSync(plain, { recursive: true })
  const ePlain = await errorOf(ensureWorktree(plain, 'r', 't'))
  check('非 git 工作区：抛 not-a-git-repo', isWorktreeError(ePlain, 'not-a-git-repo'), String(ePlain))
  const eList = await errorOf(listWorktrees(plain))
  check('非 git 工作区：listWorktrees 也给出 not-a-git-repo', isWorktreeError(eList, 'not-a-git-repo'), String(eList))

  // ── ⑥ 建树前工作区脏：默认拒绝 / stash 临时基线 ──
  const repoF = makeRepo('f', { 'f.txt': 'v1\n' })
  write(path.join(repoF, 'f.txt'), 'v1-local\n')
  const eDirty = await errorOf(ensureWorktree(repoF, 'run-f', 't'))
  check('建树前工作区脏：默认拒绝 dirty-workspace', isWorktreeError(eDirty, 'dirty-workspace'), String(eDirty))
  check('拒绝时未提交改动没丢', read(path.join(repoF, 'f.txt')) === 'v1-local\n')
  const fRef = await ensureWorktree(repoF, 'run-f', 't', { dirty: 'stash' })
  check(
    'dirty=stash：用 temp commit 当基线且主工作区改动还在',
    fRef.baseRef !== rev(repoF) && read(path.join(repoF, 'f.txt')) === 'v1-local\n',
    fRef.baseRef,
  )
  check('dirty=stash：worktree 里能看到未提交改动的内容', read(path.join(fRef.path, 'f.txt')) === 'v1-local\n')

  // ── ⑦ 共享依赖目录 ──
  const repoG = makeRepo('g', { 'src/app.js': 'x\n' })
  write(path.join(repoG, 'node_modules', 'marker.txt'), 'dep\n')
  const gRef = await ensureWorktree(repoG, 'run-g', 't', { share: ['node_modules'] })
  check('共享目录：node_modules 接进 worktree 且可读', read(path.join(gRef.path, 'node_modules', 'marker.txt')) === 'dep\n')
  const gBad = await ensureWorktree(repoG, 'run-g', 'bad', { share: ['src', '../escape', 'a/b'] })
  check(
    '共享目录：受版本管理/越界目录被跳过并给出警告',
    gBad.warnings.some((w) => w.includes('src')) && gBad.warnings.some((w) => w.includes('../escape') || w.includes('a/b')),
    gBad.warnings.join('; '),
  )
  check('共享目录：src 没有被接成链接（仍是 checkout 的真目录）', !fs.lstatSync(path.join(gBad.path, 'src')).isSymbolicLink())

  // ── ⑧ 长 id：路径压在 120 字符内且仍可用 ──
  const repoH = makeRepo('h', { 'h.txt': 'h\n' })
  const longRun = `run-${'r'.repeat(40)}-tail-2026`
  const longTask = `task-${'t'.repeat(120)}`
  const hRef = await ensureWorktree(repoH, longRun, longTask)
  check('长 id：worktree 路径不超过 120 字符', hRef.path.length <= 120 && fs.existsSync(hRef.path), String(hRef.path.length))
  check('长 id：仍能正常 diff', (await diffWorktree(hRef)).files.length === 0)

  // ── ⑨ 无效基线 ──
  const repoI = makeRepo('i', { 'i.txt': 'i\n' })
  const eBase = await errorOf(ensureWorktree(repoI, 'run-i', 't', { baseRef: '0000000000000000000000000000000000000000' }))
  check('无效基线：抛 base-missing', isWorktreeError(eBase, 'base-missing'), String(eBase))

  // ── ⑩ keep 丢弃 ──
  const repoJ = makeRepo('j', { 'j.txt': 'j\n' })
  const wj = await ensureWorktree(repoJ, 'run-j', 'keep')
  const keepRes = await discardWorktree(wj, { keep: true })
  check('discard keep：目录和分支都保留（失败可排查）', keepRes.kept === true && fs.existsSync(wj.path) && branchExists(repoJ, wj.branch))
  const delRes = await discardWorktree(wj)
  check('discard：强制清理后目录和分支都没了', delRes.ok && !fs.existsSync(wj.path) && !branchExists(repoJ, wj.branch))
  // ── ⑪ 调度接线：runTaskGraph + worktree 钩子（R2）──
  async function runGraph(repo, tasks, writeFor, opts = {}) {
    return runTaskGraph(tasks, {
      workspace: repo,
      concurrency: 2,
      maxAttempts: 1,
      retryBackoffSeconds: 0,
      skipSmoke: true,
      allMembers: [],
      addHandoff: () => {},
      taskWrites: () => [],
      taskCompleted: () => false,
      log: () => {},
      keepWorktreeOnFailure: opts.keep === true,
      worktree: async (t) => {
        const ref = await ensureWorktree(repo, 'run-graph', t.id)
        return {
          dir: ref.path,
          path: ref.path,
          branch: ref.branch,
          baseRef: ref.baseRef,
          merge: () => mergeWorktree(ref),
          discard: async (o) => {
            await discardWorktree(ref, o)
          },
          diff: async () => (await diffWorktree(ref)).files,
        }
      },
      call: async (_owner, _ask, _persist, _busy, cwd, taskId) => {
        await writeFor(taskId, cwd, repo)
        return { text: 'done', ok: true }
      },
    })
  }

  {
    const repo = makeRepo('g1', { 'seed.txt': 'seed\n' })
    const outcomes = await runGraph(
      repo,
      [
        { id: 't1', title: 'A', owner: 'A', ask: 'write a', deps: [], deliverable: ['t1.txt'] },
        { id: 't2', title: 'B', owner: 'B', ask: 'write b', deps: [], deliverable: ['t2.txt'] },
      ],
      async (id, cwd) => {
        await new Promise((r) => setTimeout(r, 20))
        write(path.join(cwd, `${id}.txt`), `${id}\n`)
      },
    )
    check(
      '调度：两个任务各自 worktree 成功并合入主工作区',
      outcomes.every((o) => o?.ok === true) && fs.existsSync(path.join(repo, 't1.txt')) && fs.existsSync(path.join(repo, 't2.txt')),
      JSON.stringify(outcomes.map((o) => o?.ok)),
    )
    check('调度：合并后 worktree 都被清理、结果带 mergeOk', outcomes.every((o) => o?.mergeOk === true && o?.worktreeKept === false) && (await listWorktrees(repo)).length === 1)
  }

  {
    const repo = makeRepo('g2', { 'shared.txt': 'base\n' })
    const outcomes = await runGraph(
      repo,
      [
        { id: 't1', title: 'A', owner: 'A', ask: 'write shared A', deps: [], deliverable: ['shared.txt'] },
        { id: 't2', title: 'B', owner: 'B', ask: 'write shared B', deps: [], deliverable: ['shared.txt'] },
        { id: 't3', title: 'C', owner: 'C', ask: 'after b', deps: ['t2'], deliverable: [] },
      ],
      async (id, cwd) => {
        if (id === 't3') return
        await new Promise((r) => setTimeout(r, id === 't1' ? 10 : 80))
        write(path.join(cwd, 'shared.txt'), `${id}\n`)
      },
    )
    const o1 = outcomes.find((o) => o?.id === 't1')
    const o2 = outcomes.find((o) => o?.id === 't2')
    const o3 = outcomes.find((o) => o?.id === 't3')
    check('调度：先完成的同文件任务合并成功', o1?.ok === true && o1?.mergeOk === true)
    check(
      '调度：同文件后完成的合并冲突 → 任务 blocked、worktree 保留',
      o2?.ok === false && o2?.blocked === true && o2?.harvestConflicts?.includes('shared.txt') && o2?.worktreeKept === true,
      JSON.stringify({ error: o2?.mergeError, conflicts: o2?.harvestConflicts }),
    )
    check('调度：主工作区保留先合并版本', read(path.join(repo, 'shared.txt')) === 't1\n')
    check('调度：冲突任务的下游被连坐跳过', o3?.blocked === true && /上游/.test(String(o3?.text ?? '')), JSON.stringify(o3?.text))
  }

  {
    const repo = makeRepo('g3', { 'seed.txt': 's\n' })
    let downstreamSawUpstream = false
    const outcomes = await runGraph(
      repo,
      [
        { id: 't1', title: 'A', owner: 'A', ask: 'write up', deps: [], deliverable: ['up.txt'] },
        { id: 't2', title: 'B', owner: 'B', ask: 'use up.txt', deps: ['file:up.txt'], needs: ['up.txt'], deliverable: ['down.txt'] },
      ],
      async (id, cwd) => {
        if (id === 't1') {
          write(path.join(cwd, 'up.txt'), 'up\n')
          return
        }
        downstreamSawUpstream = fs.existsSync(path.join(cwd, 'up.txt'))
        write(path.join(cwd, 'down.txt'), 'down\n')
      },
    )
    check('调度：依赖任务的 worktree 基于上游合并后的主工作区（能看到 up.txt）', downstreamSawUpstream)
    check(
      '调度：上游与下游都合入主工作区',
      outcomes.every((o) => o?.ok === true) && fs.existsSync(path.join(repo, 'up.txt')) && fs.existsSync(path.join(repo, 'down.txt')),
      JSON.stringify(outcomes.map((o) => o?.ok)),
    )
  }

  {
    const repo = makeRepo('g4', { 'seed.txt': 's\n' })
    const outcomes = await runGraph(
      repo,
      [{ id: 't1', title: 'A', owner: 'A', ask: 'produce nothing', deps: [], deliverable: ['missing.txt'] }],
      async () => {},
    )
    check(
      '调度：失败任务不合并、默认清理 worktree（KEEP=0）',
      outcomes[0]?.ok === false && outcomes[0]?.worktreeKept === false && (await listWorktrees(repo)).length === 1,
      JSON.stringify({ ok: outcomes[0]?.ok, kept: outcomes[0]?.worktreeKept }),
    )
  }

  {
    const repo = makeRepo('g5', { 'seed.txt': 's\n' })
    const outcomes = await runGraph(
      repo,
      [{ id: 't1', title: 'A', owner: 'A', ask: 'produce nothing', deps: [], deliverable: ['missing.txt'] }],
      async () => {},
      { keep: true },
    )
    check('调度：AT_WORKTREE_KEEP 保留失败任务的 worktree 供排查', outcomes[0]?.worktreeKept === true && outcomes[0]?.worktreePath)
  }
  // ── ⑫ 重启恢复 / GC（R6）──
  {
    const repo = makeRepo('k', { 'k.txt': 'k\n' })
    const base = rev(repo)
    const w = await ensureWorktree(repo, 'run-gc', 't1')
    const ref = await worktreeRefFromPath(repo, w.path, w.branch)
    check('从遗留目录反推 ref（taskId / baseRef）', ref.taskId === 't1' && ref.baseRef === base, JSON.stringify({ taskId: ref.taskId, base: ref.baseRef }))
    write(path.join(w.path, 'k.txt'), 'changed\n')
    const m = await mergeWorktree(ref)
    check('反推 ref 可用于合并', m.ok === true && read(path.join(repo, 'k.txt')) === 'changed\n', m.error ?? '')
    await discardWorktree(ref)

    const oldWt = await ensureWorktree(repo, 'run-gc', 'old')
    const oldTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    fs.utimesSync(oldWt.path, oldTime, oldTime)
    const gc = await gcWorktrees(repo, {})
    check('GC：清掉超过 7 天的受管 worktree', gc.removed.length === 1 && !fs.existsSync(oldWt.path), JSON.stringify(gc))

    const freshWt = await ensureWorktree(repo, 'run-gc', 'fresh')
    const gc2 = await gcWorktrees(repo, {})
    check('GC：保留新的 worktree', gc2.removed.length === 0 && fs.existsSync(freshWt.path), JSON.stringify(gc2))
  }
} finally {
  for (const dir of TMP.reverse()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* 临时目录清不掉不影响判定 */
    }
  }
}

console.log(`\n${failures === 0 ? '任务级 worktree 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
