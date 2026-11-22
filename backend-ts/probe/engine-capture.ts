/**
 * 引擎实发请求抓包：用本地代理冒充网关，让 inproc 引擎把请求打过来，
 * 记录它**实际发出**的请求体，再转发到真实网关验证结果。
 *
 * 这样能同时回答两个问题：
 *   ① 引擎到底发了哪些字段（尤其 system/developer、max_tokens、reasoning_*）
 *   ② 真实网关对这些字段的反应
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data')) ? here : resolve(here, '..')
process.env.AT_ROOT = ROOT

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id,name,base_url,model,api_key,thinking FROM agents').all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
  thinking: string
}>
const keys = await agentKeys(rows)

// ── 本地代理：按 x-upstream 决定转发到哪家网关 ──
const captured: Array<{ who: string; body: any; upstream: string; status: number; resp: string }> = []
const whoToUpstream = new Map<string, string>()
const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  // 路径形如 /proxy/<who>/chat/completions —— 用它区分是哪个成员发的
  const m = String(req.url ?? '').match(/^\/proxy\/([^/]+)(\/.*)?$/)
  const who = m?.[1] ?? 'unknown'
  const tail = m?.[2] ?? '/chat/completions'
  const upstream = whoToUpstream.get(who) ?? ''
  const auth = String(req.headers['authorization'] ?? '')

  let body: any
  try {
    body = JSON.parse(raw)
  } catch {
    body = raw
  }

  // 记录关键字段
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  const roles = msgs.map((m: any) => m.role)
  console.log(`\n[抓包] ${who} → ${upstream}`)
  console.log(`  路径: ${req.url}`)
  console.log(`  顶层字段: ${Object.keys(body ?? {}).join(', ')}`)
  console.log(`  message roles: ${roles.join(' → ')}`)
  if (body?.max_tokens !== undefined) console.log(`  max_tokens: ${body.max_tokens}`)
  if (body?.max_completion_tokens !== undefined) console.log(`  max_completion_tokens: ${body.max_completion_tokens}`)
  if (body?.reasoning_effort !== undefined) console.log(`  reasoning_effort: ${body.reasoning_effort}`)
  if (body?.thinking !== undefined) console.log(`  thinking: ${JSON.stringify(body.thinking)}`)
  if (body?.enable_thinking !== undefined) console.log(`  enable_thinking: ${body.enable_thinking}`)
  if (body?.store !== undefined) console.log(`  store: ${body.store}`)
  if (body?.tool_choice !== undefined) console.log(`  tool_choice: ${JSON.stringify(body.tool_choice)}`)
  if (body?.stream !== undefined) console.log(`  stream: ${body.stream}`)
  if (body?.temperature !== undefined) console.log(`  temperature: ${body.temperature}`)
  if (body?.top_p !== undefined) console.log(`  top_p: ${body.top_p}`)

  // 转发到真实网关
  const target = upstream.replace(/\/$/, '') + tail
  try {
    const up = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: raw,
    })
    const text = await up.text()
    captured.push({ who, body, upstream: target, status: up.status, resp: text.slice(0, 400) })
    console.log(`  ⇢ 真实网关返回 ${up.status} ${up.statusText}`)
    console.log(`  ⇡ ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
    res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') ?? 'application/json' })
    res.end(text)
  } catch (e) {
    console.log(`  ⇢ 转发失败: ${String((e as Error)?.message ?? e)}`)
    res.writeHead(502, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: String((e as Error)?.message ?? e) } }))
  }
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const port = (server.address() as any).port
console.log(`本地代理已启动: 127.0.0.1:${port}`)

// ── 用引擎跑一次真实调用 ──
const { ensureBooted, inprocTurn } = await import('../core/inproc.ts')

const targets = rows.filter((r) => /GLM|Qwen/i.test(r.name))
for (const t of targets) whoToUpstream.set(t.name, t.base_url)

const configs = targets.map((t) => ({
  agentId: t.id,
  baseUrl: `http://127.0.0.1:${port}/proxy/${encodeURIComponent(t.name)}`,
  model: t.model,
  apiKey: keys.get(t.id) ?? '',
  thinking: t.thinking,
}))
await ensureBooted(configs, 2048, ROOT)
console.log('引擎已启动\n')

for (const t of targets) {
  console.log('\n' + '='.repeat(72))
  console.log(`引擎调用成员 ${t.name}（model=${t.model}, thinking=${t.thinking}）`)
  const res = await inprocTurn({
    agentId: t.id,
    sessionId: `cap-${t.name}-${Date.now()}`,
    prompt: '用一句话介绍你自己。',
    cwd: ROOT,
    maxTokens: 1024,
    timeoutMs: 120000,
  })
  console.log(`  结果 ok=${res.ok} error=${res.error}`)
  console.log(`  正文: ${res.text.slice(0, 200)}`)
}
server.close()
process.exit(0)
