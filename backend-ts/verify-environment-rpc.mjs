/**
 * 环境清单 RPC 单测（`rpc/environment.ts`）
 *
 * 用法：node backend-ts/verify-environment-rpc.mjs
 *
 * 这四个 RPC 2026-11-25 从 server.ts 的 handlers 里搬出来。它们只读文件系统 + settings，
 * 所以可以用一个临时目录当"项目根"来真跑：
 *   技能目录里放一个 SKILL.md、插件目录里放一个 plugin.json、会话目录放两个 json、
 *   遥测文件放三行 —— 然后断言这几个 RPC 报出来的数字对得上。
 *
 * （`mcp` 已于 2026-11-25 搬到 rpc/mcp.ts，由 verify-mcp-rpc.mjs 覆盖。）
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEnvironmentRpc } from './rpc/environment.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-env-rpc-'))
const data = join(ROOT, 'Release', 'data')
const skills = join(ROOT, 'skills')

mkdirSync(join(data, 'sessions'), { recursive: true })
mkdirSync(join(data, 'plugins'), { recursive: true })
mkdirSync(join(skills, 'demo-skill'), { recursive: true })

writeFileSync(join(data, 'sessions', 'a.json'), '{}')
writeFileSync(join(data, 'sessions', 'b.json'), '{}')
writeFileSync(join(data, 'sessions', 'ignore.txt'), 'x')
writeFileSync(join(data, 'telemetry.jsonl'), '{"e":1}\n{"e":2}\n{"e":3}\n')
writeFileSync(join(skills, 'demo-skill', 'SKILL.md'), '# 演示技能\ndescription: 测试用技能\n')
mkdirSync(join(data, 'plugins', 'p-one', '.claw-plugin'), { recursive: true })
writeFileSync(join(data, 'plugins', 'p-one', '.claw-plugin', 'plugin.json'), JSON.stringify({ name: 'p-one', version: '1.2.3' }))
writeFileSync(join(data, 'mcp.tools.json'), JSON.stringify([{ tool: 'read_file' }, { tool: '' }]))

const settings = new Map([
  ['hooks', '[]'],
  ['mcp_servers', JSON.stringify([{ name: 'srv-a', command: 'node' }, { name: 'srv-b', command: 'definitely-not-a-real-cmd' }])],
])

const rpc = createEnvironmentRpc({
  ROOT_DIR: ROOT,
  resolvePath: (...parts) => join(...parts),
  skillRoots: () => [skills],
  setting: (k) => settings.get(k) ?? null,
  handlerCount: () => 130,
})

// ── skillList ──
const sk = rpc.skillList()
check('skillList 列出技能', sk.items.length === 1, JSON.stringify(sk.items))
check('skillList 的名称对', sk.items[0]?.name === 'demo-skill', sk.items[0]?.name)
check('skillList 的描述取自 SKILL.md', String(sk.items[0]?.desc ?? '').includes('测试用技能'), sk.items[0]?.desc)
check('skillList 回报搜索根', Array.isArray(sk.roots) && sk.roots[0] === skills)

// ── plugins ──
const pl = rpc.plugins()
check('plugins 列出一个插件', pl.items.length === 1, JSON.stringify(pl.items.map((x) => x.name)))
check('plugins 读到 manifest 里的版本', pl.items[0]?.version === '1.2.3', String(pl.items[0]?.version))
check('plugins 标记为有效', pl.items[0]?.valid === true)

// ── modules ──
const md = await rpc.modules()
check('modules 数会话文件（只算 .json）', md.session.files === 2, String(md.session.files))
check('modules 数遥测行数', md.telemetry.events === 3, String(md.telemetry.events))
check('modules 数 mcp 服务器', md.mcp.servers === 2, String(md.mcp.servers))
check('modules 报 hooks 已配置', md.hooks.enabled === true)
check('modules 用注入的 handler 数', md.commands.count === 130, String(md.commands.count))
check('modules 如实报引擎是 dsh（不是当年的 inlined）', md.engine === 'dsh', String(md.engine))

rmSync(ROOT, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '环境清单 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
