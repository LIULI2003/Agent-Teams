import { workerFor, disposeWorkers } from '../core/dsh_sdk.ts'
import { resolve } from 'node:path'

process.env.AT_ROOT = resolve(process.cwd(), '..')
const ROOT = process.env.AT_ROOT
const apiKey = process.env.AGENT_KEY ?? ''
if (!apiKey) { console.error('缺少 AGENT_KEY'); process.exit(2) }
const workspace = resolve(ROOT, 'Release/data/dsh-e2e')

const w = workerFor('https://api.deepseek.com', 'deepseek-v4-pro', apiKey, workspace, 800, () => {})
const t0 = Date.now()
await w.initialize(workspace, 800)
console.log(`initialize（含冷启动）: ${Date.now() - t0}ms`)

for (let i = 1; i <= 2; i++) {
  const sid = `ts-sdk-${Date.now()}-${i}`
  const r = await w.turn(sid, i === 1 ? '只回复：一' : '只回复：二', 120000)
  console.log(`  第${i}轮 ok=${r.ok} 首字=${r.firstTextMs ?? '-'}ms 总=${r.elapsedMs}ms 文本=${JSON.stringify(r.text.slice(0, 20))} 错误=${r.error ?? '无'}`)
}
disposeWorkers()
process.exit(0)