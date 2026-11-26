/**
 * 真网关冒烟：从产品库取一个成员（DPAPI 解密 key），走 runDshTurn 跑一句。
 * 不打印 key；只输出 ok / 文本 / 耗时 / usage。
 *
 * 用法：node backend-ts/probe-dsh-real.mjs
 * 环境变量 AT_PROBE_AGENT 指定成员名（默认第一个）。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const DB_PATH = process.env.AT_DB ?? join(ROOT, 'Release', 'data', 'agentteams.db')
const DATA = join(ROOT, '.run', 'real-probe-sessions')

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const rows = db.prepare('SELECT id, name, model, base_url, api_key FROM agents ORDER BY name').all()
if (!rows.length) {
  console.log('库里没有成员')
  process.exit(2)
}
const wanted = String(process.env.AT_PROBE_AGENT ?? '').trim()
const row = (wanted ? rows.find((r) => String(r.name) === wanted) : undefined) ?? rows[0]

const { agentKeys } = await import('../core/dpapi.ts')
const keys = await agentKeys(rows, rows.map((r) => String(r.api_key ?? '')).join('|'))
const apiKey = keys.get(String(row.id)) ?? ''
if (!apiKey) {
  console.log(`成员 ${row.name} 的 key 解密为空`)
  process.exit(2)
}

rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
const WORK = join(ROOT, '.run', 'real-probe-work')
mkdirSync(WORK, { recursive: true })

const { bootDshRuntime, runDshTurn } = await import('../own/dshRuntime.ts')
const runtime = await bootDshRuntime({ dataRoot: DATA })

const result = await runDshTurn({
  sessionKey: `real-probe-${row.name}`,
  member: {
    id: String(row.id),
    name: String(row.name),
    model: String(row.model),
    baseUrl: String(row.base_url),
    apiKey,
    thinking: 'off',
  },
  workspace: WORK,
  prompt: '只回复两个字：收到。不要调用任何工具。',
  maxTokens: 256,
  onDelta: () => {},
  onUsage: () => {},
  onTool: (name) => console.log(`  [tool] ${name}`),
})

console.log(JSON.stringify({
  member: String(row.name),
  model: String(row.model),
  ok: result.ok,
  text: result.text.slice(0, 200),
  elapsedMs: result.elapsedMs,
  firstTextMs: result.firstTextMs,
  usage: result.usage,
  steps: result.steps,
  rawError: result.rawError ? String(result.rawError).slice(0, 400) : undefined,
}, null, 2))

await runtime.dispose()
process.exitCode = result.ok ? 0 : 1
