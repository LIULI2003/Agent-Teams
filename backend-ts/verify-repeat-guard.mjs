/**
 * 重复工具调用守卫验收（2026-11-27）
 *
 * engine 这一版没有 DSH 的 `repeat-tool-reminder` 包，这里按同样语义做了进程内守卫：
 * 同一工具 + 同一参数前 N 次放行，第 N+1 次在 `tools/pre-execute` 直接 deny。
 * 钉住：
 *   1. 第 4 次相同调用被拒绝，原因里带次数/上限，并教模型换方法；
 *   2. 同一会话的**下一轮**重新计数（守卫每轮重置，不会跨轮误杀）；
 *   3. 参数不同不算重复；
 *   4. job_output / job_list 豁免（轮询后台任务是正常用法）；
 *   5. limit<=0 关闭。
 *
 * 用法：node backend-ts/verify-repeat-guard.mjs
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'repeat-work')
const DATA = join(ROOT, '.run', 'repeat-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
const NOTE = join(WORK, 'note.txt')
writeFileSync(NOTE, 'line0\nline1\nline2\n', 'utf8')

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const mock = await startMockLlm(({ messages, toolCall, send, end }) => {
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const isInjected = (text) => text.startsWith('Current runtime context') || text.includes('<system-reminder>')
  let lastUserIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index].role !== 'user') continue
    if (isInjected(textOf(messages[index]))) continue
    lastUserIndex = index
  }
  const userText = lastUserIndex >= 0 ? textOf(messages[lastUserIndex]) : ''
  const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool').length
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
  }
  const callRead = (args, id) => {
    toolCall('read', args, id)
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
  }
  if (userText.includes('REPEAT-SAME')) {
    if (toolResults < 4) callRead({ file_path: NOTE }, `call_same_${toolResults}`)
    else finish('repeat-done')
    return
  }
  if (userText.includes('REPEAT-RESET')) {
    // 用 3 次：守卫若没重置，第 3 次会是本轮累计第 6 次（>3）被拒
    if (toolResults < 3) callRead({ file_path: NOTE }, `call_reset_${toolResults}`)
    else finish('reset-done')
    return
  }
  if (userText.includes('REPEAT-DIFF')) {
    if (toolResults === 0) callRead({ file_path: NOTE, offset: 1 }, 'call_diff_0')
    else if (toolResults === 1) callRead({ file_path: NOTE, offset: 2 }, 'call_diff_1')
    else finish('diff-done')
    return
  }
  finish('plain')
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const { createRepeatGuard } = await import('./capability/repeatGuard.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })
const member = { id: 'm', name: '重复守卫验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }

const run = async (sessionKey, prompt) => {
  const events = []
  const result = await runDshTurn({
    sessionKey,
    member,
    workspace: WORK,
    prompt,
    maxTokens: 256,
    onTool: (name, args, text, ms, ok) => events.push({ name, text: String(text ?? ''), ok }),
  })
  return { result, events }
}

// 1) 同一轮：第 4 次相同 read 被拒
const same = await run('repeat-1', 'REPEAT-SAME：反复读同一个文件')
check('第 4 次重复调用被拒绝', same.events.length === 4 && same.events[3]?.ok === false, JSON.stringify(same.events.map((e) => e.ok)))
check('前 3 次正常放行', same.events.slice(0, 3).every((e) => e.ok === true), JSON.stringify(same.events.slice(0, 3).map((e) => e.ok)))
check('拒绝原因带次数与上限', String(same.events[3]?.text ?? '').includes('重复调用') && String(same.events[3]?.text ?? '').includes('上限 3'), String(same.events[3]?.text ?? '').slice(0, 200))
check('turn 正常收尾（不挂起）', same.result.ok, same.result.rawError ?? '')

// 2) 同一会话下一轮：计数重置，再 3 次都放行（若不重置，第 3 次累计已第 6 次会被拒）
const reset = await run('repeat-1', 'REPEAT-RESET：下一轮再读 3 次')
check('下一轮计数重置（3 次都放行）', reset.events.length === 3 && reset.events.every((e) => e.ok === true), JSON.stringify(reset.events.map((e) => e.ok)))

// 3) 参数不同不算重复
const diff = await run('repeat-2', 'REPEAT-DIFF：两次不同参数')
check('参数不同不算重复', diff.events.length === 2 && diff.events.every((e) => e.ok === true), JSON.stringify(diff.events.map((e) => e.ok)))

// 4) 纯函数：job_output/job_list 豁免、limit<=0 关闭
const guard = createRepeatGuard(2)
for (let i = 0; i < 5; i += 1) guard.check('job_output', { jobId: 'j1' })
check('job_output 豁免', guard.check('job_output', { jobId: 'j1' }).repeat === false)
const guard2 = createRepeatGuard(2)
check('limit=2：第 3 次拒绝', guard2.check('read', { file_path: NOTE }).repeat === false && guard2.check('read', { file_path: NOTE }).repeat === false && guard2.check('read', { file_path: NOTE }).repeat === true)
const off = createRepeatGuard(0)
let offRepeat = false
for (let i = 0; i < 10; i += 1) offRepeat = off.check('read', { file_path: NOTE }).repeat
check('limit=0 关闭守卫', offRepeat === false)
const reorderedA = createRepeatGuard(1)
const reorderedB = createRepeatGuard(1)
reorderedA.check('x', { a: 1, b: 2 })
reorderedB.check('x', { b: 2, a: 1 })
check('参数 key 顺序不影响签名', reorderedB.check('x', { a: 1, b: 2 }).repeat === true)
const rangedRead = createRepeatGuard(2)
rangedRead.check('read', { file_path: 'src/a.ts', offset: 1 })
rangedRead.check('read', { file_path: 'src/a.ts', offset: 100 })
check(
  '同一文件换 offset 仍按重复读取计数',
  rangedRead.check('read', { file_path: 'src/a.ts', offset: 200 }).repeat === true,
)

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '重复调用守卫验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
