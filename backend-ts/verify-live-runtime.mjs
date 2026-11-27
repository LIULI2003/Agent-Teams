/**
 * 运行时实时输出（2026-11-26）
 *
 * 用法：node backend-ts/verify-live-runtime.mjs
 *
 * 覆盖三件事：
 *   1. `appendTail` 只保留尾部、不会把整份构建日志攒在内存里；
 *   2. `bumpRuntime` 的版本号按组递增（/events 的 live 流靠它判断"变了才推"）；
 *   3. `thread` 回给前端的步骤带后台 job 的 `tail`，但会截断到 2000 字
 *      （1.2 秒推一次，整份 Maven 日志会把响应撑爆）。
 */
import { appendTail, bumpRuntime, resetRuntimeForSession, rt, runtimeRev } from './core/runtime.ts'
import { beginRun, clearRuns, snapshot as watchSnapshot } from './capability/watchdog.ts'
import {
  applyToolUpdate,
  liveSnapshot,
  publishLive,
  publishPlanDraft,
  publishQuestion,
  publishText,
  stepsSnapshot,
  subscribeLive,
  taskSessionTag,
} from './core/live.ts'
import { createThreadRpc } from './rpc/thread.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// ── 1) 尾部截断 ──────────────────────────────────────────────────────
check('appendTail 拼接两段', appendTail('ab', 'cd') === 'abcd')
const long = appendTail('x'.repeat(100), 'y'.repeat(100), 120)
check('appendTail 只保留最后 max 个字符', long.length === 120 && long.endsWith('y'.repeat(100)), `${long.length}`)
check('appendTail 默认上限是 4000 字符', appendTail('', 'z'.repeat(4010)).length === 4000)
check('appendTail 空输入返回空串', appendTail(undefined, undefined) === '')

// ── 2) 运行时版本号 ──────────────────────────────────────────────────
const gid = 'g-live-test'
const before = runtimeRev(gid)
bumpRuntime(gid)
bumpRuntime(gid)
check('bumpRuntime 让版本号按次递增', runtimeRev(gid) === before + 2, `${before} → ${runtimeRev(gid)}`)
check('不同组的版本号互不影响', runtimeRev('g-other-live') === 0, String(runtimeRev('g-other-live')))

// ── 2b) 切换会话必须清空上一会话的瞬时状态 ─────────────────────────
const resetGid = 'g-session-reset'
const rr = rt(resetGid)
rr.busy = true
rr.streams.set('GLM', '旧输出')
rr.thinking.set('GLM', '旧思考')
rr.reasoning.set('GLM', '旧推理')
rr.steps = [{ agent: 'GLM', name: 'read', label: 'read', target: 'old', args: '', ok: true, ms: 1, ts: '' }]
rr.livePaths = ['old.ts']
rr.workers.set('GLM', { agent: 'GLM', taskId: 'old', status: 'done', reason: '', at: 1 })
beginRun(resetGid, 'GLM', 'dsh')
resetRuntimeForSession(resetGid)
clearRuns(resetGid)
check('切换会话清掉 busy / 输出 / 思考 / 步骤 / 工人终态',
  !rr.busy && rr.streams.size === 0 && rr.thinking.size === 0 && rr.reasoning.size === 0 &&
    rr.steps.length === 0 && rr.livePaths.length === 0 && rr.workers.size === 0)
check('切换会话清掉旧巡检 run', watchSnapshot(resetGid).runs.length === 0)

// ── 3) thread 的步骤带 tail，但会截断 ────────────────────────────────
const db = {
  exec: () => undefined,
  prepare(sql) {
    return {
      get: () => (sql.includes('FROM groups') ? { id: gid, name: '实时组', workspace_path: '/ws', kind: 'work', mode: 'work' } : undefined),
      all: () => [],
      run: () => ({ changes: 0 }),
    }
  },
}
const rpc = createThreadRpc({
  db,
  convDb: () => null,
  convSessionOf: () => '',
  currentGroupId: () => gid,
  listTickets: () => [],
  resolvedPerm: () => 'workspace-full',
  workspaceFor: (_gid, ws) => ws ?? '/ws',
})

