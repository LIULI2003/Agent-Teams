/** 执行看板布局：动态入口已移除；2026-12-08 收敛成三页签（看板 / 任务图 / 验收）。 */
import { readFileSync } from 'node:fs'

const flow = readFileSync(new URL('./src/components/flow-board.jsx', import.meta.url), 'utf8')
const graph = readFileSync(new URL('./src/components/task-graph.jsx', import.meta.url), 'utf8')
const main = readFileSync(new URL('./src/main.jsx', import.meta.url), 'utf8')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

check('动态页签已移除', !flow.includes('{ k: "feed", label: "动态"') && !flow.includes('tab === "feed"'))
check('任务图是独立页签', flow.includes('{ k: "dag", label: "任务图"'))
// 2026-12-08：「运行」页签删掉 —— 它只是模态运行面板的第二个入口
check('运行页签已删除', !flow.includes('{ k: "run"') && !flow.includes('tab === "run"'))
check('运行面板仍能从自动弹层打开', main.includes('setRunPanelOpen(true)') && main.includes('renderRunPanel()'))
check('不再存在合并后的执行页签', !flow.includes('{ k: "execution"'))
check('剩余页签分别渲染各自内容', flow.includes('tab === "dag"') && flow.includes('tab === "verify"') && flow.includes('tab === "board"'))
// 2026-12-08：「轨迹」从页签搬进聊天区抽屉
check('轨迹不再是页签', !flow.includes('{ k: "trace"') && !flow.includes('tab === "trace"'))
check('轨迹改由聊天区抽屉打开', main.includes('trace-drawer') && main.includes('<TrajectoryTab') && main.includes('setTraceOpen(true)'))
check('任务图仍支持成员与阶段折叠', graph.includes('按成员折叠') && graph.includes('按阶段折叠'))
check('规划图恢复合并前尺寸', graph.includes('TG_COL_W = 244') && graph.includes('TG_GAP_X = 44'))
check('宽图恢复自动适应', graph.includes('layout.w > el.clientWidth - 24') && graph.includes('fit()'))
check('合并页样式不再加载', !main.includes('flow-exec.css'))
check('不再内嵌运行面板', !flow.includes('renderRunPanel'))

console.log(`\n${failed === 0 ? '执行看板页签收敛校验通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
