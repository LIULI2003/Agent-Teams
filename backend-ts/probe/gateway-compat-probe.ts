/**
 * 参数兼容探针：验证 pi-ai 对这两个网关会发的"非标准参数"是否被接受。
 *
 * pi-ai 的 detectCompat 对不认识的网关（Qwen 的 maas.qianwenaiapi.com、
 * GLM 的 open.bigmodel.cn）会走默认值：
 *   · supportsDeveloperRole = true → system 消息被改成 role:"developer"
 *   · supportsStore         = true → 请求里带 store:false
 *   · maxTokensField        = "max_completion_tokens"（非 zai/deepseek/moonshot）
 * 这三个都是"OpenAI 官方支持、但很多国产兼容网关不认"的字段。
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

const targets = rows.filter((r) => /GLM|Qwen/i.test(r.name))
for (const t of targets) {
  const key = keys.get(t.id) ?? ''
  const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`
  console.log('\n' + '#'.repeat(72))
  console.log(`成员 ${t.name} | ${t.model}`)

  const cases: Array<{ name: string; body: Record<string, unknown> }> = [
    {
      name: 'A 纯 system role（对照组）',
      body: {
        model: t.model,
        messages: [
          { role: 'system', content: '你是测试助手，只回一个字。' },
          { role: 'user', content: '收到' },
        ],
        stream: false,
      },
    },
    {
      name: 'B developer role（pi-ai 对非标准网关的默认行为）',
      body: {
        model: t.model,
        messages: [
          { role: 'developer', content: '你是测试助手，只回一个字。' },
          { role: 'user', content: '收到' },
        ],
        stream: false,
      },
    },
    {
      name: 'C 带 store:false（pi-ai 对非标准网关的默认行为）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '收到' }],
        store: false,
        stream: false,
      },
    },
    {
      name: 'D 带 max_completion_tokens（pi-ai 对 Qwen 的默认字段）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '收到' }],
        max_completion_tokens: 4096,
        stream: false,
      },
    },
    {
      name: 'E 带 max_tokens（对比 D）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '收到' }],
        max_tokens: 4096,
        stream: false,
      },
    },
    {
      name: 'F 同时带 tools（工具调用场景）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '收到' }],
        tools: [
          {
            type: 'function',
            function: { name: 'noop', description: 'noop', parameters: { type: 'object', properties: {} } },
          },
        ],
        stream: false,
      },
    },
    {
      name: 'G tool_choice=auto（配合 tools）',
      body: {
        model: t.model,
        messages: [{ role: 'user', content: '收到' }],
        tools: [
          {
            type: 'function',
            function: { name: 'noop', description: 'noop', parameters: { type: 'object', properties: {} } },
          },
        ],
        tool_choice: 'auto',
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
      let detail = text.replace(/\s+/g, ' ').slice(0, 300)
      try {
        const j = JSON.parse(text)
        if (j.choices?.[0]?.message) {
          const m = j.choices[0].message
          detail = `content=${JSON.stringify(String(m.content ?? '').slice(0, 60))} usage=${JSON.stringify(j.usage ?? {})}`
        }
      } catch {
        /* 保持原样 */
      }
      const flag = res.ok ? 'OK ' : 'ERR'
      console.log(`  [${flag}] ${c.name}\n        → ${res.status} (${ms}ms)  ${detail}`)
    } catch (e) {
      console.log(`  [ERR] ${c.name}\n        → 异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 200)}`)
    }
  }
}
process.exit(0)
