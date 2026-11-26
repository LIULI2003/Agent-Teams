/**
 * 直连探针：绕开引擎，用真实 key 直接打 GLM / Qwen 网关，
 * 对比「我们引擎发的参数」与「网关实际接受什么」。
 *
 * 用法：node --experimental-strip-types backend-ts/probe/gateway-probe.ts
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

// 仓库根 = 当前目录下能找到 Release/data 的那一层
const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data'))
  ? here
  : existsSync(resolve(here, '../Release/data'))
    ? resolve(here, '..')
    : here
process.env.AT_ROOT = ROOT

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id,name,provider,base_url,model,api_key,thinking FROM agents').all() as Array<{
  id: string
  name: string
  provider: string
  base_url: string
  model: string
  api_key: string
  thinking: string
}>
const keys = await agentKeys(rows)

const targets = rows.filter((r) => /GLM|Qwen/i.test(r.name))
for (const t of targets) {
  const key = keys.get(t.id) ?? ''
  const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`
  console.log('\n' + '='.repeat(70))
  console.log(`成员 ${t.name} | model=${t.model} | thinking=${t.thinking}`)
  console.log(`URL  ${url}`)
  console.log(`KEY  len=${key.length} head=${key.slice(0, 6)}...`)

  if (!key) {
    console.log('!! 密钥解密为空')
    continue
  }

  // ① 最小请求：只带模型 + 消息
  const cases: Array<{ name: string; body: Record<string, unknown> }> = [
    {
      name: '① 裸请求（无任何思考参数）',
      body: { model: t.model, messages: [{ role: 'user', content: '只回复两个字：收到' }], stream: false },
    },
    {
      name: '② 带 reasoning_effort=low',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '只回复两个字：收到' }],
        reasoning_effort: 'low',
        stream: false,
      },
    },
    {
      name: '③ 带 max_tokens + reasoning_effort',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '只回复两个字：收到' }],
        max_tokens: 2048,
        reasoning_effort: 'low',
        stream: false,
      },
    },
    {
      name: '④ 带 max_completion_tokens（pi-ai 对非 zai/deepseek/moonshot 的默认字段）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '只回复两个字：收到' }],
        max_completion_tokens: 2048,
        stream: false,
      },
    },
    {
      name: '⑤ 带 thinking 字段（zai 格式）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '只回复两个字：收到' }],
        thinking: { type: 'enabled', clear_thinking: false },
        stream: false,
      },
    },
    {
      name: '⑥ 带 enable_thinking（qwen 格式）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '只回复两个字：收到' }],
        enable_thinking: true,
        stream: false,
      },
    },
  ]

  for (const c of cases) {
    const t0 = Date.now()
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 60_000)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(c.body),
        signal: ctrl.signal,
      })
      clearTimeout(timer)
      const text = await res.text()
      const ms = Date.now() - t0
      let detail = text.replace(/\s+/g, ' ').slice(0, 320)
      try {
        const j = JSON.parse(text)
        if (j.choices?.[0]?.message) {
          const m = j.choices[0].message
          const reasoning = m.reasoning_content ?? m.reasoning ?? ''
          detail = `content=${JSON.stringify(String(m.content ?? '').slice(0, 80))} reasoning=${JSON.stringify(String(reasoning).slice(0, 80))} usage=${JSON.stringify(j.usage ?? {})}`
        }
      } catch {
        /* 非 JSON，原样打印 */
      }
      console.log(`  ${c.name}\n    → ${res.status} ${res.statusText} (${ms}ms)\n    ${detail}`)
    } catch (e) {
      console.log(`  ${c.name}\n    → 异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 200)}`)
    }
  }
}
process.exit(0)
