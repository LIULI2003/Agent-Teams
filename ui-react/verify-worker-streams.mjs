/**
 * WorkerStreams 组件验收（2026-11-26）
 *
 * 用 Vite SSR 渲染「成员执行卡」，确认三件事：
 *   1. 接活成员的流式正文真的上屏了（以前被 `.filter(!workerNames.has)` 丢掉，
 *      GLM/Qwen 只有工具行，看起来"静默几十秒"）；
 *   2. 默认只显示当前句（一行预览），不把全文铺进聊天区；
 *   3. 空正文的成员不占位置。
 *
 * 用法：cd ui-react && node verify-worker-streams.mjs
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
const mod = await server.ssrLoadModule('/src/components/worker-streams.jsx')
const memberBoard = await server.ssrLoadModule('/src/components/member-board.jsx')
const h = React.createElement
const long = 'A'.repeat(3000) + 'TAIL-MARKER'
const html = renderToStaticMarkup(
  h(mod.WorkerStreams, {
    items: [
      { nm: 'GLM', txt: '第一行（不该出现）\n第二行：正在写 LoginController.java' },
      { nm: 'Qwen', txt: long },
      { nm: '空成员', txt: '   ' },
    ],
  }),
)
const empty = renderToStaticMarkup(h(mod.WorkerStreams, { items: [] }))
// ★ 2026-11-27：任务 end blocked 之后，执行卡要停止转圈、显示「已阻塞」
const closedHtml = renderToStaticMarkup(
  h(mod.WorkerStreams, {
    items: [
      { nm: 'GLM', txt: '写了半截就空返回了' },
      { nm: 'Qwen', txt: '还在写页面' },
      { nm: 'Kimi', txt: '正在跑测试' },
    ],
    closed: {
      GLM: { agent: 'GLM', taskId: 't1', status: 'blocked', reason: '两次都没有产出证据', at: 1 },
      Qwen: { agent: 'Qwen', taskId: 't2', status: 'done', reason: '任务结束', at: 2 },
    },
  }),
)

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}
check('有正文时渲染出成员执行卡', html.includes('worker-streams'), html.slice(0, 200))
check('显示成员名', html.includes('GLM') && html.includes('Qwen'))
check('默认显示当前句（最后一行）', html.includes('正在写 LoginController.java'))
check('默认不铺全文（第一行不出现）', !html.includes('第一行'))
check('超长正文只显示尾部预览', html.includes('TAIL-MARKER') && html.length < 4000, `len=${html.length}`)
check('没有正文的成员不占位置', !html.includes('空成员'))
check('没有成员时什么都不渲染', empty === '', empty)

// ── 工人卡终态（worker/closed）────────────────────────────────────
check('blocked 的成员显示「已阻塞」', closedHtml.includes('已阻塞'), closedHtml.slice(0, 300))
check('完成的成员显示「已完成」', closedHtml.includes('已完成'))
check('终态标签带类型（CSS 区分 blocked）', /wstream-badge blocked/.test(closedHtml))
check('blocked 卡片不渲染转圈点', !/worker-stream blocked[\s\S]{0,400}?wstream-dot/.test(closedHtml), closedHtml.slice(0, 400))
check('还在跑的成员仍然有转圈点', /wstream-dot/.test(closedHtml))
check('blocked 仍然显示最后一句话（不是空白）', closedHtml.includes('写了半截就空返回了'))

// ── 成员看板：正在工作的成员必须排到前面，并露出实时正文 ─────────────
const boardHtml = renderToStaticMarkup(
  h(memberBoard.MemberBoard, {
    lanes: ['kimi', 'Qwen'],
    cardsByName: new Map([
      [
        'kimi',
        [{ key: 'k1', title: '跑测试', text: '已接取', cls: 'wait', rounds: 1, rep: { id: 'k1', no: 1, status: 'assigned' } }],
      ],
      [
        'Qwen',
        [{ key: 'q1', title: 'BalanceView.vue', text: '进行中', cls: 'run', rounds: 1, rep: { id: 'q1', no: 2, status: 'fixing' } }],
      ],
    ]),
    members: [{ name: 'kimi' }, { name: 'Qwen' }],
    edges: [],
    steps: [{ agent: 'Qwen', name: 'write', target: 'frontend/src/views/BalanceView.vue', ok: null }],
    flows: [],
    busy: true,
    liveStreams: [
      { nm: 'kimi', txt: '上一轮残留正文' },
      { nm: 'Qwen', txt: '正在生成统计概览和发光余额卡片' },
    ],
    activity: [{ agent: 'Qwen', kind: 'think', text: 'Qwen 正在输出…（8s，持续产出中）', ts: '10:20:30' }],
    workerTerminal: {},
    pair: null,
    ledger: { tasks: [] },
  }),
)
const idleHtml = renderToStaticMarkup(
  h(memberBoard.MemberBoard, {
    lanes: ['Qwen'],
    cardsByName: new Map([
      [
        'Qwen',
        [
          { key: 'q1', title: 'BalanceView.vue', text: '进行中', cls: 'run', rounds: 1, rep: { id: 'q1', no: 2, status: 'fixing' } },
          { key: 'q2', title: 'styles/index.css', text: '进行中', cls: 'run', rounds: 1, rep: { id: 'q2', no: 3, status: 'fixing' } },
        ],
      ],
    ]),
    members: [{ name: 'Qwen' }],
    edges: [],
    steps: [],
    flows: [],
    busy: false,
    liveStreams: [{ nm: 'Qwen', txt: '上一轮残留正文' }],
    activity: [],
    workerTerminal: {},
    pair: null,
    ledger: { tasks: [] },
  }),
)
const mixedHtml = renderToStaticMarkup(
  h(memberBoard.MemberBoard, {
    lanes: ['deepseek', 'Qwen'],
    cardsByName: new Map([
      ['deepseek', []],
      [
        'Qwen',
        [{ key: 'q1', title: 'BalanceView.vue', text: '进行中', cls: 'run', rounds: 1, rep: { id: 'q1', no: 2, status: 'fixing' } }],
      ],
    ]),
    members: [{ name: 'deepseek' }, { name: 'Qwen' }],
    edges: [],
    steps: [],
    flows: [],
    busy: true,
    liveStreams: [{ nm: 'deepseek', txt: '正在等待你批准计划…' }],
    activity: [{ agent: 'deepseek', kind: 'think', text: 'deepseek 正在等待你批准计划…', ts: '10:21:00' }],
    workerTerminal: {},
    pair: null,
    ledger: { tasks: [] },
  }),
)
check('工作成员排在非工作成员前面', boardHtml.indexOf('<b title="Qwen">Qwen</b>') < boardHtml.indexOf('<b title="kimi">kimi</b>'), boardHtml.slice(0, 800))
check('表头显示准确的活动人数', boardHtml.includes('1 人正在输出'))
check('工作成员卡片有实时状态', boardHtml.includes('wb-mrow is-live') && boardHtml.includes('正在输出'))
check('实时正文上屏（成员行第二行）', boardHtml.includes('wb-mline live') && boardHtml.includes('正在生成统计概览和发光余额卡片'))
check('只播出巡检确认仍在跑的成员，不播旧正文', !boardHtml.includes('上一轮残留正文'))
check('工作成员卡片也显示当前输出区', boardHtml.includes('wb-mline live'))
check('busy=false 不再把旧正文当作正在工作', !idleHtml.includes('wb-mline live') && !idleHtml.includes('wb-mrow is-live'))
check('没有实时活动的 fixing 工单显示未收口', idleHtml.includes('2 未收口') && !idleHtml.includes('2 进行中'))
check('未收口状态使用灰色状态点', idleHtml.includes('wb-mstat s-stale'))
check('其他成员活动时不把闲置成员标成进行中', mixedHtml.includes('1 未收口') && !mixedHtml.includes('1 进行中'))

await server.close()
console.log(`\n${failed === 0 ? '成员执行卡验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
