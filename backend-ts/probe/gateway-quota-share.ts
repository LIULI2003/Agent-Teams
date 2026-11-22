/**
 * Qwen 额度语义终检：
 *   Qwen 的 max_completion_tokens = 思考 + 正文 的总额度（与 OpenAI o1 系列一致）
 *   GLM 的 max_tokens = 思考 + 正文 的总额度（实测 reasoning 吃掉后正文为 0）
 *
 * 也就是说：**两个网关的输出额度都是共享的**。
 * 引擎给 GLM 发 max_tokens（zai 分支），给 Qwen 发 max_completion_tokens。
 * 只要思考把额度吃光 → 正文为空 → 引擎判「模型没有产出任何内容」→ 重试轮 → 更慢。
 *
 * 这里量化：不同思考档下，正文还能剩多少。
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
  '请写一份"分布式锁的实现方案"的技术文档：先讲三种常见实现（基于数据库、基于 Redis、基于 ZooKeeper）各自的原理与取舍，再给一段基于 Redis 的 Java 实现代码，最后列出 5 条生产环境注意事项。不要客套，只输出正文。'

async function run(
  name: string,
  t: { base_url: string; model: string },
  key: string,
  label: string,
  body: Record<string, unknown>,
): Promise<{ okText: boolean; reason: number; text: number; ms: number } | null> {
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
    const j = JSON.parse(text)
    const m = j.choices?.[0]?.message ?? {}
    const u = j.usage ?? {}
    const reason = u.completion_tokens_details?.reasoning_tokens ?? 0
    const tTokens = u.completion_tokens_details?.text_tokens ?? u.completion_tokens ?? 0
    const content = String(m.content ?? '')
    console.log(
      `  ${label.padEnd(42)} → 正文${String(content.length).padStart(5)}字  思考=${String(reason).padStart(5)}  文本=${String(tTokens).padStart(5)}  (${Date.now() - t0}ms)`,
    )
    return { okText: content.length > 0, reason, text: tTokens, ms: Date.now() - t0 }
  } catch (e) {
    console.log(`  ${label.padEnd(42)} → 异常: ${String((e as Error)?.message ?? e).slice(0, 120)}`)
    return null
  }
}

const BUDGET = 4096

for (const name of ['Qwen', 'GLM']) {
  const t = rows.find((r) => r.name === name)
  if (!t) continue
  const key = keys.get(t.id) ?? ''
  console.log(`\n${'='.repeat(74)}\n${name}（${t.model}）预算 ${BUDGET}，不同思考档下正文剩余量`)

  if (name === 'Qwen') {
    for (const eff of ['low', 'medium', 'high']) {
      await run(name, t, key, `enable_thinking=true + reasoning_effort=${eff}`, {
        model: t.model,
        messages: [{ role: 'user', content: ASK }],
        enable_thinking: true,
        reasoning_effort: eff,
        max_completion_tokens: BUDGET,
        stream: false,
      })
    }
    await run(name, t, key, 'enable_thinking=false（关思考）', {
      model: t.model,
      messages: [{ role: 'user', content: ASK }],
      enable_thinking: false,
      max_completion_tokens: BUDGET,
      stream: false,
    })
  } else {
    for (const eff of ['low', 'high', 'max']) {
      await run(name, t, key, `thinking enabled + reasoning_effort=${eff}`, {
        model: t.model,
        messages: [{ role: 'user', content: ASK }],
        thinking: { type: 'enabled', clear_thinking: false },
        reasoning_effort: eff,
        max_tokens: BUDGET,
        stream: false,
      })
    }
  }
}
process.exit(0)
