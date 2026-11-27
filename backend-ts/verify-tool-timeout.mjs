/**
 * 工具调用超时策略验收（2026-11-27）
 *
 * engine 这一版没有 DSH 的 `tool-call-timeout-policy` 包，这里用 `tools/execute` 包装
 * 自写最小版：预算内没结束就 abort 工具信号并抛结构化超时错误。钉住：
 *   1. 超过 `AT_TOOL_TIMEOUT_MS` 的工具被中止，错误里教模型改用后台 job；
 *   2. `AT_TOOL_TIMEOUT_MS=0` 关闭策略（长命令正常跑完）；
 *   3. 会等人的工具（ask_user_question / exit_plan_mode）豁免；
 *   4. 工具自己声明的 `timeoutMs` 优先于全局默认。
 *
 * 用法：node backend-ts/verify-tool-timeout.mjs
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'tool-timeout-work')
const DATA = join(ROOT, '.run', 'tool-timeout-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

let command = ''
const mock = await startMockLlm(({ messages, toolCall, send, end }) => {
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const isInjected = (text) => text.startsWith('Current runtime context') || text.includes('<system-reminder>')
  let lastUserIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index].role !== 'user') continue
    if (isInjected(textOf(messages[index]))) continue
    lastUserIndex = index
  }
  const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool').length
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
  }
  if (toolResults === 0) {
    toolCall('pwsh', { command, description: '超时验收命令' }, 'call_timeout_1')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  finish('timeout-done')
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const { toolTimeoutBudget, TOOL_TIMEOUT_EXEMPT } = await import('./capability/toolTimeout.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: ['tools'] })
const member = { id: 'm', name: '超时验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }

const run = async (sessionKey, text) => {
  const events = []
  const result = await runDshTurn({
    sessionKey,
    member,
    workspace: WORK,
    prompt: text,
    maxTokens: 256,
    onTool: (name, args, out, ms, ok) => events.push({ name, text: String(out ?? ''), ok, ms }),
  })
  return { result, events }
}

// 1) 超时：400ms 预算 + 5s 睡眠
process.env.AT_TOOL_TIMEOUT_MS = '400'
command = 'Start-Sleep -Seconds 5; Write-Output LATE'
const timed = await run('timeout-1', 'TIMEOUT：跑一条会超时的前台命令')
check('超时 turn 正常收尾（不挂起）', timed.result.ok, timed.result.rawError ?? '')
check('超时工具被中止', timed.events[0]?.ok === false, JSON.stringify(timed.events[0] ?? null).slice(0, 200))
check('错误里带"工具执行超时"', String(timed.events[0]?.text ?? '').includes('工具执行超时'), String(timed.events[0]?.text ?? '').slice(0, 200))
check('错误里教模型用后台 job', String(timed.events[0]?.text ?? '').includes('run_in_background'), String(timed.events[0]?.text ?? '').slice(0, 240))
check('超时发生在预算附近（<4s）', Number(timed.events[0]?.ms ?? 0) < 4000, String(timed.events[0]?.ms))

// 2) 关闭策略：0 = 不设超时，命令正常跑完
process.env.AT_TOOL_TIMEOUT_MS = '0'
command = 'Start-Sleep -Milliseconds 800; Write-Output OK-DISABLED'
const disabled = await run('timeout-2', 'TIMEOUT：关闭策略后跑 0.8s 的命令')
check('关闭后工具正常完成', disabled.events[0]?.ok === true, JSON.stringify(disabled.events[0] ?? null).slice(0, 200))
check('关闭后拿得到命令输出', String(disabled.events[0]?.text ?? '').includes('OK-DISABLED'), String(disabled.events[0]?.text ?? '').slice(0, 160))

// 3) 纯函数：豁免清单 / 声明优先 / 0 关闭
check('等人工具豁免（ask_user_question）', TOOL_TIMEOUT_EXEMPT.has('ask_user_question') && toolTimeoutBudget('ask_user_question').budgetMs === 0)
process.env.AT_TOOL_TIMEOUT_MS = '400'
check('工具声明 timeoutMs 优先于全局', toolTimeoutBudget('pwsh', 12_000).budgetMs === 12_000 && toolTimeoutBudget('pwsh').budgetMs === 400)
process.env.AT_TOOL_TIMEOUT_MS = '0'
check('环境变量 0 = 关闭', toolTimeoutBudget('read').budgetMs === 0)

await rt.dispose()
await mock.close()
delete process.env.AT_TOOL_TIMEOUT_MS
console.log(`\n${failures === 0 ? '工具超时策略验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
