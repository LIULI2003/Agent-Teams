/**
 * 工单状态机单测（`core/ticketflow.ts` 的纯函数）
 *
 * 用法：node backend-ts/verify-ticketflow.mjs
 *
 * 从 `probe/ticketflow-check.ts` 收编过来的（2026-11-25）：那条路径不在统一 runner 里，
 * 跑之前也没人知道它还在不在。现在它是 24 个用例之一。
 */
import { TICKET_STATES, ticketStatusOk } from './core/ticketflow.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
const allow = (from, to) => ticketStatusOk(from, to)

check('状态清单包含 testing', TICKET_STATES.includes('testing'))
check('testing 排在 fixing 之后', TICKET_STATES.indexOf('testing') > TICKET_STATES.indexOf('fixing'))

// 测试关卡
check('assigned → testing 允许', allow('assigned', 'testing'))
check('fixing → testing 允许', allow('fixing', 'testing'))
check('testing → verify 允许（测试通过）', allow('testing', 'verify'))
check('testing → fixing 允许（打回开发）', allow('testing', 'fixing'))
check('testing → rejected 允许', allow('testing', 'rejected'))
check('testing → assigned 允许', allow('testing', 'assigned'))

// 红线：必须先过测试
check('assigned → verify 被拒（跳过测试）', !allow('assigned', 'verify'))
check('new → verify 被拒（跳过测试）', !allow('new', 'verify'))
check('reproduced → verify 被拒（跳过测试）', !allow('reproduced', 'verify'))
check('testing → closed 被拒（测试中不能直接关）', !allow('testing', 'closed'))

// 原有流转不受影响
check('new → reproduced', allow('new', 'reproduced'))
check('reproduced → assigned', allow('reproduced', 'assigned'))
check('assigned → fixing', allow('assigned', 'fixing'))
check('fixing → verify', allow('fixing', 'verify'))
check('verify → closed', allow('verify', 'closed'))
check('verify → fixing', allow('verify', 'fixing'))
check('rejected → new', allow('rejected', 'new'))
check('同状态自反', allow('verify', 'verify'))

console.log(`\n${failures === 0 ? '工单状态机校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
