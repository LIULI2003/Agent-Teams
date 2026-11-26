/**
 * 工单状态流转表单测（纯函数）。
 *
 * 用法：node ui-react/verify-ticket-actions.mjs
 *
 * 为什么要有：流转表以前在看板（ticket-board）和详情弹窗（ticket-dialog）里各写一份，
 * 已经漂移。现在两边都调 `ticketActions(t)`，用这份断言钉住语义。
 */
import { ticketActions } from './src/lib/tickets.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
const tos = (t) => ticketActions(t).map(([to]) => to)

check('缺陷 new → 已复现 / 作废', JSON.stringify(tos({ kind: 'bug', status: 'new' })) === JSON.stringify(['reproduced', 'rejected']))
check('缺陷 assigned → 开始修复', JSON.stringify(tos({ kind: 'bug', status: 'assigned' })) === JSON.stringify(['fixing']))
check(
  '缺陷 fixing 可直接提交待回归',
  tos({ kind: 'bug', status: 'fixing' }).includes('verify'),
  JSON.stringify(tos({ kind: 'bug', status: 'fixing' })),
)
check('任务 fixing 只能提交测试', JSON.stringify(tos({ kind: 'task', status: 'fixing' })) === JSON.stringify(['testing']))
check('任务 assigned → 开始修复（看板另渲染「标记完成」）', JSON.stringify(tos({ kind: 'task', status: 'assigned' })) === JSON.stringify(['fixing']))
check('testing → 测试通过 / 打回开发', JSON.stringify(tos({ kind: 'bug', status: 'testing' })) === JSON.stringify(['verify', 'fixing']))
check('rejected → 重新打开', JSON.stringify(tos({ kind: 'bug', status: 'rejected' })) === JSON.stringify(['new']))
check('closed 没有后续动作', tos({ kind: 'bug', status: 'closed' }).length === 0)
check('未知状态不炸', tos({ kind: 'bug', status: 'weird' }).length === 0)
check('空对象不炸', Array.isArray(ticketActions({})))

console.log(`\n${failures === 0 ? 'ticketActions 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
