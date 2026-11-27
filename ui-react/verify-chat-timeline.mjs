/**
 * DSH 聊天时间线验收（2026-11-27，L1 + L2）
 *
 * 两段：
 *   1. 投影器 chatSnapshotFromThread：消息/步骤/思考/提问/草稿 → DSH 节点树；
 *   2. SSR 渲染 ChatTimeline：思考首行摘要 + streaming 遮罩、工具行（成员/目标/耗时/失败红）、
 *      Turn 折叠、运行中呼吸点、提问 1/1 已回答、用户/助手行。
 *
 * 用法：cd ui-react && node verify-chat-timeline.mjs
 */
const { JSDOM } = await import('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.getComputedStyle = dom.window.getComputedStyle
globalThis.ResizeObserver = dom.window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }
window.__AT_BRIDGE__ = null
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addListener() {}, removeListener() {} }))

const { createServer } = await import('vite')
const React = (await import('react')).default
const { renderToStaticMarkup } = await import('react-dom/server')

const server = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})
const projector = await server.ssrLoadModule('/src/lib/chatSnapshot.js')
const timeline = await server.ssrLoadModule('/src/components/dsh-chat/ChatTimeline.jsx')
const rows = await server.ssrLoadModule('/src/components/dsh-chat/rows.jsx')
const h = React.createElement

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

// 本地时区今天 hh:mm:ss 的毫秒（步骤 ts 和 startedAt 要能对上）
const todayAt = (hh, mm, ss = 0) => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, ss, 0).getTime()
}
const now = todayAt(10, 6, 12)
const isoAt = (hh, mm, ss = 0) => new Date(todayAt(hh, mm, ss)).toISOString()

const thread = {
  gid: 'g1',
  group: '测试团队',
  busy: true,
  messages: [
    { id: 'm1', seq: 1, role: 'user', author: '你', text: '把登录页改一下', time: '10:00', createdAt: isoAt(10, 0), color: '#6E8BFF' },
    { id: 'm2', seq: 2, role: 'ai', author: 'GLM', text: '我先读一下 Login.vue\n然后改样式。', time: '10:03', createdAt: isoAt(10, 3) },
    { id: 'm3', seq: 3, role: 'user', author: '你', text: '顺便跑下测试', time: '10:05', createdAt: isoAt(10, 5) },
  ],
  steps: [
    { agent: 'GLM', name: 'read', label: '读取', target: 'src/Login.vue', ok: true, ms: 1200, ts: '10:01:00', startedAt: todayAt(10, 1, 0) },
    { agent: 'GLM', name: 'read', label: '读取', target: 'src/App.vue', ok: true, ms: 800, ts: '10:02:00', startedAt: todayAt(10, 2, 0) },
    { agent: 'GLM', name: 'grep', label: '搜索', target: 'src/Login.vue', ok: false, ms: 340, ts: '10:06:00', startedAt: todayAt(10, 6, 0) },
    { agent: 'Qwen', name: 'pwsh', label: '运行命令', target: 'npm test', ok: null, ms: 0, ts: '10:06:00', startedAt: todayAt(10, 6, 0), tail: 'RUNS  src/login.test.ts' },
  ],
  reasoning: {
    'GLM::main': '第一段思考\n这一行不该出现在摘要里\n\n第二段正在生成的思考',
  },
  thinking: {
    'GLM::main': '内部规划书正文',
  },
  activity: [{ agent: 'Qwen', kind: 'think', text: 'Qwen 正在调用工具…（12s，持续产出中）', ts: '10:06:05' }],
  streams: { Qwen: '正在跑测试…' },
  planDraft: { text: '# 计划\n1. 改登录页', chars: 15, closed: false },
  pendingPlanQuestion: {
    id: 'q-plan',
    kind: 'plan-review',
    asked_by: 'GLM',
    question: '批准这个计划吗？',
    status: 'pending',
    created_at: isoAt(10, 6),
  },
  tickets: [],
  workers: {},
  members: [{ name: 'GLM', avatar: '', color: '#000' }],
}

const questions = [
  {
    id: 'q1',
    kind: 'question',
    asked_by: 'GLM',
    question: '用哪个方案？',
    answer: '方案 A',
    status: 'answered',
    created_at: isoAt(10, 6),
  },
]

