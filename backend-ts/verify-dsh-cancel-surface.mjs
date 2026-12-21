import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const mod = await import('./own/dshRuntime.ts')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('DSH 运行时导出 cancelDshTurn', typeof mod.cancelDshTurn === 'function')
check('不存在的回合安全返回 false', mod.cancelDshTurn('not-running') === false)
check(
  '批准计划会结束规划回合',
  mod.approvedPlanNeedsTurnStop({ kind: 'plan-review', approve: 'Approve' }, 'Approve') === true,
)
check(
  '继续规划不会结束回合',
  mod.approvedPlanNeedsTurnStop({ kind: 'plan-review', approve: 'Approve' }, '继续规划') === false,
)

const serverSrc = readFileSync(join(import.meta.dirname, 'server.ts'), 'utf8')
const dshSrc = readFileSync(join(import.meta.dirname, 'own', 'dshRuntime.ts'), 'utf8')
check('计划卡出现前执行系统校验', serverSrc.includes('计划未执行：系统在展示审批卡前发现执行范围不完整'))
check('规划调用接线了计划预检与自动修复', serverSrc.includes('validatePlan: preparePlanForApproval'))
check('批准计划会主动终止规划回合', dshSrc.includes("?.('plan-approved')"))

console.log(`\n${failures === 0 ? 'DSH 停止入口校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
