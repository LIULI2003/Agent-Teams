/**
 * 出站 HTTP 代理验收（2026-11-27，抄 DSH 的 `util-http-proxy`）
 *
 * 起一个本地"假代理"（收到的是绝对 URL 的请求），把 `HTTP_PROXY` 指向它，
 * 让模型调 `web_fetch` 抓一个不存在的域名 —— 只有真的走了代理才会拿到我们的响应。
 *
 * 用法：node backend-ts/verify-http-proxy.mjs
 */
import { createServer } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'proxy-work')
const DATA = join(ROOT, '.run', 'proxy-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 假代理：node fetch 走 ProxyAgent 时，HTTP 请求行是绝对 URL。
const proxied = []
const proxy = createServer((req, res) => {
  proxied.push(String(req.url ?? ''))
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(`PROXIED-OK:${req.url}`)
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
const PROXY_PORT = proxy.address().port
const proxyUrl = `http://127.0.0.1:${PROXY_PORT}`
process.env.HTTP_PROXY = proxyUrl
process.env.http_proxy = proxyUrl
process.env.NO_PROXY = ''
process.env.no_proxy = ''

const mock = await startMockLlm(({ messages, toolCall, send, end }) => {
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const isInjected = (text) => text.startsWith('Current runtime context') || text.includes('<system-reminder>')
  let lastUserIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index].role !== 'user') continue
    if (isInjected(textOf(messages[index]))) continue
    lastUserIndex = index
  }
  const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool').length
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
  }
  if (toolResults === 0) {
    toolCall('web_fetch', { url: 'http://proxy-target.invalid/hello' }, 'call_proxy_1')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  finish('proxy-done')
})

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: ['tools'] })

const events = []
const result = await runDshTurn({
  sessionKey: 'proxy-1',
  member: { id: 'm', name: '代理验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' },
  workspace: WORK,
  prompt: 'PROXY：抓一下 proxy-target.invalid',
  maxTokens: 256,
  onTool: (name, args, text, ms, ok) => events.push({ name, text: String(text ?? ''), ok }),
})
check('web_fetch turn ok', result.ok, result.rawError ?? '')
check('假代理收到了请求', proxied.length >= 1, JSON.stringify(proxied))
check('请求是绝对 URL（走了代理而非直连）', proxied.some((url) => url.includes('proxy-target.invalid')), JSON.stringify(proxied))
check('web_fetch 成功', events[0]?.ok === true, JSON.stringify(events[0] ?? null).slice(0, 200))
check('返回内容来自代理', String(events[0]?.text ?? '').includes('PROXIED-OK'), String(events[0]?.text ?? '').slice(0, 200))

await rt.dispose()
await mock.close()
await new Promise((r) => proxy.close(r))
delete process.env.HTTP_PROXY
delete process.env.http_proxy
console.log(`\n${failures === 0 ? 'HTTP 代理验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
