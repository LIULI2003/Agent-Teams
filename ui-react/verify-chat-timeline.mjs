/**
 * DSH 聊天时间线验收（2026-11-27，L1 + L2）
 *
 * 两段：
 *   1. 投影器 chatSnapshotFromThread：消息/步骤/思考/提问/草稿 → DSH 节点树（含去重）；
 *   2. SSR 渲染 ChatTimeline：Qoder 执行块模板（组头「正在执行中 · 秒」、行内
 *      状态图标/文件胶囊/思考摘要、底部「思考中…」点阵）、Turn 折叠、
 *      提问 1/1 已回答、用户/助手行；
 *   3. 过程流水整合（2026-12-19）：整块按工具种类各合一行、失败/运行中留在原位、
 *      只有一步的种类不套合并行、合并行点开还是逐行明细。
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
check('计划草稿不投影成 context 节点', !nodeOf('context'), JSON.stringify(nodeOf('context')))
check('提问节点合并 pending + answered', nodeOf('question')?.total === 2 && nodeOf('question')?.answered === 1, JSON.stringify(nodeOf('question')))
check(
  '组头 + 底部实时行同时存在（Qoder 执行块口径）',
  topOf(snapshot, 'turn-process').some((n) => n.live && n.label === '正在执行中') &&
    nodeOf('running')?.label === '正在调用工具…' &&
    snapshot.runningStartTime === todayAt(10, 6, 0),
  JSON.stringify({ live: topOf(snapshot, 'turn-process').filter((n) => n.live).map((n) => n.label), running: nodeOf('running')?.label }),
)

// 去重：thinking / reasoning 是同一段思考的两个出口；同一道题可能被下发两次
const dupThread = {
  gid: 'g-dup',
  busy: false,
  messages: [{ id: 'du1', seq: 1, role: 'user', author: '你', text: '问题', time: '10:00', createdAt: isoAt(10, 0) }],
  steps: [],
  reasoning: { 'GLM::main': '同一段思考' },
  thinking: { 'GLM::main': '同一段思考' },
}
const dupSnap = projector.chatSnapshotFromThread(dupThread, {
  now,
  questions: [
    { id: 'qd', question: '同一道题', status: 'answered', answer: 'A', created_at: isoAt(10, 0) },
    { id: 'qd', question: '同一道题', status: 'answered', answer: 'A', created_at: isoAt(10, 0) },
  ],
})
check(
  'thinking / reasoning 同文只投影一条思考',
  Object.values(dupSnap.nodes).filter((n) => n.kind === 'reasoning').length === 1,
  String(Object.values(dupSnap.nodes).filter((n) => n.kind === 'reasoning').length),
)
check(
  '同一道题重复下发只留一行提问',
  Object.values(dupSnap.nodes).filter((n) => n.kind === 'question').length === 1 &&
    Object.values(dupSnap.nodes).find((n) => n.kind === 'question')?.total === 1,
  JSON.stringify(Object.values(dupSnap.nodes).filter((n) => n.kind === 'question').map((n) => n.total)),
)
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
  staleStepTurn.runningStartTime === todayAt(10, 5),
  String(staleStepTurn.runningStartTime),
)
// 工具都结束、只剩思考时，组头不能继续写「调用工具」（会和上面的工具行重复）
const thinkingOnly = projector.chatSnapshotFromThread(
  {
    ...thread,
    steps: thread.steps.map((step) => ({ ...step, ok: true })),
    activity: [{ agent: 'deepseek', text: 'deepseek 正在调用工具…（31s，无新内容）' }],
  },
  { now, questions },
)
check(
  '运行中的组头统一写「正在执行中」，步数/成员留在数据里',
  topOf(thinkingOnly, 'turn-process').some(
    (n) => n.live && n.label === '正在执行中' && n.reasoningCount === 2 && (n.agents || []).includes('GLM'),
  ) &&
    topOf(thinkingOnly, 'turn-process').some((n) => n.live && n.toolCallCount === 2),
  JSON.stringify(
    topOf(thinkingOnly, 'turn-process')
      .filter((n) => n.live)
      .map((n) => ({ label: n.label, tools: n.toolCallCount, reasons: n.reasoningCount, agents: n.agents })),
  ),
)
check('没有在跑的工具时底部实时行写「思考中…」', thinkingOnly.nodes.running?.label === '思考中…', thinkingOnly.nodes.running?.label)
const idleNoReason = projector.chatSnapshotFromThread(
  { ...thread, steps: thread.steps.map((step) => ({ ...step, ok: true })), reasoning: {}, thinking: {} },
  { now, questions },
)
check(
  '没有思考时组头仍是「正在执行中」',
  topOf(idleNoReason, 'turn-process').some((n) => n.live && n.label === '正在执行中'),
  JSON.stringify(topOf(idleNoReason, 'turn-process').map((n) => n.label)),
)
check('底部实时行照样在（思考中…）', idleNoReason.nodes.running?.label === '思考中…')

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
  longTop.some((n) => n.kind === 'turn-process' && n.label === '正在执行中' && n.toolCallCount === 10) &&
    longTop.filter((n) => n.kind === 'tool-call').length === 0,
  longTop.map((n) => `${n.kind}:${n.label || ''}`).join(','),
)
check(
  '折叠里装着全部 10 个工具',
  (longTop.find((n) => n.kind === 'turn-process')?.children || []).length === 10,
)
check(
  '底部实时行与组头并存（一个是整块，一个是此刻）',
  longThread.nodes.running?.label === '思考中…',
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
  interleavedTop.map((n) => n.kind).join(',') === 'user,turn-process,assistant-step,tool-call',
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

const commandThread = {
  gid: 'g-command',
  busy: false,
  messages: [
    { id: 'c1', seq: 1, role: 'user', author: '你', text: '运行', time: '10:00', createdAt: isoAt(10, 0) },
    { id: 'c2', seq: 2, role: 'ai', author: 'deepseek', text: '运行结果：已启动 2 个服务。', time: '10:00', createdAt: isoAt(10, 0, 12) },
  ],
  steps: [],
}
const commandSnapshot = projector.chatSnapshotFromThread(commandThread, { now: todayAt(10, 1) })
check(
  '轮次结尾不再挂「本轮交互 + 时长」收尾行（2026-12-22：结尾给结论，不给耗时）',
  !commandSnapshot.entries.some((entry) => commandSnapshot.nodes[entry.key]?.kind === 'turn-tail'),
  commandSnapshot.entries.map((entry) => commandSnapshot.nodes[entry.key]?.kind).join(','),
)

const orphanThread = {
  gid: 'g-orphan',
  busy: false,
  messages: [
    { id: 'o1', seq: 1, role: 'user', author: '你', text: '运行', time: '10:00', createdAt: isoAt(10, 0) },
  ],
  steps: [],
}
const orphanSnapshot = projector.chatSnapshotFromThread(orphanThread, { now: todayAt(10, 1) })
check(
  '没有回复的用户消息不生成空的“本轮交互”',
  !orphanSnapshot.entries.some((entry) => orphanSnapshot.nodes[entry.key]?.kind === 'turn-tail'),
  orphanSnapshot.entries.map((entry) => orphanSnapshot.nodes[entry.key]?.kind).join(','),
)

// ── 多 agent 轮次：一轮一块 —— 计划 → 任务单 → 原始流水（收起）→ 结论 ──
const multiThread = {
  gid: 'g-multi',
  busy: false,
  messages: [
    { id: 'u1', seq: 1, role: 'user', author: '你', text: '把登录页和接口一起改了', time: '10:00', createdAt: isoAt(10, 0) },
    { id: 'a0', seq: 2, role: 'ai', author: '负责人', text: '拆成 2 个工单：后端骨架给 GLM，前端页面给 Qwen。', time: '10:00', createdAt: isoAt(10, 0, 5) },
    { id: 'a1', seq: 3, role: 'ai', author: '负责人', text: 'GLM 已交回，Qwen 还在写。', time: '10:01', createdAt: isoAt(10, 1, 40) },
    { id: 'a2', seq: 4, role: 'ai', author: '负责人', text: '已分工完成', time: '10:03', createdAt: isoAt(10, 3) },
  ],
  members: [
    { name: '负责人', role: '负责人', avatar: '', color: '#111' },
    { name: 'GLM', role: '后端', avatar: '', color: '#222' },
    { name: 'Qwen', role: '前端', avatar: '', color: '#333' },
  ],
  tickets: [
    { id: 'tk1', no: 1, title: '后端骨架', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: ['backend/Api.java'], touchPaths: [], createdAt: isoAt(10, 0) },
    { id: 'tk2', no: 2, title: '前端页面', assignee: 'Qwen', taskKey: 't2', deps: ['t1'], deliverable: ['web/Page.vue'], touchPaths: [], createdAt: isoAt(10, 0) },
  ],
  steps: [
    { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → GLM', target: '后端骨架', fullTarget: '后端骨架', model: 'GLM', taskId: 'tk1', ticketNo: 1, ok: true, ms: 0, ts: '10:00:00' },
    { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → Qwen', target: '前端页面', fullTarget: '前端页面', model: 'Qwen', taskId: 'tk2', ticketNo: 2, ok: true, ms: 0, ts: '10:00:01' },
    { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'mvn -q test', ok: true, ms: 3000, ts: '10:00:30', startedAt: todayAt(10, 0, 27), tail: 'BUILD SUCCESS' },
    { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← GLM', target: '接口写好了', fullTarget: '接口写好了，共 3 个文件', model: 'GLM', taskId: 'tk1', ticketNo: 1, ok: true, ms: 60000, ts: '10:01:00' },
    { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← Qwen', target: '页面没写出来', fullTarget: '页面没写出来', model: 'Qwen', taskId: 'tk2', ticketNo: 2, ok: false, ms: 30000, ts: '10:01:30' },
  ],
}
const multi = projector.chatSnapshotFromThread(multiThread, { now: todayAt(10, 2) })
const multiTop = multi.order.map((key) => multi.nodes[key])
const roundNode = multiTop.find((n) => n.kind === 'round')
const rawNode = multiTop.find((n) => n.kind === 'turn-process')
check('多 agent 轮次投影出 round 节点', !!roundNode, multiTop.map((n) => n.kind).join(','))
check('单 agent 轮次不生成 round 节点', !interleavedTop.some((n) => n.kind === 'round'))
check(
  '一轮一块：用户消息 → 计划 → 任务单 → 原始流水 → 结论',
  multiTop.map((n) => n.kind).join(',') === 'user,assistant-step,round,turn-process,assistant-step',
  multiTop.map((n) => n.kind).join(','),
)
check('计划消息 = 第一条出现在「成员动手之前」的助手正文', (multiTop[1]?.text || '').includes('拆成 2 个工单'))
check('round 节点带目标一句话', roundNode?.round?.goal === '把登录页和接口一起改了')
check('round 节点按工单归出两个任务', roundNode?.round?.tasks?.length === 2, String(roundNode?.round?.tasks?.length))
check('round 节点带三段条数据（计算层口径没动）', ['wallMs', 'busyMs', 'idleMs', 'peak'].every((k) => k in (roundNode?.round?.totals || {})))
check(
  'round 节点带着原始步骤（task.raw 能按它取回每一步）',
  Array.isArray(roundNode?.steps) &&
    roundNode.steps.length === 5 &&
    roundNode.round.tasks.every((task) => (task.raw || []).every((index) => !!roundNode.steps[index])),
)
check(
  '负责人的过程备注进任务单（不再单独占一行）',
  roundNode?.remarks?.length === 1 &&
    roundNode.remarks[0].text === 'GLM 已交回，Qwen 还在写。' &&
    !multiTop.some((n) => n.kind === 'assistant-step' && n.text === 'GLM 已交回，Qwen 还在写。'),
  JSON.stringify(roundNode?.remarks),
)
check(
  '原始流水留作次级入口：默认收起、不标 live',
  !!rawNode &&
    rawNode.label === '原始流水 · 5 条' &&
    rawNode.open === false &&
    !rawNode.live &&
    rawNode.children.length === 5,
  JSON.stringify({ label: rawNode?.label, open: rawNode?.open, live: rawNode?.live, children: rawNode?.children?.length }),
)

// 负责人自己的工具步排在第一句话之前（实测：exit_plan_mode 04:15:08.652 早于第一句话 04:15:08.6899）
// → 第一句话仍是计划，不能掉进过程备注
const ownToolFirst = projector.chatSnapshotFromThread(
  {
    ...multiThread,
    steps: [
      { agent: '负责人', name: 'exit_plan_mode', label: '退出计划模式', target: '', ok: false, ms: 300, ts: '10:00:02' },
      ...multiThread.steps,
    ],
  },
  { now: todayAt(10, 2) },
)
const ownToolTop = ownToolFirst.order.map((key) => ownToolFirst.nodes[key])
check(
  '负责人自己的工具步排在第一句话之前 → 第一句话仍是计划',
  ownToolTop.map((n) => n.kind).join(',') === 'user,assistant-step,round,turn-process,assistant-step' &&
    (ownToolTop[1]?.text || '').includes('拆成 2 个工单') &&
    ownToolFirst.nodes['round:0']?.remarks?.length === 1,
  ownToolTop.map((n) => n.kind).join(','),
)

// 第一句话在成员动手之后 → 不判为计划：任务单紧跟用户消息，那句话是结论
const lateSpeech = projector.chatSnapshotFromThread(
  { ...multiThread, messages: [multiThread.messages[0], multiThread.messages[3]] },
  { now: todayAt(10, 2) },
)
const lateTop = lateSpeech.order.map((key) => lateSpeech.nodes[key])
check(
  '第一句话在成员动手之后 → 不判为计划（任务单紧跟用户消息）',
  lateTop.map((n) => n.kind).join(',') === 'user,round,turn-process,assistant-step' &&
    (lateTop[3]?.text || '') === '已分工完成' &&
    lateSpeech.nodes['round:0']?.remarks?.length === 0,
  lateTop.map((n) => n.kind).join(','),
)

// 运行中的多 agent 轮次：任务单已经在说「谁在跑」，底部不再有运行行 / 成员气泡
const busyMulti = projector.chatSnapshotFromThread(
  {
    ...multiThread,
    busy: true,
    activity: [{ agent: 'Qwen', kind: 'think', text: 'Qwen 正在调用工具…', ts: '10:03' }],
  },
  {
    now: todayAt(10, 3, 30),
    liveStreams: [
      { name: 'GLM', text: 'GLM 的流式正文' },
      { name: '负责人', text: '负责人的流式正文' },
    ],
  },
)
const busyTop = busyMulti.order.map((key) => busyMulti.nodes[key])
check(
  '最后一轮有任务单 → 不再输出底部运行行',
  !busyTop.some((n) => n.kind === 'running') && busyMulti.running === true,
  busyTop.map((n) => n.kind).join(','),
)
check('任务单标了「运行中」', busyMulti.nodes['round:0']?.live === true)
check(
  '任务单里的成员不再在尾部起流式气泡（正文写在任务行里）',
  !Object.values(busyMulti.nodes).some((n) => n.kind === 'assistant-step' && n.streaming && n.author === 'GLM'),
)
check(
  '负责人的流式正文照常上屏',
  Object.values(busyMulti.nodes).some((n) => n.kind === 'assistant-step' && n.streaming && n.author === '负责人'),
)
check(
  '运行中还没有结论：过程备注全进任务单',
  busyMulti.nodes['round:0']?.remarks?.length === 2,
  JSON.stringify(busyMulti.nodes['round:0']?.remarks?.map((item) => item.text)),
)

const multiHtml = renderToStaticMarkup(
  h(timeline.ChatTimeline, {
    thread: multiThread,
    members: multiThread.members,
    questions: [],
    tailSlot: h('span', { className: 'worker-streams' }, 'WORKER-CARD'),
  }),
)
check('渲染出任务单', multiHtml.includes('ou-round') && multiHtml.includes('ou-task__title'))
check('任务行带负责人与状态词', multiHtml.includes('ou-task__who') && multiHtml.includes('已交回') && multiHtml.includes('交付失败'))
check(
  '不再有轮次头目标行 / 并发条 / 协同轨 / 展开全部 / 产出卡',
  !multiHtml.includes('ou-round__goal') &&
    !multiHtml.includes('ou-strip') &&
    !multiHtml.includes('ou-rail') &&
    !multiHtml.includes('ou-round__toggle') &&
    !multiHtml.includes('ou-card'),
)
check('原始流水默认收起（工具明细不在 DOM）', multiHtml.includes('原始流水') && !multiHtml.includes('mvn -q test'))
check('成员执行卡不再出现在任务单轮次尾部', !multiHtml.includes('WORKER-CARD'))
check(
  '过程备注收在任务单里（收口后默认收起）',
  multiHtml.includes('负责人过程备注 1 条') && !multiHtml.includes('GLM 已交回，Qwen 还在写。'),
)
check(
  '计划消息在任务单上面、结论在原始流水下面',
  multiHtml.indexOf('拆成 2 个工单') < multiHtml.indexOf('ou-round') &&
    multiHtml.indexOf('已分工完成') > multiHtml.indexOf('原始流水'),
)

// 只有"两个 agent 各自调工具"、没有工单也没有派活记录 → 一个任务都归不出来，不画轮次卡
const noEvidenceThread = {
  gid: 'g-none',
  busy: false,
  messages: [
    { id: 'u1', seq: 1, role: 'user', author: '你', text: '继续', time: '10:00', createdAt: isoAt(10, 0) },
    { id: 'a1', seq: 2, role: 'ai', author: '负责人', text: '好了', time: '10:03', createdAt: isoAt(10, 3) },
  ],
  members: multiThread.members,
  tickets: [],
  steps: [
    { agent: 'deepseek', name: 'pwsh', label: '运行命令', target: 'Get-ChildItem -Recurse', ok: true, ms: 1000, ts: '10:00:10', startedAt: todayAt(10, 0, 9), tail: 'x'.repeat(1000) },
    { agent: 'GLM', name: 'read', label: '读取', target: 'src/a.ts', ok: true, ms: 10, ts: '10:01:00', startedAt: todayAt(10, 1) },
  ],
}
const noEvidence = projector.chatSnapshotFromThread(noEvidenceThread, { now: todayAt(10, 2) })
check(
  '没有工单也没有派活记录 → 不画任务单（退回原 DSH 行）',
  !noEvidence.order.map((key) => noEvidence.nodes[key]).some((n) => n.kind === 'round'),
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
check('思考行：○ + 「思考中/思考」+ 首行摘要', html.includes('dsh-status') && html.includes('第一段思考') && html.includes('dsh-reasoning__summary'))
check('思考行状态图标在（空心 = 进行中）', /dsh-status[^>]*data-state="pending"/.test(html))
check('思考原文默认收起（不把全文铺开）', !html.includes('这一行不该出现在摘要里') && !html.includes('思考原文（'))
check(
  '工具行：状态图标 + 目标（命令等宽），成功行不写「已运行」',
  !html.includes('已运行') && html.includes('dsh-tool__target') && html.includes('data-kind="cmd"') && !html.includes('dsh-tool__agent'),
)
check('本轮两条成功读取合并成一行（明细默认收起）', html.includes('读取 2 次') && !html.includes('src/App.vue'))
check('失败的工具行是 error 态（红色由 CSS 接管）', /dsh-tool[^>]*data-state="error"/.test(html))
check('组头：「正在执行中」+ 圆圈箭头 + 计时', html.includes('正在执行中') && html.includes('dsh-exec-caret') && html.includes('dsh-turn-process__duration'))
check('底部实时行：点阵图标 + 正在调用工具…', html.includes('dsh-running__grid') && html.includes('正在调用工具…'))
check('过程行不再挂模型徽标 / 逐行耗时', !html.includes('dsh-turn-process__agent') && !html.includes('dsh-tool__duration'))
check('整轮折叠显示「执行过程」+ 耗时 + 圆圈箭头', html.includes('执行过程') && html.includes('dsh-turn-process__duration') && html.includes('dsh-exec-caret'))
check('提问行摘要「1/2 已回答」', html.includes('提问') && html.includes('1/2 已回答'))
check('计划草稿不在聊天时间线显示', !html.includes('计划生成中') && !html.includes('计划草稿'))
check('流式消息（Kimi）走 DSH 助手行', html.includes('Kimi') && html.includes('我在补测试用例'))
check('Agent Teams 成员执行卡仍在（tailSlot）', html.includes('WORKER-CARD'))
check('不再输出旧的 bubble ai 结构', !/class="bubble ai/.test(html))

// ── 过程流水整合：整块按工具种类各合一行（2026-12-19）─────────────
const groupThread = {
  gid: 'g-group',
  busy: false,
  messages: [
    { id: 'gp1', seq: 1, role: 'user', author: '你', text: '整理一下', time: '10:00', createdAt: isoAt(10, 0), color: '#6E8BFF' },
    { id: 'gp2', seq: 2, role: 'ai', author: 'GLM', text: '整理完了', time: '10:03', createdAt: isoAt(10, 3) },
  ],
  members: [
    { name: 'GLM', avatar: '', color: '#000' },
    { name: 'Qwen', avatar: '', color: '#111' },
  ],
  steps: [
    // 读：3 次 read_file、两个 agent → 组名用成员自己的标题
    { agent: 'GLM', name: 'cli:qwen:read_file', label: 'CLI · read_file', target: 'a.ts', ok: true, ms: 10, ts: '10:00:10', startedAt: todayAt(10, 0, 10) },
    { agent: 'GLM', name: 'cli:qwen:read_file', label: 'CLI · read_file', target: 'b.ts', ok: true, ms: 10, ts: '10:00:20', startedAt: todayAt(10, 0, 20) },
    { agent: 'Qwen', name: 'cli:qwen:read_file', label: 'CLI · read_file', target: 'c.ts', ok: true, ms: 10, ts: '10:00:30', startedAt: todayAt(10, 0, 30) },
    // 写：只有一步 → 不套合并行
    { agent: 'GLM', name: 'cli:qwen:write_file', label: 'CLI · write_file', target: 'a.ts', ok: true, ms: 10, ts: '10:01:00', startedAt: todayAt(10, 1) },
    // 失败：留在原位单独一行
    { agent: 'GLM', name: 'cli:qwen:read_file', label: 'CLI · read_file', target: 'missing.ts', ok: false, ms: 10, ts: '10:01:10', startedAt: todayAt(10, 1, 10) },
    // 联网：工具名不在人话表里 → 组名退回种类名词
    { agent: 'GLM', name: 'cli:qwen:fetch', label: 'CLI · fetch', target: 'https://a.example', ok: true, ms: 10, ts: '10:01:20', startedAt: todayAt(10, 1, 20) },
    { agent: 'GLM', name: 'cli:qwen:fetch', label: 'CLI · fetch', target: 'https://b.example', ok: true, ms: 10, ts: '10:01:30', startedAt: todayAt(10, 1, 30) },
    // 搜索：两个不同工具名同属「搜索」→ 合一行，组名退回种类名词
    { agent: 'GLM', name: 'cli:qwen:grep_search', label: 'CLI · grep_search', target: 'foo', ok: true, ms: 10, ts: '10:01:40', startedAt: todayAt(10, 1, 40) },
    { agent: 'GLM', name: 'cli:qwen:ripgrep', label: 'CLI · ripgrep', target: 'bar', ok: true, ms: 10, ts: '10:01:50', startedAt: todayAt(10, 1, 50) },
    // 思考：CLI 的 thinking 步骤也归到思考
    { agent: 'GLM', name: 'cli:qwen:thinking', label: 'CLI · thinking', target: '第一句思考\n第二句不该出现在摘要', ok: true, ms: 10, ts: '10:02:00', startedAt: todayAt(10, 2) },
    { agent: 'GLM', name: 'cli:qwen:thinking', label: 'CLI · thinking', target: '最后一条思考的首句\n更多内容', ok: true, ms: 10, ts: '10:02:10', startedAt: todayAt(10, 2, 10) },
  ],
  reasoning: {},
  thinking: {},
}
const groupHtml = renderToStaticMarkup(
  h(timeline.ChatTimeline, { thread: groupThread, questions: [], members: groupThread.members, expandProcess: true }),
)
const groupCount = (groupHtml.match(/class="dsh-group"/g) || []).length
check('过程块按工具种类各合一行（读 / 联网 / 搜索 / 思考 = 4 行）', groupCount === 4, String(groupCount))
check('合并行写次数，多 agent 时追加成员名', groupHtml.includes('读文件 3 次') && groupHtml.includes('GLM、Qwen'))
check('组名用成员自己的标题（都是人话时）', groupHtml.includes('读文件 3 次') && !groupHtml.includes('读取 3 次'))
check('标题是原始工具名时组名退回种类名词（fetch → 联网）', groupHtml.includes('联网 2 次') && !groupHtml.includes('fetch 2 次'))
check('同一种类的两个工具名合一行（grep_search + ripgrep → 搜索）', groupHtml.includes('搜索 2 次') && !groupHtml.includes('ripgrep'))
check(
  '思考组合并行带最后一条的首句',
  groupHtml.includes('思考 2 次') && groupHtml.includes('最后一条思考的首句') && !groupHtml.includes('第二句不该出现在摘要'),
)
check(
  '合并行默认收起（明细不在 DOM）',
  !groupHtml.includes('b.ts') && !groupHtml.includes('c.ts') && !groupHtml.includes('https://a.example') && !groupHtml.includes('bar'),
)
check(
  '只有一步的种类不套合并行（写文件仍是单独一行 + 文件胶囊）',
  groupHtml.includes('写文件') && groupHtml.includes('data-kind="file"') && !groupHtml.includes('写文件 1 次'),
)
check(
  '失败行留在原位单独一行（不并进合并行）',
  /dsh-tool[^>]*data-state="error"/.test(groupHtml) && groupHtml.includes('失败') && groupHtml.includes('missing.ts'),
)
check('CLI 前缀不再每行重复，成功行不写「已运行」', !groupHtml.includes('CLI · ') && !groupHtml.includes('已运行'))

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
  '点整轮折叠 → 展开过程块（两条读取合并成一行，明细仍收起）',
  Boolean(host.querySelector('.dsh-turn-process__body')) && host.innerHTML.includes('读取 2 次') && !host.innerHTML.includes('src/App.vue'),
)
await click(host.querySelector('.dsh-group .dsh-disclosure__row'))
check(
  '点合并行 → 逐行明细展开（什么都不丢）',
  host.innerHTML.includes('src/App.vue') && host.querySelectorAll('.dsh-group__body .dsh-tool').length === 2,
)

// 合并行为用独立 root 验（同一实例的 processOpen 状态会跨 render 留着）
const groupHost = document.createElement('div')
document.body.appendChild(groupHost)
const groupRoot = createRoot(groupHost)
await act(async () => {
  groupRoot.render(h(timeline.ChatTimeline, { thread: groupThread, members: groupThread.members, onOpenLink() {} }))
})
check('整轮折叠默认收起（合并行也不铺开）', !groupHost.querySelector('.dsh-turn-process__body'))
await click(groupHost.querySelector('.dsh-turn-process'))
check(
  '展开后 4 个合并行 + 失败行照常单独一行',
  groupHost.querySelectorAll('.dsh-group').length === 4 && !groupHost.innerHTML.includes('b.ts') && groupHost.innerHTML.includes('missing.ts'),
)
await click(groupHost.querySelector('.dsh-group .dsh-disclosure__row'))
check(
  '点开读文件组 → 3 条明细，别的组仍收起',
  groupHost.querySelectorAll('.dsh-group__body .dsh-tool').length === 3 && groupHost.innerHTML.includes('b.ts') && !groupHost.innerHTML.includes('https://a.example'),
)
await act(async () => groupRoot.unmount())
groupHost.remove()

const reasoningNode = { key: 'demo-r', kind: 'reasoning', agent: 'GLM', running: false, text: '第一段思考\n第二段：展开后才可见' }
await act(async () => {
  root.render(h(rows.ReasoningRow, { node: reasoningNode }))
})
const reasoningRow = host.querySelector('.dsh-reasoning .dsh-disclosure__row')
check(
  '思考行默认只显示首行摘要',
  host.innerHTML.includes('第一段思考') && !host.innerHTML.includes('第二段：展开后才可见') && !host.innerHTML.includes('思考原文（'),
)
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
check(
  '工具行：失败态写「失败」，目标是文件胶囊',
  host.querySelector('.dsh-tool__title')?.textContent === '编辑' &&
    host.querySelector('.dsh-row__state')?.textContent === '失败' &&
    host.querySelector('.dsh-tool__target')?.getAttribute('data-kind') === 'file',
)
await click(toolRow)
check(
  '点工具行 → 展开参数/输出卡',
  Boolean(host.querySelector('.dsh-tool__body')) && host.textContent.includes('"path":"src/Login.vue"'),
)
await act(async () => root.unmount())
host.remove()

const { readFileSync } = await import('node:fs')
const { join } = await import('node:path')
{
  const src = readFileSync(join(import.meta.dirname, 'src/lib/chatSnapshot.js'), 'utf8')
  check(
    '思考行 key 稳定（seq / 成员@时间；不随追加节点或流式长度变化）',
    /reason:\$\{turn\.index\}:\$\{rkey\}/.test(src) &&
      /event\.seq != null/.test(src) &&
      !/reason:\$\{turn\.index\}:\$\{turn\.nodes\.length\}/.test(src),
  )
}

await server.close()
console.log(`\n${failed === 0 ? 'DSH 聊天时间线验收通过（L1 渲染 + L2 投影）' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
