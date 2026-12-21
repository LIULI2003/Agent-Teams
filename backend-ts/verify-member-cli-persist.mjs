#!/usr/bin/env node
/**
 * 成员执行方式持久化验收：下拉框改成“原生 CLI”后，重新读取必须还是 cli。
 *
 * 用法：node backend-ts/verify-member-cli-persist.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { createMembersRpc } from './rpc/members.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const db = new DatabaseSync(':memory:')
db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
const rpc = createMembersRpc({
  db,
  convDb: () => null,
  currentGroupId: () => 'g1',
  newId: () => 'id-x',
  stampIso: () => '2026-01-01T00:00:00.000Z',
  decryptOne: async () => 'sk-x',
  chatCompletionsUrl: (b) => `${b}/chat/completions`,
  diagnoseEndpoint: () => null,
  avatarDataUrlNormalized: (s) => s,
  avatarMimeOf: () => 'image/png',
  avatarProductHost: (h) => `/avatar/${h}`,
})

const saved = await rpc.memberCliSet({
  agentId: 'agent-1',
  mode: 'cli',
  preset: 'claude',
  command: 'claude',
  args: ['--dangerously-skip-permissions'],
  useMemberModel: true,
})
check('memberCliSet 返回 cli 配置', saved.ok === true && saved.config?.mode === 'cli' && saved.config?.preset === 'claude')
const row = db.prepare("SELECT value FROM settings WHERE key='memberCli.agent-1'").get()
check('确实写入 settings.memberCli.<agentId>', Boolean(row?.value), JSON.stringify(row))
const reread = await rpc.memberCli({ agentId: 'agent-1' })
check(
  '重新打开仍读到 cli（不再回退内置 DSH）',
  reread.config?.mode === 'cli' && reread.config?.command === 'claude' && reread.config?.useMemberModel === true,
  JSON.stringify(reread.config),
)

const builtin = await rpc.memberCliSet({ agentId: 'agent-1', mode: 'builtin' })
check('切回内置时删除配置', builtin.ok === true && builtin.config?.mode === 'builtin')
const after = await rpc.memberCli({ agentId: 'agent-1' })
check('切回后重新读取是 builtin', after.config?.mode === 'builtin', JSON.stringify(after.config))
check('settings 里不再保留 memberCli 行', !db.prepare("SELECT value FROM settings WHERE key='memberCli.agent-1'").get())

// ── R5：适配器注册表 + Gemini 预设 + 探测返回版本/能力 ──
{
  const list = await rpc.agentAdapters({})
  const ids = (list.adapters ?? []).map((a) => a.id)
  check('agentAdapters 返回 Tier1+Tier2 共 8 家', list.ok === true && ids.length === 8, ids.join(','))
  check('注册表含 gemini / minimax / crush / qwen / kimi', ['gemini', 'minimax', 'crush', 'qwen', 'kimi'].every((id) => ids.includes(id)))
  check('每个适配器带 caps 与安装提示', (list.adapters ?? []).every((a) => a.caps && typeof a.setupHint === 'string'))
  check('custom 单独返回（Tier 3）', list.custom?.id === 'custom' && list.custom?.tier === 3)
}
{
  const savedGemini = await rpc.memberCliSet({
    agentId: 'agent-2',
    mode: 'cli',
    preset: 'gemini',
    command: 'gemini',
    args: [],
    useMemberModel: true,
  })
  check('Gemini 预设可保存', savedGemini.ok === true && savedGemini.config?.preset === 'gemini' && savedGemini.config?.command === 'gemini')
  const probe = await rpc.memberCliProbe({ preset: 'gemini', command: process.execPath, args: [] })
  check(
    '探测返回适配器与版本（node --version）',
    probe.ok === true && probe.adapter?.id === 'gemini' && Boolean(probe.version) && probe.adapter?.caps?.structuredEvents === true,
    JSON.stringify({ ok: probe.ok, version: probe.version, adapter: probe.adapter?.id }),
  )
  check('探测结果带 supported 与 errorCode 字段', typeof probe.supported === 'boolean' && typeof probe.errorCode === 'string')
}

db.close()
console.log(`\n${failures === 0 ? '成员执行方式持久化验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
