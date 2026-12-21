#!/usr/bin/env node
/**
 * DeepSeek thinking 模式回传验收（2026-12-04）
 *
 * 线上故障：第一轮模型调 `skill` 成功，第二轮带 tool_result 再请求 DeepSeek 时
 * 90 秒无事件 → 被空闲看门狗掐掉。直接用 OpenAI 兼容端点复现：
 *   assistant(tool_calls) 消息如果不带 `reasoning_content`，DeepSeek 返回
 *   HTTP 400 `The reasoning_content in the thinking mode must be passed back to the API.`
 *
 * 修法：DSH 适配器把历史 assistant 的 reasoning 块单独带到 `reasoning_content`，
 * 只在 deepseek 家族写进请求体（其它网关不认这个字段）。
 */
import { buildBody } from './own/llm.ts'
import { toChatMessages } from './own/dshLlmAdapter.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

const dshMessages = [
  { role: 'user', content: [{ type: 'text', text: '做一个商城系统' }] },
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: '先读全栈技能，再规划。' },
      { type: 'tool-call', id: 'call_skill_1', name: 'skill', arguments: '{"name":"agentteams-fullstack"}' },
    ],
  },
  { role: 'tool', toolCallId: 'call_skill_1', content: [{ type: 'text', text: 'SKILL BODY' }] },
]

const chat = toChatMessages(dshMessages)
const assistant = chat.find((m) => m.role === 'assistant')
check('assistant 的 reasoning 块被带出来', assistant?.reasoning_content === '先读全栈技能，再规划。', JSON.stringify(assistant))
check('assistant 正文不包含思维链', assistant?.content === '', JSON.stringify(assistant?.content))
check('tool_calls 仍然保留', assistant?.tool_calls?.[0]?.name === 'skill' && assistant?.tool_calls?.[0]?.id === 'call_skill_1')

const deepseekBody = buildBody(
  { baseUrl: 'https://api.deepseek.com', apiKey: 'x', model: 'deepseek-v4-pro', thinking: 'low' },
  chat,
  true,
)
const wireAssistant = deepseekBody.messages.find((m) => m.role === 'assistant')
check(
  'DeepSeek 请求体回传 reasoning_content',
  wireAssistant?.reasoning_content === '先读全栈技能，再规划。',
  JSON.stringify(wireAssistant),
)
check('DeepSeek 请求体仍保留 tool_calls', Array.isArray(wireAssistant?.tool_calls) && wireAssistant.tool_calls.length === 1)

const qwenBody = buildBody(
  { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'x', model: 'qwen3.8-max', thinking: 'low' },
  chat,
  true,
)
const qwenAssistant = qwenBody.messages.find((m) => m.role === 'assistant')
check('非 DeepSeek 网关不写 reasoning_content', qwenAssistant?.reasoning_content === undefined, JSON.stringify(qwenAssistant))

console.log(failures === 0 ? '\nDeepSeek thinking 回传验收通过' : `\n${failures} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
