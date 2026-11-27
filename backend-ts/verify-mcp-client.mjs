/**
 * MCP 面板动作单测（`own/mcpPanel.ts` 的 listMcpTools / callMcpTool）
 *
 * 用法：node backend-ts/verify-mcp-client.mjs
 *
 * 2026-11-27：`own/mcpClient.ts` 已删 —— 面板和成员轮统一走 DSH 的
 * `engine/mcp-mcp-client`。这个用例用**假 MCP 服务器**真跑一遍协议，证明：
 * 列工具、按原始名调工具、不存在的工具报错、服务器起不来报错都还在。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { callMcpTool, listMcpTools, mcpServersFromSetting, safeMcpServerName } from './own/mcpPanel.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const DIR = mkdtempSync(join(tmpdir(), 'at-mcp-client-'))
const SERVER = join(DIR, 'fake-mcp.mjs')

// 一个最小的 MCP 服务器：按行收发 JSON-RPC
writeFileSync(
  SERVER,
  `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id === undefined) return // 通知
  const method = String(msg.method ?? '')
  if (method === 'initialize') {
    reply(msg.id, { protocolVersion: '2024-11-05', serverInfo: { name: 'fake', version: '9.9.9' }, capabilities: { tools: {} } })
  } else if (method === 'tools/list') {
    reply(msg.id, { tools: [
      { name: 'echo', description: '把输入原样回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
      { name: 'add', description: '两数相加', inputSchema: { type: 'object', properties: {} } },
    ] })
  } else if (method === 'tools/call') {
    const p = msg.params ?? {}
    const text = p.name === 'echo' ? 'echo:' + String(p.arguments?.text ?? '') : '3'
    reply(msg.id, { content: [{ type: 'text', text }] })
  } else {
    reply(msg.id, {})
  }
})
`,
  'utf8',
)

const cfg = { name: 'fake-srv', command: process.execPath, args: [SERVER], timeoutMs: 15000 }

// ── 列工具 ──
const tools = await listMcpTools(cfg)
check('列出 2 个工具', tools.length === 2, JSON.stringify(tools.map((t) => t.name)))
check('工具名不带 mcp__ 前缀', tools[0]?.name === 'echo', String(tools[0]?.name))
check('保留描述', String(tools[0]?.description ?? '').includes('回显'), String(tools[0]?.description))
check('保留 inputSchema', tools[0]?.inputSchema?.type === 'object', JSON.stringify(tools[0]?.inputSchema))

// ── 调工具（按原始名）──
const echoed = await callMcpTool(cfg, 'echo', { text: '你好' })
check('调用 echo 拿到回显', echoed === 'echo:你好', JSON.stringify(echoed))

const sum = await callMcpTool(cfg, 'add', {})
check('调用 add 拿到结果', sum === '3', JSON.stringify(sum))

// ── 调不存在的工具要报错，而不是静默 ──
let err = null
try {
  await callMcpTool(cfg, 'nope', {})
} catch (e) {
  err = String(e?.message ?? e)
}
check('调不存在的工具会抛错', err !== null && err.includes('nope'), String(err))

// ── 起不来要抛错 ──
let bootErr = null
try {
  await listMcpTools({ name: 'bad', command: join(DIR, 'definitely-missing.exe'), args: [], timeoutMs: 4000 })
} catch (e) {
  bootErr = String(e?.message ?? e)
}
check('服务器起不来会抛错', bootErr !== null, String(bootErr))

// ── 设置 → DSH 配置的纯映射（2026-11-27）──
check('serverName 归一化成合法 token', /^[A-Za-z0-9_-]{1,32}$/.test(safeMcpServerName('我的 服务器')), safeMcpServerName('我的 服务器'))
const mapped = mcpServersFromSetting(
  JSON.stringify([
    { name: 'a b', command: 'node' },
    { name: 'a_b', command: 'node' },
    { name: '', command: 'node' },
    { name: 'no-cmd', command: '' },
  ]),
)
check(
  '设置映射：跳过空项 + 撞名加序号',
  mapped.length === 2 && mapped[0]?.serverName === 'a_b' && String(mapped[1]?.serverName ?? '').startsWith('a_b_'),
  JSON.stringify(mapped.map((x) => x.serverName)),
)
check('坏 JSON → 空列表', mcpServersFromSetting('{oops').length === 0)
check('stdio 配置带超时与重连字段', mapped[0]?.transport === 'stdio' && typeof mapped[0]?.toolCallTimeoutMs === 'number' && mapped[0]?.failOnStartupError === false)

rmSync(DIR, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'MCP 客户端校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
