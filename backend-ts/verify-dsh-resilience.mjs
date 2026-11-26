/**
 * 韧性能力验收：大工具结果 → pruner/spill 生效（结果变短 + 外溢落盘）。
 *
 * 用法：node backend-ts/verify-dsh-resilience.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'resilience-probe')
const WORK = join(RUN, 'work')
const DATA = join(RUN, 'sessions')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })
mkdirSync(DATA, { recursive: true })

const BIG = 'A'.repeat(200_000)
const mock = await startMockLlm(({ tools, hasToolResult, toolCall, send, end }) => {
  const names = tools.map((t) => t?.function?.name)
  if (!hasToolResult && names.includes('big_output')) {
    toolCall('big_output', {})
  } else {
    send({ choices: [{ index: 0, delta: { content: 'resilience-ok' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: ['resilience', 'tools'] })

const events = []
const result = await runDshTurn({
  sessionKey: 'resilience-1',
  member: { id: 'm', name: '韧性验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '调用 big_output',
  maxTokens: 256,
  extraTools: [{
    def: { name: 'big_output', description: 'Return a very large output', parameters: { type: 'object', properties: {} } },
    run: async () => BIG,
  }],
  onTool: (name, args, text, ms, ok) => events.push({ name, text, ok }),
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
const text = String(events[0]?.text ?? '')
console.log(`原始 200000 字符 → 工具结果 ${text.length} 字符`)
check('turn ok', result.ok, result.rawError ?? '')
check('工具调用成功', events[0]?.ok === true)
check('结果被显著裁剪（< 60000 字符）', text.length > 0 && text.length < 60_000, String(text.length))
check('命中 pruner 或 spill 标记', text.includes('pruned') || text.includes('stored at') || text.includes('omitted'), text.slice(0, 300))
const spillDir = join(DATA, 'spill')
const spillFiles = existsSync(spillDir) ? readdirSync(spillDir, { recursive: true }) : []
check('外溢目录有落盘（若 spill 触发）', spillFiles.length > 0 || text.includes('pruned'), JSON.stringify(spillFiles.slice(0, 5)))

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '韧性验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
