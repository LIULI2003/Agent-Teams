/**
 * 拉 MiniMax 真实模型列表（OpenAI 兼容的 GET /models）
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
  throw new Error('找不到 db')
}

const db = new DatabaseSync(findDb(), { readOnly: true })
const row = db.prepare("SELECT id,api_key FROM agents WHERE name='MiniMax'").get() as
  | { id: string; api_key: string } | undefined
if (!row) throw new Error('找不到 MiniMax')
const keys = await agentKeys([{ id: row.id, api_key: row.api_key }])
const key = keys.get(row.id)!

const BASES = [
  'https://api.minimax.cn/v1',
  'https://api.minimaxi.com/v1',
  'https://api.minimax.chat/v1',
  'https://api.minimax.io/v1',
  'https://api.minimax.cn/anthropic',
  'https://api.minimaxi.com/anthropic',
]

for (const base of BASES) {
  const url = `${base.replace(/\/+$/, '')}/models`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20000)
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    console.log(`\n--- ${url} → ${res.status}`)
    if (res.ok) {
      try {
        const j = JSON.parse(text) as { data?: Array<{ id?: string }>; models?: Array<{ id?: string; name?: string }> }
        const list = (j.data ?? j.models ?? []).map((m) => m.id ?? m.name).filter(Boolean)
        console.log('  模型数:', list.length)
        console.log('  ' + list.join('\n  '))
      } catch {
        console.log('  ' + text.slice(0, 400))
      }
    } else {
      console.log('  ' + text.slice(0, 200))
    }
  } catch (e) {
    clearTimeout(timer)
    console.log(`\n--- ${url} → ERR ${String((e as Error).message ?? e)}`)
  }
}
