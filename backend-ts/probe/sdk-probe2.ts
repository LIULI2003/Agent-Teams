
import { workerFor, disposeWorkers } from '../core/dsh_sdk.ts'
import { resolve } from 'node:path'

process.env.AT_ROOT = resolve(process.cwd(), '..')
const ROOT = process.env.AT_ROOT as string
const apiKey = process.env.AGENT_KEY ?? ''
const workspace = resolve(ROOT, 'Release/data/dsh-e2e')
const w = workerFor('https://api.deepseek.com', 'deepseek-v4-pro', apiKey, workspace, 200, () => {})
const seen: string[] = []
w.onNotify((msg) => {
  if (msg.method !== 'session.event') return
  const p = msg.params as any
  const ev = p?.event ?? {}
  const chunkType = ev?.data?.chunk?.type ?? ''
  const line = `${ev.type}${chunkType ? ':' + chunkType : ''}`
  if (seen[seen.length - 1] !== line) seen.push(line)
})
await w.initialize(workspace, 200)
const sid = `probe-${Date.now()}`
const r = await w.turn(sid, '数到五，每个数字之间停顿一下', 120000)
console.log('turn ok=', r.ok, 'text=', JSON.stringify(r.text.slice(0, 40)))
console.log('事件序列（去重相邻）:')
for (const s of seen) console.log('  ', s)
disposeWorkers()
process.exit(0)
