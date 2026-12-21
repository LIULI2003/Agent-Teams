import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('./src/run-panel.css', import.meta.url), 'utf8')
const main = readFileSync(new URL('./src/main.jsx', import.meta.url), 'utf8')
const panel = readFileSync(new URL('./src/components/run-panel.jsx', import.meta.url), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('运行面板样式不再依赖 pane-board', !css.includes('.pane-board'))
// 2026-12-08：「工作流程 → 运行」内嵌页签已删（模态入口本来就在），内嵌那套覆盖样式一起删掉
check('只剩模态一套尺寸', css.includes('.run-mask > .run-panel') && !css.includes('.flow-run'))
check('面板不再有内嵌开关', !panel.includes('embedded') && !main.includes('embedded={embedded}'))
check('运行面板有独立可读宽度', css.includes('width: min(1080px, calc(100vw - 48px))'))
check('失败注解使用三列布局', /\.run-panel \.run-notes\s*\{[\s\S]*?grid-template-columns: auto minmax\(0, 1fr\) auto/.test(css))
check('成员卡使用自适应网格', /\.run-panel \.run-agents\s*\{[\s\S]*?repeat\(auto-fit, minmax\(190px, 1fr\)\)/.test(css))
check('成员名称和状态有防裁切', css.includes('.run-panel .run-agent-name') && css.includes('text-overflow: ellipsis'))
check('交互网络采用轻量线条', css.includes('stroke-width: 1.15') && css.includes('stroke-dasharray: 5 5'))
check('主色保持黑灰层级', !/#2f6bff|#1d4ed8|#7c6aef/i.test(css))
check('样式最后加载覆盖旧规则', main.lastIndexOf('import "./run-panel.css";') > main.lastIndexOf('import "./flow.css";'))
check(
  '运行面板按总览/任务/事件/产物分区',
  panel.includes('useState("overview")') &&
    panel.includes('["overview", "总览"]') &&
    panel.includes('["tasks",') &&
    panel.includes('["events",') &&
    panel.includes('["artifacts",'),
)
check('分区内容可独立滚动', css.includes('.run-panel .run-content') && css.includes('overflow: auto'))
check('每个分区只显示相关内容', css.includes('.run-panel[data-section="overview"]') && css.includes('.run-panel[data-section="events"]'))

console.log(`\n${failures === 0 ? '运行面板隔离校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
