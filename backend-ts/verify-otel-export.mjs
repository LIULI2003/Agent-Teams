/**
 * 最小 OTLP 追踪导出验收（2026-11-27）
 *
 * DSH 的 `session-telemetry-otel` 依赖 `dsh-otel` 服务包（engine 没拷），这里自写
 * 无依赖的 OTLP/HTTP JSON 导出：一个 turn 一个 span，session 事件作为 span events。
 * 钉住：
 *   1. 配了 AT_OTEL_ENDPOINT → turn 结束会 POST 到 /v1/traces；
 *   2. body 是合法 OTLP JSON（service.name / agent.turn / session.id 属性 / turn 事件）；
 *   3. AT_OTEL_HEADERS 原样带上；
 *   4. 没配 endpoint → 完全不发请求（默认关）。
 *
 * 用法：node backend-ts/verify-otel-export.mjs
 */
import { createServer } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'otel-work')
const DATA = join(ROOT, '.run', 'otel-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const received = []
const collector = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    received.push({
      url: req.url,
      method: req.method,
      auth: String(req.headers.authorization ?? ''),
      type: String(req.headers['content-type'] ?? ''),
      body: Buffer.concat(chunks).toString('utf8'),
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"partialSuccess":{}}')
  })
})
await new Promise((r) => collector.listen(0, '127.0.0.1', r))
const port = collector.address().port

process.env.AT_OTEL_ENDPOINT = `http://127.0.0.1:${port}`
process.env.AT_OTEL_SERVICE = 'agent-teams-test'
process.env.AT_OTEL_HEADERS = '{"Authorization":"Bearer otel-token"}'

const mock = await startMockLlm(({ send, end }) => {
  send({ choices: [{ index: 0, delta: { content: 'otel-done' } }] })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const { otelConfig } = await import('./capability/otelTrace.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })

check('otelConfig 认出 endpoint 并补 /v1/traces', otelConfig()?.url === `http://127.0.0.1:${port}/v1/traces`, JSON.stringify(otelConfig()))

const result = await runDshTurn({
  sessionKey: 'otel-1',
  member: { id: 'm', name: '追踪验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'OTEL：跑一轮',
  maxTokens: 256,
})

// 导出是异步的：等最多 5s
const deadline = Date.now() + 5000
while (!received.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))

check('turn 本身成功', result.ok, result.rawError ?? '')
check('collector 收到 /v1/traces', received.length >= 1 && received[0].url === '/v1/traces', JSON.stringify(received.map((x) => x.url)))
check('方法是 POST + JSON', received[0]?.method === 'POST' && received[0]?.type.includes('application/json'), `${received[0]?.method} ${received[0]?.type}`)
check('AT_OTEL_HEADERS 带上了', String(received[0]?.auth).includes('Bearer otel-token'), String(received[0]?.auth))

let payload = null
try {
  payload = JSON.parse(received[0]?.body ?? 'null')
} catch {
  payload = null
}
const resourceSpans = payload?.resourceSpans?.[0]
const span = resourceSpans?.scopeSpans?.[0]?.spans?.[0]
const attr = (list, key) => list?.find((item) => item?.key === key)?.value?.stringValue
const attrInt = (list, key) => list?.find((item) => item?.key === key)?.value?.intValue
check('OTLP JSON 有 service.name', attr(resourceSpans?.resource?.attributes, 'service.name') === 'agent-teams-test', JSON.stringify(payload).slice(0, 240))
check('OTLP 资源带匿名用户 id', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(attr(resourceSpans?.resource?.attributes, 'anonymous.id') ?? '')), String(attr(resourceSpans?.resource?.attributes, 'anonymous.id')))
check('span 名是 agent.turn 且 state=OK', span?.name === 'agent.turn' && span?.status?.code === 1, JSON.stringify(span?.status ?? null))
check('span 带 session.id 属性', attr(span?.attributes, 'session.id') === 'at-otel-1' || String(attr(span?.attributes, 'session.id') ?? '').includes('otel-1'), String(attr(span?.attributes, 'session.id')))
check('span 带模型的 turn 事件', (span?.events ?? []).some((event) => event.name === 'turn/start') && (span?.events ?? []).some((event) => event.name === 'turn/end'), JSON.stringify((span?.events ?? []).map((e) => e.name)))
check('事件带 seq 属性', (span?.events ?? []).some((event) => attrInt(event.attributes, 'event.seq') !== undefined))

// 产品 telemetry.jsonl 也带同一个匿名 id（DSH identity 口径）
{
  const { telemetryRecord } = await import('./capability/tail-commands.ts')
  const dir = join(DATA, 'telemetry')
  mkdirSync(dir, { recursive: true })
  telemetryRecord(dir, 'verify-anon')
  const line = (await import('node:fs')).readFileSync(join(dir, 'telemetry.jsonl'), 'utf8').trim().split('\n').at(-1)
  let record = null
  try {
    record = JSON.parse(line)
  } catch {
    record = null
  }
  check('telemetry.jsonl 带匿名 id', /^[0-9a-f-]{36}$/i.test(String(record?.anonymousId ?? '')), String(line).slice(0, 200))
  check('telemetry 事件名保留', record?.event === 'verify-anon', String(record?.event))
}

// 默认关：没 endpoint 不建 tracer、不发请求
delete process.env.AT_OTEL_ENDPOINT
check('没配 endpoint 时关闭', otelConfig() === null)
const before = received.length
const off = await runDshTurn({
  sessionKey: 'otel-2',
  member: { id: 'm', name: '追踪验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'OTEL：关闭',
  maxTokens: 256,
})
await new Promise((r) => setTimeout(r, 500))
check('关闭时不发请求', off.ok && received.length === before, `${received.length} vs ${before}`)

await rt.dispose()
await mock.close()
await new Promise((r) => collector.close(r))
console.log(`\n${failures === 0 ? 'OTLP 追踪导出验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
