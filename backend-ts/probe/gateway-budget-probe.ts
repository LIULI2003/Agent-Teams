/**
 * 额度语义探针：
 *   Qwen 的 max_completion_tokens 是否把 reasoning 和 text 一起限？
 *   GLM 的 max_tokens 是否把 reasoning 和 text 一起限？
 *   reasoning_effort 对两个网关是否真的控制思考长度？
 *
 * 这决定了「思考吃光额度 → 正文为空 → 引擎判『没有产出』→ 重试」
 * 到底会不会发生，以及怎么修。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data')) ? here : resolve(here, '..')
process.env.AT_ROOT = ROOT

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id,name,base_url,model,api_key FROM agents').all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
}>
const keys = await agentKeys(rows)

const LONG =
  '请用中文详细写一份"订单状态机"的技术说明，包含状态枚举、每个状态的进入条件与允许流转、状态机图（用文字描述）、异常处理、至少三个具体代码示例。只输出正文，不要客套。'

async function probe(
  who: string,
  t: { base_url: string; model: string },
  key: string,
  label: string,
  body: Record<string, unknown>,
): Promise<void> {
  const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`
  const t0 = Date.now()
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 120_000)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let out = text.replace(/\s+/g, ' ').slice(0, 160)
    try {
      const j = JSON.parse(text)
      const m = j.choices?.[0]?.message
      const u = j.usage ?? {}
      const reason = u.completion_tokens_details?.reasoning_tokens ?? 0
      const txt = u.completion_tokens_details?.text_tokens ?? u.completion_tokens ?? 0
      out = `正文长度=${String(m?.content ?? '').length}  completion=${u.completion_tokens} reasoning=${reason} text=${txt}`
    } catch {
      /* 原样 */
    }
    console.log(`  [${res.ok ? 'OK ' : 'ERR'}] ${label}\n        ${res.status} (${Date.now() - t0}ms) ${out}`)
  } catch (e) {
    console.log(`  [ERR] ${label}\n        异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 150)}`)
  }
}

for (const name of ['Qwen', 'GLM']) {
  const t = rows.find((r) => r.name === name)
  if (!t) continue
  const key = keys.get(t.id) ?? ''
  console.log('\n' + '#'.repeat(74))
  console.log(`成员 ${name} | ${t.model}`)

  if (name === 'Qwen') {
    console.log('\n-- Q1 max_completion_tokens=1024 + 思考开（引擎现状）--')
    await probe(name, t, key, 'enable_thinking=true, max_completion_tokens=1024', {
      model: t.model,
      messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
      enable_thinking: true,
      reasoning_effort: 'low',
      max_completion_tokens: 1024,
      stream: false,
    })
    console.log('\n-- Q2 max_completion_tokens=1024 + 思考关 --')
    await probe(name, t, key, 'enable_thinking=false, max_completion_tokens=1024', {
      model: t.model,
      messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
      enable_thinking: false,
      max_completion_tokens: 1024,
      stream: false,
    })
    console.log('\n-- Q3 max_tokens=1024 + 思考开（若把字段改成 max_tokens）--')
    await probe(name, t, key, 'enable_thinking=true, max_tokens=1024', {
      model: t.model,
      messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
      enable_thinking: true,
      reasoning_effort: 'low',
      max_tokens: 1024,
      stream: false,
    })
    console.log('\n-- Q4 只思考不写正文（看思考吃多少）--')
    await probe(name, t, key, 'enable_thinking=true, max_completion_tokens=4096（额度放大）', {
      model: t.model,
      messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
      enable_thinking: true,
      reasoning_effort: 'low',
      max_completion_tokens: 4096,
      stream: false,
    })
  } else {
    console.log('\n-- G1 max_tokens=1024 + 思考开（引擎现状）--')
    await probe(name, t, key, 'thinking enabled + reasoning_effort=low, max_tokens=1024', {
      model: t.model,
      messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
      thinking: { type: 'enabled', clear_thinking: false },
      reasoning_effort: 'low',
      max_tokens: 1024,
      stream: false,
    })
    console.log('\n-- G2 reasoning_effort 各档对思考长度的影响 --')
    for (const eff of ['low', 'high', 'max']) {
      await probe(name, t, key, `reasoning_effort=${eff}, max_tokens=2048`, {
        model: t.model,
        messages: [{ role: 'system', content: '你是技术文档助手。' }, { role: 'user', content: LONG }],
        thinking: { type: 'enabled', clear_thinking: false },
        reasoning_effort: eff,
        max_tokens: 2048,
        stream: false,
      })
    }
  }
}
process.exit(0)
