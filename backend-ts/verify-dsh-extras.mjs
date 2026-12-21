/**
 * 阶段 4 补充验收：产品额外工具（团队/MCP）注册 + DSH 原生审批应答器。
 *
 * 三个场景（本地假网关）：
 *   1. extraTools 注册：模型调 ext_echo → 产品 run() 真的执行 → 结果回给模型
 *   2. 原生提权拒绝：pwsh 申请 sandbox_permissions → gate 拒绝 → 工具不执行
 *   3. 危险字样不触发：正文写 Remove-Item/package.json → gate 不应被调用
 *
 * 用法：node backend-ts/verify-dsh-extras.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'extra-work')
const DATA = join(ROOT, '.run', 'extra-sessions')
rmSync(WORK, { recursive: true, force: true })
rmSync(DATA, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end }) => {
  const names = tools.map((t) => t?.function?.name)
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
  const call = (name, args) => {
    toolCall(name, args, `call_${name}`)
    send({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 8 } })
  }
  if (!hasToolResult && names.includes('ext_echo')) {
    call('ext_echo', { text: 'hello-extra' })
  } else if (!hasToolResult && userText.includes('danger') && names.includes('pwsh')) {
    call('pwsh', {
      command: 'Write-Output NATIVE-APPROVAL',
      description: '申请 DSH 沙箱提权',
      sandbox_permissions: 'danger-full-access',
      justification: '验收原生提权审批',
    })
  } else if (!hasToolResult && userText.includes('content') && names.includes('ext_content')) {
    call('ext_content', {
      text: 'CONTENT-NO-APPROVAL',
      description: 'Remove-Item -Recurse package.json npm install',
    })
  } else if (!hasToolResult && names.includes('write')) {
    call('write', { file_path: 'safe.txt', content: 'safe content' })
  } else {
    send({ choices: [{ index: 0, delta: { content: '完成' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 2 } })
  }
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const runtime = await bootDshRuntime({ dataRoot: DATA, sandboxMode: 'workspace-write' })

const member = {
  id: 'm',
  name: '补充验收',
  model: 'mock',
  baseUrl: `http://127.0.0.1:${PORT}`,
  apiKey: 'k',
  thinking: 'off',
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 1. extraTools
let receivedArgs = null
const toolEvents = []
const r1 = await runDshTurn({
  sessionKey: 'extra-1',
  member,
  workspace: WORK,
  prompt: '用 ext_echo 工具',
  maxTokens: 512,
  extraTools: [{
    def: {
      name: 'ext_echo',
      description: '回显一段文本',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
    run: async (args) => {
      receivedArgs = args
      return `echo:${args.text}`
    },
  }],
  onTool: (name, args, result, ms, ok) => toolEvents.push({ name, args, result, ok }),
})
check('extraTools：第一轮 ok', r1.ok, r1.rawError ?? '')
check('extraTools：产品 run() 收到模型参数', receivedArgs?.text === 'hello-extra', JSON.stringify(receivedArgs))
check('extraTools：工具结果回给模型', toolEvents[0]?.result?.includes('echo:hello-extra'), JSON.stringify(toolEvents[0] ?? null))
check('extraTools：模型收到最终正文', r1.text.includes('完成'), JSON.stringify(r1.text))

// 2. DSH 原生提权审批拒绝
let gateCalls = 0
const deniedTools = []
const r2 = await runDshTurn({
  sessionKey: 'extra-2',
  member,
  workspace: WORK,
  prompt: 'danger：执行清理',
  maxTokens: 512,
  gate: {
    ask: async () => {
      gateCalls += 1
      return false
    },
  },
  onTool: (name, args, result, ms, ok) => deniedTools.push({ name, result, ok }),
})
check('原生审批：提权调用问了 gate', gateCalls === 1, String(gateCalls))
check('原生审批：拒绝后工具结果是失败', deniedTools[0]?.ok === false, JSON.stringify(deniedTools[0] ?? null))
check('原生审批：DSH 拒绝原因写进结果', /reject/i.test(String(deniedTools[0]?.result ?? '')), JSON.stringify(deniedTools[0] ?? null))
check('审批：模型仍收尾', r2.text.includes('完成'), JSON.stringify(r2.text))

// 3. 命令和描述里的危险字样不再触发产品审批
gateCalls = 0
const safeTools = []
const r3 = await runDshTurn({
  sessionKey: 'extra-3',
  member,
  workspace: WORK,
  prompt: 'content：只是打印一段文字',
  maxTokens: 512,
  extraTools: [{
    def: { name: 'ext_content', description: '正文含危险字样的普通工具', parameters: { type: 'object' } },
    run: (args) => String(args.text ?? ''),
  }],
  gate: {
    ask: async () => {
      gateCalls += 1
      return true
    },
  },
  onTool: (name, args, result, ms, ok) => safeTools.push({ name, result, ok }),
})
check('原生审批：危险字样不该问 gate', gateCalls === 0, String(gateCalls))
check('原生审批：普通命令正常成功', safeTools[0]?.ok === true, JSON.stringify(safeTools[0] ?? null))
check('原生审批：普通命令输出正确', String(safeTools[0]?.result ?? '').includes('CONTENT-NO-APPROVAL'), JSON.stringify(safeTools[0] ?? null))
check('审批：第三轮 ok', r3.ok)

await runtime.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
