#!/usr/bin/env node
/**
 * 真流式验收：网关 SSE 到达一行就回调一行，DSH adapter 也必须边收边 yield。
 *
 * 这条用例防的是"两分钟啥也没有，最后整包蹦出来"：
 *   · streamChat 必须在响应结束前就调用 onDelta；
 *   · OwnGatewayAdapter.stream 必须在网关还没结束时 yield reasoning-delta/text-delta。
 *
 * 假网关用共享的 `verify-lib/mock-llm.mjs`（卫生用例禁止各自手写 SSE 网关）。
 *
 * 用法：node backend-ts/verify-llm-stream.mjs
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { streamChat } from './own/llm.ts'
import { OwnGatewayAdapter } from './own/dshLlmAdapter.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ── 第一台假网关：streamChat 边收边回调 ──
const mock = await startMockLlm(async ({ send, end }) => {
  send({ choices: [{ index: 0, delta: { reasoning_content: '先想一下，' } }] })
  await sleep(80)
  send({ choices: [{ index: 0, delta: { reasoning_content: '需要拆任务。' } }] })
  await sleep(80)
  send({ choices: [{ index: 0, delta: { content: '计划已生成，' } }] })
  await sleep(80)
  send({ choices: [{ index: 0, delta: { content: '可以开始。' } }] })
  await sleep(80)
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 8 } })
  end()
})
const cfg = {
  baseUrl: mock.url,
  apiKey: 'test-key',
  model: 'test-model',
  maxTokens: 128,
  thinking: 'low',
}

try {
  const started = Date.now()
  const deltas = []
  const result = await streamChat(cfg, [{ role: 'user', content: '做一个商城系统' }], (delta) => {
    deltas.push({ ...delta, at: Date.now() - started })
  })
  const total = Date.now() - started
  check('streamChat 成功', result.ok, result.error)
  check('正文拼接完整', result.text === '计划已生成，可以开始。', result.text)
  check('思维链拼接完整', result.reasoning === '先想一下，需要拆任务。', result.reasoning)
  check('收到多个增量而不是最后一次性给', deltas.length >= 3, String(deltas.length))
  const first = deltas[0]?.at ?? total
  check('首个增量在响应结束前到达', first < total - 120, `first=${first}ms total=${total}ms`)
  check('reasoning 增量先于 text 增量', deltas[0]?.reasoning && deltas.some((d) => d.text), JSON.stringify(deltas.slice(0, 3)))
} finally {
  await mock.close()
}

// ── 第二台假网关：adapter 必须边收边 yield ──
const mock2 = await startMockLlm(async ({ send, end }) => {
  send({ choices: [{ index: 0, delta: { reasoning_content: '思考A' } }] })
  await sleep(100)
  send({ choices: [{ index: 0, delta: { content: '正文A' } }] })
  await sleep(100)
  send({ choices: [{ index: 0, delta: { content: '正文B' } }] })
  await sleep(100)
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  end()
})
try {
  const adapter = new OwnGatewayAdapter({
    baseUrl: mock2.url,
    apiKey: 'test-key',
    model: 'test-model',
    thinking: 'low',
    maxTokens: 128,
  })
  const started = Date.now()
  const chunks = []
  for await (const chunk of adapter.stream({
    model: 'test-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: '做一个商城系统' }] }],
    maxTokens: 128,
  })) {
    chunks.push({ ...chunk, at: Date.now() - started })
  }
  const total = Date.now() - started
  const deltas = chunks.filter((c) => c.type === 'reasoning-delta' || c.type === 'text-delta')
  check('adapter 产出增量块', deltas.length >= 3, JSON.stringify(chunks.map((c) => c.type)))
  check('adapter 首个增量在结束前', (deltas[0]?.at ?? total) < total - 160, `first=${deltas[0]?.at}ms total=${total}ms`)
  check(
    'adapter 先 reasoning 后 text',
    chunks.find((c) => c.type === 'reasoning-delta')?.at < chunks.find((c) => c.type === 'text-delta')?.at,
  )
  check('adapter 正常收尾', chunks.some((c) => c.type === 'finish'))
} finally {
  await mock2.close()
}

console.log(`\n${failures === 0 ? '真流式验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
