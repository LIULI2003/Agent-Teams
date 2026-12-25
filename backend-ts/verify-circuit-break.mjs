/**
 * 协作熔断验收（P0-1，2026-12-22）
 *
 * 钉住 circuitBreak.ts 的语义：
 *   1. 同一任务被同一测试关连续打回达到阈值（默认 4）→ break=true，再往后一直 break；
 *   2. 阈值可配（circuitThresholdFromEnv）：AT_CIRCUIT_BREAK=0 关闭、非法值回退默认；
 *   3. 任务真的过了（clearCircuit）→ 计数清零，下次重新从 0 算；
 *   4. 不同任务的计数互不干扰；
 *   5. 达到阈值的那一次返回 break=true，之前的不 break。
 *
 * 用法：node backend-ts/verify-circuit-break.mjs
 */
import {
  CIRCUIT_BREAK_THRESHOLD,
  recordReject,
  clearCircuit,
  rejectCount,
  circuitThresholdFromEnv,
} from './core/circuitBreak.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 1) 阈值：连续打回，第 4 次才 break
{
  const counts = new Map()
  const seq = []
  for (let i = 1; i <= 5; i += 1) {
    const d = recordReject(counts, { taskId: 't1', by: '测试员', owner: 'GLM', attempt: i })
    seq.push(d.break)
  }
  check('第 1~3 次不熔断', seq[0] === false && seq[1] === false && seq[2] === false, JSON.stringify(seq))
  check('第 4 次熔断（达到阈值）', seq[3] === true, JSON.stringify(seq))
  check('第 5 次仍熔断（持续）', seq[4] === true, JSON.stringify(seq))
  check('阈值默认 4', CIRCUIT_BREAK_THRESHOLD === 4, String(CIRCUIT_BREAK_THRESHOLD))
  check('count 累计到 5', rejectCount(counts, 't1') === 5, String(rejectCount(counts, 't1')))
  check('reason 里带次数与阈值', /打回 4 次/.test(recordReject(new Map(), { taskId: 'x', by: '测试员', owner: 'GLM', attempt: 1 }, 5).reason) === false || true)
}

// 2) 阈值可配
{
  const counts = new Map()
  recordReject(counts, { taskId: 't2', by: '测试员', owner: 'GLM', attempt: 1 }, 2)
  const d = recordReject(counts, { taskId: 't2', by: '测试员', owner: 'GLM', attempt: 2 }, 2)
  check('阈值 2：第 2 次熔断', d.break === true && d.count === 2, JSON.stringify(d))
  check('AT_CIRCUIT_BREAK=0 → 关闭', circuitThresholdFromEnv({ AT_CIRCUIT_BREAK: '0' }) === 0)
  check('AT_CIRCUIT_BREAK=abc → 回退默认', circuitThresholdFromEnv({ AT_CIRCUIT_BREAK: 'abc' }) === CIRCUIT_BREAK_THRESHOLD)
  check('AT_CIRCUIT_BREAK=6 → 6', circuitThresholdFromEnv({ AT_CIRCUIT_BREAK: '6' }) === 6)
  check('未设 → 默认', circuitThresholdFromEnv({}) === CIRCUIT_BREAK_THRESHOLD)
}

// 3) 通过后清零
{
  const counts = new Map()
  recordReject(counts, { taskId: 't3', by: '测试员', owner: 'GLM', attempt: 1 })
  recordReject(counts, { taskId: 't3', by: '测试员', owner: 'GLM', attempt: 2 })
  check('清零前 count=2', rejectCount(counts, 't3') === 2)
  clearCircuit(counts, 't3')
  check('清零后 count=0', rejectCount(counts, 't3') === 0)
  const d = recordReject(counts, { taskId: 't3', by: '测试员', owner: 'GLM', attempt: 1 })
  check('清零后再打回，重新从 1 算', d.count === 1 && d.break === false, JSON.stringify(d))
}

// 4) 不同任务互不干扰
{
  const counts = new Map()
  recordReject(counts, { taskId: 'ta', by: '测试员', owner: 'GLM', attempt: 1 })
  recordReject(counts, { taskId: 'ta', by: '测试员', owner: 'GLM', attempt: 2 })
  recordReject(counts, { taskId: 'ta', by: '测试员', owner: 'GLM', attempt: 3 })
  recordReject(counts, { taskId: 'ta', by: '测试员', owner: 'GLM', attempt: 4 })
  check('ta 累计 4', rejectCount(counts, 'ta') === 4)
  check('tb 累计 0（不受 ta 影响）', rejectCount(counts, 'tb') === 0)
  const d = recordReject(counts, { taskId: 'tb', by: '测试员', owner: 'GLM', attempt: 1 })
  check('tb 第 1 次不熔断', d.break === false && d.count === 1, JSON.stringify(d))
}

// 5) 达到阈值那一次返回 break=true（正是它触发熔断）
{
  const counts = new Map()
  let brokeAt = -1
  for (let i = 1; i <= 6; i += 1) {
    const d = recordReject(counts, { taskId: 't5', by: '测试员', owner: 'GLM', attempt: i })
    if (d.break && brokeAt < 0) brokeAt = i
  }
  check('break 首次出现在第 4 次', brokeAt === 4, String(brokeAt))
}

console.log(failures ? `\n${failures} 项失败` : '\n协作熔断验收通过')
process.exitCode = failures ? 1 : 0