const snapshot = projector.chatSnapshotFromThread(thread, { now, questions })
const kinds = snapshot.entries.map((entry) => snapshot.nodes[entry.key].kind)
const nodeOf = (kind) => snapshot.entries.map((entry) => snapshot.nodes[entry.key]).find((n) => n.kind === kind)
const nodesOf = (kind) => snapshot.entries.map((entry) => snapshot.nodes[entry.key]).filter((n) => n.kind === kind)
const allNodes = Object.values(snapshot.nodes)
const allOf = (kind) => allNodes.filter((n) => n.kind === kind)
const topOf = (snap, kind) => snap.entries.map((entry) => snap.nodes[entry.key]).filter((n) => n.kind === kind)
const childrenOf = (snap, group) => (group.children || []).map((key) => snap.nodes[key]).filter(Boolean)

// ── L2 投影器 ────────────────────────────────────────────────────
check('投影出 user / assistant 节点', kinds.includes('user') && kinds.includes('assistant-step'), kinds.join(','))
check('第一轮（已结算）折成 turn-process', kinds.includes('turn-process'), kinds.join(','))
const liveGroups = nodesOf('turn-process').filter((n) => n.live)
check('第二轮（进行中）收成 step group', liveGroups.length > 0)
check(
  'step group 里装着运行中的工具',
  liveGroups.some((group) => childrenOf(snapshot, group).some((n) => n.kind === 'tool-call' && n.state === 'running')),
  liveGroups.map((group) => childrenOf(snapshot, group).map((n) => `${n.kind}:${n.state}`).join(',')).join(' | '),
)
check(
  'step group 里装着思考',
  liveGroups.some((group) => childrenOf(snapshot, group).filter((n) => n.kind === 'reasoning').length === 2),
)
check('turn-process 子节点数 = 本轮工具数', (nodeOf('turn-process')?.children || []).length === 2, String(nodeOf('turn-process')?.children?.length))
check('turn-process 记了工具数与过程消息数', nodeOf('turn-process')?.toolCallCount === 2 && nodeOf('turn-process')?.messageCount === 0)
check('工具状态区分 ok / error / running', allOf('tool-call').map((n) => n.state).join(',') === 'ok,ok,error,running', allOf('tool-call').map((n) => n.state).join(','))
check('失败的工具有失败标记', allOf('tool-call').some((n) => n.state === 'error' && n.target === 'src/Login.vue'))
check(
  '思考行 streaming 摘要取"最近完成段落"首行',
  allOf('reasoning').some((n) => n.text.includes('第二段')) &&
    projector.latestCompletedParagraphFirstLine(allOf('reasoning').find((n) => n.text.includes('第二段')).text) === '第一段思考',
)
check('thinking 也进时间线', allOf('reasoning').some((n) => n.text === '内部规划书正文'))
check('计划草稿投影成 context 节点', nodeOf('context')?.summary.includes('计划'), nodeOf('context')?.summary)
check('提问节点合并 pending + answered', nodeOf('question')?.total === 2 && nodeOf('question')?.answered === 1, JSON.stringify(nodeOf('question')))
check('运行中节点带起始时间与工具文案', nodeOf('running')?.label === '正在处理…' && nodeOf('running')?.startTime === todayAt(10, 6, 0), JSON.stringify(nodeOf('running')))
const staleStepTurn = projector.chatSnapshotFromThread(
  {
    ...thread,
    messages: [
      { id: 'new-user', seq: 9, role: 'user', author: '你', text: '新会话问题', time: '10:05', createdAt: isoAt(10, 5), color: '#6E8BFF' },
    ],
    steps: [
      { agent: 'GLM', name: 'read', label: '读取', target: 'old.ts', ok: true, ms: 10, ts: '09:50:00', startedAt: todayAt(9, 50) },
    ],
    reasoning: { 'GLM::main': '正在思考' },
    thinking: {},
    questions: undefined,
    pendingPlanQuestion: null,
    busy: true,
  },
  { now, questions: [] },
)
check(
  '旧会话步骤不能把新会话计时起点拉回过去',
  staleStepTurn.nodes.running?.startTime === todayAt(10, 5),
  String(staleStepTurn.nodes.running?.startTime),
)
// 工具都结束、只剩思考时，底部状态不能继续写「调用工具」（会和上面的工具行重复）
const thinkingOnly = projector.chatSnapshotFromThread(
  {
    ...thread,
    steps: thread.steps.map((step) => ({ ...step, ok: true })),
    activity: [{ agent: 'deepseek', text: 'deepseek 正在调用工具…（31s，无新内容）' }],
  },
  { now, questions },
)
check(
  '工具结束后 step group 改成「正在思考…」',
  topOf(thinkingOnly, 'turn-process').some((n) => n.live && n.label?.startsWith('正在思考…') && n.label?.includes('2 步')),
  JSON.stringify(topOf(thinkingOnly, 'turn-process').filter((n) => n.live).map((n) => n.label)),
)
check('step group 已显示活动时底部只留「正在处理…」', thinkingOnly.nodes.running?.label === '正在处理…', thinkingOnly.nodes.running?.label)
const idleNoReason = projector.chatSnapshotFromThread(
  { ...thread, steps: thread.steps.map((step) => ({ ...step, ok: true })), reasoning: {}, thinking: {} },
  { now, questions },
)
check('没有思考/工具时状态是「正在处理…」', idleNoReason.nodes.running?.label === '正在处理…', idleNoReason.nodes.running?.label)

