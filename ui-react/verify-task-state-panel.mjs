/**
 * 任务状态文案（ui-react/src/lib/taskState.js）验收
 *
 * 后端 `work_run_items.state` 有 11 个状态；运行面板以前只显示「完成 / 待执行」。
 * 这里钉住"状态 → 人话"的映射，以及老数据（没有 state）的兜底。
 *
 * 用法：node ui-react/verify-task-state-panel.mjs（cwd=ui-react，或从仓库根跑）
 */
import { taskStateLabel } from './src/lib/taskState.js'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const STATES = ['draft','ready','claimed','running','waiting_approval','in_review','changes_requested','done','blocked','failed','cancelled']
check(
  '11 个状态都有文案',
  STATES.every((s) => { const label = taskStateLabel({ state: s }); return label && label !== '待执行' || s === 'ready' }),
  STATES.map((s) => `${s}=${taskStateLabel({ state: s })}`).join(','),
)
check('待复核', taskStateLabel({ state: 'in_review' }) === '待复核')
check('返工中', taskStateLabel({ state: 'changes_requested' }) === '返工中')
check('待批准', taskStateLabel({ state: 'waiting_approval' }) === '待批准')
check('进行中', taskStateLabel({ state: 'running' }) === '进行中')
check('阻塞', taskStateLabel({ state: 'blocked' }) === '阻塞')
check('重试耗尽（failed 不再显示成待执行）', taskStateLabel({ state: 'failed' }) === '重试耗尽')
check('完成态优先按 state', taskStateLabel({ state: 'done', done: false }) === '完成')
check('老数据没有 state：done=1 → 完成', taskStateLabel({ done: true }) === '完成')
check('老数据没有 state：done=0 → 待执行', taskStateLabel({ done: false }) === '待执行')
check('未知状态回退 done', taskStateLabel({ state: 'weird', done: true }) === '完成')

console.log(`\n${failures === 0 ? '任务状态文案验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
