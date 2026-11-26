/** ask_user 验收：模型调 ask_user_question → 产品回调给答案 → 工具结果回模型。 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'askuser-probe')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

let askedOnce = false
const mock = await startMockLlm(({ send, end, toolCall }) => {
  if (!askedOnce) {
    askedOnce = true
    toolCall('ask_user_question', {
      questions: [{ id: 'q1', question: '是否继续？', options: [{ label: '是' }, { label: '否' }] }],
    })
  } else {
    send({ choices: [{ index: 0, delta: { content: 'ask-ok' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: join(RUN, 'sessions'), features: ['askuser'] })
const asked = []
const events = []
const result = await runDshTurn({
  sessionKey: 'ask-1',
  member: { id: 'm', name: '问答验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: RUN,
  prompt: '问我一个问题',
  maxTokens: 256,
  askUser: async (request) => {
    asked.push(request)
    return '是'
  },
  onTool: (name, args, text, ms, ok) => events.push({ name, args, text, ok }),
})
console.log({ ok: result.ok, text: result.text, asked, events })
await rt.dispose()
await mock.close()
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
check('turn ok', result.ok, result.rawError ?? '')
check('askUser 回调被调用一次', asked.length === 1, JSON.stringify(asked))
check('问题/选项透传正确', asked[0]?.question === '是否继续？' && asked[0]?.options?.join(',') === '是,否', JSON.stringify(asked[0] ?? null))
check('ask_user_question 工具成功', events[0]?.ok === true, JSON.stringify(events[0] ?? null))
check('答案回给模型', String(events[0]?.text ?? '').includes('是'), JSON.stringify(events[0] ?? null))
check('模型继续收尾', result.text.includes('ask-ok'), JSON.stringify(result.text))
console.log(`\n${failures === 0 ? 'ask_user 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
