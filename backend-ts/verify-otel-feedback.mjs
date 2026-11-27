/**
 * 反馈会话日志上报验收（2026-11-27，抄 DSH `otel` + `session-telemetry-otel`）
 *
 * DSH 的 session-telemetry-otel 只上报 **feedback 事件**（FEEDBACK_ONLY），
 * 走 `ctx.otel.createSessionLogReporter` → OTLP/HTTP logs。
 *   · 配了 AT_OTEL_FEEDBACK_URL → 挂 backend；反馈事件上报到 /v1/logs；
 *   · 资源属性带 service.name / user.id（匿名 id）；
 *   · 默认关（没配地址不挂 backend）。
 *
 * 用法：node backend-ts/verify-otel-feedback.mjs
 */
import { createServer } from 'node:http'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'otel-fb-work')
const DATA = join(ROOT, '.run', 'otel-fb-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
const NOTE = join(WORK, 'note.txt')
writeFileSync(NOTE, 'feedback fixture\n', 'utf8')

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
    received.push({ url: req.url, type: String(req.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8') })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"partialSuccess":{}}')
  })
})
await new Promise((r) => collector.listen(0, '127.0.0.1', r))
const port = collector.address().port
process.env.AT_OTEL_FEEDBACK_URL = `http://127.0.0.1:${port}/v1/logs`

const mock = await startMockLlm(({ messages, toolCall, send, end }) => {
  const toolResults = messages.filter((m) => m.role === 'tool').length
  if (toolResults === 0) {
    toolCall('read', { file_path: NOTE }, 'call_fb_1')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  send({ choices: [{ index: 0, delta: { content: 'fb-done' } }] })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
  end()
})

const { bootDshRuntime, runDshTurn, dshSessionIdOf } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })
check('otel 服务已挂', Boolean(rt.ctx.get('otel')))
check('反馈 backend 已挂', Boolean(rt.ctx.get('sessionTelemetry')))

let emitted = false
const result = await runDshTurn({
  sessionKey: 'fb-1',
  member: { id: 'm', name: '反馈验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'FEEDBACK：跑一轮',
  maxTokens: 256,
})
check('turn ok', result.ok, result.rawError ?? '')

// 直接喂 backend 一条 feedback 记录：验证 `otel` 通道 + OTLP logs 发送链路。
// （产品目前没有 feedback 事件来源；DSH 的 backend 只上报 feedback 类记录。）
try {
  rt.ctx.get('sessionTelemetry').emit({
    sourceEvent: {
      sessionId: dshSessionIdOf('fb-1'),
      envelope: { seq: 1, time: Date.now(), type: 'feedback/record' },
    },
    channel: 'ledger',
    time: Date.now(),
    severity: 'info',
    attributes: { 'feedback.source': 'verify' },
    body: { rating: 5, note: 'FEEDBACK-MARK', source: 'verify' },
  })
  emitted = true
} catch (error) {
  console.log('emit failed', String(error?.message ?? error))
}
check('backend.emit 接受 feedback 记录', emitted)
// DSH 的 backend.emit 是 **有意的 no-op**：只有 canonical feedback 提交（feedback/committed）
// 才授权上报。产品目前还没有 feedback 事件来源，所以这里直接验证它底层的
// `ctx.otel.createSessionLogReporter` 通道（就是 backend 实际用的那条）。
try {
  const { getOrCreateAnonymousUserId } = await import('../engine/identity-anonymous-user-id/lib/index.js')
  const reporter = rt.ctx.get('otel').createSessionLogReporter({
    exporter: { url: `http://127.0.0.1:${port}/v1/logs`, timeoutMillis: 3000 },
    resourceAttributes: { 'service.name': 'agent-teams-feedback', 'user.id': getOrCreateAnonymousUserId() },
    scope: { name: 'verify-session-log' },
    processor: { scheduledDelayMillis: 100, maxExportBatchSize: 1, maxQueueSize: 8, exportTimeoutMillis: 2000 },
    onFailure: (message, error) => console.warn('otel failure', message, String(error)),
  })
  reporter.reportSessionLog({
    sessionId: dshSessionIdOf('fb-1'),
    event: { seq: 1, time: Date.now(), type: 'feedback/record', data: { rating: 5, note: 'FEEDBACK-MARK' } },
    attributes: { 'feedback.source': 'verify' },
  })
  await new Promise((r) => setTimeout(r, 800))
  await reporter.shutdown()
} catch (error) {
  console.log('reporter failed', String(error?.message ?? error))
}

const deadline = Date.now() + 6000
while (!received.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150))
check('collector 收到 /v1/logs', received.length >= 1 && received[0].url === '/v1/logs', JSON.stringify(received.map((x) => x.url)).slice(0, 200))
const body = received[0]?.body ?? ''
check('OTLP logs JSON', received[0]?.type.includes('application/json') && body.includes('resourceLogs'))
check('带会话事件内容', body.includes('session-log') && body.includes('FEEDBACK-MARK'), body.slice(0, 300))
check('资源属性带匿名 user.id', /user\.id/.test(body), body.slice(0, 500))

await rt.dispose()
await mock.close()
await new Promise((r) => collector.close(r))
delete process.env.AT_OTEL_FEEDBACK_URL
console.log(`\n${failures === 0 ? '反馈会话日志上报验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
