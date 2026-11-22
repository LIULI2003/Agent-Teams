
import { ensureBooted, inprocTurn } from '../core/inproc.ts'
import { resolve } from 'node:path'

process.env.AT_ROOT = resolve(process.cwd(), '..')
const ROOT = process.env.AT_ROOT as string
const target = resolve(ROOT, 'Release/data/groups/18e435c9c41b5eac')
console.log('进程 cwd:', process.cwd())
console.log('目标工作区:', target)
await ensureBooted([{ agentId: 'ds', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', apiKey: process.env.DS_KEY ?? '' }], 512, target)
const res = await inprocTurn({
  agentId: 'ds',
  sessionId: 'cwd-probe-1',
  prompt: '用 pwsh 执行 pwd，只输出路径本身',
  cwd: target,
  maxTokens: 512,
  timeoutMs: 120000,
})
console.log('回答:', JSON.stringify(res.text.slice(0, 200)))
process.exit(0)
