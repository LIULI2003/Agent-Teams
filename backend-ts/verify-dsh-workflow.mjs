/** workflow 验收：模型调 workflow 工具执行 `return 42`，结果回模型。 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'workflow-probe')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

const mock = await startMockLlm(({ tools, hasToolResult, toolCall, send, end }) => {
  const names = tools.map((t) => t?.function?.name)
  if (!hasToolResult && names.includes('workflow')) {
    toolCall(
      'workflow',
      { script: 'return 42', meta: { name: 'probe', description: 'workflow probe' } },
      'call_workflow_1',
    )
  } else {
    send({ choices: [{ index: 0, delta: { content: 'workflow-ok' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({
  dataRoot: join(RUN, 'sessions'),
  sandboxMode: 'workspace-write',
  features: ['subagent', 'workflow'],
})
console.log('workflow tool =', rt.ctx.tools.get('workflow') !== undefined, 'workflowEngine =', typeof rt.ctx.get('workflowEngine'), 'ptcRuntime =', typeof rt.ctx.get('ptcRuntime'))

const events = []
const result = await runDshTurn({
  sessionKey: 'workflow-1',
  member: { id: 'm', name: '工作流验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: RUN,
  prompt: '跑一个 workflow',
  maxTokens: 256,
  permission: 'workspace-write',
  onTool: (name, args, text, ms, ok) => events.push({ name, args, text, ok }),
})
console.log({ ok: result.ok, text: result.text, events, rawError: result.rawError })
const workflowTool = rt.ctx.tools.get('workflow') !== undefined
const servicesOk = typeof rt.ctx.get('ptcRuntime') === 'object' && typeof rt.ctx.get('workflowEngine') === 'object'
await rt.dispose()
await mock.close()
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
check('workflow 工具已注册', workflowTool)
check('PTC runtime / workflow engine 在线', servicesOk)
check('turn ok', result.ok, result.rawError ?? '')
check('workflow 工具执行成功', events[0]?.name === 'workflow' && events[0]?.ok === true, JSON.stringify(events[0] ?? null))
check('脚本返回值 42 回到模型', String(events[0]?.text ?? '').includes('42'), JSON.stringify(events[0] ?? null))
check('模型收到 workflow-ok', result.text.includes('workflow-ok'), JSON.stringify(result.text))
console.log(`\n${failures === 0 ? 'workflow 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
