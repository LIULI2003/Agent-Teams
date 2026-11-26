/**
 * kimi 专用直连探针（2026-11-09）
 *
 * 背景：kimi 连续返回"模型没有产出任何内容"，引擎层看不到上游原始错误，
 * 而 Moonshot 后台显示余额 ¥1.80、今日消费 ¥12.68。
 * 需要拿到**上游的 HTTP 状态码和响应正文**，才能判断到底是欠费、
 * 模型名不对、还是别的。
 *
 * 用法：node --expose-internals --experimental-strip-types backend-ts/probe/kimi-probe.ts
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data'))
  ? here
  : existsSync(resolve(here, '../Release/data'))
    ? resolve(here, '..')
    : here
process.env.AT_ROOT = ROOT

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const row = db
  .prepare("SELECT id,name,base_url,model,api_key,thinking FROM agents WHERE name='kimi'")
  .get() as
  | { id: string; name: string; base_url: string; model: string; api_key: string; thinking: string }
  | undefined

if (!row) {
  console.log('库里没有 kimi')
  process.exit(0)
}

const keys = await agentKeys([row], row.api_key)
const key = keys.get(row.id) ?? ''
console.log(`成员 ${row.name} | model=${row.model} | base=${row.base_url}`)
console.log(`key len=${key.length} head=${key.slice(0, 6)}...`)

const base = row.base_url.replace(/\/$/, '')

// ① 模型清单：确认模型名是否存在
try {
  const r = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } })
  const txt = await r.text()
  console.log(`\n[models] HTTP ${r.status}`)
  console.log(txt.slice(0, 500))
} catch (e) {
  console.log(`\n[models] 请求失败: ${String((e as Error)?.message ?? e)}`)
}

// ② 最小对话：直接看上游怎么答
try {
  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: row.model,
      messages: [{ role: 'user', content: '只回复两个字：收到' }],
      max_tokens: 64,
    }),
  })
  const txt = await r.text()
  console.log(`\n[chat] HTTP ${r.status}`)
  console.log(txt.slice(0, 900))
} catch (e) {
  console.log(`\n[chat] 请求失败: ${String((e as Error)?.message ?? e)}`)
}
