#!/usr/bin/env node
/** DSH 模型请求超时：网关接受请求但永远不返回时，必须自动中止。 */
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'dsh-timeout-probe')
const WORK = join(RUN, 'work')
const DATA = join(RUN, 'sessions')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })
mkdirSync(DATA, { recursive: true })

process.env.AT_DSH_FIRST_EVENT_MS = '1000'
process.env.AT_DSH_FIRST_OUTPUT_MS = '1000'
process.env.AT_DSH_IDLE_MS = '1000'

// 故意不 send / end：模拟网关建立连接后永久静默。
const mock = await startMockLlm(async () => {
  await new Promise(() => {})
})
const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const runtime = await bootDshRuntime({ dataRoot: DATA })

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

const started = Date.now()
const result = await runDshTurn({
  sessionKey: 'dsh-timeout-1',
  member: {
    id: 'm',
    name: '超时验收',
    model: 'mock',
    baseUrl: `http://127.0.0.1:${mock.port}`,
    apiKey: 'k',
    thinking: 'off',
  },
  workspace: WORK,
  prompt: '请回答但不要返回任何数据',
  maxTokens: 128,
})
const elapsed = Date.now() - started

check('静默网关不会永久卡住', elapsed < 8_000, `${elapsed}ms`)
check('回合返回失败', result.ok === false)
check(
  '标记为超时',
  result.timedOut === true
    && ['first-event', 'no-visible-output'].includes(String(result.timeoutReason)),
  JSON.stringify(result),
)
check('错误可用于故障转移', String(result.rawError || '').includes('timeout:'))

await runtime.dispose()
await mock.close()
console.log(`\n${failed === 0 ? 'DSH 超时验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