const r = rt(gid)
r.busy = false
r.streams.clear()
r.streams.set('GLM', '正在写 Login.java')
r.steps = [
  { agent: 'GLM', name: 'read', label: 'read', target: 'x', args: '', ok: true, ms: 12, ts: '10:00:00' },
  {
    agent: 'GLM',
    name: 'pwsh',
    label: 'pwsh',
    target: 'mvn package',
    args: '',
    ok: null,
    ms: 0,
    ts: '10:00:01',
    callId: 'c9',
    jobId: 'bash-abc',
    tail: 'y'.repeat(5000),
  },
]
const out = rpc.thread({})
check('thread 里带 worker 的流式正文', out.streams?.GLM === '正在写 Login.java', JSON.stringify(out.streams))
check('thread 步骤带 tail', typeof out.steps[1].tail === 'string' && out.steps[1].tail.length === 2000, String(out.steps[1].tail?.length))
check('tail 截的是尾部（保留最新日志）', out.steps[1].tail.endsWith('yyyy'), out.steps[1].tail.slice(-8))
check('jobId / callId 原样带回', out.steps[1].jobId === 'bash-abc' && out.steps[1].callId === 'c9', JSON.stringify({ j: out.steps[1].jobId, c: out.steps[1].callId }))
check('没有 tail 的步骤不受影响', out.steps[0].tail === undefined)

// 只给最近 12 条保留 tail：更早的清空（流程图要历史，但不需要旧日志正文）
{
  r.steps = Array.from({ length: 20 }, (_, i) => ({
    agent: 'GLM', name: 'pwsh', label: 'pwsh', target: `cmd${i}`, args: '', ok: true, ms: 1, ts: '10:00:00',
    callId: `old${i}`, tail: `tail-${i}`,
  }))
  const out2 = rpc.thread({})
  check('历史步骤的 tail 被清空（不让旧日志占传输）', out2.steps[0].tail === '' && out2.steps[7].tail === '', JSON.stringify(out2.steps[0]))
  check('最近 12 条仍带 tail', out2.steps[19].tail === 'tail-19' && out2.steps[8].tail === 'tail-8', JSON.stringify(out2.steps[19]))
}

// ── 4) live 快照：只读内存、只带尾部、步骤只取最近 12 条 ────────────────
{
  r.streams.set('Qwen', 'q'.repeat(9000))
  r.steps = Array.from({ length: 20 }, (_, i) => ({
    agent: 'GLM', name: 'read', label: 'read', target: `f${i}`, args: '', ok: true, ms: 1, ts: '10:00:00',
    callId: `c${i}`,
  }))
  r.steps[19].tail = 't'.repeat(3000)
  const live = liveSnapshot(gid)
  check('live 快照带 full 标记（前端据此整体替换）', live.full === true)
  check('live 快照带版本号', typeof live.rev === 'number' && live.rev === runtimeRev(gid), String(live.rev))
  check('live 正文只留尾部 4000 字', live.streams.Qwen.length === 4000 && live.streams.Qwen.endsWith('qqqq'), String(live.streams.Qwen.length))
  check('live 步骤只取最近 12 条', live.steps.length === 12 && live.steps[11].target === 'f19', String(live.steps.length))
  check('live 单条 tail 截到 1200 字', live.steps[11].tail.length === 1200, String(live.steps[11].tail.length))
  check('没有草稿时 planDraft 为 null', live.planDraft === null, JSON.stringify(live.planDraft))
  // steps 流（800ms）比 live 更"重"：条数多、tail 更短，否则一次推几百 KB
  const stepsSnap = stepsSnapshot(gid)
  check('steps 快照只留最近 60 条', stepsSnap.steps.length === 20, String(stepsSnap.steps.length))
  check('steps 快照带 busy 标记', stepsSnap.busy === false, String(stepsSnap.busy))
  check('steps 快照的 tail 截到 800 字', stepsSnap.steps[19].tail.length === 800, String(stepsSnap.steps[19].tail.length))
}

// ── 5) 后台 job 增量归位到工具步骤 ────────────────────────────────────
{
  r.steps = [{ agent: 'GLM', name: 'pwsh', label: 'pwsh', target: '', args: '', ok: true, ms: 30, ts: '10:00:01', callId: 'c42' }]
  const revBefore = runtimeRev(gid)
  check('命不中 callId 时返回 null（不凭空造步骤）', applyToolUpdate(gid, { callId: 'nope', text: 'x', jobId: 'j1' }) === null)
  const hit = applyToolUpdate(gid, { callId: 'c42', text: 'BUILD 1/3\n', jobId: 'j1' })
  check('命中 callId 时返回那条步骤（调用方据此推送）', hit === r.steps[0] && hit?.callId === 'c42', JSON.stringify(hit))
  check('增量追加到 tail 且补上 jobId', r.steps[0].tail === 'BUILD 1/3\n' && r.steps[0].jobId === 'j1', JSON.stringify(r.steps[0]))
  check('job 未结束 → 步骤保持进行中（ok=null）', r.steps[0].ok === null, String(r.steps[0].ok))
  applyToolUpdate(gid, { callId: 'c42', text: 'BUILD OK\n', jobId: 'j1', done: true, ok: true })
  check('job 结束 → 按终态收尾、tail 继续累积', r.steps[0].ok === true && r.steps[0].tail.endsWith('BUILD OK\n'), JSON.stringify(r.steps[0]))
  check('命中的每次增量都会 bump 版本号（命不中的不算）', runtimeRev(gid) === revBefore + 2, `${revBefore} → ${runtimeRev(gid)}`)
}

