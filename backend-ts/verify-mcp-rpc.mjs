/**
 * MCP 面板 RPC 单测（`rpc/mcp.ts`）
 *
 * 用法：node backend-ts/verify-mcp-rpc.mjs
 *
 * 五个 RPC 都在"配置 + 面板"这一层：读取 settings、探测命令、连服务器拉工具、调工具、存配置。
 * 2026-11-25 从 server.ts 的 handlers 搬出来时补上这组断言 —— 用一个假 MCP 服务器真连一次。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMcpRpc } from './rpc/mcp.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-mcp-rpc-'))
mkdirSync(join(ROOT, 'Release', 'data'), { recursive: true })

// 假 MCP 服务器（和 verify-mcp-client 同一套协议）
const FAKE = join(ROOT, 'fake-mcp.mjs')
writeFileSync(
  FAKE,
  `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id === undefined) return
  const m = String(msg.method ?? '')
  if (m === 'initialize') reply(msg.id, { protocolVersion: '2024-11-05', serverInfo: { name: 'fake', version: '1.0.0' }, capabilities: { tools: {} } })
  else if (m === 'tools/list') reply(msg.id, { tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object', properties: {} } }] })
  else if (m === 'tools/call') reply(msg.id, { content: [{ type: 'text', text: 'echo:' + String(msg.params?.arguments?.text ?? '') }] })
  else reply(msg.id, {})
})
`,
  'utf8',
)

const store = new Map()
store.set(
  'mcp_servers',
  JSON.stringify([
    { name: 'fake', command: process.execPath, args: [FAKE] },
    { name: 'ghost', command: 'definitely-not-a-real-cmd-xyz', args: [] },
  ]),
)
writeFileSync(
  join(ROOT, 'Release', 'data', 'mcp.calls.jsonl'),
  ['{"tool":"a"}', '{"tool":"b"}', '不是 JSON', '{"tool":"c"}'].join('\n'),
  'utf8',
)

const saved = []
const rpc = createMcpRpc({
  ROOT_DIR: ROOT,
  resolvePath: (...p) => join(...p),
  setting: (k) => store.get(k) ?? null,
  setSetting: (k, v) => {
    saved.push([k, v])
    store.set(k, v)
  },
  resolveExecutable: (cmd) => (cmd === process.execPath ? cmd : null),
})

// ── mcp：列表 + 命令探测 ──
const list = rpc.mcp()
check('mcp 列出 2 个服务器', list.probe.length === 2, JSON.stringify(list.probe?.map((x) => x.name)))
check('能解析存在的命令', list.probe.find((x) => x.name === 'fake')?.found === true)
check('标出找不到的命令', list.probe.find((x) => x.name === 'ghost')?.found === false)
check('回报原始配置文本', String(list.raw ?? '').includes('ghost'), String(list.raw).slice(0, 60))

// ── mcpTools：真连一次 ──
const tools = await rpc.mcpTools({ name: 'fake' })
check('mcpTools 连上并返回工具', tools.ok === true && tools.count === 1, JSON.stringify(tools).slice(0, 120))
check('工具名不带前缀', tools.tools?.[0]?.name === 'echo', JSON.stringify(tools.tools?.[0]))
check('不存在的服务器返回 ok=false', (await rpc.mcpTools({ name: 'nope' })).ok === false)

// ── mcpCall：真调一次 ──
const called = await rpc.mcpCall({ name: 'fake', tool: 'echo', args: { text: '你好' } })
check('mcpCall 拿到回显', called.ok === true && called.text === 'echo:你好', JSON.stringify(called).slice(0, 120))
check('调不存在的工具返回 ok=false', (await rpc.mcpCall({ name: 'fake', tool: 'nope', args: {} })).ok === false)

// ── mcpCalls：读 jsonl，坏行跳过 ──
const calls = rpc.mcpCalls()
check('mcpCalls 跳过坏行', calls.items.length === 3, JSON.stringify(calls.items))
check('mcpCalls 倒序（最近的在前面）', calls.items[0]?.tool === 'c', JSON.stringify(calls.items.map((x) => x.tool)))
check('mcpCalls 回报文件路径', String(calls.path).includes('mcp.calls.jsonl'))

// ── saveMcp：校验 JSON ──
check('saveMcp 拒绝坏 JSON', rpc.saveMcp({ raw: '{oops' }).ok === false)
check('saveMcp 接受合法 JSON', rpc.saveMcp({ raw: '[]' }).ok === true)
check('saveMcp 真的写进 settings', saved.length === 1 && saved[0][1] === '[]', JSON.stringify(saved))

rmSync(ROOT, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'MCP 面板 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
