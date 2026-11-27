/** 全局待处理中心 · 静态渲染验收（照 CrewVela InterventionCenter）。 */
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

const server = await createServer({ root: process.cwd(), logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' })
const mod = await server.ssrLoadModule('/src/components/intervention-center.jsx')

const data = {
  ok: true,
  total: 4,
  counts: { approval: 1, question: 1, merge: 1, governance: 1 },
  items: [
    { id: 'approval:a1', fingerprint: 'approval:a1', kind: 'approval_required', severity: 'high', recommendedAction: 'approve', gid: 'g1', groupName: '后端组', title: '待批准：删除数据库', summary: '甲 发起', source: 'approval', sourceId: 'a1', createdAt: '2026-11-27T10:00:00Z' },
    { id: 'input:q1', fingerprint: 'input:q1', kind: 'agent_input_required', severity: 'high', recommendedAction: 'respond', gid: 'g2', groupName: '前端组', title: '等待回复：要不要用 OAuth？', summary: '丙 需要你回答', source: 'question', sourceId: 'q1', createdAt: '2026-11-27T10:30:00Z' },
    { id: 'merge:m1', fingerprint: 'merge:m1:blocked', kind: 'merge_blocked', severity: 'high', recommendedAction: 'review', gid: 'g2', groupName: '前端组', title: '验证未过 · 待处理：构建失败', summary: '测试没过', source: 'merge', sourceId: 'm1', createdAt: '2026-11-27T10:10:00Z' },
    { id: 'gov:g1', fingerprint: 'semantic:abc', kind: 'semantic_review', severity: 'high', recommendedAction: 'review', gid: 'g1', groupName: '后端组', title: '本轮已结束，待确认收口（2 个任务）', summary: '静默期检查：normal_completion', source: 'governance', sourceId: 'wr-1', createdAt: '2026-11-27T11:00:00Z' },
  ],
}
const html = renderToStaticMarkup(React.createElement(mod.InterventionList, { data, onOpenTeam: () => {}, onDismiss: () => {} }))
const empty = renderToStaticMarkup(React.createElement(mod.InterventionList, { data: { items: [], total: 0 }, onOpenTeam: () => {} }))

const checks = [
  ['标题「待处理 · N 项需要决定」', html.includes('待处理 · 4 项需要决定')],
  ['待批准标签', html.includes('待批准')],
  ['等待回复标签', html.includes('等待回复')],
  ['验证未过标签', html.includes('验证未过')],
  ['待确认收口标签', html.includes('待确认收口')],
  ['显示所属团队（跨团队可见）', html.includes('后端组') && html.includes('前端组')],
  ['每条带标题与摘要', html.includes('删除数据库') && html.includes('甲 发起')],
  ['动作：打开原团队处理', (html.match(/打开原团队处理/g) || []).length === 4],
  ['治理条目有「已复核」', html.includes('已复核')],
  ['治理条目有「暂缓 1 小时」', html.includes('暂缓 1 小时')],
  ['空态文案', empty.includes('没有待处理的事。')],
]
let failed = 0
for (const [name, ok] of checks) {
  console.log(ok ? `✓ ${name}` : `✗ ${name}`)
  if (!ok) failed += 1
}
await server.close()
process.exitCode = failed === 0 ? 0 : 1
