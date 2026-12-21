/**
 * 任务写账本 + 重派证据门单测（2026-11-27）
 *
 * 用法：node backend-ts/verify-task-evidence.mjs
 *
 * 对应的回归清单：
 *   · java-deep（非 git）改文件能检测到；不触发重派
 *   · 任务级写账本：write/edit/apply_patch 记录 path + version
 *   · 重派逻辑按证据，不按 files.length：
 *       ① 写账本有记录 → 不换人
 *       ② 有 task_complete → 不换人
 *       ③ 交付物文件存在 → 不换人
 *       ④ 都没有且 ChangeProbe.hasChanges()=false → 才换人
 *       ⑤ 换人只换一次，之后 blocked，不再循环
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureLedgerTables, listRunEvents } from './core/runledger.ts'
import { ledgerFor, recordToolResult, seedWriteLedger } from './core/writeLedger.ts'
import { hasTestEvidence, runTaskGraph, tasksNeedingReplan } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

check(
  '测试证据：完整文本标题可用',
  hasTestEvidence('【执行命令】npm test\n【命令输出】ok\n【测试结论】PASS'),
)
check(
  '测试证据：真实 shell 工具流水可用',
  hasTestEvidence('【测试结论】PASS', [{ name: 'pwsh', ok: true, target: 'npm test' }]),
)
check(
  '测试证据：只读工具不算执行证据',
  !hasTestEvidence('【测试结论】PASS', [{ name: 'read', ok: true, target: 'src/a.ts' }]),
)
{
  const base = { id: 't', title: '阶段测试', owner: 'tester', ok: true, attempt: 1 }
  check(
    '文件已交付但测试打回也会进入自动返工',
    tasksNeedingReplan([{ ...base, testFailed: true, blocked: true }]).length === 1,
  )
  check(
    '正常完成的任务不进入返工',
    tasksNeedingReplan([{ ...base, testFailed: false, blocked: false }]).length === 0,
  )
}

const root = mkdtempSync(join(tmpdir(), 'at-evidence-'))
const ws = (name) => {
  const d = join(root, name)
  mkdirSync(d, { recursive: true })
  return d
}
const mkFile = (dir, rel, body = 'x') => {
  const abs = join(dir, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, body)
}

// ── 1) 工具参数 → 写了哪些文件（走 recordToolResult，不直接测内部函数）──
/** 用独立 run 记一次工具结果，返回账本里的路径 */
const probePaths = (tool, args, ok = true) => {
  const run = `wr-args-${tool}-${Math.random().toString(36).slice(2, 8)}`
  recordToolResult({ db: null, runId: run, gid: 'g', taskId: 't' }, tool, JSON.stringify(args), ok)
  return ledgerFor(run).paths('t')
}
{
  check('write 抽 file_path', JSON.stringify(probePaths('write', { file_path: 'backend/src/main/java/com/x/Foo.java' })) === JSON.stringify(['backend/src/main/java/com/x/Foo.java']))
  check('edit 抽 file_path', JSON.stringify(probePaths('edit', { file_path: 'a/b.js' })) === JSON.stringify(['a/b.js']))
  check(
    'apply_patch 抽多个文件',
    JSON.stringify(
      probePaths('apply_patch', {
        input: '*** Begin Patch\n*** Add File: a/One.java\n+x\n*** Update File: b/Two.vue\n*** Move to: c/Three.vue\n*** End Patch',
      }),
    ) === JSON.stringify(['a/One.java', 'b/Two.vue', 'c/Three.vue']),
  )
  check('str_replace_editor 的 view 不算写', probePaths('str_replace_editor', { command: 'view', path: 'a.js' }).length === 0)
  check('str_replace_editor 的 str_replace 算写', probePaths('str_replace_editor', { command: 'str_replace', path: 'a.js' }).length === 1)
  check('read 不算写', probePaths('read', { file_path: 'a.js' }).length === 0)
  check('失败的 write 不记账', probePaths('write', { file_path: 'x.js' }, false).length === 0)
}

