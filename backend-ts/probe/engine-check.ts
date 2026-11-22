/**
 * 引擎桥的独立验收脚本：不经过 HTTP，直接调 runEngine 跑一轮。
 * 用途：确认 TS 版事件映射（text / tool_call / tool_result / usage）与 Rust 版一致。
 *
 * 用法：
 *   node --experimental-strip-types engine-check.ts <groupId>
 */

import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { runEngine } from '../core/engine.ts'

const ROOT = resolve(process.env.AT_ROOT ?? resolve(process.cwd(), '..'))
const DB = process.env.AT_DB ?? resolve(ROOT, 'Release/data/agentteams.db')
const gid = process.argv[2] ?? ''
const prompt = process.argv[3] ?? '只回复两个字：收到'

const db = new DatabaseSync(DB)
const group = db.prepare('SELECT id,name,workspace_path,host_agent_id FROM groups WHERE id=?1').get(gid) as
  | { id: string; name: string; workspace_path: string; host_agent_id: string }
  | undefined
if (!group) {
  console.error('找不到组:', gid)
  process.exit(2)
}
const wantAgent = process.env.AGENT_NAME ?? ''
const pickByName = wantAgent
  ? (db.prepare('SELECT id FROM agents WHERE name=?1').get(wantAgent) as { id: string } | undefined)
  : undefined
const agentId =
  pickByName?.id ||
  group.host_agent_id ||
  (db.prepare('SELECT agent_id FROM group_agents WHERE group_id=?1 LIMIT 1').get(gid) as { agent_id: string })
    ?.agent_id
const agent = db.prepare('SELECT id,name,model,base_url,api_key FROM agents WHERE id=?1').get(agentId) as
  | { id: string; name: string; model: string; base_url: string; api_key: string }
  | undefined
if (!agent) {
  console.error('找不到 agent:', agentId)
  process.exit(2)
}

// 与 Rust 一致：key 走 DPAPI 解密后的明文；这里从环境变量取（验收脚本不碰加密）
const apiKey = process.env.AGENT_KEY ?? ''
if (!apiKey) {
  console.error('缺少 AGENT_KEY 环境变量（该 agent 的明文 key）')
  process.exit(2)
}

const steps: string[] = []
const result = await runEngine({
  prompt,
  model: agent.model,
  baseUrl: agent.base_url,
  apiKey,
  workspace: group.workspace_path || resolve(ROOT, 'Release/data/groups', gid.slice(0, 16)),
  permission: 'workspace-write',
  maxTokens: 800,
  timeoutSecs: 180,
  onToolCall: (c) => steps.push(`→ ${c.tool}`),
  onToolResult: (r) => steps.push(`← ${r.tool} ok=${r.ok} ${r.ms}ms`),
})

console.log(JSON.stringify({
  agent: agent.name,
  ok: result.ok,
  text: result.text.slice(0, 200),
  usage: { in: result.inputTokens, out: result.outputTokens, cached: result.cachedTokens },
  elapsedMs: result.elapsedMs,
  steps,
  error: result.error?.slice(0, 300) ?? null,
}, null, 2))
process.exit(result.ok ? 0 : 1)
