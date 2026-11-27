/** 计划评审卡 · 结构化分工（照 CrewVela ConversationPlanCard）SSR 验收。 */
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
const mod = await server.ssrLoadModule('/src/components/plan-approval-card.jsx')
const plan = [
  '# 计划：加登录页',
  '',
  '## 目标',
  '给后台加一个登录页。',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | GLM | 后端 | 实现登录接口 | src/auth.ts | - | npm run build | dev |',
  '| t2 | Qwen | 测试 | 登录回归 | tests/login.spec.ts | t1 | npm test | test |',
].join('\n')
const html = renderToStaticMarkup(
  React.createElement(mod.PlanReviewCard, {
    question: { id: 'q1', detail: plan, kind: 'plan-review' },
    busy: false,
    onAnswer: () => {},
  }),
)
const checks = [
  ['结构化标题「待确认分工」', html.includes('待确认分工')],
  ['任务数「2 项任务」', html.includes('2 项任务')],
  ['行内显示负责人', html.includes('GLM') && html.includes('Qwen')],
  ['行内显示依赖列', html.includes('依赖')],
  ['行内显示写入列', html.includes('写入')],
  ['行内显示验收列', html.includes('验收')],
  ['行内显示审查列', html.includes('审查')],
  ['实现任务带出跨成员审查人', html.includes('审查') && html.includes('Qwen')],
  ['验收命令可见', html.includes('npm run build')],
  ['完整 Markdown 折叠保留', html.includes('查看完整计划') && html.includes('<table')],
  ['按钮：继续规划', html.includes('继续规划')],
  ['按钮：批准并开始', html.includes('批准并开始')],
]
let failed = 0
for (const [name, ok] of checks) {
  console.log(ok ? `✓ ${name}` : `✗ ${name}`)
  if (!ok) failed += 1
}
await server.close()
process.exitCode = failed === 0 ? 0 : 1