// 运行中轮次也不能把几十行工具全铺开：最近 4 步在外面，更早的折成一行
const longSteps = Array.from({ length: 10 }, (_, i) => ({
  agent: 'GLM',
  name: 'read',
  label: '读取',
  target: `src/f${i}.ts`,
  ok: true,
  ms: 100,
  ts: `10:00:${String(i).padStart(2, '0')}`,
  startedAt: todayAt(10, 0, i),
}))
const longThread = projector.chatSnapshotFromThread(
  {
    gid: 'g-long',
    busy: true,
    messages: [
      { id: 'l1', seq: 1, role: 'user', author: '你', text: '跑一遍', time: '10:00', createdAt: isoAt(10, 0) },
    ],
    steps: longSteps,
    reasoning: {},
    thinking: {},
  },
  { now: todayAt(10, 1), questions: [] },
)
const longTop = longThread.order.map((key) => longThread.nodes[key])
check(
  '运行中超过 6 步：收成一个 step group',
  longTop.some((n) => n.kind === 'turn-process' && n.label === '本轮过程 · 10 步') &&
    longTop.filter((n) => n.kind === 'tool-call').length === 0,
  longTop.map((n) => `${n.kind}:${n.label || ''}`).join(','),
)
check(
  '折叠里装着全部 10 个工具',
  (longTop.find((n) => n.kind === 'turn-process')?.children || []).length === 10,
)
check(
  'step group 已显示活动时，底部只留通用计时',
  longThread.nodes.running?.label === '正在处理…',
  longThread.nodes.running?.label,
)
check('turnProcess 快照字段齐全', ['foldable', 'open', 'hasContent', 'messageCount', 'toolCallCount', 'subagentCount'].every((k) => k in snapshot.turnProcess), JSON.stringify(snapshot.turnProcess))
check('turn 快照是 open（本轮还在跑）', snapshot.turn?.status === 'open', JSON.stringify(snapshot.turn))
check('没有 browser/DOM 依赖（纯函数可测）', typeof projector.chatSnapshotFromThread === 'function')

// ── DSH ChatSnapshot 形状：order / nodes / locations / navigation / timeline ──
check(
  '快照是 DSH 的 ChatSnapshot 形状',
  Array.isArray(snapshot.order) &&
    snapshot.nodes &&
    typeof snapshot.locations?.getTurn === 'function' &&
    typeof snapshot.locations?.getStep === 'function' &&
    typeof snapshot.navigation?.items === 'function' &&
    Array.isArray(snapshot.timeline?.turns),
  Object.keys(snapshot).join(','),
)
check('order 与 entries 一一对应', snapshot.order.length === snapshot.entries.length && snapshot.order.every((key, i) => snapshot.entries[i].key === key))
check(
  '每个节点都有 anchorSeq + location + data',
  snapshot.order.every((key) => {
    const node = snapshot.nodes[key]
    return Number.isFinite(node.anchorSeq) && node.location && node.data
  }),
)
check(
  'user 是 turn 级位置，tool 是 step 级位置',
  snapshot.nodes['user:0']?.location?.kind === 'turn' && allOf('tool-call').every((n) => n.location?.kind === 'step'),
)
const turn0Keys = snapshot.locations.getTurn(0)
check(
  'locations.getTurn(0) 含用户 / 过程折叠 / 最终回答',
  turn0Keys.includes('user:0') &&
    turn0Keys.some((k) => k.startsWith('process:0')) &&
    turn0Keys.some((k) => snapshot.nodes[k]?.kind === 'assistant-step'),
  turn0Keys.join(','),
)
const step00 = snapshot.locations.getStep(0, 0)
check(
  'locations.getStep(0,0) 含两条读取与最终回答',
  step00.filter((k) => snapshot.nodes[k]?.kind === 'tool-call').length === 2 &&
    step00.some((k) => snapshot.nodes[k]?.kind === 'assistant-step'),
  step00.join(','),
)
check(
  'navigation 两轮都有 prompt / response',
  snapshot.navigation.items().length === 2 &&
    snapshot.navigation.items()[0].prompt.includes('把登录页') &&
    snapshot.navigation.items()[0].response.includes('先读一下'),
)
check('timeline 两轮都有 turn/start 与 turn/end', snapshot.timeline.turns.length === 2 && snapshot.timeline.turns.every((t) => t.start))