// ── 6) 事件总线：增量补丁 40ms 合并、同组广播、取消后不再收 ─────────────
{
  const frames = []
  const off = subscribeLive(gid, (p) => frames.push(p))
  publishText(gid, 'streams', 'GLM', 'he')
  publishText(gid, 'streams', 'GLM', 'hello')
  publishText(gid, 'reasoning', 'GLM', 'think')
  publishLive(gid, { steps: [{ agent: 'GLM', name: 'read', label: 'read', target: 'a', args: '', ok: null, ms: 0, ts: '1', callId: 's1' }] })
  await new Promise((r) => setTimeout(r, 90))
  check('同一窗口的多个补丁合并成一帧', frames.length === 1, `${frames.length}`)
  check('同一成员的正文后写覆盖前写', frames[0]?.streams?.GLM === 'hello', JSON.stringify(frames[0]?.streams))
  check('不同字段合并进同一帧', frames[0]?.reasoning?.GLM === 'think' && frames[0]?.steps?.[0]?.callId === 's1', JSON.stringify(frames[0]))
  off()
  publishText(gid, 'streams', 'GLM', 'after-off')
  await new Promise((r) => setTimeout(r, 90))
  check('取消订阅后不再收到帧', frames.length === 1, `${frames.length}`)
}

// ── 7) 计划草稿推送 + 审批问题推送（卡片不再靠轮询）─────────────────────
{
  const frames = []
  const off = subscribeLive(gid, (p) => frames.push(p))
  publishPlanDraft(gid, '# 计划：修登录\n\n## 目标\n', false)
  await new Promise((r) => setTimeout(r, 90))
  check('草稿进 runtime 且推给订阅者', rt(gid).planDraft?.text.includes('修登录') && frames[0]?.planDraft?.text.includes('修登录'), JSON.stringify(frames[0]))
  check('快照里也带草稿（刷新页面能接上）', liveSnapshot(gid).planDraft?.chars > 0, JSON.stringify(liveSnapshot(gid).planDraft))
  check('thread 里也带草稿（重新加载能接上）', rpc.thread({}).planDraft?.text.includes('修登录'), JSON.stringify(rpc.thread({}).planDraft))
  publishQuestion(gid, { id: 'q1', kind: 'plan-review', detail: '# 计划：修登录' })
  await new Promise((r) => setTimeout(r, 90))
  const qFrame = frames.find((f) => 'question' in f)
  check('问题一落库就有一帧 question（前端立刻弹卡）', qFrame?.question?.id === 'q1', JSON.stringify(qFrame))
  publishQuestion(gid, null)
  await new Promise((r) => setTimeout(r, 90))
  check('回答/取消后推 question:null 收起卡片', frames.some((f) => 'question' in f && f.question === null), JSON.stringify(frames.slice(-2)))
  check('收起问题时同时清掉草稿', rt(gid).planDraft === null, JSON.stringify(rt(gid).planDraft))
  off()
}

// ── 8) 任务会话档位（默认每成员一个项目会话）──────────────────────────
{
  const old = process.env.AT_TASK_SESSION
  try {
    delete process.env.AT_TASK_SESSION
    check('默认档位=member：任务不带 sessionTag（复用成员会话）', taskSessionTag('t1', 'wr1') === undefined, String(taskSessionTag('t1', 'wr1')))
    process.env.AT_TASK_SESSION = 'task'
    check('task 档位：每个工单一个会话', taskSessionTag('t1', 'wr1') === 'task-t1', String(taskSessionTag('t1', 'wr1')))
    process.env.AT_TASK_SESSION = 'run'
    check('run 档位：每轮一个会话', taskSessionTag('t1', 'wr1') === 'run-wr1', String(taskSessionTag('t1', 'wr1')))
    check('没有 runId 时不生成空 tag', taskSessionTag('t1', '') === undefined)
  } finally {
    if (old === undefined) delete process.env.AT_TASK_SESSION
    else process.env.AT_TASK_SESSION = old
  }
}

// 清理，别把状态留给后面的用例（同进程只有这一个文件）
r.steps = []
r.streams.clear()

console.log(`\n${failures === 0 ? '运行时实时输出校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
