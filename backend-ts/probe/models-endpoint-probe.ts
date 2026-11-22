/**
 * 验证各厂商 OpenAI 兼容的 GET /models 端点可用性
 * 目的：① 给前端"从网关拉取模型列表"功能兜底 ② 校验 provider 清单里的 baseUrl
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
const rows = db.prepare('SELECT id,name,base_url,api_key FROM agents').all() as Array<{
  id: string
  name: string
  base_url: string
  api_key: string
}>
const keys = await agentKeys(rows)

// 候选清单（官网公布的 OpenAI 兼容端点）
const CANDIDATES: Array<{ label: string; base: string; agent?: string }> = [
  { label: 'DeepSeek', base: 'https://api.deepseek.com/v1', agent: 'deepseek' },
  { label: 'DeepSeek(无/v1)', base: 'https://api.deepseek.com', agent: 'deepseek' },
  { label: 'Moonshot 国内', base: 'https://api.moonshot.cn/v1', agent: 'kimi' },
  { label: '智谱 GLM', base: 'https://open.bigmodel.cn/api/paas/v4', agent: 'GLM' },
  { label: '千问 MaaS', base: 'https://maas.qianwenaiapi.com/compatible-mode/v1', agent: 'Qwen' },
  { label: 'MiniMax 国内', base: 'https://api.minimax.cn/v1', agent: 'MiniMax' },
  { label: 'MiniMax 国际', base: 'https://api.minimaxi.com/v1', agent: 'MiniMax' },
]

for (const c of CANDIDATES) {
  const row = rows.find((r) => r.name === c.agent)
  const key = row ? keys.get(row.id) : undefined
  if (!key) {
    console.log(`— ${c.label}：没有可用 key，跳过`)
    continue
  }
  const b = c.base.replace(/\/+$/, '')
  const urls = b.endsWith('/v1') ? [`${b}/models`] : [`${b}/models`, `${b}/v1/models`]
  let done = false
  for (const url of urls) {
    if (done) break
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 20000)
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
        signal: ctrl.signal,
      })
      clearTimeout(timer)
      const text = await res.text()
      if (!res.ok) {
        console.log(`  ${c.label} → ${url} : ${res.status} ${text.slice(0, 90)}`)
        continue
      }
      done = true
      try {
        const j = JSON.parse(text) as { data?: Array<{ id?: string }> }
        const ids = (j.data ?? []).map((m) => m.id).filter(Boolean)
        console.log(`✅ ${c.label} → ${url} : ${ids.length} 个模型`)
        console.log('   ' + ids.slice(0, 40).join(', '))
      } catch {
        console.log(`✅ ${c.label} → ${url} : 200 但非标准格式 ${text.slice(0, 120)}`)
      }
    } catch (e) {
      clearTimeout(timer)
      console.log(`  ${c.label} → ${url} : ERR ${String((e as Error).message ?? e)}`)
    }
  }
  if (!done) console.log(`❌ ${c.label}：所有 /models 变体都失败`)
}
