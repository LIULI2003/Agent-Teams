/**
 * 产品级对跑：真正起 server.ts，通过 /cmd send 走 DSH 引擎（2026-11-24 起唯一通道）。
 *
 * 做法（不碰真实库、不花钱）：
 *   1. 复制 Release/data/agentteams.db 到 .run/（连同 wal/shm），把成员的 base_url 改成假网关
 *   2. 起本地假网关（永远回一句正文）
 *   3. 起 server.ts，POST /cmd {cmd:'send', chatOnly:true}
 *   4. 比较 replies.ok / 文本 / 耗时，并检查 server 是否还在
 *
 * 用法：node backend-ts/verify-dsh-server-e2e.mjs
 */
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'e2e-dsh')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

const REPLY = '对跑完成。'
const TOOL_FILE = 'dsh-server-e2e.txt'
const TOOL_CONTENT = 'server-e2e-tool-ok'
const CHAT_TOOL_PATH = join(ROOT, 'Release', 'data', 'chat', TOOL_FILE)
rmSync(CHAT_TOOL_PATH, { force: true })
/** 所有请求里的文本（用于断言"聊天成员知道自己是谁"） */
let promptText = ''
const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end }) => {
  promptText += '\n' + messages.map((m) => String(m.content ?? '')).join('\n')
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .filter((t) => !t.includes('<system-reminder>') && !t.includes('skill catalog'))
    .join('\n')

  const names = tools.map((t) => t?.function?.name)
  const call = (name, args, id) => {
    toolCall(name, args, id)
    send({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 8 } })
  }
  if (!hasToolResult && userText.includes('ZZASKUSERZZ') && names.includes('ask_user_question')) {
    call(
      'ask_user_question',
      { questions: [{ id: 'q1', question: '是否继续？', options: [{ label: '是' }, { label: '否' }] }] },
      'call_e2e_ask_1',
    )
  } else if (!hasToolResult && userText.includes('ZZBOARDZZ') && names.includes('board_publish')) {
    call(
      'board_publish',
      { title: 'E2E 任务板', detail: '验证 DSH 团队工具', deliverable: [], deps: [], touch_paths: [] },
      'call_e2e_board_1',
    )
  } else if (!hasToolResult && names.includes('write')) {
    call('write', { file_path: TOOL_FILE, content: TOOL_CONTENT }, 'call_e2e_1')
  } else {
    send({ choices: [{ index: 0, delta: { content: REPLY } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } })
  }
  end()
})
const MOCK_PORT = mock.port

const SRC_DB = join(ROOT, 'Release', 'data', 'agentteams.db')
if (!existsSync(SRC_DB)) {
  console.log('找不到 Release/data/agentteams.db，跳过产品级对跑')
await mock.close()
  process.exit(2)
}

const GID = String(process.env.AT_E2E_GID ?? '01a1a29b0cfbe7ab5bd5')
const results = []
// 2026-11-24：own / inproc / headless 三条通道已删，场景只剩 DSH。
// 每个场景仍用不同端口 + 独立库副本，测的是权限 / 团队工具 / 并发 / 问答桥。
const scenarios = [
  { name: 'dsh', perm: 'workspace-write', expectTool: true, port: 47961 },
  // 不设任何引擎环境变量：验证默认（也是唯一）路径就是 DSH runtime
  { name: 'dsh-default', perm: 'workspace-write', expectTool: true, port: 47967 },
  // 只读权限：DSH 侧应在工具层摘掉 write，模型只拿到读工具；文件不能落盘
  { name: 'dsh-ro', perm: 'read-only', expectTool: false, port: 47963 },
  // 团队任务：work 组 + Parallel 模式 → callMember(team=true) → extraTools 里应含 board_publish
  { name: 'dsh-team', perm: 'workspace-write', expectTool: false, port: 47964, team: true, checkBoard: true },
  // 多成员并发：5 个成员同时跑 DSH，各自独立 provider/session，不能互相串配置
  { name: 'dsh-multi', perm: 'workspace-write', expectTool: false, port: 47965, gid: 'f314338a5a7b4bce8b9a11013fa7b3d4', multi: true },
  // ask_user：server 端桥到 pending_questions，测试在请求挂起时回答
  { name: 'dsh-ask', perm: 'workspace-write', expectTool: false, port: 47966, ask: true },
]
const only = process.argv[2]
const selectedScenarios = only ? scenarios.filter((s) => s.name === only) : scenarios
const TEAM_WS = join(RUN, 'team-workspace')
mkdirSync(TEAM_WS, { recursive: true })

