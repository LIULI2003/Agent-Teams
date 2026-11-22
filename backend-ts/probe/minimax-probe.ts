/**
 * MiniMax 端点/模型组合实测探针
 *
 * 现状：DB 里 MiniMax 配的是
 *   base_url = https://api.minimax.cn/anthropic/v1/messages
 *   model    = MiniMax
 * 应用全程走 OpenAI 协议（chatCompletionsUrl → {base}/chat/completions），
 * 所以这个 Anthropic 端点必然 404；模型名 "MiniMax" 也不是真实 model id。
 *
 * 本探针用真实解密密钥，逐个候选 (baseUrl, model) 打最小请求，输出可用组合。
 */
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { agentKeys } from '../core/dpapi.ts'

function findDb(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const p = join(dir, 'Release', 'data', 'agentteams.db')
    if (existsSync(p)) return p
    dir = dirname(dir)
  }
  throw new Error('找不到 Release/data/agentteams.db')
}

const db = new DatabaseSync(findDb(), { readOnly: true })
const row = db.prepare("SELECT id,name,base_url,model,api_key FROM agents WHERE name='MiniMax'").get() as
  | { id: string; name: string; base_url: string; model: string; api_key: string }
  | undefined
if (!row) throw new Error('找不到 MiniMax 成员')

const keys = await agentKeys([{ id: row.id, api_key: row.api_key }])
const key = keys.get(row.id)
if (!key) throw new Error('解密失败')
console.log('key 前缀:', key.slice(0, 12), '长度', key.length)
console.log('当前配置:', row.base_url, '|', row.model)

// 候选端点：国内/国际 × OpenAI兼容 × Anthropic兼容
const BASES = [
  'https://api.minimaxi.com/v1',
  'https://api.minimaxi.com/anthropic',
  'https://api.minimax.chat/v1',
  'https://api.minimax.cn/v1',
  'https://api.minimax.io/v1',
  'https://api.minimax.io/anthropic',
  'https://api.minimax.cn/anthropic',
]

// 候选模型名（MiniMax 官方真实 model id）
const MODELS = [
  'MiniMax-M2.7',
  'MiniMax-M2.5',
  'MiniMax-M2.1',
  'minimax-m2',
  'MiniMax-M2',
  'MiniMax',
]

async function probeOpenAI(base: string, model: string) {
  const url = `${base.replace(/\/+$/, '')}/chat/completions`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 8 }),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let brief = text.slice(0, 120)
    try {
      const j = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } }
      brief = j.error?.message ?? j.choices?.[0]?.message?.content ?? brief
    } catch {
      /* 保留原文 */
    }
    return { status: res.status, brief }
  } catch (e) {
    clearTimeout(timer)
    return { status: -1, brief: String((e as Error).message ?? e) }
  }
}

async function probeAnthropic(base: string, model: string) {
  const b = base.replace(/\/+$/, '')
  const url = b.endsWith('/v1/messages') ? b : `${b}/v1/messages`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let brief = text.slice(0, 120)
    try {
      const j = JSON.parse(text) as { content?: Array<{ text?: string }>; error?: { message?: string } }
      brief = j.error?.message ?? j.content?.[0]?.text ?? brief
    } catch {
      /* 保留原文 */
    }
    return { status: res.status, brief }
  } catch (e) {
    clearTimeout(timer)
    return { status: -1, brief: String((e as Error).message ?? e) }
  }
}

console.log('\n=== OpenAI 协议 /chat/completions ===')
for (const base of BASES) {
  for (const model of MODELS) {
    const r = await probeOpenAI(base, model)
    if (r.status === 200) {
      console.log(`✅ ${base} | ${model} → 200 | ${r.brief}`)
    } else if (r.status !== 404 && r.status !== 401) {
      console.log(`⚠️  ${base} | ${model} → ${r.status} | ${r.brief}`)
    }
  }
}

console.log('\n=== Anthropic 协议 /v1/messages ===')
for (const base of BASES) {
  for (const model of MODELS) {
    const r = await probeAnthropic(base, model)
    if (r.status === 200) {
      console.log(`✅ ${base} | ${model} → 200 | ${r.brief}`)
    } else if (r.status !== 404 && r.status !== 401) {
      console.log(`⚠️  ${base} | ${model} → ${r.status} | ${r.brief}`)
    }
  }
}
