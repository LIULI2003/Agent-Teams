/** 压缩阈值验收：多轮中等消息 + 大 usage，应在某一轮 pre-step 触发 compaction/start。 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'compaction-probe')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

const mock = await startMockLlm(({ chars, n: callNo, send, end }) => {
  console.log(`[mock #${callNo}] bodyChars=${chars}`)
  send({ choices: [{ index: 0, delta: { content: 'normal-answer' } }] })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 90000, completion_tokens: 10 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({
  dataRoot: join(RUN, 'sessions'),
  compaction: { thresholdRatio: 0.4, headroomTokens: 1000, retainRatio: 0.1 },
})
const events = []
rt.ctx.on('session/event', (s, e) => {
  if (String(e.type).startsWith('compaction/')) events.push(e.type)
})

const member = {
  id: 'm',
  name: '压缩验收',
  model: 'mock',
  baseUrl: `http://127.0.0.1:${PORT}`,
  apiKey: 'k',
  thinking: 'off',
  contextWindow: 200000,
}

let last
for (let turn = 1; turn <= 4; turn += 1) {
  last = await runDshTurn({
    sessionKey: 'compaction-1',
    member,
    workspace: RUN,
    prompt: `第 ${turn} 轮材料：${'A'.repeat(60000)}`,
    maxTokens: 128,
  })
  console.log(`turn${turn}`, { ok: last.ok, text: last.text, events: [...events], rawError: last.rawError })
  if (events.length > 0) break
}

await rt.dispose()
await mock.close()
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
check('最后一轮 ok', last?.ok === true, last?.rawError ?? '')
check('触发 compaction/start', events.includes('compaction/start'), JSON.stringify(events))
check('生成压缩摘要', events.includes('compaction/summary'), JSON.stringify(events))
check('压缩正常收尾', events.includes('compaction/end'), JSON.stringify(events))
console.log(`\n${failures === 0 ? '压缩验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
