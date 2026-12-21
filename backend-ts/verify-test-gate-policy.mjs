/**
 * AI 测试关：证据复用顺序 + 预算单测。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-test-gate-policy.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { canReuseTestEvidence, testGateBudget } from './core/testGatePolicy.ts'
import { runTaskGraph } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

check('系统验收已执行 → 可复用证据', canReuseTestEvidence({ verifyRan: true }))
check('系统验收未执行 → 需要 AI 测试', !canReuseTestEvidence({ verifyRan: false }))
check('未知状态 → 不冒充系统证据', !canReuseTestEvidence({}))

{
  const budget = testGateBudget({})
  check('默认测试预算为 12 步 / 8 分钟', budget.maxSteps === 12 && budget.timeoutMs === 480_000, JSON.stringify(budget))
}
{
  const budget = testGateBudget({ AT_TEST_STEPS: '999', AT_TEST_TIMEOUT_MS: '99999999' })
  check('测试预算有硬上限', budget.maxSteps === 32 && budget.timeoutMs === 1_800_000, JSON.stringify(budget))
}
{
  const budget = testGateBudget({ AT_TEST_STEPS: '0', AT_TEST_TIMEOUT_MS: '1' })
  check('错误的小值被安全收紧', budget.maxSteps === 1 && budget.timeoutMs === 30_000, JSON.stringify(budget))
}

{
  const source = readFileSync(join(import.meta.dirname, 'server.ts'), 'utf8')
  const start = source.indexOf('testGate: async')
  const end = source.indexOf('onTaskEnd:', start)
  const gate = source.slice(start, end)
  const reuseAt = gate.indexOf('canReuseTestEvidence(o)')
  const lockAt = gate.indexOf('await acquireGate(gateKey)')
  check('系统证据复用位于测试员串行锁之前', reuseAt >= 0 && lockAt > reuseAt, `reuse=${reuseAt}, lock=${lockAt}`)
  check('AI 测试调用带步数预算', gate.includes('maxSteps: testBudget.maxSteps'))
  check('AI 测试调用带整轮超时', gate.includes('timeoutMs: testBudget.timeoutMs'))
  check('测试执行失败走无法判定分支', gate.includes('test-inconclusive'))
  check('无法判定时开发工单转待验收', gate.includes("pass || inconclusive ? 'verify' : 'fixing'"))
}

{
  const dir = mkdtempSync(join(tmpdir(), 'at-test-gate-'))
  try {
    let calls = 0
    let gates = 0
    const outcomes = await runTaskGraph(
      [{
        id: 't1',
        title: '测试不可判定',
        owner: 'coder',
        ask: '写文件',
        deps: [],
        deliverable: ['done.txt'],
      }],
      {
        workspace: dir,
        concurrency: 1,
        deadlineMs: 10_000,
        skipSmoke: true,
        call: async () => {
          calls += 1
          writeFileSync(join(dir, 'done.txt'), 'done', 'utf8')
          return { text: 'done', ok: true }
        },
        testGate: async () => {
          gates += 1
          return { pass: false, inconclusive: true, report: '测试超时' }
        },
      },
    )
    check('测试无法判定不触发第二次开发调用', calls === 1 && gates === 1, `calls=${calls}, gates=${gates}`)
    check(
      '测试无法判定保留待复核而不是 blocked',
      outcomes[0]?.ok === true &&
        outcomes[0]?.verified === false &&
        outcomes[0]?.verifyUnknown === true &&
        outcomes[0]?.testInconclusive === true &&
        outcomes[0]?.blocked === false,
      JSON.stringify(outcomes[0]),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`\n${failures === 0 ? 'AI 测试关策略通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
