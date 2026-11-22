/**
 * GLM 专项探针：
 *   引擎现在发的是 `thinking:{type:'enabled',clear_thinking:false}` + `reasoning_effort:'low'`。
 *   但 detectCompat 对 open.bigmodel.cn 判定 isZai=true → supportsReasoningEffort=false，
 *   我们在配置里显式开了 true 才让 reasoning_effort 下发。
 *
 *   这里验证：
 *   ① GLM-5.3 在 reasoning_effort 各档下，思考长度与总耗时的关系
 *   ② clear_thinking:false 是否让 GLM 在多轮里重复思考（缓存命中差 → 慢）
 *   ③ 只发 thinking 不发 reasoning_effort 时 GLM 走哪一档（默认 max？）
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
const t = rows.find((r) => r.name === 'GLM')!
const key = keys.get(t.id) ?? ''
const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`

async function probe(label: string, body: Record<string, unknown>): Promise<void> {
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
    let out = text.replace(/\s+/g, ' ').slice(0, 200)
    try {
      const j = JSON.parse(text)
      const u = j.usage ?? {}
      const m = j.choices?.[0]?.message
      const rc = String(m?.reasoning_content ?? m?.reasoning ?? '')
      out = `正文=${String(m?.content ?? '').slice(0, 60)} | completion=${u.completion_tokens} reasoning=${u.completion_tokens_details?.reasoning_tokens} | reasoning原文长度=${rc.length}`
    } catch {
      /* 原样 */
    }
    console.log(`  [${res.ok ? 'OK ' : 'ERR'}] ${label}\n        ${res.status} (${Date.now() - t0}ms) ${out}`)
  } catch (e) {
    console.log(`  [ERR] ${label}\n        异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 150)}`)
  }
}

const ASK =
  '请用中文写一段"缓存穿透的成因与治理方案"的说明，要求：先列成因，再给至少三种治理手段并说明各自代价，最后给一段伪代码。只输出正文。'

console.log('GLM-5.3 思考档位专项\n')

console.log('-- ① 引擎现状：thinking{clear_thinking:false} + reasoning_effort --')
for (const eff of ['low', 'high', 'max']) {
  await probe(`clear_thinking=false + reasoning_effort=${eff}`, {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    thinking: { type: 'enabled', clear_thinking: false },
    reasoning_effort: eff,
    max_tokens: 3000,
    stream: false,
  })
}

console.log('\n-- ② 只发 thinking，不发 reasoning_effort（= 智谱默认档 max？）--')
await probe('thinking{clear_thinking:false}，无 reasoning_effort', {
  model: t.model,
  messages: [{ role: 'user', content: ASK }],
  thinking: { type: 'enabled', clear_thinking: false },
  max_tokens: 3000,
  stream: false,
})

console.log('\n-- ③ clear_thinking=true（每轮清空思考缓存）--')
await probe('clear_thinking=true + reasoning_effort=low', {
  model: t.model,
  messages: [{ role: 'user', content: ASK }],
  thinking: { type: 'enabled', clear_thinking: true },
  reasoning_effort: 'low',
  max_tokens: 3000,
  stream: false,
})

console.log('\n-- ④ 多轮：第二轮带上一轮 assistant（含 reasoning_content）--')
{
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 150_000)
  const first = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: t.model,
      messages: [{ role: 'user', content: ASK }],
      thinking: { type: 'enabled', clear_thinking: false },
      reasoning_effort: 'low',
      max_tokens: 3000,
      stream: false,
    }),
    signal: ctrl.signal,
  })
  clearTimeout(timer)
  const j1 = await first.json()
  const m1 = j1.choices?.[0]?.message ?? {}
  console.log(
    `  第1轮: reasoning=${j1.usage?.completion_tokens_details?.reasoning_tokens} completion=${j1.usage?.completion_tokens}`,
  )
  const t0 = Date.now()
  const ctrl2 = new AbortController()
  const timer2 = setTimeout(() => ctrl2.abort(), 150_000)
  const second = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: t.model,
      messages: [
        { role: 'user', content: ASK },
        { role: 'assistant', content: m1.content, reasoning_content: m1.reasoning_content },
        { role: 'user', content: '再补充一段关于布隆过滤器误判率的说明。' },
      ],
      thinking: { type: 'enabled', clear_thinking: false },
      reasoning_effort: 'low',
      max_tokens: 3000,
      stream: false,
    }),
    signal: ctrl2.signal,
  })
  clearTimeout(timer2)
  const j2 = await second.json()
  console.log(
    `  第2轮: reasoning=${j2.usage?.completion_tokens_details?.reasoning_tokens} completion=${j2.usage?.completion_tokens} prompt=${j2.usage?.prompt_tokens} (${Date.now() - t0}ms) status=${second.status}`,
  )
}
process.exit(0)
