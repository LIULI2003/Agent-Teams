/**
 * 成员人格注入验收（2026-11-27）
 *
 * `agents.system_prompt` 一直能在成员编辑框里改，但以前**从没进过提示词**。
 * 现在按 DSH 的 system prompt 分节注入（`product:member-persona`）：
 *   · 传了 memberPersona → 模型请求的 system 文本里有它；
 *   · 不传 → 没有（不会把上一位成员的 persona 串给下一位）；
 *   · 超长截断到 8k（防止把上下文吃满）。
 *
 * 用法：node backend-ts/verify-member-persona.mjs
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'persona-work')
const DATA = join(ROOT, '.run', 'persona-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const PERSONA = 'MEMBER-PERSONA-ALPHA：你是“阿甲”，只负责前端，回答先给结论再给文件路径。'
const requests = []
const mock = await startMockLlm(({ messages, send, end }) => {
  requests.push(messages.map((m) => ({ role: m.role, text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '') })))
  send({ choices: [{ index: 0, delta: { content: 'persona-done' } }] })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })
const member = { id: 'm', name: '阿甲', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }

const run = (sessionKey, prompt, memberPersona) =>
  runDshTurn({
    sessionKey,
    member,
    workspace: WORK,
    prompt,
    maxTokens: 256,
    ...(memberPersona ? { memberPersona } : {}),
  })

const systemTextOf = (req) => req.filter((m) => m.role === 'system').map((m) => m.text).join('\n\n')

const withPersona = await run('persona-1', 'PERSONA-ONE：报个到', PERSONA)
check('带人格的 turn ok', withPersona.ok, withPersona.rawError ?? '')
const sys1 = systemTextOf(requests.at(-1) ?? [])
check('system 提示词里有成员人格', sys1.includes('MEMBER-PERSONA-ALPHA'), sys1.slice(0, 300))
check('人格不混进用户消息', !(requests.at(-1) ?? []).some((m) => m.role === 'user' && m.text.includes('MEMBER-PERSONA-ALPHA')))

const withoutPersona = await run('persona-1', 'PERSONA-TWO：没有配置人格的成员', '')
check('无人格的 turn ok', withoutPersona.ok, withoutPersona.rawError ?? '')
const sys2 = systemTextOf(requests.at(-1) ?? [])
check('不传人格时 system 里没有上一位的人格', !sys2.includes('MEMBER-PERSONA-ALPHA'), sys2.slice(0, 300))

const long = '长人格标记-LONG-PERSONA-' + 'x'.repeat(9000)
const truncated = await run('persona-2', 'PERSONA-LONG：超长人格', long)
check('超长人格 turn ok', truncated.ok, truncated.rawError ?? '')
const sys3 = systemTextOf(requests.at(-1) ?? [])
check('超长人格被截断到 8k 以内', sys3.includes('长人格标记-LONG-PERSONA-') && sys3.length < long.length + 20000, String(sys3.length))

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '成员人格注入验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