for (const scenario of selectedScenarios) {
  const { name, perm, expectTool, port } = scenario
  const gid = scenario.gid ?? GID
  const dbPath = join(RUN, `agentteams-${name}.db`)
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(SRC_DB + suffix)) copyFileSync(SRC_DB + suffix, dbPath + suffix)
  }
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE agents SET base_url=?1, model=?2').run(`http://127.0.0.1:${MOCK_PORT}`, 'mock-model')
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)').run(`perm.${gid}`, perm)
  if (scenario.team) {
    const row = db.prepare('SELECT agent_id FROM group_agents WHERE group_id=?1 ORDER BY agent_id LIMIT 1').get(gid)
    if (!row) throw new Error('测试组没有成员')
    db.prepare('DELETE FROM group_agents WHERE group_id=?1 AND agent_id<>?2').run(gid, row.agent_id)
    db.prepare("UPDATE groups SET kind='work', mode='Parallel', workspace_path=?1, host_agent_id=?2 WHERE id=?3").run(TEAM_WS, row.agent_id, gid)
  }
  db.close()

  const log = []
  const logPath = join(RUN, `${name}-server.log`)
  const child = spawn(process.execPath, ['--expose-internals', '--experimental-strip-types', join(ROOT, 'backend-ts', 'server.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      AT_ROOT: ROOT,
      AT_DB: dbPath,
      AT_TS_PORT: String(port),
      AT_DSH_SESSIONS: join(RUN, `sessions-${name}`),
      AT_CONV_DIR: join(RUN, 'conv'),
      AT_DSH_ASK_TIMEOUT_MS: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => {
    const text = String(d)
    log.push(`[out] ${text.slice(0, 300)}`)
    appendFileSync(logPath, text)
  })
  child.stderr.on('data', (d) => {
    const text = String(d)
    log.push(`[err] ${text.slice(0, 300)}`)
    appendFileSync(logPath, text)
  })

  const ok = await waitHealth(port, 30000)
  if (!ok) {
    results.push({ name, engine: 'dsh', perm, expectTool, ok: false, error: 'server 没起来', log: log.slice(-8).join('') })
    killTree(child)
    continue
  }

  if (!expectTool) rmSync(CHAT_TOOL_PATH, { force: true })
  const started = Date.now()
  let payload
  let askAnswered = false
  try {
    const requestBody = {
      cmd: 'send',
      groupId: gid,
      text: scenario.team
        ? '请把一张任务发布到任务板：E2E 任务板 ZZBOARDZZ'
        : scenario.ask
          ? 'ZZASKUSERZZ：需要用户确认是否继续'
          : '请回复一句对跑结果 ZZWRITEZZ',
      ...(scenario.team ? {} : { chatOnly: true }),
    }
    const pending = postJson(port, requestBody)
    if (scenario.ask) {
      let question
      for (let i = 0; i < 60; i += 1) {
        const list = await postJson(port, { cmd: 'questionList', groupId: gid, status: 'pending' })
        question = (list?.value?.items ?? []).find((item) => String(item.question ?? '').includes('是否继续'))
        if (question) break
        await new Promise((r) => setTimeout(r, 200))
      }
      if (question) {
        await postJson(port, { cmd: 'questionAnswer', groupId: gid, questionId: question.id, answer: '是', by: '用户' })
        askAnswered = true
      }
    }
    payload = await pending
  } catch (error) {
    results.push({ name, engine: 'dsh', perm, expectTool, ok: false, error: String(error?.message ?? error), log: log.slice(-8).join('') })
    killTree(child)
    continue
  }
  const elapsed = Date.now() - started
  const replies = Array.isArray(payload?.value?.replies) ? payload.value.replies : []
  const reply = replies[0]
  const serverLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  const wroteFile = existsSync(CHAT_TOOL_PATH)
  const fileContent = wroteFile ? readFileSync(CHAT_TOOL_PATH, 'utf8') : ''
  const traceLine = serverLog.split(/\r?\n/).filter((l) => l.includes('dsh-runtime')).slice(-1)[0] ?? ''
  results.push({
    name,
    engine: 'dsh',
    perm,
    expectTool,
    askAnswered,
    ok: payload?.ok === true && reply?.ok === true,
    text: String(reply?.text ?? ''),
    replyCount: replies.length,
    replyOks: replies.filter((r) => r?.ok === true).length,
    channel: String(reply?.channel ?? ''),
    elapsedMs: elapsed,
    wroteFile,
    fileContent,
    error: payload?.ok === true ? '' : JSON.stringify(payload?.error ?? payload).slice(0, 300),
    traceLine,
  })
  killTree(child)
  if (scenario.checkBoard) {
    await new Promise((r) => setTimeout(r, 700))
    try {
      const checkDb = new DatabaseSync(dbPath, { readOnly: true })
      // 产品 2026-11-05 收敛后：看板任务唯一真相 = tickets 表
      const row = checkDb.prepare("SELECT COUNT(*) AS c FROM tickets WHERE gid=?1 AND title LIKE '%E2E 任务板%'").get(gid)
      checkDb.close()
      results[results.length - 1].boardTasks = Number(row?.c ?? 0)
      results[results.length - 1].teamLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
    } catch (error) {
      results[results.length - 1].boardTasks = -1
      results[results.length - 1].boardError = String(error?.message ?? error)
    }
  }
}

const table = results.map((r) => ({
  场景: r.name,
  引擎: r.engine,
  权限: r.perm,
  ok: r.ok,
  文本: String(r.text ?? '').slice(0, 30),
  渠道: r.channel ?? '',
  耗时ms: r.elapsedMs ?? '',
  回复数: r.replyCount ?? '',
  轨迹: String(r.traceLine ?? '').slice(0, 100),
  任务板: r.boardTasks ?? '',
  备注: String(r.error ?? '').slice(0, 120),
}))
console.log(table)

let failed = 0
for (const r of results) {
  if (!r.ok) failed += 1
}
const dsh = results.find((r) => r.name === 'dsh')
const dshDefault = results.find((r) => r.name === 'dsh-default')
const dshRo = results.find((r) => r.name === 'dsh-ro')
const dshTeam = results.find((r) => r.name === 'dsh-team')
const dshMulti = results.find((r) => r.name === 'dsh-multi')
const dshAsk = results.find((r) => r.name === 'dsh-ask')
const dshServerLog = existsSync(join(RUN, 'dsh-server.log')) ? readFileSync(join(RUN, 'dsh-server.log'), 'utf8') : ''
const checks = [
  ['dsh 引擎回复 ok', dsh?.ok === true],
  ['默认（不设引擎环境变量）走 dsh-runtime', dshDefault?.ok === true && String(dshDefault?.traceLine ?? '').includes('dsh-runtime')],
  // 2026-11-25 产品决策：聊天页签一律只读。场景里故意把会话权限设成
  // workspace-write，验证它仍然写不出文件、也拿不到 write 工具。
  ['聊天页签即使权限=workspace-write 也不写文件', dshDefault?.wroteFile !== true],
  ['聊天页签没有 write 工具（服务端无 dsh-tool 轨迹）', !dshServerLog.includes('[trace] dsh-tool')],
  ['只读权限 dsh 回复 ok', dshRo?.ok === true],
  ['回复包含模型正文', String(dsh?.text ?? '').includes(REPLY.slice(0, 2))],
  ['显式只读权限下也没有写出文件', dshRo?.wroteFile !== true],
  ['dsh 服务端轨迹命中 dsh-runtime', String(dsh?.traceLine ?? '').includes('dsh-runtime')],
  ['团队任务 dsh 回复 ok', dshTeam?.ok === true],
  ['团队任务真的调用了 board_publish', String(dshTeam?.teamLog ?? '').includes('board_publish ok=true')],
  ['团队任务在 tickets 落库', Number(dshTeam?.boardTasks ?? 0) >= 1],
  ['多成员并发 dsh 回复 ok', dshMulti?.ok === true],
  ['5 个成员都有回复且 ok', dshMulti?.replyCount === 5 && dshMulti?.replyOks === 5],
  // 2026-11-26：聊天页签不注入团队身份，但必须注入"你是谁"——否则模型会照着
  // system prompt 里的 "DeepSeek Harness" 全员自称 deepseek。
  ['聊天成员知道自己的名字/模型', promptText.includes('你在本会话中的名字是') && promptText.includes('mock-model')],
  ['明确 Harness 不是模型身份', promptText.includes('不是你的模型')],
  ['ask_user 问题被前端回答', dshAsk?.askAnswered === true],
  ['ask_user 轮次 ok', dshAsk?.ok === true],
]
console.log('')
for (const [name, pass] of checks) {
  console.log(pass ? `✓ ${name}` : `✗ ${name}`)
  if (!pass) failed += 1
}

await mock.close()
rmSync(CHAT_TOOL_PATH, { force: true })
console.log(`\n${failed === 0 ? '产品级对跑通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1

function waitHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolveP) => {
    const tick = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`)
        if (res.ok) return resolveP(true)
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) return resolveP(false)
      setTimeout(tick, 400)
    }
    tick()
  })
}

async function postJson(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return await res.json()
}

function killTree(child) {
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    try { child.kill() } catch { /* ignore */ }
  }
}
