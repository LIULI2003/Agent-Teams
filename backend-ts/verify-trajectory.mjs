/**
 * 会话轨迹验收（2026-11-27，对齐 DSH 的「事件溯源 + session-query 冷读」）
 *
 * 真引擎跑两轮：第一轮 read 一个存在的文件（成功），第二轮 read 一个不存在的文件（失败）。
 * 然后**关掉运行时**，只用 core/trajectory.ts 冷读落盘的 JSONL，断言：
 *   · 会话列表带 cwd / 轮次 / 工具计数 / 预览
 *   · 轨迹归一化出 2 轮、用户步骤、工具步骤（成功 + 失败）、用量
 *   · 历史搜索命中工具结果里的标记
 *   · 非法 / 不存在的会话 id 被拒绝
 *
 * 这是「回放」的数据面验收：界面之后只负责渲染这份结构。
 *
 * 用法：node backend-ts/verify-trajectory.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startMockLlm } from './verify-lib/mock-llm.mjs'

const ROOT = resolve(process.cwd())
const WORK = join(ROOT, '.run', 'trajectory-work')
const DATA = join(ROOT, '.run', 'trajectory-sessions')
for (const dir of [WORK, DATA]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
const MARKER = 'TRAJ-MARKER-ABC-123'
writeFileSync(join(WORK, 'note.txt'), `hello\n${MARKER}\nbye\n`, 'utf8')

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const mock = await startMockLlm(async ({ messages, toolCall, send, end }) => {
  // 只看**最后一条真人消息**：DSH 会在用户消息后面再插一条运行时上下文（也是 user 角色），
  // 而且第二轮历史里还有 TRAJ-FIRST —— 整段拼接或取最后一条都会认错分支。
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const isInjected = (text) => text.startsWith('Current runtime context') || text.includes('<system-reminder>')
  let lastUserIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== 'user') continue
    if (isInjected(textOf(message))) continue
    lastUserIndex = index
  }
  const userText = lastUserIndex >= 0 ? textOf(messages[lastUserIndex]) : ''
  // 工具结果只数**这一轮**的：跨轮累加会让第二轮的 mock 以为工具已经调过了
  const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool').length
  const finish = (text) => {
    send({ choices: [{ index: 0, delta: { content: text } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  if (userText.includes('TRAJ-FIRST')) {
    if (toolResults === 0) toolCall('read', { file_path: join(WORK, 'note.txt') }, 'call_traj_1')
    else finish('第一轮完成：读到标记')
  } else if (userText.includes('TRAJ-SECOND')) {
    if (toolResults === 0) toolCall('read', { file_path: join(WORK, 'not-here.txt') }, 'call_traj_2')
    else finish('第二轮完成：文件不存在')
  } else {
    finish('plain')
  }
  send({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 5 } })
  end()
})

const { bootDshRuntime, runDshTurn, dshSessionIdOf } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: DATA, features: [] })
const sessionKey = `traj|w|cold|${Date.now()}`
const member = { id: 'm', name: '轨迹验收', model: 'mock', baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k', thinking: 'off' }
const first = await runDshTurn({ sessionKey, member, workspace: WORK, prompt: 'TRAJ-FIRST 读文件', maxTokens: 256 })
const second = await runDshTurn({ sessionKey, member, workspace: WORK, prompt: 'TRAJ-SECOND 读不存在的文件', maxTokens: 256 })
check('第一轮真引擎跑通', first.ok, first.rawError ?? '')
check('第二轮真引擎跑通', second.ok, second.rawError ?? '')
await rt.dispose()
await mock.close()

const {
  closeTrajectoryArchive,
  exportTrajectory,
  listTrajectorySessions,
  normalizeTrajectory,
  openTrajectoryArchive,
  readTrajectory,
  searchTrajectory,
} = await import('./core/trajectory.ts')

const sessionId = dshSessionIdOf(sessionKey)
check('会话 id 是 24 位 sha1（at- 前缀）', /^at-[0-9a-f]{24}$/.test(sessionId), sessionId)

/** 等落盘：dispose 之后 generation 可能还在写，最多等 5s。 */
async function waitListed() {
  for (let i = 0; i < 20; i += 1) {
    await closeTrajectoryArchive(DATA)
    const listed = await listTrajectorySessions({ root: DATA, cwd: WORK })
    if (listed.sessions.some((s) => s.id === sessionId)) return listed
    await new Promise((r) => setTimeout(r, 250))
  }
  return listTrajectorySessions({ root: DATA, cwd: WORK })
}

