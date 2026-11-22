/**
 * 验证 thinking_budget 是否真的硬性封顶思考长度。
 *
 * 背景：Qwen 用 reasoning_effort=high 时思考吃掉全部 4096 额度 → 正文 0 字。
 * 百炼原生参数 thinking_budget 理论上能给思考单独设上限，但要先确认它是硬上限
 * （而不是又一个软提示）。
 *
 * 测法：同一个长文档任务，thinking_budget 取 64 / 256 / 1024，
 * 看 reasoning token 是否随之线性变化。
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
const t = rows.find((r) => r.name === 'Qwen')!
const key = keys.get(t.id) ?? ''
const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`

const ASK =
  '请写一份"分布式事务的四种解决方案对比"技术文档：分别说明 2PC/TCC/Saga/本地消息表的原理、失败场景、适用业务场景与代价，再给一段 Java 示例代码。至少 2000 字，只输出正文。'

async function run(label: string, body: Record<string, unknown>): Promise<void> {
  const t0 = Date.now()
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 180_000)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let out = text.replace(/\s+/g, ' ').slice(0, 220)
    try {
      const j = JSON.parse(text)
      if (j.error) {
        out = `❌ ${JSON.stringify(j.error).slice(0, 220)}`
      } else {
        const m = j.choices?.[0]?.message ?? {}
        const u = j.usage ?? {}
        out = `正文${String(m.content ?? '').length}字  思考=${u.completion_tokens_details?.reasoning_tokens ?? 0}  completion=${u.completion_tokens ?? 0}`
      }
    } catch {
      /* 原样 */
    }
    console.log(`  ${label.padEnd(46)} → ${out}  (${Date.now() - t0}ms)`)
  } catch (e) {
    console.log(`  ${label.padEnd(46)} → 异常: ${String((e as Error)?.message ?? e).slice(0, 120)}`)
  }
}

console.log('Qwen thinking_budget 封顶验证（预算 8192）\n')
for (const b of [64, 256, 1024, 4096]) {
  await run(`thinking_budget=${b}（无 reasoning_effort）`, {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    thinking_budget: b,
    max_completion_tokens: 8192,
    stream: false,
  })
}
console.log('\n对照：reasoning_effort 各档（无 thinking_budget）')
for (const eff of ['low', 'medium']) {
  await run(`reasoning_effort=${eff}（无 thinking_budget）`, {
    model: t.model,
    messages: [{ role: 'user', content: ASK }],
    enable_thinking: true,
    reasoning_effort: eff,
    max_completion_tokens: 8192,
    stream: false,
  })
}
process.exit(0)
