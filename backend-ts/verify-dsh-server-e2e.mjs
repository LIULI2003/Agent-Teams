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
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(process.cwd())
// 2026-11-27：目录带 pid —— 同一台机器可能有并行会话在跑同一用例，
// 共用 .run/e2e-dsh 会互相 rmSync（EPERM）和抢库锁。
const RUN = join(ROOT, '.run', `e2e-dsh-${process.pid}`)
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

// 假 MCP server（stdio JSON-RPC）：给 dsh-mcp 场景验证"设置里的 MCP → DSH 工具"。
const MCP_SERVER = join(RUN, 'mcp-echo-server.mjs')
writeFileSync(
  MCP_SERVER,
  `import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1.0.0' } } })
  } else if (msg.method === 'notifications/initialized') {
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  } else if (msg.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'MCP-ECHO:' + String(msg.params?.arguments?.text ?? '') }] } })
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })
  }
})
`,
  'utf8',
)

const REPLY = '对跑完成。'
const TOOL_FILE = 'dsh-server-e2e.txt'
const TOOL_CONTENT = 'server-e2e-tool-ok'
const CHAT_TOOL_PATH = join(ROOT, 'Release', 'data', 'chat', TOOL_FILE)
rmSync(CHAT_TOOL_PATH, { force: true })
/** 所有请求里的文本（用于断言"聊天成员知道自己是谁"） */
let promptText = ''
/** MCP 场景：模型看到的 MCP 工具名 / MCP 返回给模型的正文 */
let mcpSeen = ''
let mcpResult = ''
const mock = await startMockLlm(({ messages, tools, hasToolResult, toolCall, send, end }) => {
  promptText += '\n' + messages.map((m) => String(m.content ?? '')).join('\n')
  const userText = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .filter((t) => !t.includes('<system-reminder>') && !t.includes('skill catalog'))
    .join('\n')

  const names = tools.map((t) => t?.function?.name)
  const mcpTool = names.find((n) => String(n).startsWith('mcp__'))
  if (mcpTool) mcpSeen = String(mcpTool)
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
  } else if (!hasToolResult && userText.includes('ZZMCPZZ') && mcpTool) {
    // 2026-11-27：MCP 工具由 DSH mcp-client 注册成全局工具，成员任务轮也要能拿到
    call(mcpTool, { text: 'e2e-mcp' }, 'call_e2e_mcp_1')
  } else if (!hasToolResult && names.includes('write')) {
    call('write', { file_path: TOOL_FILE, content: TOOL_CONTENT }, 'call_e2e_1')
  } else {
    if (userText.includes('ZZMCPZZ')) {
      const lastTool = [...messages].reverse().find((m) => m.role === 'tool')
      mcpResult = String(lastTool?.content ?? '')
    }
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
  // MCP（2026-11-27）：设置里配一个 stdio server → DSH boot 时挂 mcp-client →
  // 成员任务轮（MEMBER_TOOLS 白名单）也能看到并调用 mcp__demo__echo。
  { name: 'dsh-mcp', perm: 'workspace-write', expectTool: false, port: 47968, team: true, mcp: true },
  // MCP 热更新：先无 MCP 跑一轮（boot 完成），再 saveMcp 保存配置，下一轮必须自动重置运行时生效。
  { name: 'dsh-mcp-reload', perm: 'workspace-write', expectTool: false, port: 47969, team: true, mcpReload: true },
]
const only = process.argv[2]
const selectedScenarios = only ? scenarios.filter((s) => s.name === only) : scenarios
const TEAM_WS = join(RUN, 'team-workspace')
mkdirSync(TEAM_WS, { recursive: true })
/** live 流的第一帧快照（2026-11-26：delta 推送通道） */
let liveSnap = null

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
  // 其它场景清掉 MCP 配置，避免用户库里已有的 MCP 服务器拖慢/干扰
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)').run(
    'mcp_servers',
    scenario.mcp
      ? JSON.stringify([{ name: 'demo', command: process.execPath, args: [MCP_SERVER] }])
      : '[]',
  )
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

  // ★ 2026-11-26：/events 的 live 流（delta / reasoning / steps 的推送通道）。
  //   只验证"通道真的能开、快照字段对"，不跟实时输出抢时序（那部分由单测盯着）。
  if (name === 'dsh') {
    liveSnap = await readLiveSnapshot(port, gid)
  }

  // 2026-11-27：每个场景都从"交付物不存在"开始 —— 观察策略要求覆盖已存在文件前先 read，
  // 而这几个场景的假模型不会重读，留着上一场景的文件会让 write 直接失败。
  rmSync(CHAT_TOOL_PATH, { force: true })
  mcpSeen = ''
  mcpResult = ''
  // MCP 热更新场景：先跑一轮把运行时 boot 起来（此时还没有 MCP 配置），
  // 再用 saveMcp 写配置；下一轮服务端应检测到签名变化 → 重置运行时 → 新工具生效。
  let mcpReloadSaved = false
  if (scenario.mcpReload) {
    await postJson(port, { cmd: 'send', groupId: gid, text: '预热一轮：请回复一句 ZZWRITEZZ', chatOnly: true })
    const saved = await postJson(port, {
      cmd: 'saveMcp',
      raw: JSON.stringify([{ name: 'demo', command: process.execPath, args: [MCP_SERVER] }]),
    })
    mcpReloadSaved = saved?.value?.ok === true
  }
  const started = Date.now()
  let payload
  let askAnswered = false
  try {
    const requestBody = {
      cmd: 'send',
      groupId: gid,
      text: scenario.mcp || scenario.mcpReload
        ? '请用 MCP 工具回显：ZZMCPZZ e2e-mcp'
        : scenario.team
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
    ...(scenario.mcp || scenario.mcpReload ? { mcpSeen, mcpResult, mcpReloadSaved } : {}),
  })
  // 2026-11-27：会话轨迹（/cmd 的 trajectorySessions / Get / Search）——
  // 验证「DSH 会话日志 → 界面回放」这条只读链路在真后端里通。
  if (name === 'dsh') {
    let sessions = []
    for (let i = 0; i < 15; i += 1) {
      const listed = await postJson(port, { cmd: 'trajectorySessions', limit: 10 })
      sessions = listed?.value?.sessions ?? []
      if (sessions.length) break
      await new Promise((r) => setTimeout(r, 200))
    }
    const target = sessions.find((s) => String(s.preview ?? '').includes('ZZWRITEZZ')) ?? sessions[0]
    let turns = -1
    let steps = -1
    if (target) {
      const got = await postJson(port, { cmd: 'trajectoryGet', sessionId: target.id })
      turns = got?.value?.trajectory?.turns?.length ?? -1
      steps = got?.value?.trajectory?.stats?.steps ?? -1
    }
    const searched = await postJson(port, { cmd: 'trajectorySearch', text: 'ZZWRITEZZ' })
    results[results.length - 1].trajectory = {
      sessions: sessions.length,
      turns,
      steps,
      hits: (searched?.value?.hits ?? []).length,
    }
  }
  killTree(child)
  if (scenario.checkBoard) {
    // 2026-11-27：taskkill 是异步的，DB 还被服务端占着时 readOnly 打开会
    // "database is locked" —— 以前只 sleep 700ms，机器忙时会偶发把
    // 「团队任务在 tickets 落库」判成失败。这里等子进程退出 + 重试。
    await new Promise((r) => {
      if (child.exitCode !== null) return r()
      child.once('exit', r)
      setTimeout(r, 5000)
    })
    let lastErr = null
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        const checkDb = new DatabaseSync(dbPath, { readOnly: true })
        const row = checkDb.prepare("SELECT COUNT(*) AS c FROM tickets WHERE gid=?1 AND title LIKE '%E2E 任务板%'").get(gid)
        checkDb.close()
        results[results.length - 1].boardTasks = Number(row?.c ?? 0)
        results[results.length - 1].teamLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
        lastErr = null
        break
      } catch (error) {
        lastErr = error
        await new Promise((r) => setTimeout(r, 300))
      }
    }
    if (lastErr) {
      results[results.length - 1].boardTasks = -1
      results[results.length - 1].boardError = String(lastErr?.message ?? lastErr)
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
const dshMcp = results.find((r) => r.name === 'dsh-mcp')
const dshMcpReload = results.find((r) => r.name === 'dsh-mcp-reload')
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
  // 2026-11-27：设置里的 MCP → DSH mcp-client → 成员任务轮（MEMBER_TOOLS 白名单）可用
  ['dsh-mcp: 回复 ok', dshMcp?.ok === true],
  ['dsh-mcp: 成员轮拿到 MCP 工具', String(dshMcp?.mcpSeen ?? '').startsWith('mcp__demo__'), String(dshMcp?.mcpSeen ?? '')],
  ['dsh-mcp: MCP 结果回到模型', String(dshMcp?.mcpResult ?? '').includes('MCP-ECHO:e2e-mcp'), String(dshMcp?.mcpResult ?? '').slice(0, 160)],
  ['dsh-mcp-reload: saveMcp 保存成功', dshMcpReload?.mcpReloadSaved === true],
  ['dsh-mcp-reload: 下一轮自动生效（无需重启）', String(dshMcpReload?.mcpSeen ?? '').startsWith('mcp__demo__') && String(dshMcpReload?.mcpResult ?? '').includes('MCP-ECHO:e2e-mcp'), `${String(dshMcpReload?.mcpSeen ?? '')} / ${String(dshMcpReload?.mcpResult ?? '').slice(0, 120)}`],
  [
    'dsh-mcp-reload: 日志里有一次运行时重置',
    (() => {
      const p = join(RUN, 'dsh-mcp-reload-server.log')
      return existsSync(p) && readFileSync(p, 'utf8').includes('MCP 配置变了')
    })(),
  ],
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
  // 2026-11-26：delta / 推理 / 工具状态走 /events 推送（不再只靠轮询）
  [
    '/events 的 live 流能推快照（streams/steps/rev）',
    !!liveSnap && typeof liveSnap.streams === 'object' && Array.isArray(liveSnap.steps) && typeof liveSnap.rev === 'number',
  ],
  // 2026-11-27：轨迹（DSH 会话日志的只读冷读 + 回放 + 搜索）
  ['dsh: 会话轨迹能列出会话', Number(dsh?.trajectory?.sessions ?? 0) >= 1],
  ['dsh: 轨迹能回放出轮次/步骤', Number(dsh?.trajectory?.turns ?? 0) >= 1 && Number(dsh?.trajectory?.steps ?? 0) >= 1],
  ['dsh: 轨迹搜索命中提示词', Number(dsh?.trajectory?.hits ?? 0) >= 1],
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

/**
 * 打开 /events 的 live 流，拿第一帧快照（5 秒超时）。
 *
 * 2026-11-26：delta / 推理 / 工具状态改走这条 150ms 的推送通道；这里只钉
 * "通道能开、字段契约对"（streams / steps / rev），实时时序由 core/live.ts 的单测盯。
 */
function readLiveSnapshot(port, gid) {
  return new Promise(async (resolveP) => {
    let ws
    try {
      const { WebSocket } = await import('ws')
      ws = new WebSocket(`ws://127.0.0.1:${port}/events?gid=${encodeURIComponent(gid)}`)
    } catch {
      return resolveP(null)
    }
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      try {
        ws.close()
      } catch {
        /* ignore */
      }
      resolveP(v)
    }
    const timer = setTimeout(() => finish(null), 5000)
    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({ type: 'open', stream: 'live', gid }))
      } catch {
        /* ignore */
      }
    })
    ws.on('message', (raw) => {
      let m
      try {
        m = JSON.parse(String(raw))
      } catch {
        return
      }
      if (m?.type === 'item' && m.stream === 'live' && m.value) {
        clearTimeout(timer)
        finish(m.value)
      }
    })
    ws.on('error', () => {
      clearTimeout(timer)
      finish(null)
    })
  })
}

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
