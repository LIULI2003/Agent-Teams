/**
 * 验证 MiniMax 正确组合：OpenAI 协议 + 真实模型名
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

const MODELS = [
  'MiniMax-M3',
  'MiniMax-M3.1-Flash',
  'MiniMax-M2.7',
  'MiniMax-M2.5',
  'MiniMax-M2',
]
const BASES = ['https://api.minimax.cn/v1', 'https://api.minimaxi.com/v1', 'https://api.minimax.chat/v1']

for (const base of BASES) {
  for (const model of MODELS) {
    const url = `${base}/chat/completions`
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 40000)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: '你好' }], max_tokens: 32 }),
        signal: ctrl.signal,
      })
      clearTimeout(timer)
      const text = await res.text()
      let brief = text.slice(0, 160)
      try {
        const j = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } }
        brief = j.error?.message ?? j.choices?.[0]?.message?.content ?? brief
      } catch {
        /* raw */
      }
      console.log(`${res.status === 200 ? '✅' : '❌'} ${base} | ${model} → ${res.status} | ${brief}`)
    } catch (e) {
      clearTimeout(timer)
      console.log(`❌ ${base} | ${model} → ERR ${String((e as Error).message ?? e)}`)
    }
  }
}