// ── 2) 账本：path + version、完成信号、事件落库与回填 ──────────────
{
  const dir = mkdtempSync(join(root, 'db-'))
  const db = new DatabaseSync(join(dir, 't.db'))
  ensureLedgerTables(db)
  const RUN = 'wr-ledger'
  const deps = { db, runId: RUN, gid: 'g1', taskId: 't1' }

  recordToolResult(deps, 'write', '{"file_path":"backend/src/main/java/com/x/Foo.java"}', true)
  recordToolResult(deps, 'write', '{"file_path":"backend/src/main/java/com/x/Foo.java"}', true)
  recordToolResult(deps, 'edit', '{"file_path":"web/src/App.vue","old_string":"a","new_string":"b"}', true)
  // 同一个文件写两次：version 递增（证据面板要能说"第几次写的"）
  const recs = ledgerFor(RUN).records('t1')
  const foo = recs.find((r) => r.path === 'backend/src/main/java/com/x/Foo.java')
  check('同一文件第二次写 version=2', foo?.version === 2, String(foo?.version))
  check('账本去重后 2 个文件', ledgerFor(RUN).paths('t1').length === 2, JSON.stringify(ledgerFor(RUN).paths('t1')))
  // 失败的写不算产出
  recordToolResult(deps, 'write', '{"file_path":"failed.txt"}', false)
  check('失败的 write 不记账', !ledgerFor(RUN).paths('t1').includes('failed.txt'))

  const writes = listRunEvents(db, RUN, 100).filter((e) => e.type === 'task_write')
  check('每次写都落 task_write 事件', writes.length === 3, String(writes.length))
  check('task_write 事件带 path/tool/version', writes.some((e) => /"version":2/.test(String(e.payload))), writes.map((e) => e.payload).join(' | '))

  recordToolResult(deps, 'task_complete', '{"summary":"done"}', true)
  check('task_complete 记完成信号', ledgerFor(RUN).completed('t1') === true)
  check('task_complete 也落事件', listRunEvents(db, RUN, 100).some((e) => e.type === 'task_complete'))

  // 续跑回填：新 run 的内存账本从事件恢复
  const RUN2 = 'wr-ledger-resume'
  const seeded = seedWriteLedger(ledgerFor(RUN2), listRunEvents(db, RUN, 100).map((e) => ({ type: e.type, taskId: e.taskId, payload: e.payload })))
  check('seedWriteLedger 从事件回填', seeded >= 3 && ledgerFor(RUN2).paths('t1').length === 2, `${seeded}/${ledgerFor(RUN2).paths('t1').length}`)
  check('回填也恢复 task_complete', ledgerFor(RUN2).completed('t1') === true)
  db.close()
}

// ── 3) 调度器：证据门 ─────────────────────────────────────────────
const fakeProbe = (files) => ({
  kind: 'manifest',
  changedFiles: async () => files,
  hasChanges: async () => files.length > 0,
})

async function runGraph(opts) {
  const reassigns = []
  const ends = []
  let calls = 0
  const deps = {
    workspace: opts.workspace,
    concurrency: 2,
    // 这条用例测的是"证据门 → 换人"，不是尝试次数：默认固定 2 次、不退避，避免拖慢；
    // 3 次上限下的提示文案由 3.1b 单独覆盖。
    maxAttempts: opts.maxAttempts ?? 2,
    retryBackoffSeconds: 0,
    allMembers: ['GLM', 'Qwen'],
    handoffOf: () => '',
    addHandoff: () => {},
    call: async () => {
      calls += 1
      return { text: '', ok: true }
    },
    makeProbe: opts.makeProbe,
    taskWrites: opts.taskWrites,
    taskCompleted: opts.taskCompleted,
    testGate: opts.testGate,
    onTaskReassign: (info) => reassigns.push(info),
    onTaskEnd: (o) => ends.push({ id: o.id, ok: o.ok, blocked: o.blocked, owner: o.owner, files: o.files }),
    log: () => {},
  }
  const tasks = [{ id: 't1', title: '写接口', owner: 'GLM', ask: '写接口', deps: [], deliverable: opts.deliverable ?? [] }]
  const outcomes = await runTaskGraph(tasks, deps)
  return { outcomes, reassigns, ends, calls }
}

// 3.1 真 0 产出 → 只换一次，有系统消息
{
  const workspace = ws('zero')
  const { outcomes, reassigns, ends, calls } = await runGraph({ workspace, makeProbe: () => fakeProbe([]) })
  check('真 0 产出：换人一次', reassigns.length === 1, String(reassigns.length))
  check('真 0 产出：from=GLM / to=Qwen', reassigns[0]?.from === 'GLM' && reassigns[0]?.to === 'Qwen', JSON.stringify(reassigns[0]))
  check('换人有可显示的系统消息', reassigns[0]?.notice === 'GLM 两次无产出，已由 Qwen 接手', String(reassigns[0]?.notice))
  check('换人有证据口径的 reason', /写账本为空/.test(String(reassigns[0]?.reason)), String(reassigns[0]?.reason))
  check('换人后不再循环（4 次调用 = 2 人 × 2 次尝试）', calls === 4, String(calls))
  check('最终 blocked', outcomes[0]?.blocked === true && ends.length === 1, JSON.stringify(ends))
  check('最终 owner 是接手人', outcomes[0]?.owner === 'Qwen', String(outcomes[0]?.owner))
}

// 3.1b 默认上限 3 次时的文案：如实说 3 次，不写死"两次"
{
  const workspace = ws('zero-three')
  const { reassigns, calls } = await runGraph({ workspace, makeProbe: () => fakeProbe([]), maxAttempts: 3 })
  check('3 次上限：仍然只换一次', reassigns.length === 1, String(reassigns.length))
  check('3 次上限：换人文案如实说 3 次', reassigns[0]?.notice === 'GLM 3 次无产出，已由 Qwen 接手', String(reassigns[0]?.notice))
  check('3 次上限：6 次调用 = 2 人 × 3 次尝试', calls === 6, String(calls))
  check('3 次上限：attempt 字段记 3', reassigns[0]?.attempt === 3, String(reassigns[0]?.attempt))
}

