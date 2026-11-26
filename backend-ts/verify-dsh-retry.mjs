/**
 * 重试验收：
 *   1. 前两次 500、第三次成功 → turn 成功且文本回来
 *   2. 一直 500 → turn 失败（ok=false + rawError），不能假装成功
 *
 * 用法：node backend-ts/verify-dsh-retry.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'retry-verify')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

// 假网关：前 failCount 次 500，之后返回一段正文（共享实现见 verify-lib/mock-llm.mjs）
const mkMock = (failCount) =>
  startMockLlm(({ n, text, end, fail }) => {
    if (failCount === 'always' || n <= failCount) {
      fail(500, `upstream error ${n}`)
      return
    }
    text('retry-ok')
    end()
  })
const flaky = await mkMock(2)
const down = await mkMock('always')

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: join(RUN, 'sessions'), features: ['resilience'] })

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const okTurn = await runDshTurn({
  sessionKey: 'retry-ok',
  member: { id: 'retry-ok', name: '重试', model: 'mock', baseUrl: `http://127.0.0.1:${flaky.port}`, apiKey: 'k', thinking: 'off' },
  workspace: RUN,
  prompt: '测试重试',
  maxTokens: 128,
})
check('瞬时失败后成功', okTurn.ok === true, JSON.stringify(okTurn))
check('成功文本回来', okTurn.text.includes('retry-ok'), JSON.stringify(okTurn.text))
check('确实重试了（>=3 次请求）', flaky.calls() >= 3, String(flaky.calls()))

const badTurn = await runDshTurn({
  sessionKey: 'retry-fail',
  member: { id: 'retry-fail', name: '重试失败', model: 'mock', baseUrl: `http://127.0.0.1:${down.port}`, apiKey: 'k', thinking: 'off' },
  workspace: RUN,
  prompt: '测试持续失败',
  maxTokens: 128,
})
check('持续失败时 ok=false', badTurn.ok === false, JSON.stringify(badTurn))
check('持续失败带 rawError', String(badTurn.rawError ?? '').length > 0, JSON.stringify(badTurn.rawError))
check('持续失败不返回正文', badTurn.text === '', JSON.stringify(badTurn.text))

await rt.dispose()
await flaky.close()
await down.close()
console.log(`\n${failures === 0 ? '重试验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
