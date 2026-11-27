/**
 * 静默期治理验收（照 CrewVela governance.rs 的 evaluate_quiescence，2026-11-27）
 *
 * 钉住四件事：
 *   ① 还有问题/审批没答 → waiting_for_human（不装完成）；
 *   ② 全部失败 → waiting_for_human（不装成功）；纯通信任务 → clear_to_complete；
 *   ③ 正常完成/待复核 → scheduled（要一次收口确认）；还有在跑 → scheduled(still_running)；
 *   ④ 指纹：状态排序稳定、任一状态变化就换指纹。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-governance.mjs
 */
import { evaluateQuiescence } from './core/governance.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const base = { pendingQuestions: 0, pendingApprovals: 0, mergeBlocked: false }
const q = (taskStates, extra = {}) => evaluateQuiescence({ ...base, taskStates, ...extra })

check('有问题没答 → waiting_for_human', q(['done'], { pendingQuestions: 1 }).disposition === 'waiting_for_human')
check('有审批没批 → waiting_for_human', q(['done'], { pendingApprovals: 2 }).disposition === 'waiting_for_human')
check('问题优先于审批（reason=awaiting_input）', q(['done'], { pendingQuestions: 1, pendingApprovals: 1 }).reason === 'awaiting_input')
check('没有任务 → clear_to_complete', q([]).disposition === 'clear_to_complete')
check('还有任务在跑 → scheduled(still_running)', q(['done', 'running']).reason === 'still_running')
check('全部失败 → waiting_for_human(all_failed)', q(['blocked', 'failed']).reason === 'all_failed')
check('全部失败不因"有 done"误判', q(['done', 'failed']).reason !== 'all_failed')
check('纯通信任务 → clear_to_complete', q(['done', 'done'], { communicationOnly: true }).disposition === 'clear_to_complete')
check('合并验证未过 → scheduled(merge_blocked)', q(['done'], { mergeBlocked: true }).reason === 'merge_blocked')
check('有任务待复核 → scheduled(needs_review)', q(['done', 'in_review']).reason === 'needs_review')
check('有任务阻塞 → scheduled(needs_review)', q(['done', 'blocked']).reason === 'needs_review')
check('全部完成 → scheduled(normal_completion)（恰好一次收口确认）', q(['done', 'done']).reason === 'normal_completion')

check('指纹与状态顺序无关', q(['done', 'in_review']).fingerprint === q(['in_review', 'done']).fingerprint)
check('状态变化 → 指纹变化', q(['done']).fingerprint !== q(['in_review']).fingerprint)
check('待办数量进入指纹', q(['done'], { pendingQuestions: 1 }).fingerprint !== q(['done']).fingerprint)
check('指纹形状 semantic:<hex16>', /^semantic:[0-9a-f]{16}$/.test(q(['done']).fingerprint))

console.log(`\n${failures === 0 ? '静默期治理验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