check('会话日志已落盘（.jsonl.zstd）', existsSync(DATA) && readdirSync(DATA, { recursive: true }).some((f) => String(f).endsWith('.jsonl.zstd')))

const listed = await waitListed()
const summary = listed.sessions.find((s) => s.id === sessionId)
check('列表能按工作区找到会话', Boolean(summary), JSON.stringify(listed.sessions.map((s) => ({ id: s.id, cwd: s.cwd }))))
if (summary) {
  check('列表 cwd 是工作区', summary.cwd === WORK, summary.cwd)
  check('列表轮次 = 2', summary.turns === 2, String(summary.turns))
  check('列表工具调用 >= 2', summary.toolCalls >= 2, String(summary.toolCalls))
  check('列表工具失败 >= 1', summary.toolErrors >= 1, String(summary.toolErrors))
  check('列表预览取到用户正文', summary.preview.includes('TRAJ-FIRST'), summary.preview)
  check('列表输出 token > 0', summary.outputTokens > 0, String(summary.outputTokens))
  check('列表标出模型名', summary.model === 'mock', summary.model)
}

const other = await listTrajectorySessions({ root: DATA, cwd: join(WORK, 'nope') })
check('工作区过滤排除别的 cwd', other.sessions.length === 0, JSON.stringify(other.sessions.map((s) => s.cwd)))

const trajectory = await readTrajectory(sessionId, { root: DATA })
check('轨迹轮次 = 2', trajectory.turns.length === 2, String(trajectory.turns.length))
check('轨迹统计事件数 > 0', trajectory.stats.eventCount > 0, String(trajectory.stats.eventCount))
check('轨迹统计步骤数 > 0', trajectory.stats.steps > 0, String(trajectory.stats.steps))
check('轨迹统计工具调用 >= 2', trajectory.stats.toolCalls >= 2, String(trajectory.stats.toolCalls))
check('轨迹统计工具失败 >= 1', trajectory.stats.toolErrors >= 1, String(trajectory.stats.toolErrors))
check('轨迹统计输出 token > 0', trajectory.stats.outputTokens > 0, String(trajectory.stats.outputTokens))
check('轨迹有时长', trajectory.stats.durationMs >= 0, String(trajectory.stats.durationMs))

const allSteps = [...trajectory.prelude, ...trajectory.turns.flatMap((turn) => turn.steps)]
const userSteps = allSteps.filter((s) => s.kind === 'user')
const toolSteps = allSteps.filter((s) => s.kind === 'tool')
const assistantSteps = allSteps.filter((s) => s.kind === 'assistant')
check('轨迹里有用户步骤', userSteps.length >= 2, String(userSteps.length))
check('用户步骤带正文', userSteps.some((s) => String(s.text ?? '').includes('TRAJ-FIRST')), JSON.stringify(userSteps.map((s) => s.text?.slice(0, 30))))
check('轨迹里有工具步骤', toolSteps.length >= 2, String(toolSteps.length))
check('工具步骤带名字与参数', toolSteps.every((s) => s.name === 'read' && String(s.args ?? '').includes('note.txt') === (s.callId === 'call_traj_1')), JSON.stringify(toolSteps.map((s) => ({ name: s.name, args: s.args?.slice(0, 60), callId: s.callId }))))
check('成功工具返回标记', String(toolSteps.find((s) => s.callId === 'call_traj_1')?.result ?? '').includes(MARKER), JSON.stringify(toolSteps.find((s) => s.callId === 'call_traj_1')?.result ?? '').slice(0, 160))
check('成功工具 isError=false', toolSteps.find((s) => s.callId === 'call_traj_1')?.isError === false)
check('失败工具 isError=true', toolSteps.find((s) => s.callId === 'call_traj_2')?.isError === true, JSON.stringify(toolSteps.find((s) => s.callId === 'call_traj_2') ?? null).slice(0, 200))
check('失败工具也有返回正文', String(toolSteps.find((s) => s.callId === 'call_traj_2')?.result ?? '').length > 0)
check('工具步骤有耗时', toolSteps.every((s) => typeof s.ms === 'number'), JSON.stringify(toolSteps.map((s) => s.ms)))
check('轨迹里有助手步骤', assistantSteps.length >= 1, String(assistantSteps.length))
check('助手步骤带用量', assistantSteps.some((s) => Number(s.usage?.output) > 0), JSON.stringify(assistantSteps.map((s) => s.usage)))
check('两轮都收尾（有 reason）', trajectory.turns.every((turn) => typeof turn.reason === 'string' && turn.reason.length > 0), JSON.stringify(trajectory.turns.map((t) => t.reason)))

