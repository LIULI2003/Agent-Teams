/**
 * 思考预算字段探测：能否给思考单独设上限，让正文一定有位置。
 *
 * 背景（2026-11-04 实测）：
 *   · Qwen + max_completion_tokens=4096 + reasoning_effort=high
 *       → 思考吃掉 4096，正文 0 字 → 引擎判「模型没有产出任何内容」→ 重试轮
 *   · GLM  + max_tokens=4096 + reasoning_effort=max
 *       → 思考吃掉 4079，正文 0 字 → 同上
 *
 * pi-ai 支持通过 compat.supportsThinkingTokenBudget + thinkingTokenBudgetField
 * 单独下发思考预算。需要确认这两家网关认哪个字段名。
 *
 * 另：Qwen 的 max_tokens 与 max_completion_tokens 语义不同（探测 A），
 * 需要确认到底该用哪个字段，才能保证正文不被思考挤掉。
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

const ASK =
  '请写一份"缓存击穿与穿透的治理方案"文档：列出成因、三种治理手段及代价、一段 Java 代码。至少 1500 字，只输出正文。'

async function run(
  name: string,
  t: { base_url: string; model: string },
  key: string,
  label: string,
  body: Record<string, unknown>,
): Promise<void> {
  const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`
  const t0 = Date.now()
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 150_000)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let detail = text.replace(/\s+/g, ' ').slice(0, 200)
    try {
      const j = JSON.parse(text)
      if (j.error) {
        detail = `❌ ${JSON.stringify(j.error).slice(0, 200)}`
      } else {
        const m = j.choices?.[0]?.message ?? {}
        const u = j.usage ?? {}
        detail = `正文${String(m.content ?? '').length}字 思考=${u.completion_tokens_details?.reasoning_tokens ?? 0} completion=${u.completion_tokens ?? 0}`
      }
    } catch {
      /* 原样 */
    }
    console.log(`  [${res.ok ? 'OK ' : 'ERR'}] ${label}\n        ${res.status} (${Date.now() - t0}ms) ${detail}`)
  } catch (e) {
    console.log(`  [ERR] ${label}\n        异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 140)}`)
  }
}

// ── Qwen ──
{
  const t = rows.find((r) => r.name === 'Qwen')!
  const key = keys.get(t.id) ?? ''
  console.log('\n' + '#'.repeat(74))
  console.log('Qwen（qwen3.8-max）')

  console.log('\n-- A max_tokens vs max_completion_tokens 的额度语义（正文被思考挤掉？）--')
  await run('Qwen', t, key, 'max_tokens=4096 + thinking + effort=high', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    reasoning_effort: 'high',
    max_tokens: 4096,
    stream: false,
  })
  await run('Qwen', t, key, 'max_completion_tokens=4096 + thinking + effort=high', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    reasoning_effort: 'high',
    max_completion_tokens: 4096,
    stream: false,
  })

  console.log('\n-- B 思考预算字段：thinking_budget --')
  await run('Qwen', t, key, 'thinking_budget=512 + effort=high', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    reasoning_effort: 'high',
    thinking_budget: 512,
    max_completion_tokens: 4096,
    stream: false,
  })

  console.log('\n-- C 思考预算字段：thinking_token_budget --')
  await run('Qwen', t, key, 'thinking_token_budget=512 + effort=high', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    reasoning_effort: 'high',
    thinking_token_budget: 512,
    max_completion_tokens: 4096,
    stream: false,
  })

  console.log('\n-- D 阿里云原生：enable_thinking + thinking_budget，无 reasoning_effort --')
  await run('Qwen', t, key, 'enable_thinking=true + thinking_budget=512（无 effort）', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    thinking_budget: 512,
    max_tokens: 4096,
    stream: false,
  })
}

// ── GLM ──
{
  const t = rows.find((r) => r.name === 'GLM')!
  const key = keys.get(t.id) ?? ''
  console.log('\n' + '#'.repeat(74))
  console.log('GLM（GLM-5.3）')

  console.log('\n-- A reasoning_effort=max 时能否靠别的字段给思考封顶 --')
  await run('GLM', t, key, 'effort=max + thinking_budget=512', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    thinking: { type: 'enabled', clear_thinking: false },
    reasoning_effort: 'max',
    thinking_budget: 512,
    max_tokens: 4096,
    stream: false,
  })
  await run('GLM', t, key, 'effort=max + thinking_token_budget=512', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    thinking: { type: 'enabled', clear_thinking: false },
    reasoning_effort: 'max',
    thinking_token_budget: 512,
    max_tokens: 4096,
    stream: false,
  })
  console.log('\n-- B 用 high 代替 max（档位降一档）--')
  await run('GLM', t, key, 'effort=high（不封顶）', {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    thinking: { type: 'enabled', clear_thinking: false },
    reasoning_effort: 'high',
    max_tokens: 4096,
    stream: false,
  })
}
process.exit(0)
