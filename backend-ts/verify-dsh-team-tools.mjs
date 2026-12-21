/**
 * 团队协作工具接入验收：把产品真实的 teamTools（board/mail/delegate/task）注册进 DSH，
 * 让模型调 board_publish，验证「模型 → DSH scoped 工具 → 产品 /cmd RPC → 结果回模型」整条链。
 *
 * 产品 RPC 用本地假 /cmd 代替（返回固定 value），不依赖真实 server。
 *
 * 用法：node backend-ts/verify-dsh-team-tools.mjs
 */
import { createServer } from 'node:http'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'team-tools-work')
const DATA = join(ROOT, '.run', 'team-tools-sessions')
rmSync(WORK, { recursive: true, force: true })
rmSync(DATA, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

// 假产品 /cmd：记录请求，返回固定 value
const rpcCalls = []
const rpc = createServer((req, res) => {
  let raw = ''
  req.on('data', (b) => (raw += b))
  req.on('end', () => {
    let body = {}
    try {
      body = JSON.parse(raw)
    } catch {
      /* ignore */
    }
    rpcCalls.push(body)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ rpcId: '', ok: true, value: { ok: true, board: 'published', id: 'task-1' } }))
  })
})
await new Promise((r) => rpc.listen(0, '127.0.0.1', r))
const RPC_PORT = rpc.address().port

let seenTools = []
const mock = await startMockLlm(({ messages, tools, send, end }) => {
  seenTools = tools.map((t) => t?.function?.name)
  const alreadyCalled = messages.some((m) => m.role === 'tool')
  if (!alreadyCalled && seenTools.includes('board_publish')) {
    send({
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_board_1',
            type: 'function',
            function: {
              name: 'board_publish',
              arguments: JSON.stringify({ title: '拆分登录模块', detail: '负责登录接口与测试' }),
            },
          }],
        },
      }],
    })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    send({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 10 } })
  } else {
    send({ choices: [{ index: 0, delta: { content: '任务已发布。' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 4 } })
  }
  end()
})
const LLM_PORT = mock.port

const { teamTools } = await import('./own/teamTools.ts')
const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const runtime = await bootDshRuntime({ dataRoot: DATA })

const tools = teamTools({ port: RPC_PORT, gid: 'g-test', agent: '测试员', host: '负责人', taskId: 'T-42' })
console.log(`teamTools 共 ${tools.length} 个: ${tools.map((t) => t.def.name).join(', ')}`)

const toolEvents = []
const result = await runDshTurn({
  sessionKey: 'team-tools-1',
  member: {
    id: 'm',
    name: '测试员',
    model: 'mock',
    baseUrl: `http://127.0.0.1:${LLM_PORT}`,
    apiKey: 'k',
    thinking: 'off',
  },
  workspace: WORK,
  prompt: '把登录模块拆到任务板',
  maxTokens: 512,
  extraTools: tools,
  onTool: (name, args, text, ms, ok) => toolEvents.push({ name, args, text, ok }),
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

check('模型请求里带上了 board_publish', seenTools.includes('board_publish'), seenTools.join(','))
check('模型请求里带上了 mail_send', seenTools.includes('mail_send'), seenTools.join(','))
check('模型请求里带上了 task_complete', seenTools.includes('task_complete'), seenTools.join(','))
// 2026-11-24：mcp-delegate.mjs 删掉后，它多出来的 13 个工具必须在这里都在（工具面只有一份）
// 2026-11-29：加入 Uiverse 搜索/读取两个真实组件工具。
// 2026-12-18：加入 DawnUI 搜索/读取两个真实组件工具（带非商用许可提醒）。
check('工具面 28 个（旧 24 + Uiverse 2 + DawnUI 2）', tools.length === 28, `${tools.length} 个`)
check('模型请求里带上了 uiverse_search', seenTools.includes('uiverse_search'), seenTools.join(','))
check('模型请求里带上了 uiverse_get', seenTools.includes('uiverse_get'), seenTools.join(','))
check('模型请求里带上了 dawnui_search', seenTools.includes('dawnui_search'), seenTools.join(','))
check('模型请求里带上了 dawnui_get', seenTools.includes('dawnui_get'), seenTools.join(','))
for (const extra of ['get_delegation_status', 'cancel_delegation', 'board_wait', 'run_smoke', 'start_service', 'service_status', 'stop_service', 'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_close', 'terminal_list', 'recruit_agent']) {
  check(`模型请求里带上了 ${extra}`, seenTools.includes(extra), seenTools.join(','))
}
check('board_publish 被执行', toolEvents[0]?.name === 'board_publish', JSON.stringify(toolEvents[0] ?? null))
check('board_publish 成功', toolEvents[0]?.ok === true, JSON.stringify(toolEvents[0] ?? null))
check('工具结果回给模型', String(toolEvents[0]?.text ?? '').includes('published'), JSON.stringify(toolEvents[0] ?? null))
check('产品 RPC 收到 boardPublish', rpcCalls.some((c) => c.cmd === 'boardPublish'), JSON.stringify(rpcCalls.slice(0, 2)))
const publishCall = rpcCalls.find((c) => c.cmd === 'boardPublish')
check('RPC 带上了 groupId', publishCall?.groupId === 'g-test', JSON.stringify(publishCall ?? null))
check('RPC 带上了成员身份', publishCall?.parentAgent === '测试员', JSON.stringify(publishCall ?? null))
// 2026-11-26：ask_coordinator 必须带 taskId，否则回答后不会重开任务/唤醒整轮
{
  const askTool = tools.find((t) => t.def.name === 'ask_coordinator')
  await askTool.run({ message: '需要确认字段' })
  const askCall = rpcCalls.find((c) => c.cmd === 'askCoordinator')
  check('ask_coordinator 带 taskId', askCall?.taskId === 'T-42', JSON.stringify(askCall ?? null))
  check('ask_coordinator 带提问人', askCall?.parentAgent === '测试员', JSON.stringify(askCall ?? null))
}
check('第一轮 ok', result.ok, result.rawError ?? '')
check('模型最终正文', result.text.includes('任务已发布'), JSON.stringify(result.text))

await runtime.dispose()
await mock.close()
rpc.close()
console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
