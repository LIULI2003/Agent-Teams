/**
 * PlanDraftCard 组件验收（2026-11-26）
 *
 * 背景：`exit_plan_mode` 的 plan 参数要写几十秒，以前这期间界面上什么都没有，
 * 用户体感是"审批卡出现得特别慢"。现在照 DSH 的做法边生成边渲染草稿。
 *
 * 这个用例钉三件事：草稿卡真的渲染、带字数/状态、写完前的空草稿不占位。
 * 用法：cd ui-react && node verify-plan-draft.mjs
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
const mod = await server.ssrLoadModule('/src/components/plan-draft-card.jsx')
const h = React.createElement
const draft = {
  text: '# 计划：修复登录\n\n## 目标\n让后台能登录。\n\n## 任务分工\n| 编号 | 负责人 |',
  chars: 123,
  closed: false,
}
const html = renderToStaticMarkup(h(mod.PlanDraftCard, { draft }))
const submitting = renderToStaticMarkup(h(mod.PlanDraftCard, { draft: { ...draft, closed: true } }))
const empty = renderToStaticMarkup(h(mod.PlanDraftCard, { draft: { text: '   ', chars: 0 } }))

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}
check('渲染草稿卡', html.includes('plan-draft-card'), html.slice(0, 160))
check('标题说明在生成计划', html.includes('正在生成计划'))
check('显示字数', html.includes('123 字'))
check('正文含计划内容', html.includes('修复登录') && html.includes('任务分工'))
check('写完提交中会有状态提示', submitting.includes('提交审批中'))
check('提示接下来会弹审批卡', html.includes('批准 / 继续规划'))
check('空草稿不占位', empty === '', empty)

await server.close()
console.log(`\n${failed === 0 ? '计划草稿卡验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
