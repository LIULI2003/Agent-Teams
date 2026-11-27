/**
 * liveStreams.js 的单测（纯函数，不需要 DOM / React）。
 *
 * 用法：node ui-react/verify-live-streams.mjs
 * 退出码：0 = 全过；1 = 失败。
 *
 * 为什么要有它：worker 的流式正文以前被 `.filter((x) => !workerNames.has(x.nm))`
 * 直接丢掉，界面只剩工具行 —— 看起来"静默几十秒"。这段拆分逻辑抽成纯函数后，
 * 用固定输入钉住："接活的人进执行卡、负责人进聊天、尾部只留最后几行"。
 */
import { applyLive, lastLine, liveQuestion, mergeLiveSteps, splitStreams, workerSet } from './src/lib/liveStreams.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// ── 1) 谁算"接活中"：只认 assigned / fixing 的接单人 ────────────────────
const workers = workerSet([
  { assignee: 'GLM', status: 'assigned' },
  { assignee: 'Qwen', status: 'fixing' },
  { assignee: 'kimi', status: 'done' },
  { assignee: '', status: 'assigned' },
])
check('接单人集合只含 assigned/fixing', workers.size === 2 && workers.has('GLM') && workers.has('Qwen'), JSON.stringify([...workers]))

// ── 2) 拆分：worker 进执行卡，负责人进聊天气泡 ──────────────────────────
const { chat, workers: w } = splitStreams(
  { 负责人: '我来安排一下', GLM: '正在写 Login.java', 'task-3::Qwen': '写 Vue 页面' },
  workers,
)
check('负责人留在聊天流', chat.length === 1 && chat[0].nm === '负责人', JSON.stringify(chat))
check('两个接活成员进执行卡', w.length === 2 && w[0].nm === 'GLM' && w[1].nm === 'Qwen', JSON.stringify(w))
check('带 ::任务 后缀的名字也能归位', w.some((x) => x.nm === 'Qwen'), JSON.stringify(w.map((x) => x.nm)))
check('正文原样带出', w[0].txt === '正在写 Login.java', JSON.stringify(w[0]))

// ── 3) 空输入不抛 ────────────────────────────────────────────────────
check('没有流式内容时返回两个空数组', splitStreams(null, workers).chat.length === 0 && splitStreams(undefined, workers).workers.length === 0)

// ── 4) 一行预览：压空白 + 截尾 ────────────────────────────────────────
check('单行直接返回', lastLine('hello  world') === 'hello world', lastLine('hello  world'))
check('超长时保留尾部并加省略号', lastLine('x'.repeat(200), 10) === '…' + 'x'.repeat(10), lastLine('x'.repeat(200), 10))
check('空文本返回空串', lastLine('') === '')

// ── 5) live 步骤合并：按 callId 更新、不重复追加、不丢历史 ────────────
const merged = mergeLiveSteps(
  [
    { callId: 'c1', name: 'read', ok: true, ms: 20 },
    { callId: 'c2', name: 'pwsh', ok: null, ms: 0, tail: 'Building...' },
  ],
  [
    { callId: 'c2', name: 'pwsh', ok: null, ms: 0, tail: 'Building...\nBUILD OK', jobId: 'bash-1' },
    { callId: 'c3', name: 'edit', ok: null, ms: 0 },
  ],
)
check('同 callId 就地更新（tail 变长、jobId 补上）', merged.length === 3 && merged[1].tail.includes('BUILD OK') && merged[1].jobId === 'bash-1', JSON.stringify(merged))
check('历史步骤没被丢', merged[0].name === 'read' && merged[0].ok === true)
check('没有 callId 的步骤追加到末尾', merged[2].callId === 'c3')

// ── 8) live 帧合并（2026-11-26 起服务端推的是增量补丁 / 全量快照）────────
{
  const state = {
    busy: true,
    messages: [{ id: 'm1' }],
    streams: { GLM: 'old', Lead: 'lead-old' },
    reasoning: { GLM: 'r1' },
    steps: [{ callId: 'c1', name: 'pwsh', ok: null, tail: 'a' }],
    planDraft: null,
  }
  const patch = {
    streams: { GLM: 'new', Qwen: 'q' },
    steps: [{ callId: 'c1', name: 'pwsh', ok: true, tail: 'ab' }],
    planDraft: { text: '# 计划', chars: 4, closed: false },
  }
  const next = applyLive(state, patch)
  check('补丁按成员合并正文（没动的成员保留）', next.streams.GLM === 'new' && next.streams.Qwen === 'q' && next.streams.Lead === 'lead-old', JSON.stringify(next.streams))
  check('补丁不动消息数组（引用不变）', next.messages === state.messages)
  check('补丁按 callId 更新步骤', next.steps.length === 1 && next.steps[0].ok === true && next.steps[0].tail === 'ab', JSON.stringify(next.steps))
  check('补丁里的 planDraft 被接收', next.planDraft?.text === '# 计划', JSON.stringify(next.planDraft))
  check('补丁不覆盖 busy（全量帧才带）', next.busy === true)

  const withWorker = applyLive(next, { workers: { GLM: { agent: 'GLM', taskId: 't1', status: 'blocked', reason: '无产出', at: 1 } } })
  check('worker/closed 补丁按成员合并', withWorker.workers?.GLM?.status === 'blocked', JSON.stringify(withWorker.workers))
  check('worker 终态不影响其他字段', withWorker.streams.GLM === 'new' && withWorker.busy === true)

  const full = applyLive(withWorker, {
    full: true,
    busy: false,
    streams: { GLM: 'tail-only' },
    reasoning: {},
    steps: [{ callId: 'c2', name: 'read', ok: true }],
    workers: {},
  })
  check('全量帧整体替换正文（已下线的成员被移除）', Object.keys(full.streams).length === 1 && full.streams.GLM === 'tail-only', JSON.stringify(full.streams))
  check('全量帧更新 busy', full.busy === false)
  check('全量帧整体替换 workers（已清空的终态不残留）', !full.workers?.GLM, JSON.stringify(full.workers))
  check('全量帧合并步骤且保留历史', full.steps.length === 2 && full.steps[1].callId === 'c2', JSON.stringify(full.steps))
  check('全量帧没带 planDraft 时保留原值', full.planDraft?.text === '# 计划', JSON.stringify(full.planDraft))
}

// ── 9) 审批卡信号：只有带 question 字段的帧才动作 ───────────────────────
{
  check('普通帧不触发弹卡', liveQuestion({ streams: { GLM: 'x' } }).present === false)
  check('问题帧带出 question', liveQuestion({ question: { id: 'q1', kind: 'plan-review' } }).question?.id === 'q1')
  check('收卡帧 question 为 null', liveQuestion({ question: null }).present === true && liveQuestion({ question: null }).question === null)
  check('空输入不抛', liveQuestion(null).present === false && applyLive(null, {}) === null)
}

console.log(`\n${failures === 0 ? 'liveStreams 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
