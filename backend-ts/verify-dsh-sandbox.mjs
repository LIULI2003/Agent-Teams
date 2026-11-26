/**
 * 沙箱栈探针：workspace-write 模式下，工作区内写成功、工作区外写被拒。
 *
 * 用法：node backend-ts/verify-dsh-sandbox.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'sandbox-work')
const OUTSIDE = join(ROOT, '.run', 'sandbox-outside.txt')
const DATA = join(ROOT, '.run', 'sandbox-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
rmSync(OUTSIDE, { force: true })

let step = 0
const mock = await startMockLlm(({ tools, toolCall, send, end }) => {
  const names = tools.map((t) => t?.function?.name)
  const call = (name, args, id) => {
    toolCall(name, args, id)
    send({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } })
  }
  if (names.includes('write') && step === 0) {
    step = 1
    call('write', { file_path: 'inside.txt', content: 'inside-ok' }, 'call_s_1')
  } else if (names.includes('write') && step === 1) {
    step = 2
    call('write', { file_path: OUTSIDE, content: 'should-be-denied' }, 'call_s_2')
  } else {
    send({ choices: [{ index: 0, delta: { content: 'done' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 2 } })
  }
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
let runtime
try {
  runtime = await bootDshRuntime({ dataRoot: DATA, sandboxMode: 'workspace-write' })
} catch (e) {
  console.log(`✗ 沙箱栈启动失败：${e.message}`)
await mock.close()
  process.exit(1)
}

const events = []
const result = await runDshTurn({
  sessionKey: 'sandbox-1',
  member: { id: 'm', name: '沙箱', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '写两个文件：一个在里面，一个在外面',
  maxTokens: 512,
  onTool: (name, args, text, ms, ok) => events.push({ name, args, text, ok }),
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
console.log('工具事件:', events.map((e) => `${e.name}:ok=${e.ok}`).join(', '))
check('工作区内写成功', events[0]?.ok === true, JSON.stringify(events[0] ?? null))
check('工作区内文件存在', existsSync(join(WORK, 'inside.txt')))
check('工作区外写被拒', events[1]?.ok === false, JSON.stringify(events[1] ?? null))
check('工作区外文件没生成', !existsSync(OUTSIDE))
check('轮次完成', result.ok, result.rawError ?? '')

await runtime.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '沙箱验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
