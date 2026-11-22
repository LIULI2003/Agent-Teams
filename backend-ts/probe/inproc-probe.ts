/**
 * 同进程（in-process）探针：不 spawn dsh 子进程，直接在本进程里 boot harness。
 *
 * 目的：验证三件事
 *   ① 能不能在 Node 进程内 boot 一个只含 base bundle 的 profile（没有 headless runner）
 *   ② 能不能拿到 agents 服务、自己创建 Agent、驱动一轮
 *   ③ 能不能订阅 `agent/assistant-stream` 拿到 token 级增量（真流式）
 *
 * 跑法：
 *   node --expose-internals --experimental-strip-types inproc-probe.ts
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homeFor } from '../core/dsh_home.ts'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')
// 与 inproc.ts 一致：同进程引擎用独立 home（见 dsh_home.ts 的说明）
const HOME = homeFor('inproc', ['inproc'])

const t0 = Date.now()
const log = (msg: string) => console.log(`[${String(Date.now() - t0).padStart(6)}ms] ${msg}`)

/** 造一个只含 base bundle 的 profile（没有 headless runner / sdk server） */
function ensureInprocProfile(): string {
  const dir = join(HOME, 'profiles', 'inproc')
  mkdirSync(dir, { recursive: true })
  const pkg = {
    name: 'dsh-profile-inproc',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8')
  const root = join(dir, 'cordis.yml')
  if (!existsSync(root)) {
    writeFileSync(root, '# in-process profile: base bundle only\n[]\n', 'utf8')
  }
  const patchFile = join(dir, 'cordis.patch.yml')
  if (!existsSync(patchFile)) writeFileSync(patchFile, '[]\n', 'utf8')
  return dir
}

const profileDir = ensureInprocProfile()
log(`profile 就绪: ${profileDir}`)

// 环境：harness 要求 DSH_HOME/TMP 等，且 native 插件要求 --expose-internals
process.env.DSH_HOME = HOME
process.env.TMP = join(HOME, 'tmp')
process.env.TEMP = process.env.TMP
mkdirSync(process.env.TMP, { recursive: true })

const appBootUrl = pathToFileURL(join(VENDOR, 'packages/boot/app-boot/lib/index.js')).href
const profileBootUrl = pathToFileURL(join(VENDOR, 'apps/cli/lib/profile-boot.js')).href

const { loadLayeredEnv } = (await import(appBootUrl)) as { loadLayeredEnv: (name: string) => unknown }
const { runProfile } = (await import(profileBootUrl)) as {
  runProfile: (opts: Record<string, unknown>) => Promise<{ ctx: any }>
}
log('已加载 harness 模块（import 完成）')

// 一条最小 patch：把模型路由指到我们的网关
const patch = join(ROOT, 'Release', 'data', 'dsh-ts', `inproc-${process.pid}.yml`)
mkdirSync(dirname(patch), { recursive: true })
writeFileSync(
  patch,
  [
    '- id: llm-pi-ai',
    "  name: '@deepseek-ai/dsh-llm-pi-ai'",
    '  config:',
    '    providers:',
    '      agentteams:',
    '        api: openai-completions',
    '        apiKeyEnv: AGENTTEAMS_DSH_KEY',
    "        baseURL: 'https://api.deepseek.com'",
    '        models:',
    "          - id: 'deepseek-v4-pro'",
    '            contextWindow: 262144',
    '            maxTokens: 800',
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    '    provider: agentteams',
    "    model: 'deepseek-v4-pro'",
    '',
  ].join('\n'),
  'utf8',
)

const bootStart = Date.now()
const { ctx } = await runProfile({
  environment: loadLayeredEnv('dsh'),
  profile: 'inproc',
  patchFiles: [patch],
  args: [],
})
log(`boot 完成，用时 ${Date.now() - bootStart}ms`)

const agents = ctx.get('agents')
const defaultModel = ctx.get('agentDefaultModel')
const sessions = ctx.get('sessions')
log(`服务: agents=${Boolean(agents)} defaultModel=${Boolean(defaultModel)} sessions=${Boolean(sessions)}`)

const selection = defaultModel.currentSelection()
log(`模型选择: ${JSON.stringify(selection)}`)

const { createUserMessage } = (await import(
  pathToFileURL(join(VENDOR, 'packages/llm/llm/lib/index.js')).href
)) as { createUserMessage: (v: unknown) => unknown }

// 订阅 token 级增量
const deltas: Array<{ at: number; text: string }> = []
let chunkFrames = 0
ctx.on('agent/assistant-stream', ({ frame }: { frame: Record<string, any> }) => {
  chunkFrames += 1
  if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta' && frame.chunk.text) {
    deltas.push({ at: Date.now() - t0, text: String(frame.chunk.text) })
  }
})
log('已订阅 agent/assistant-stream')

const sessionId = `inproc-${Date.now()}`
const created = await agents.create({
  sessionId,
  meta: { cwd: process.cwd() },
  agentOptions: { ...selection },
})
const agent = created.agent
await agent.whenIdle()
log('agent 创建完成')

const sendAt = Date.now()
agent.followup(
  createUserMessage({
    content: [{ type: 'text', text: '数到五，每个数字换行' }],
    source: { kind: 'user' },
  }),
)
await agent.whenIdle()
const doneAt = Date.now()
log(`一轮完成，耗时 ${doneAt - sendAt}ms，stream 帧 ${chunkFrames}，文本增量 ${deltas.length} 段`)

if (deltas.length) {
  log(`首段增量在 ${deltas[0].at}ms（发送后 ${deltas[0].at - (sendAt - t0)}ms）：${JSON.stringify(deltas[0].text)}`)
  log(`前 8 段: ${deltas.slice(0, 8).map((d) => JSON.stringify(d.text)).join(' ')}`)
  log(`拼起来: ${JSON.stringify(deltas.map((d) => d.text).join(''))}`)
} else {
  log('没有收到 token 增量 —— 说明这个 profile 下也没有流式发布')
}

// 读最终文本（从 session 事件里拿）
const messages = agent.session.events?.filter?.((e: any) => e.type === 'assistant/message') ?? []
log(`assistant/message 事件数: ${messages.length}`)
if (sessions?.flush) await sessions.flush(agent.session)
log('完成')
process.exit(0)
