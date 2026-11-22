
import { ensureBooted, inprocTurn } from '../core/inproc.ts'
import { resolve } from 'node:path'

process.env.AT_ROOT = resolve(process.cwd(), '..')
const ROOT = process.env.AT_ROOT as string
const glmKey = process.env.GLM_KEY ?? ''
const t0 = Date.now()
const log = (m: string) => console.log(`[${String(Date.now() - t0).padStart(6)}ms] ${m}`)

await ensureBooted([
  { agentId: 'glm', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'GLM-5.3', apiKey: glmKey },
], 800)
log('booted')

let reasonChars = 0
let textChars = 0
let firstReason = -1
let firstText = -1
const res = await inprocTurn({
  agentId: 'glm',
  sessionId: `glm-probe-${Date.now()}`,
  prompt: '只回复两个字：收到',
  cwd: ROOT,
  maxTokens: 200,
  timeoutMs: 180000,
  onReasoning: (t) => {
    if (firstReason < 0) firstReason = Date.now() - t0
    reasonChars += t.length
    if (reasonChars % 200 < t.length) log(`reasoning +${t.length} (共 ${reasonChars} 字)`)
  },
  onDelta: (t) => {
    if (firstText < 0) firstText = Date.now() - t0
    textChars += t.length
    log(`TEXT +${JSON.stringify(t)}`)
  },
})
log(`结果 ok=${res.ok} 首思考=${firstReason}ms 首文本=${firstText}ms 总=${res.elapsedMs}ms 推理=${reasonChars}字 文本=${textChars}字`)
log(`text=${JSON.stringify(res.text.slice(0, 60))} error=${res.error}`)
process.exit(0)