// 3.2 写账本有记录 → 不换人（java-deep：深路径写文件也算产出）
{
  const workspace = ws('deep-java')
  const deep = 'backend/src/main/java/com/x/Foo.java'
  mkFile(workspace, deep, 'class Foo {}')
  const { outcomes, reassigns } = await runGraph({
    workspace,
    taskWrites: (id) => (id === 't1' ? [deep] : []),
    makeProbe: () => fakeProbe([]),
  })
  check('写账本有记录：不换人', reassigns.length === 0, JSON.stringify(reassigns))
  check('写账本有记录：验收判交付成立（不靠扫盘）', outcomes[0]?.ok === true, JSON.stringify(outcomes[0]))
}

// 3.3 有 task_complete → 不换人
{
  const workspace = ws('complete')
  const { outcomes, reassigns } = await runGraph({
    workspace,
    taskCompleted: (id) => id === 't1',
    makeProbe: () => fakeProbe([]),
  })
  check('有 task_complete：不换人', reassigns.length === 0, JSON.stringify(reassigns))
  check('但没文件证据：仍判 blocked', outcomes[0]?.blocked === true, JSON.stringify(outcomes[0]))
}

// 3.4 交付物文件存在 + 测试打回 → 不换人
{
  const workspace = ws('delivered')
  mkFile(workspace, 'web/src/App.vue', '<template />')
  const { outcomes, reassigns } = await runGraph({
    workspace,
    deliverable: ['web/src/App.vue'],
    makeProbe: () => fakeProbe([]),
    testGate: async () => ({ pass: false, report: '测试不通过' }),
  })
  check('交付物存在：测试打回也不换人', reassigns.length === 0, JSON.stringify(reassigns))
  check('交付物存在：任务 2 次尝试后 blocked', outcomes[0]?.attempt === 2 && outcomes[0]?.blocked === true, JSON.stringify(outcomes[0]))
}

// 3.5 探针看到改动 → 当作干活了（纯 shell 副作用）
{
  const workspace = ws('shell-side-effect')
  const { outcomes, reassigns } = await runGraph({
    workspace,
    makeProbe: () => fakeProbe(['a/b/c/d/e/f.txt']),
  })
  check('探针看到改动：验收视为有产出', outcomes[0]?.ok === true, JSON.stringify(outcomes[0]))
  check('探针看到改动：不换人', reassigns.length === 0, JSON.stringify(reassigns))
}

// 3.6 旧交付物不能让本轮下游提前开工
{
  const workspace = ws('fresh-deps')
  mkFile(workspace, 'web/base.txt', 'old-upstream')
  mkFile(workspace, 'web/downstream.txt', 'old-downstream')
  const writes = new Map()
  const timeline = []
  const asks = []
  const tasks = [
    {
      id: 't1',
      title: '上游',
      owner: 'GLM',
      ask: '写 base',
      deps: [],
      deliverable: ['web/base.txt'],
    },
    {
      id: 't2',
      title: '下游',
      owner: 'Qwen',
      ask: '写 downstream',
      deps: ['t1'],
      deliverable: ['web/downstream.txt'],
    },
  ]
  const outcomes = await runTaskGraph(tasks, {
    workspace,
    concurrency: 2,
    maxAttempts: 1,
    retryBackoffSeconds: 0,
    allMembers: ['GLM', 'Qwen'],
    handoffOf: () => '',
    addHandoff: () => {},
    makeProbe: () => fakeProbe([]),
    taskWrites: (id) => writes.get(id) ?? [],
    projectBrief: '【本轮任务地图】t1 上游 / t2 下游',
    call: async (_owner, ask, _persist, _busy, _cwd, taskId) => {
      asks.push(ask)
      timeline.push(`start:${taskId}`)
      if (taskId === 't1') {
        await new Promise((resolve) => setTimeout(resolve, 80))
        writes.set('t1', ['web/base.txt'])
        timeline.push('write:t1')
      }
      return { text: 'done', ok: true }
    },
    log: () => {},
  })
  const writeAt = timeline.indexOf('write:t1')
  const downstreamAt = timeline.indexOf('start:t2')
  check('旧文件存在时下游不会立即可运行', downstreamAt > writeAt && writeAt >= 0, JSON.stringify(timeline))
  check('上游本轮写下文件后下游放行', outcomes.length === 2 && outcomes[1]?.id === 't2', JSON.stringify(outcomes))
  check('成员任务提示带本轮任务地图', asks.every((ask) => ask.includes('【本轮任务地图】')), JSON.stringify(asks.map((ask) => ask.slice(0, 80))))
}

rmSync(root, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '写账本 / 重派证据门校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
