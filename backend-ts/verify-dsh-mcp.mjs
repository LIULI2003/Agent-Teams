/**
 * MCP 原生客户端验收：起一个最小 stdio MCP server（echo 工具），
 * dshRuntime 挂 mcp-client，模型调用 mcp__probe__echo，结果回模型。
 *
 * 用法：node backend-ts/verify-dsh-mcp.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'mcp-probe')
const WORK = join(RUN, 'work')
const DATA = join(RUN, 'sessions')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })
mkdirSync(DATA, { recursive: true })

const serverPath = join(RUN, 'mcp-echo-server.mjs')
writeFileSync(serverPath, `
import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'probe-echo', version: '1.0.0' },
    } })
  } else if (msg.method === 'notifications/initialized') {
    // no response
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{
      name: 'echo',
      description: 'Echo text back with a marker',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    }] } })
  } else if (msg.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: msg.id, result: {
      content: [{ type: 'text', text: 'MCP-ECHO:' + String(msg.params?.arguments?.text ?? '') }],
    } })
  } else if (msg.method === 'resources/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{
      uri: 'mem://hello', name: 'hello', mimeType: 'text/plain',
    }] } })
  } else if (msg.method === 'resources/templates/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } })
  } else if (msg.method === 'resources/read') {
    send({ jsonrpc: '2.0', id: msg.id, result: { contents: [{
      uri: String(msg.params?.uri ?? 'mem://hello'), mimeType: 'text/plain', text: 'RESOURCE-OK',
    }] } })
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })
  }
})
`, 'utf8')

let toolName = ''
const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end }) => {
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')
  const mcpTool = tools.map((t) => t?.function?.name).find((n) => n?.startsWith('mcp__'))
  if (mcpTool) toolName = mcpTool
  const hasResourceTool = tools.some((t) => t?.function?.name === 'read_mcp_resource')
  if (!hasToolResult && userText.includes('MCP资源') && hasResourceTool) {
    toolCall('read_mcp_resource', { server: 'probe', uri: 'mem://hello' }, 'call_mcp_resource_1')
  } else if (!hasToolResult && mcpTool) {
    toolCall(mcpTool, { text: 'hello-mcp' }, 'call_mcp_1')
  } else {
    send({ choices: [{ index: 0, delta: { content: 'mcp-ok' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({
  dataRoot: DATA,
  features: ['mcp'],
  mcpServers: [{
    transport: 'stdio',
    serverName: 'probe',
    command: process.execPath,
    args: [serverPath],
    failOnStartupError: true,
    reconnect: { enabled: false },
  }],
})

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
const tool = rt.ctx.tools.get('mcp__probe__echo')
check('MCP 工具已注册 mcp__probe__echo', tool !== undefined)

const events = []
const result = await runDshTurn({
  sessionKey: 'mcp-1',
  member: { id: 'm', name: 'MCP验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: '调用 MCP echo 工具',
  maxTokens: 256,
  onTool: (name, args, text, ms, ok) => events.push({ name, args, text, ok }),
})
check('模型请求里出现 MCP 工具', toolName.startsWith('mcp__probe__'), toolName)
check('turn ok', result.ok, result.rawError ?? '')
check('MCP 工具调用成功', events[0]?.ok === true, JSON.stringify(events[0] ?? null))
check('MCP 返回 marker', String(events[0]?.text ?? '').includes('MCP-ECHO:hello-mcp'), JSON.stringify(events[0] ?? null))
check('模型收到最终正文', result.text.includes('mcp-ok'), JSON.stringify(result.text))

// 资源工具 + 读取
check('list_mcp_resources 已注册', rt.ctx.tools.get('list_mcp_resources') !== undefined)
check('read_mcp_resource 已注册', rt.ctx.tools.get('read_mcp_resource') !== undefined)
const resourceEvents = []
const resourceTurn = await runDshTurn({
  sessionKey: 'mcp-2',
  member: { id: 'm', name: 'MCP验收', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'MCP资源：读一下 mem://hello',
  maxTokens: 256,
  onTool: (name, args, text, ms, ok) => resourceEvents.push({ name, args, text, ok }),
})
check('资源读取 turn ok', resourceTurn.ok, resourceTurn.rawError ?? '')
check('read_mcp_resource 调用成功', resourceEvents[0]?.name === 'read_mcp_resource' && resourceEvents[0]?.ok === true, JSON.stringify(resourceEvents))
check('资源内容返回', String(resourceEvents[0]?.text ?? '').includes('RESOURCE-OK'), JSON.stringify(resourceEvents[0] ?? null))

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? 'MCP 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