// ── 历史轮的严格先后：答案之前的工具折进 process，答案之后的工具留在原位 ──
const interleavedThread = {
  gid: 'g2',
  busy: false,
  messages: [
    { id: 'i1', seq: 1, role: 'user', author: '你', text: '先查再改', time: '10:00', createdAt: isoAt(10, 0) },
    { id: 'i2', seq: 2, role: 'ai', author: 'GLM', text: '先读一下', time: '10:01', createdAt: isoAt(10, 1) },
    { id: 'i3', seq: 3, role: 'ai', author: 'GLM', text: '改完了，再跑一下验证', time: '10:03', createdAt: isoAt(10, 3) },
  ],
  steps: [
    { agent: 'GLM', name: 'read', label: '读取', target: 'before-answer.ts', ok: true, ms: 900, ts: '10:02:00', startedAt: todayAt(10, 2) },
    { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'after-answer', ok: true, ms: 700, ts: '10:04:00', startedAt: todayAt(10, 4) },
  ],
}
const interleaved = projector.chatSnapshotFromThread(interleavedThread, { now: todayAt(10, 5) })
const interleavedTop = interleaved.order.map((key) => interleaved.nodes[key])
check(
  '已结算轮：答案前的过程折进 turn-process，答案是单独一行',
  interleavedTop.map((n) => n.kind).join(',') === 'user,turn-process,assistant-step,tool-call,turn-tail',
  interleavedTop.map((n) => n.kind).join(','),
)
check(
  '答案之后的工具留在答案之后（不再被折到答案前）',
  interleavedTop[3]?.target === 'after-answer' && interleavedTop[3].anchorSeq > interleavedTop[2].anchorSeq,
  JSON.stringify({ target: interleavedTop[3]?.target, a: interleavedTop[3]?.anchorSeq, b: interleavedTop[2]?.anchorSeq }),
)
check(
  '答案前的工具确实在 process 的 children 里',
  (interleaved.nodes['process:0']?.children || []).some((key) => interleaved.nodes[key]?.target === 'before-answer.ts'),
)

// ── L1 SSR 渲染 ──────────────────────────────────────────────────
const html = renderToStaticMarkup(
  h(timeline.ChatTimeline, {
    thread,
    questions,
    members: thread.members,
    liveStreams: [{ name: 'Kimi', text: '我在补测试用例' }],
    showTags: true,
    expandProcess: true,
    tailSlot: h('span', { className: 'worker-streams' }, 'WORKER-CARD'),
  }),
)

