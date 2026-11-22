/**
 * inproc 全链路探针（临时诊断工具，2026-11-07）
 *
 * 1) 直接 boot 引擎，打印失败原因 + 堆栈
 * 2) boot 成功后跑一次极小的 inprocTurn，打印 ok / error / 文本
 *
 * 目的：生产上 inproc 一直回退到 headless，但 trace 里没有错误，
 * 只能站在外面猜。这个探针把"boot 失败"和"turn 失败"分开暴露出来。
 *
 * 用法：
 *   node --expose-internals --experimental-strip-types backend-ts/_probe_inproc.ts
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { ensureBooted, inprocTurn, isReady } from '../core/inproc.ts'
import { decryptKeys } from '../core/dpapi.ts'

const ROOT = process.env.AT_ROOT || process.cwd()
const DB = process.env.AT_DB || join(ROOT, 'Release', 'data', 'agentteams.db')

const db = new DatabaseSync(DB)
const rows = db
  .prepare(
    `SELECT id, name, base_url, model, api_key, COALESCE(thinking,'low') AS thinking
     FROM agents WHERE COALESCE(api_key,'') <> ''`,
  )
  .all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
  thinking: string
}>

console.log(`读取到 ${rows.length} 个成员`)

const blobs: Record<string, string> = {}
rows.forEach((r, i) => {
  blobs[`k${i}`] = String(r.api_key)
})

let plain: Map<string, string> | null = null
try {
  plain = await decryptKeys(blobs)
  console.log('DPAPI 解密：成功')
} catch (e) {
  console.log('DPAPI 解密：失败 →', String((e as Error)?.message ?? e).slice(0, 200))
}

const configs = rows.map((r, i) => ({
  agentId: String(r.id),
  baseUrl: String(r.base_url),
  model: String(r.model),
  apiKey: plain?.get(`k${i}`) || String(r.api_key),
  thinking: r.thinking,
}))

const usable = configs.filter((c) => c.apiKey && c.apiKey.trim())
console.log(`可用配置 ${usable.length} 个，开始 boot…`)

const ws = process.env.AT_WS || join(ROOT, 'Release', 'data', 'probe-ws')
try {
  mkdirSync(ws, { recursive: true })
} catch {
  /* ignore */
}

const t0 = Date.now()
try {
  await ensureBooted(usable, 8192, ws)
  console.log(`OK boot 成功 ${Date.now() - t0}ms，isReady=${isReady()}`)
} catch (e) {
  console.log(`FAIL boot 失败 ${Date.now() - t0}ms`)
  console.log('message:', String((e as Error)?.message ?? e))
  console.log('stack:', String((e as Error)?.stack ?? '').split('\n').slice(0, 10).join('\n'))
  db.close?.()
  process.exit(1)
}

const target = configs[0]
const row = rows[0]
console.log(`\n跑一次最小回合：${row?.name ?? '?'} / ${target.model}`)

const t1 = Date.now()
try {
  const r = await inprocTurn({
    agentId: target.agentId,
    sessionId: `probe-${Date.now()}`,
    prompt: '只回复两个字：收到',
    cwd: ws,
    maxTokens: 512,
  })
  console.log(`结果 ${Date.now() - t1}ms：ok=${r.ok}`)
  console.log('text:', JSON.stringify(String(r.text ?? '').slice(0, 120)))
  console.log('error:', String(r.error ?? '(无)').slice(0, 300))
  console.log('firstDeltaMs:', r.firstDeltaMs)
} catch (e) {
  console.log(`FAIL turn 抛错 ${Date.now() - t1}ms：`, String((e as Error)?.message ?? e).slice(0, 300))
  console.log('stack:', String((e as Error)?.stack ?? '').split('\n').slice(0, 10).join('\n'))
}

db.close?.()
process.exit(0)
