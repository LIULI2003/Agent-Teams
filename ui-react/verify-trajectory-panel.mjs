/**
 * 轨迹页验收（2026-11-27）
 *
 * 用 Vite SSR 渲染「轨迹」的展示层，钉住四件事：
 *   1. 轮次分组与顺序（prelude 在最前，第 1 轮 → 第 2 轮）；
 *   2. 回放按 visible 截断：只出现前 N 步，后面的轮次不提前铺出来；
 *   3. 工具步骤的成败/耗时/参数出现在一行摘要里，结果正文进「详情」；
 *   4. 纯函数（flatten / group / label / time）行为正确。
 *
 * 用法：cd ui-react && node verify-trajectory-panel.mjs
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
const panel = await server.ssrLoadModule('/src/components/trajectory-tab.jsx')
const lib = await server.ssrLoadModule('/src/lib/trajectory.js')
const h = React.createElement

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

const step = (kind, extra) => ({ seq: 0, at: 1795700000000, kind, type: kind, ...extra })
const trajectory = {
  session: { id: 'at-0123456789abcdef01234567', cwd: 'D:\\proj\\demo', createdAt: 1795700000000, live: false },
  inheritedEventCount: 0,
  prelude: [step('plan', { seq: 0, active: true })],
  turns: [
    {
      turn: 1,
      steps: [
        step('user', { seq: 1, text: 'TRAJ-FIRST 读文件', injected: false }),
        step('assistant', { seq: 2, text: '先看一下 note.txt', reasoning: '思考：需要 read', usage: { input: 100, output: 12, reasoning: 4, total: 112 } }),
        step('tool', { seq: 3, name: 'read', callId: 'call_1', args: '{"file_path":"D:\\\\proj\\\\demo\\\\note.txt"}', result: 'hello\nTRAJ-MARKER-ABC-123', isError: false, ms: 12 }),
        step('compaction', { seq: 4, summary: '压缩了前面 9 轮', ms: 300 }),
      ],
      reason: 'completed',
      inputTokens: 100,
      outputTokens: 12,
      reasoningTokens: 4,
    },
    {
      turn: 2,
      steps: [
        step('user', { seq: 5, text: 'TRAJ-SECOND 读不存在的文件' }),
        step('assistant', { seq: 6, text: '这次读不到', usage: { input: 120, output: 8, reasoning: 0, total: 128 } }),
        step('tool', { seq: 7, name: 'read', callId: 'call_2', args: '{"file_path":"D:\\\\proj\\\\demo\\\\not-here.txt"}', result: 'Error: file not found', isError: true, ms: 3 }),
        step('approval', { seq: 8, approvalId: 'ap-1', approvalTool: 'pwsh', approvalReason: '危险操作', approvalOutcome: 'pending' }),
        step('approval', { seq: 9, approvalId: 'ap-1', approvalTool: 'pwsh', approvalOutcome: 'rejected', isError: true, ms: 500 }),
      ],
      reason: 'completed',
      inputTokens: 120,
      outputTokens: 8,
      reasoningTokens: 0,
    },
  ],
  stats: {
    eventCount: 12,
    turns: 2,
    steps: 8,
    modelSteps: 2,
    toolCalls: 2,
    toolErrors: 1,
    compactions: 1,
    planModes: 1,
    approvals: 1,
    approvalRejections: 1,
    inputTokens: 220,
    outputTokens: 20,
    reasoningTokens: 4,
    lastInputTokens: 120,
    firstAt: 1795700000000,
    lastAt: 1795700060000,
    durationMs: 60000,
    sandboxModes: ['workspace-write'],
    otherEvents: {},
  },
  truncated: false,
}

const flat = lib.flattenTrajectory(trajectory)
check('摊平：prelude 在最前', flat[0].kind === 'plan' && flat[0].turn === 0)
check('摊平：轮次顺序正确', flat.filter((x) => x.turn === 1).length === 4 && flat.filter((x) => x.turn === 2).length === 5)
check('摊平：总数 = prelude + 两轮', flat.length === 10, String(flat.length))
check('分组：按轮次切块', lib.groupSteps(flat).map((b) => b.turn).join(',') === '0,1,2')
check('标签：注入与非注入', lib.stepLabel({ kind: 'user' }) === '用户' && lib.stepLabel({ kind: 'user', injected: true }) === '注入')
check('摘要：工具带名字和参数', lib.stepHeadline(flat[3]).includes('read') && lib.stepHeadline(flat[3]).includes('note.txt'))
check('摘要：失败工具加 ✗', lib.stepHeadline(flat[7]).startsWith('✗'), lib.stepHeadline(flat[7]))
check('时间：clockOf 出 HH:MM:SS', /^\d{2}:\d{2}:\d{2}$/.test(lib.clockOf(1795700000000)), lib.clockOf(1795700000000))
check('路径：shortPath 只留末两级', lib.shortPath('D:\\proj\\demo') === 'proj\\demo', lib.shortPath('D:\\proj\\demo'))
check('统计条：含失败/压缩/计划/审批', lib.trajectoryBadges(trajectory).map((b) => b.label).join(',') === '轮次,工具,模型步,失败,压缩,计划,审批')

const html = renderToStaticMarkup(h(panel.TrajectoryView, { trajectory, visible: flat.length, playing: false, onPlay() {}, onPause() {} }))
check('渲染：会话 id', html.includes('at-0123456789abcdef01234567'))
check('渲染：两轮标题都在', html.includes('第 1 轮') && html.includes('第 2 轮'))
check('渲染：轮次外的前置段', html.includes('轮次外'))
check('渲染：用户正文', html.includes('TRAJ-FIRST 读文件') && html.includes('TRAJ-SECOND 读不存在的文件'))
check('渲染：工具摘要带参数', html.includes('note.txt') && html.includes('not-here.txt'))
check('渲染：失败有 ✗', html.includes('✗ read'))
check('渲染：统计数字', html.includes('轮次') && html.includes('>2<') && html.includes('失败'))
check('渲染：沙箱模式', html.includes('workspace-write'))
check('渲染：进度 10/10', html.includes('10/10 步'))
check('渲染：审批步骤标签与结果', html.includes('审批') && html.includes('pwsh · 已拒绝'), html.slice(0, 300))
check('审批：标签/摘要纯函数', lib.stepLabel(flat[9]) === '审批' && lib.stepHeadline(flat[9]).includes('已拒绝'), `${lib.stepLabel(flat[9])} / ${lib.stepHeadline(flat[9])}`)
check('渲染：详情按钮存在', (html.match(/详情/g) || []).length >= 6)

const early = renderToStaticMarkup(h(panel.TrajectoryView, { trajectory, visible: 3, playing: true, onPlay() {}, onPause() {} }))
check('回放：visible=3 时第 2 轮不出现', !early.includes('第 2 轮'), early.slice(0, 200))
check('回放：正在播放显示「暂停回放」', early.includes('暂停回放'))
check('回放：进度 3/10', early.includes('3/10 步'))

const exportable = renderToStaticMarkup(h(panel.TrajectoryView, {
  trajectory,
  visible: flat.length,
  playing: false,
  onPlay() {},
  onPause() {},
  onExport() {},
  exportInfo: { markdownPath: "D:/exports/s.md", jsonlPath: "D:/exports/s.jsonl" },
}))
check('导出按钮存在', exportable.includes('>导出<') || exportable.includes('导出'), exportable.slice(0, 200))
check('导出结果显示两条路径', exportable.includes('D:/exports/s.md') && exportable.includes('D:/exports/s.jsonl'))
const noExport = renderToStaticMarkup(h(panel.TrajectoryView, { trajectory, visible: flat.length, playing: false, onPlay() {}, onPause() {} }))
check('没有 onExport 时不渲染导出按钮', !noExport.includes('>导出<'), noExport.slice(0, 200))

const details = renderToStaticMarkup(h(panel.TrajectoryStepDetails, { step: flat[3] }))
check('详情：工具返回正文（可搜到标记）', details.includes('TRAJ-MARKER-ABC-123'))
const errorDetails = renderToStaticMarkup(h(panel.TrajectoryStepDetails, { step: flat[7] }))
check('详情：失败返回有标记', errorDetails.includes('返回（失败）') && errorDetails.includes('file not found'))
const empty = renderToStaticMarkup(h(panel.TrajectoryView, { trajectory: null, visible: 0, playing: false, onPlay() {}, onPause() {} }))
check('空态：没有轨迹时给提示', empty.includes('选一个会话'), empty)

const list = renderToStaticMarkup(h(panel.TrajectorySessionList, {
  sessions: [
    { id: 'at-1', cwd: 'D:\\proj\\demo', createdAt: 1795700000000, model: 'mock', preview: '第一行预览', turns: 2, toolCalls: 3, toolErrors: 1, live: false },
  ],
  selected: 'at-1',
  onSelect() {},
}))
check('列表：预览/模型/计数/失败', list.includes('第一行预览') && list.includes('mock') && list.includes('2 轮') && list.includes('1 失败'))

await server.close()
console.log(`\n${failed === 0 ? '轨迹页验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
