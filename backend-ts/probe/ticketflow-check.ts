/**
 * 工单状态机单测（纯函数）
 * 用法：node --experimental-strip-types backend-ts/ticketflow-check.ts
 */
import { TICKET_STATES, ticketStatusOk } from '../core/ticketflow.ts'

let failed = 0
const check = (label: string, got: boolean, want: boolean) => {
  const hit = got === want
  if (!hit) failed += 1
  console.log(`  ${hit ? '✅' : '❌'} ${label} → ${got}（期望 ${want}）`)
}

console.log('=== 状态清单 ===')
check('包含 testing', TICKET_STATES.includes('testing'), true)
check('testing 在 fixing 之后', TICKET_STATES.indexOf('testing') > TICKET_STATES.indexOf('fixing'), true)

console.log('\n=== 测试关卡相关流转 ===')
// 开发做完 → 进测试关卡
check('assigned → testing', ticketStatusOk('assigned', 'testing'), true)
check('fixing → testing', ticketStatusOk('fixing', 'testing'), true)
// 测试通过 → 才能进验收
check('testing → verify', ticketStatusOk('testing', 'verify'), true)
// 测试不通过 → 打回开发
check('testing → fixing', ticketStatusOk('testing', 'fixing'), true)
check('testing → rejected', ticketStatusOk('testing', 'rejected'), true)
check('testing → assigned', ticketStatusOk('testing', 'assigned'), true)

console.log('\n=== 关键红线 ===')
// 开发不能跳过测试直接进验收
check('assigned → verify（跳过测试）被拒', ticketStatusOk('assigned', 'verify'), false)
check('new → verify（跳过测试）被拒', ticketStatusOk('new', 'verify'), false)
check('reproduced → verify（跳过测试）被拒', ticketStatusOk('reproduced', 'verify'), false)
// 测试中不能直接关闭
check('testing → closed 被拒', ticketStatusOk('testing', 'closed'), false)

console.log('\n=== 原有流转没被破坏 ===')
check('new → reproduced', ticketStatusOk('new', 'reproduced'), true)
check('reproduced → assigned', ticketStatusOk('reproduced', 'assigned'), true)
check('assigned → fixing', ticketStatusOk('assigned', 'fixing'), true)
check('fixing → verify', ticketStatusOk('fixing', 'verify'), true)
check('verify → closed', ticketStatusOk('verify', 'closed'), true)
check('verify → fixing', ticketStatusOk('verify', 'fixing'), true)
check('rejected → new', ticketStatusOk('rejected', 'new'), true)
check('同状态自反', ticketStatusOk('verify', 'verify'), true)

console.log(failed ? `\n❌ ${failed} 项未通过` : '\n✅ 全部通过')
process.exit(failed ? 1 : 0)