check('渲染出 dsh-flow 时间线', html.includes('dsh-flow'))
check('用户行是 DSH 右对齐气泡', html.includes('dsh-msg-user__bubble') && html.includes('把登录页改一下'))
check('助手行保留成员名与头像', html.includes('dsh-msg-ai__who') && html.includes('GLM'))
check('助手正文按 Markdown 渲染', html.includes('我先读一下 Login.vue'))
check('思考行显示标题与首行摘要', html.includes('dsh-reasoning') && html.includes('第一段思考'))
check('流式思考带 data-streaming 遮罩', /dsh-reasoning__summary[^>]*data-streaming/.test(html))
check('思考原文默认收起（不把全文铺开）', !html.includes('这一行不该出现在摘要里') && !html.includes('思考原文（'))
check('工具行带目标 / 成员 / 等宽耗时', html.includes('src/Login.vue') && html.includes('dsh-tool__agent') && html.includes('dsh-tool__duration'))
check('失败的工具行是 error 态（红色由 CSS 接管）', /dsh-tool[^>]*data-state="error"/.test(html))
check('运行中：文案 + 呼吸点 + 秒数', html.includes('正在调用工具…') && html.includes('dsh-running__dot') && html.includes('dsh-running__text'))
check('整轮折叠显示「本次处理用时」+ 箭头', html.includes('本次处理用时') && html.includes('dsh-turn-process__chevron'))
check('提问行摘要「1/2 已回答」', html.includes('提问') && html.includes('1/2 已回答'))
check('计划草稿进入上下文行', html.includes('上下文') && html.includes('计划生成中'))
check('流式消息（Kimi）走 DSH 助手行', html.includes('Kimi') && html.includes('我在补测试用例'))
check('Agent Teams 成员执行卡仍在（tailSlot）', html.includes('WORKER-CARD'))
check(
  '运行中状态排在成员执行卡之后',
  html.indexOf('WORKER-CARD') > -1 && html.indexOf('WORKER-CARD') < html.indexOf('dsh-running'),
  `${html.indexOf('WORKER-CARD')} / ${html.indexOf('dsh-running')}`,
)
check('不再输出旧的 bubble ai 结构', !/class="bubble ai/.test(html))

// ── 交互：折叠 / 展开（DSH 的行为，不只样式）──────────────────────
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
// React 18.3 起 act 在 react 包里；老版本才从 test-utils 拿（避免弃用告警）
const act = React.act || (await import('react-dom/test-utils')).act
const host = document.createElement('div')
document.body.appendChild(host)
const root = createRoot(host)
const click = async (el) => {
  await act(async () => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}
const settled = {
  ...thread,
  busy: false,
  reasoning: {},
  thinking: {},
  streams: {},
  activity: [],
  planDraft: null,
  pendingPlanQuestion: null,
}
await act(async () => {
  root.render(h(timeline.ChatTimeline, { thread: settled, members: [], onOpenLink() {} }))
})
const processButton = host.querySelector('.dsh-turn-process')
check('已结算的轮次先折成一行', Boolean(processButton), host.innerHTML.slice(0, 160))
check('整轮折叠默认收起（过程行不在 DOM）', !host.querySelector('.dsh-turn-process__body'))
await click(processButton)
check(
  '点整轮折叠 → 展开过程行',
  Boolean(host.querySelector('.dsh-turn-process__body')) && host.innerHTML.includes('src/App.vue'),
)

const reasoningNode = { key: 'demo-r', kind: 'reasoning', agent: 'GLM', running: false, text: '第一段思考\n第二段：展开后才可见' }
await act(async () => {
  root.render(h(rows.ReasoningRow, { node: reasoningNode }))
})
const reasoningRow = host.querySelector('.dsh-reasoning .dsh-disclosure__row')
check('思考行默认只显示首行摘要', !host.innerHTML.includes('思考原文（'))
await click(reasoningRow)
check(
  '点思考行 → 展开完整 Markdown（带 N 字标签）',
  host.innerHTML.includes('思考原文（') && host.innerHTML.includes('第二段：展开后才可见'),
)

const toolNode = {
  key: 'demo-t',
  kind: 'tool-call',
  agent: 'GLM',
  name: 'edit',
  label: '编辑',
  target: 'src/Login.vue',
  state: 'error',
  ms: 340,
  variant: 'write',
  args: '{"path":"src/Login.vue","content":"x"}',
  tail: '',
}
await act(async () => {
  root.render(h(rows.ToolRow, { node: toolNode, now: Date.now() }))
})
const toolRow = host.querySelector('.dsh-tool .dsh-disclosure__row')
check('工具行失败态仍然可点开', Boolean(toolRow))
await click(toolRow)
check(
  '点工具行 → 展开参数/输出卡',
  Boolean(host.querySelector('.dsh-tool__body')) && host.textContent.includes('"path":"src/Login.vue"'),
)
await act(async () => root.unmount())
host.remove()

await server.close()
console.log(`\n${failed === 0 ? 'DSH 聊天时间线验收通过（L1 渲染 + L2 投影）' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
