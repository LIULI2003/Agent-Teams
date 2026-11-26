/** AGENTS.md 层验收：工作区 AGENTS.md 应作为 baseline 进入 DSH 请求。 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'agents-md-probe')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })
const WORK = join(RUN, 'workspace')
mkdirSync(WORK, { recursive: true })
writeFileSync(join(WORK, 'AGENTS.md'), '# Project Rules\n\nRULE-MARKER-AGENTS-MD: always answer in Chinese.\n', 'utf8')

const requests = []
const mock = await startMockLlm(({ body, send, end }) => {
  requests.push(body)
  send({ choices: [{ index: 0, delta: { content: 'agents-md-ok' } }] })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: join(RUN, 'sessions') })
const result = await runDshTurn({
  sessionKey: 'agents-md-1',
  member: { id: 'm', name: 'AGENTS验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '回复一句',
  maxTokens: 128,
})
await rt.dispose()
await mock.close()

const allText = requests.map((r) => (r.messages ?? []).map((m) => String(m.content ?? '')).join('\n')).join('\n')
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
check('turn ok', result.ok, result.rawError ?? '')
check('工作区 AGENTS.md 进入请求', allText.includes('RULE-MARKER-AGENTS-MD'))
check('system persona 进入请求', allText.includes('你是一个 AI 助手'))
check('DSH harness identity 进入请求', allText.includes('You are an AI agent powered by DeepSeek Harness.'))
check('DSH runtime context 进入请求', allText.includes('Current runtime context'))
check('技能目录进入请求', allText.includes('agentteams-fullstack'))
console.log(`\n${failures === 0 ? 'AGENTS.md / prompt 层验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
