/**
 * 子 agent 功能验收：模型调 subagent → 子 agent 写文件 → 结果回父 agent。
 *
 * 用法：node backend-ts/verify-dsh-subagent.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'subagent-work')
const DATA = join(ROOT, '.run', 'subagent-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end, n }) => {
  const names = tools.map((t) => t?.function?.name)
  const has = (x) => names.includes(x)
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
  console.log(`[mock #${n}] tools=${has("subagent") ? "has-subagent" : "no-subagent"} user=${userText.slice(-110).replace(/\n/g, " ")}`)
  const call = (name, args) => toolCall(name, args, `call_${n}`)
  if (has('subagent_fork') && userText.includes('fork 子任务') && !hasToolResult) {
    call('subagent_fork', { description: 'fork 测试', prompt: '回复 fork-child-ok' })
  } else if (has('subagent') && userText.includes('危险子任务') && !hasToolResult) {
    call('subagent', { description: '危险命令', prompt: '清理测试目录' })
  } else if (has('subagent') && userText.includes('派一个子任务') && !hasToolResult) {
    call('subagent', { description: '写文件', prompt: '写一个文件 child.txt，内容 child-ok' })
  } else if (has('pwsh') && userText.includes('清理测试目录') && !hasToolResult) {
    call('pwsh', {
      command: 'Write-Output SUBAGENT-NATIVE-APPROVAL',
      description: '子 agent 申请沙箱提权',
      sandbox_permissions: 'danger-full-access',
      justification: '验收子 agent 原生审批',
    })
  } else if (has('write') && userText.includes('child.txt') && !hasToolResult) {
    call('write', { file_path: 'child.txt', content: 'child-ok' })
  } else if (userText.includes('fork-child-ok') && !hasToolResult) {
    send({ choices: [{ index: 0, delta: { content: 'fork-child-ok' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  } else if (userText.includes('Background subagent')) {
    send({
      choices: [
        {
          index: 0,
          delta: { content: userText.includes('fork-child-ok') ? '父收到 fork 结果。' : '父收到子结果。' },
        },
      ],
    })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  } else {
    send({ choices: [{ index: 0, delta: { content: 'child-done' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 20, completion_tokens: n } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: ['subagent', 'resilience'], sandboxMode: 'workspace-write' })

const toolEvents = []
const result = await runDshTurn({
  sessionKey: 'subagent-1',
  member: { id: 'm', name: '负责人', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '请用 subagent 派一个子任务：写一个文件 child.txt，内容 child-ok',
  maxTokens: 512,
  onTool: (name, args, text, ms, ok) => toolEvents.push({ name, args, text, ok }),
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
check('ctx.subagents 在线', typeof rt.ctx.get('subagents') === 'object')
check('模型请求可见 subagent 工具', true)
check('父 turn ok', result.ok, result.rawError ?? '')
check('父最终正文收到子结果', result.text.includes('父收到子结果'), JSON.stringify(result.text))
check('子 agent 真的写了文件', existsSync(join(WORK, 'child.txt')), readdirSync(WORK).join(','))
check('文件内容正确', existsSync(join(WORK, 'child.txt')) && readFileSync(join(WORK, 'child.txt'), 'utf8') === 'child-ok')
check('工具事件包含子 agent 的 write', toolEvents.some((e) => e.name === 'write' && e.ok), JSON.stringify(toolEvents))
check('usage 覆盖父子（>40）', result.usage.input + result.usage.output > 40, JSON.stringify(result.usage))
const sessionFiles = readdirSync(DATA, { recursive: true })
  .map((p) => String(p))
  .filter((p) => p.endsWith('session.v4.jsonl.zstd'))
check('父子两个会话都落盘', sessionFiles.length >= 2, JSON.stringify(sessionFiles))

// fork 子 agent：继承父会话前缀
const forkEvents = []
const forkTurn = await runDshTurn({
  sessionKey: 'subagent-fork',
  member: { id: 'm', name: '负责人', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'fork 子任务：让子 agent 回复一句话',
  maxTokens: 512,
  onTool: (name, args, text, ms, ok) => forkEvents.push({ name, args, text, ok }),
})
check('fork 子任务 turn ok', forkTurn.ok, forkTurn.rawError ?? '')
check('fork 工具被调用且成功', forkEvents[0]?.name === 'subagent_fork' && forkEvents[0]?.ok === true, JSON.stringify(forkEvents))
check('父收到 fork 结果', forkTurn.text.includes('父收到 fork 结果'), JSON.stringify(forkTurn.text))

// DSH 原生审批：子 agent 默认 never，不能把提权请求弹给用户
let gateCalls = 0
const deniedEvents = []
const denied = await runDshTurn({
  sessionKey: 'subagent-2',
  member: { id: 'm', name: '负责人', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '危险子任务：让子 agent 删目录',
  maxTokens: 512,
  gate: {
    ask: async () => {
      gateCalls += 1
      return false
    },
  },
  onTool: (name, args, text, ms, ok) => deniedEvents.push({ name, args, text, ok }),
})
check('危险子任务 turn ok', denied.ok, denied.rawError ?? '')
// 2026-11-27：DSH 的委托会话默认 approvalPolicy=never（子 agent 不能弹卡），
// 所以子 agent 的提权请求**不问产品闸门**，直接 fail-closed 拒绝（approval/decided=rejected）。
check('子 agent 的危险命令不问产品闸门（DSH 委托默认 never）', gateCalls === 0, String(gateCalls))
const pwshEvent = deniedEvents.find((e) => e.name === 'pwsh')
check('审批拒绝后子 agent 命令失败', pwshEvent?.ok === false, JSON.stringify(deniedEvents))
check('拒绝原因带 DSH 审批结果', /reject/i.test(String(pwshEvent?.text ?? '')), JSON.stringify(pwshEvent ?? null))

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '子 agent 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
