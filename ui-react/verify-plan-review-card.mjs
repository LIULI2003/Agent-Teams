/** 临时：用 Vite SSR 渲染计划评审卡，确认 JSX/MarkdownText/按钮都在。 */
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
const fs = await import('node:fs')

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
  '| 编号 | 负责人 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | 后端 | 实现登录接口 | src/auth.ts | - | npm run build | dev |',
].join('\n')
const html = renderToStaticMarkup(
  React.createElement(mod.PlanReviewCard, {
    question: { id: 'q1', detail: plan, kind: 'plan-review' },
    busy: false,
    onAnswer: () => {},
  }),
)
const withCancel = renderToStaticMarkup(
  React.createElement(mod.PlanReviewCard, {
    question: { id: 'q2', detail: plan, kind: 'plan-review' },
    busy: false,
    onAnswer: () => {},
    onCancel: () => {},
  }),
)
const css = fs.readFileSync(new URL('./src/plan-dsh.css', import.meta.url), 'utf8')
const checks = [
  ['卡片标题', html.includes('计划评审')],
  ['按钮：继续规划', html.includes('继续规划')],
  ['按钮：批准并开始', html.includes('批准并开始')],
  ['Markdown 标题渲染', html.includes('加登录页')],
  ['Markdown 表格渲染', html.includes('<table')],
  ['反馈框', html.includes('plan-review-feedback')],
  ['无停止按钮（本轮不给 onCancel）', !html.includes('停止本轮')],
  ['操作按钮统一使用悬浮卡片类', (html.match(/class="plan-review-action/g) || []).length === 2],
  ['有 onCancel 时停止按钮也是卡片', withCancel.includes('plan-review-cancel') && withCancel.includes('停止本轮')],
  ['审批按钮为纯黑主色', /\.plan-review \.plan-review-action\.plan-takeover-primary\s*\{[^}]*background:\s*#111/s.test(css)],
  ['卡片按钮都有悬浮阴影', /\.plan-review \.plan-review-cancel,[\s\S]*?\.plan-review \.plan-review-action,[\s\S]*?box-shadow:/s.test(css)],
]
let failed = 0
for (const [name, ok] of checks) {
  console.log(ok ? `✓ ${name}` : `✗ ${name}`)
  if (!ok) failed += 1
}
await server.close()
process.exitCode = failed === 0 ? 0 : 1
