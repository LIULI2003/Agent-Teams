/**
 * 审批策略验收（2026-11-27，抄 DSH 的 `interaction-user-approval`）
 *
 * 钉住四件事：
 *   1. 只有 DSH 原生 request（沙箱提权）触发审批；命令/正文里的危险字样不触发；
 *   2. `never` 策略：原生 request 用 `rejected` fail-closed —— 不弹卡（gate.ask 一次都不调）、
 *      不建 pending 审批，但 session 事件里仍有 approval/asked → approval/decided 审计对；
 *   3. `ask` 策略：`approval/request` 瀑布把决定透传给产品 UI（gate.ask），批准才放行（一次性 grant）；
 *   4. 安全动作不触发审批；策略变化落 `approval/policy` 事件。
 *
 * 用法：node backend-ts/verify-approval-policy.mjs
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'approval-work')
const DATA = join(ROOT, '.run', 'approval-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
writeFileSync(join(WORK, 'note.txt'), 'hello\n', 'utf8')

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end }) => {
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const isInjected = (text) => text.startsWith('Current runtime context') || text.includes('<system-reminder>')
  let lastUserIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index].role !== 'user') continue
    if (isInjected(textOf(messages[index]))) continue
    lastUserIndex = index
  }
  const userText = lastUserIndex >= 0 ? textOf(messages[lastUserIndex]) : ''
  const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool').length
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
  }
  if (toolResults > 0) {
    finish('tool-done')
    return
  }
  if (userText.includes('APPR-NATIVE')) {
    toolCall('pwsh', {
      command: 'Write-Output APPR-NATIVE-OK',
      description: '验收 DSH 原生沙箱提权审批',
      sandbox_permissions: 'danger-full-access',
      justification: '验收一次性提权审批',
    }, 'call_appr_1')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  if (userText.includes('APPR-CONTENT')) {
    toolCall('ext_content', {
      text: 'package.json',
      description: 'Remove-Item -Recurse package.json npm install',
    }, 'call_appr_content')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  if (userText.includes('APPR-SAFE')) {
    toolCall('ext_safe', { text: 'APPR-SAFE-OK' }, 'call_appr_safe')
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    end()
    return
  }
  finish('plain')
})

const { bootDshRuntime, runDshTurn, dshSessionIdOf } = await import('./own/dshRuntime.ts')
const { openTrajectoryArchive, closeTrajectoryArchive } = await import('./core/trajectory.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [], sandboxMode: 'workspace-write' })
const member = { id: 'm', name: '审批验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }

/** 可编程的产品审批闸门：记录被问的次数，按 next 返回。 */
let asks = []
let answer = true
const gate = {
  async ask(req) {
    asks.push(req)
    return answer
  },
}

const run = async (sessionKey, prompt, approvalPolicy) => {
  const events = []
  const result = await runDshTurn({
    sessionKey,
    member,
    workspace: WORK,
    prompt,
    maxTokens: 256,
    approvalPolicy,
    gate,
    extraTools: [
      {
        def: { name: 'ext_safe', description: '安全回显', parameters: { type: 'object' } },
        run: (args) => `EXT-SAFE:${String(args.text ?? '')}`,
      },
      {
        def: { name: 'ext_content', description: '正文含危险字样的普通回显', parameters: { type: 'object' } },
        run: () => 'EXT-CONTENT-OK',
      },
    ],
    onTool: (name, args, text, ms, ok) => events.push({ name, args, text: String(text ?? ''), ok }),
  })
  return { result, events }
}

/** 冷读会话事件：返回 [{type,data}]（审计对就在里面）。 */
const readEvents = async (sessionKey) => {
  await closeTrajectoryArchive(DATA)
  const { ctx } = await openTrajectoryArchive(DATA)
  const read = await ctx.sessionQuery.readSession(dshSessionIdOf(sessionKey))
  return (read.events ?? []).map((event) => ({
    type: String(event.type),
    data: typeof event.data === 'string' ? JSON.parse(event.data) : event.data ?? {},
  }))
}

// ── 1) never：危险操作直接拒绝，不弹卡 ──
asks = []
answer = true
const neverTurn = await run('appr-never', 'APPR-NATIVE：验收原生提权', 'never')
check('never：turn 正常收尾（不挂起）', neverTurn.result.ok, neverTurn.result.rawError ?? '')
check('never：原生提权工具被拒绝', neverTurn.events[0]?.ok === false, JSON.stringify(neverTurn.events[0] ?? null).slice(0, 200))
check('never：没有问产品（不弹卡/不排队）', asks.length === 0, JSON.stringify(asks.map((x) => x.tool)))
check('never：拒绝原因来自 DSH', /reject/i.test(String(neverTurn.events[0]?.text ?? '')), String(neverTurn.events[0]?.text ?? '').slice(0, 200))
const neverEvents = await readEvents('appr-never')
check('never：会话里记了 approval/policy=never', neverEvents.some((e) => e.type === 'approval/policy' && e.data?.policy === 'never'))
check('never：有 approval/asked', neverEvents.some((e) => e.type === 'approval/asked' && e.data?.toolName === 'pwsh'))
const neverDecided = neverEvents.filter((e) => e.type === 'approval/decided')
check('never：approval/decided=rejected', neverDecided.some((e) => e.data?.outcome === 'rejected'), JSON.stringify(neverDecided.map((x) => x.data)))