const hit = await searchTrajectory(MARKER, { root: DATA, cwd: WORK })
check('搜索命中会话', hit.hits.some((h) => h.id === sessionId), JSON.stringify(hit.hits.map((h) => h.id)))
const match = hit.hits.find((h) => h.id === sessionId)?.matches?.[0]
check('搜索片段带上下文', Boolean(match) && match.snippet.includes(MARKER), JSON.stringify(match ?? null))
const miss = await searchTrajectory('no-such-token-zzz-999', { root: DATA, cwd: WORK })
check('搜不到时返回空', miss.hits.length === 0, JSON.stringify(miss.hits.map((h) => h.id)))

// ── SQLite FTS5 检索后端（2026-11-27）：长记忆检索走 DSH 的索引，不再逐会话扫描 ──
{
  const archive = await openTrajectoryArchive(DATA)
  check('归档挂上了 SQLite FTS 检索后端', archive.fts === true)
  check('FTS 索引文件已生成', existsSync(join(DATA, 'session-query.sqlite')), join(DATA, 'session-query.sqlite'))
}

// ── 审计导出（2026-11-27，DSH session-log-export 的 formatSessionMarkdown / serializeSessionLog）──
{
  const outDir = join(DATA, 'exports')
  const exported = await exportTrajectory(sessionId, { root: DATA, outDir })
  check('导出 Markdown 文件存在', existsSync(exported.markdownPath), exported.markdownPath)
  check('导出 JSONL 文件存在', existsSync(exported.jsonlPath), exported.jsonlPath)
  const markdown = existsSync(exported.markdownPath) ? readFileSync(exported.markdownPath, 'utf8') : ''
  check('Markdown 含用户正文', markdown.includes('TRAJ-FIRST'), markdown.slice(0, 160))
  check('Markdown 含工具返回标记', markdown.includes(MARKER), markdown.slice(0, 200))
  const jsonl = existsSync(exported.jsonlPath) ? readFileSync(exported.jsonlPath, 'utf8').trim().split('\n') : []
  let header = null
  try {
    header = JSON.parse(jsonl[0] ?? '{}')
  } catch {
    header = null
  }
  check('JSONL 首行是 session 头', header?.type === 'session' && header?.id === sessionId, JSON.stringify(header).slice(0, 160))
  check('JSONL 事件数一致', jsonl.length === exported.events + 1, `${jsonl.length} vs ${exported.events + 1}`)
}

let badId = ''
try {
  await readTrajectory('../evil', { root: DATA })
} catch (error) {
  badId = String(error?.message ?? error)
}
check('非法会话 id 被拒绝', badId.includes('不合法'), badId)
let missing = ''
try {
  await readTrajectory('at-000000000000000000000000', { root: DATA })
} catch (error) {
  missing = String(error?.message ?? error)
}
check('不存在的会话报错可读', missing.includes('找不到会话'), missing)

// ── 审批事件归一化（2026-11-27）：approval/asked + approval/decided → 一条可读步骤 ──
{
  const fixture = normalizeTrajectory({ header: { id: 'at-approval-fixture' } }, [
    { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
    { type: 'approval/asked', seq: 1, time: 1100, data: { id: 'ap-1', toolName: 'pwsh', reason: '危险操作' } },
    { type: 'approval/decided', seq: 2, time: 1600, data: { id: 'ap-1', outcome: 'rejected' } },
    { type: 'approval/policy', seq: 3, time: 1700, data: { policy: 'never' } },
    { type: 'turn/end', seq: 4, time: 1800, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const steps = fixture.turns.flatMap((turn) => turn.steps)
  const asked = steps.find((step) => step.type === 'approval/asked')
  const policy = steps.find((step) => step.type === 'approval/policy')
  check('审批事件归一化成 approval 步骤', steps.filter((step) => step.kind === 'approval').length === 2, JSON.stringify(steps.map((s) => s.type)))
  check('审批结果回填到同一步骤', asked?.approvalOutcome === 'rejected' && asked?.isError === true, JSON.stringify(asked ?? null).slice(0, 200))
  check('审批耗时 = asked → decided', asked?.ms === 500, String(asked?.ms))
  check('审批策略事件可读', policy?.policy === 'never' && String(policy?.text ?? '').includes('never'), JSON.stringify(policy ?? null).slice(0, 160))
  check('轨迹统计审批数/拒绝数', fixture.stats.approvals === 1 && fixture.stats.approvalRejections === 1, JSON.stringify({ a: fixture.stats.approvals, r: fixture.stats.approvalRejections }))
}

await closeTrajectoryArchive(DATA)
console.log(`\n${failures === 0 ? '会话轨迹验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
