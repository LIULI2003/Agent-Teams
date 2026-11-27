/**
 * 文件观察策略验收（2026-11-27，抄 DSH 的 `fs-fs-observation-policy`）
 *
 * 钉住四件事 —— 都是"多成员改同一个仓库"时最容易出的事故：
 *   1. **读后被人改**：同一轮里 read A → 外部改 A → write A 必须失败（版本 CAS），
 *      且不能把外部改动覆盖掉；
 *   2. **没读就改**：新会话里 edit 一个没读过的文件必须失败（read-before-edit）；
 *   3. **读了再改**：同一轮 read → edit 必须成功；
 *   4. **新建文件**：write 一个不存在的路径不受影响（createIfAbsent）。
 *
 * 另外钉一条**当前边界**：我们的 `runDshTurn` 每轮 create/resume 后 `dispose`，
 * 观察状态挂在 Session 对象上（DSH 的 WeakMap），所以**跨轮不共享** ——
 * 上一轮读过、这一轮直接写已存在文件仍会被要求"先读"。这不是 bug：
 * 只要写之前必须读，就不会基于过期内容覆盖别人；CAS 则在"读完之后又被改"时兜底。
 *
 * 用法：node backend-ts/verify-dsh-observation.mjs
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'observation-work')
const DATA = join(ROOT, '.run', 'observation-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
const OBSERVED = join(WORK, 'observed.txt')
const STALE = join(WORK, 'stale.txt')
const CREATED = join(WORK, 'created.txt')
const SB_FILE = join(WORK, 'sandboxed.txt')
writeFileSync(OBSERVED, 'AAA\n', 'utf8')
writeFileSync(STALE, 'BBB\n', 'utf8')
writeFileSync(SB_FILE, 'SB\n', 'utf8')

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const mock = await startMockLlm(async ({ messages, toolCall, send, end }) => {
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
  }
  if (userText.includes('OBS-SB-STALE')) {
    // 生产默认带沙箱栈（workspace-write）：策略必须和 SandboxedFileSystem 一起生效
    if (toolResults === 0) toolCall('read', { file_path: SB_FILE }, 'call_obs_sb_read')
    else if (toolResults === 1) {
      appendFileSync(SB_FILE, 'SB-EXTERNAL\n', 'utf8')
      toolCall('write', { file_path: SB_FILE, content: 'SB\nOVERWRITE\n' }, 'call_obs_sb_write')
    } else finish('sb-stale-done')
  } else if (userText.includes('OBS-STALE-WRITE')) {
    // 同一轮：read → 测试进程外部改文件 → write（CAS 必须拦住）
    if (toolResults === 0) toolCall('read', { file_path: OBSERVED }, 'call_obs_read1')
    else if (toolResults === 1) {
      appendFileSync(OBSERVED, 'EXTERNAL\n', 'utf8')
      toolCall('write', { file_path: OBSERVED, content: 'AAA\nOVERWRITE\n' }, 'call_obs_write1')
    } else finish('stale-write-done')
  } else if (userText.includes('OBS-READ-THEN-EDIT')) {
    if (toolResults === 0) toolCall('read', { file_path: STALE }, 'call_obs_read2')
    else if (toolResults === 1) toolCall('edit', { file_path: STALE, old_string: 'BBB', new_string: 'CCC' }, 'call_obs_edit2')
    else finish('edit-after-read-done')
  } else if (userText.includes('OBS-EDIT')) {
    if (toolResults === 0) toolCall('edit', { file_path: STALE, old_string: 'BBB', new_string: 'CCC' }, 'call_obs_edit1')
    else finish('edit-done')
  } else if (userText.includes('OBS-WRITE')) {
    if (toolResults === 0) toolCall('write', { file_path: OBSERVED, content: 'AAA\nOVERWRITE\n' }, 'call_obs_write2')
    else finish('write-done')
  } else if (userText.includes('OBS-CREATE')) {
    if (toolResults === 0) toolCall('write', { file_path: CREATED, content: 'CREATED-BODY' }, 'call_obs_create1')
    else finish('create-done')
  } else if (userText.includes('OBS-READ')) {
    if (toolResults === 0) toolCall('read', { file_path: OBSERVED }, 'call_obs_read3')
    else finish('read-done')
  } else {
    finish('plain')
  }
  send({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 3 } })
  end()
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })
const member = { id: 'm', name: '观察策略验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }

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

// 1) 同一轮 read → 外部改 → write：版本 CAS 必须失败，且不覆盖外部改动
const staleWrite = await run('obs-a', 'OBS-STALE-WRITE：读 A 后覆盖 A')
check('read 正常返回', staleWrite.result.ok && staleWrite.events[0]?.ok === true, staleWrite.result.rawError ?? '')
check('读后被人改 → write 失败', staleWrite.events[1]?.ok === false, JSON.stringify(staleWrite.events[1] ?? null).slice(0, 300))
check('失败原因说清版本过期', String(staleWrite.events[1]?.text ?? '').includes('changed since it was read'), String(staleWrite.events[1]?.text ?? '').slice(0, 300))
const afterWrite = readFileSync(OBSERVED, 'utf8')
check('外部改动没有被覆盖', afterWrite.includes('EXTERNAL') && !afterWrite.includes('OVERWRITE'), JSON.stringify(afterWrite))

// 2) 另一个会话没读过就 edit：read-before-edit 拦住
const editStale = await run('obs-b', 'OBS-EDIT：改 B')
check('没读就 edit → 失败', editStale.result.ok && editStale.events[0]?.ok === false, JSON.stringify(editStale.events[0] ?? null).slice(0, 300))
check('失败原因要求先读', String(editStale.events[0]?.text ?? '').includes('has not been read'), String(editStale.events[0]?.text ?? '').slice(0, 300))
check('没读就 edit 没有改动文件', readFileSync(STALE, 'utf8') === 'BBB\n')

// 3) 同一轮 read → edit：必须成功
const readThenEdit = await run('obs-c', 'OBS-READ-THEN-EDIT：先读再改 B')
check('read → edit 两步都成功', readThenEdit.result.ok && readThenEdit.events.length === 2 && readThenEdit.events.every((e) => e.ok === true), JSON.stringify(readThenEdit.events).slice(0, 300))
check('read → edit 真的改了文件', readFileSync(STALE, 'utf8') === 'CCC\n', JSON.stringify(readFileSync(STALE, 'utf8')))

// 4) 新建文件不受影响（未观测 + 不存在 = createIfAbsent）
const create = await run('obs-d', 'OBS-CREATE：新建一个文件')
check('新建文件成功', create.result.ok && create.events[0]?.ok === true, JSON.stringify(create.events[0] ?? null).slice(0, 300))
check('新建文件内容正确', existsSync(CREATED) && readFileSync(CREATED, 'utf8') === 'CREATED-BODY')

// 5) 边界：跨轮不共享观察 → 上一轮读过，这一轮写已存在文件仍要求重新读
const readFirst = await run('obs-e', 'OBS-READ：读一下 A')
check('第一轮 read 成功', readFirst.result.ok && readFirst.events[0]?.ok === true, readFirst.result.rawError ?? '')
const writeNext = await run('obs-e', 'OBS-WRITE：覆盖 A')
check('跨轮写已存在文件 → 要求重新读', writeNext.events[0]?.ok === false && String(writeNext.events[0]?.text ?? '').includes('has not been read'), JSON.stringify(writeNext.events[0] ?? null).slice(0, 300))

// 6) 生产默认的沙箱栈（workspace-write）+ 观察策略：同一轮 read → 外部改 → write 仍被 CAS 拦住
await rt.dispose()
const rtSandboxed = await bootDshRuntime({ dataRoot: `${DATA}-sandboxed`, sandboxMode: 'workspace-write', features: [] })
const sbEvents = []
const sbRun = await runDshTurn({
  sessionKey: 'obs-sandboxed',
  member,
  workspace: WORK,
  prompt: 'OBS-SB-STALE：沙箱下读后覆盖',
  maxTokens: 256,
  onTool: (name, args, text, ms, ok) => sbEvents.push({ name, text: String(text ?? ''), ok }),
})
const sbReadFile = readFileSync(SB_FILE, 'utf8')
check('沙箱栈 + 观察策略：读后被人改 → write 失败', sbRun.ok && sbEvents[1]?.ok === false, JSON.stringify(sbEvents).slice(0, 400))
check('沙箱栈：失败原因说清版本过期', String(sbEvents[1]?.text ?? '').includes('changed since it was read'), String(sbEvents[1]?.text ?? '').slice(0, 300))
check('沙箱栈：外部改动没有被覆盖', sbReadFile.includes('SB-EXTERNAL') && !sbReadFile.includes('OVERWRITE'), JSON.stringify(sbReadFile))
await rtSandboxed.dispose()

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '文件观察策略验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