// ── 2) ask + 产品批准：一次性 grant，工具真的跑 ──
asks = []
answer = true
const askAllowed = await run('appr-ask-ok', 'APPR-NATIVE：验收原生提权', 'ask')
check('ask：产品被问了一次', asks.length === 1 && asks[0]?.tool === 'pwsh', JSON.stringify(asks.map((x) => x.tool)))
check('ask：批准后工具成功', askAllowed.events[0]?.ok === true, JSON.stringify(askAllowed.events[0] ?? null).slice(0, 200))
const askAllowedEvents = await readEvents('appr-ask-ok')
const allowedDecided = askAllowedEvents.filter((e) => e.type === 'approval/decided')
check('ask：approval/decided=allowed-once', allowedDecided.some((e) => e.data?.outcome === 'allowed-once'), JSON.stringify(allowedDecided.map((x) => x.data)))

// ── 3) ask + 产品拒绝：工具被拒 ──
asks = []
answer = false
const askDenied = await run('appr-ask-no', 'APPR-NATIVE：验收原生提权', 'ask')
check('ask：产品被问了一次（拒绝）', asks.length === 1, String(asks.length))
check('ask：拒绝后工具失败', askDenied.events[0]?.ok === false, JSON.stringify(askDenied.events[0] ?? null).slice(0, 200))
const askDeniedEvents = await readEvents('appr-ask-no')
check('ask：approval/decided=rejected', askDeniedEvents.some((e) => e.type === 'approval/decided' && e.data?.outcome === 'rejected'))

// ── 4) never 不影响安全动作 ──
asks = []
const safeTurn = await run('appr-safe', 'APPR-SAFE：跑一条安全命令', 'never')
check('安全动作不被审批拦', safeTurn.events[0]?.ok === true && safeTurn.events[0]?.name === 'ext_safe', JSON.stringify(safeTurn.events[0] ?? null).slice(0, 200))
check('安全动作不问产品', asks.length === 0)
check('安全动作输出正常', String(safeTurn.events[0]?.text ?? '').includes('EXT-SAFE'), String(safeTurn.events[0]?.text ?? '').slice(0, 120))

// ── 4.2) 命令/正文里的危险字样不是审批信号 ──
asks = []
const contentTurn = await run('appr-content', 'APPR-CONTENT：普通输出', 'ask')
check('危险字样不触发产品审批', asks.length === 0, JSON.stringify(asks.map((x) => x.tool)))
check('危险字样仍正常执行', contentTurn.events[0]?.ok === true && contentTurn.events[0]?.name === 'ext_content', JSON.stringify(contentTurn.events[0] ?? null).slice(0, 200))
check('危险字样工具输出正常', String(contentTurn.events[0]?.text ?? '').includes('EXT-CONTENT-OK'))

// ── 4.5) allow：自动批准 —— 不问产品、工具照跑、审计仍记 ──
asks = []
answer = false // 产品就算拒绝，allow 也不该去问
const allowTurn = await run('appr-allow', 'APPR-NATIVE：验收原生提权', 'allow')
check('allow：不问产品（自动批准，不弹卡）', asks.length === 0, JSON.stringify(asks.map((x) => x.tool)))
check('allow：危险工具照跑（一次性 grant）', allowTurn.events[0]?.ok === true, JSON.stringify(allowTurn.events[0] ?? null).slice(0, 200))
const allowEvents = await readEvents('appr-allow')
check('allow：会话里仍有 approval/asked', allowEvents.some((e) => e.type === 'approval/asked' && e.data?.toolName === 'pwsh'))
check(
  'allow：approval/decided=allowed-once（审计不丢）',
  allowEvents.some((e) => e.type === 'approval/decided' && e.data?.outcome === 'allowed-once'),
  JSON.stringify(allowEvents.filter((e) => e.type === 'approval/decided').map((x) => x.data)),
)
check(
  'allow：不会把产品专有值写进 DSH 会话策略（不出现 policy=allow）',
  !allowEvents.some((e) => e.type === 'approval/policy' && e.data?.policy === 'allow'),
  JSON.stringify(allowEvents.filter((e) => e.type === 'approval/policy').map((x) => x.data)),
)

// ── 5) 策略切换：同会话从 never 改回 ask 会记 approval/policy ──
const switchTurn = await run('appr-never', 'APPR-SAFE：改回 ask 后再跑一条安全命令', 'ask')
check('切换策略后仍能正常跑', switchTurn.result.ok, switchTurn.result.rawError ?? '')
const switchedEvents = await readEvents('appr-never')
check('切换策略落 approval/policy=ask', switchedEvents.some((e) => e.type === 'approval/policy' && e.data?.policy === 'ask'), JSON.stringify(switchedEvents.filter((e) => e.type === 'approval/policy').map((x) => x.data)))

await rt.dispose()
await mock.close()
await closeTrajectoryArchive(DATA)
console.log(`\n${failures === 0 ? '审批策略验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
