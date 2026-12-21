/**
 * 产品级验收：工作模式的规划轮 = DSH plan mode（Markdown + exit_plan_mode + Approve）。
 *
 * 真起 server.ts，用假网关跑一遍：
 *   1. 用户在 work 组发需求 → 负责人进入 plan mode（工具全保留）
 *   2. 模型调 exit_plan_mode 提交 Markdown 计划 → pending_questions 出现 kind=plan-review
 *   3. 测试通过 questionAnswer 点 Approve → 本轮内部批准，不落旧计划卡
 *   4. server 解析 Markdown 任务表 → 直接派活（dispatched ≥ 1）
 *
 * 不碰真实库、不花钱：复制 Release/data/agentteams.db 到 .run/，成员 base_url 指向假网关。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-dsh-planmode-server.mjs
 * 退出码：0 = 全过；1 = 失败；2 = 缺测试库（跳过）
 */
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(process.cwd())
const RUN = join(ROOT, '.run', 'e2e-planmode-server')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })
const WS = join(RUN, 'workspace')
mkdirSync(WS, { recursive: true })
writeFileSync(join(WS, 'package.json'), JSON.stringify({ name: 'planmode-e2e', version: '1.0.0', scripts: { build: 'echo build-ok' } }, null, 2))

const GID = String(process.env.AT_E2E_GID ?? '01a1a29b0cfbe7ab5bd5')
const PORT = 47971
let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 计划要用的负责人名：从库里读（任务表必须写真实成员名，否则 planTasks 会判 unmatched）。 */
let hostName = '负责人'
let memberName = '成员'
const SRC_DB = join(ROOT, 'Release', 'data', 'agentteams.db')
if (!existsSync(SRC_DB)) {
  console.log('找不到 Release/data/agentteams.db，跳过产品级验收')
  process.exit(2)
}
const dbPath = join(RUN, 'agentteams.db')
for (const suffix of ['', '-wal', '-shm']) {
  if (existsSync(SRC_DB + suffix)) copyFileSync(SRC_DB + suffix, dbPath + suffix)
}
const db0 = new DatabaseSync(dbPath)
const group = db0.prepare('SELECT id, host_agent_id AS host FROM groups WHERE id=?1').get(GID)
if (!group) {
  console.log(`测试库里没有 gid=${GID}，跳过产品级验收`)
  db0.close()
  process.exit(2)
}
const members = db0.prepare('SELECT a.id, a.name FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 ORDER BY a.name').all(GID)
if (members.length === 0) {
  console.log('测试组没有成员，跳过')
  db0.close()
  process.exit(2)
}
const hostRow = group.host ? db0.prepare('SELECT id,name FROM agents WHERE id=?1').get(String(group.host)) : null
hostName = String(hostRow?.name ?? members[0].name)
memberName = String(members.find((m) => m.name !== hostName)?.name ?? hostName)
// 2026-11-26：找一个"不在团队里"的 AI 来验证负责人拉人。
// 单负责人团队 + 计划里写组外名字，批准后应该真的把人拉进 group_agents。
const outsideRows = db0
  .prepare(
    `SELECT a.name AS name FROM agents a
     WHERE a.name NOT IN (
       SELECT a2.name FROM group_agents ga JOIN agents a2 ON a2.id=ga.agent_id WHERE ga.group_id=?1
     )
     ORDER BY a.name`,
  )
  .all(GID)
const outsideName = String(outsideRows[0]?.name ?? '')
const taskOwner = outsideName || memberName
const extraRecruitName = String(outsideRows.find((r) => String(r.name ?? '') !== outsideName)?.name ?? '')
db0.prepare('UPDATE agents SET base_url=?1, model=?2').run('http://127.0.0.1:0', 'mock-model')
db0.prepare("UPDATE groups SET kind='work', mode='Work', workspace_path=?1, host_agent_id=?2 WHERE id=?3").run(WS, hostRow?.id ?? members[0].id, GID)
db0.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)').run(`perm.${GID}`, 'workspace-write')
for (const sql of [
  'DELETE FROM pending_plans WHERE gid=?1',
  'DELETE FROM pending_merges WHERE gid=?1',
  'DELETE FROM approvals WHERE gid=?1',
  'DELETE FROM work_run_items WHERE run_id IN (SELECT run_id FROM work_runs WHERE gid=?1)',
  'DELETE FROM work_runs WHERE gid=?1',
]) {
  try {
    db0.prepare(sql).run(GID)
  } catch {
    /* 表可能还不存在 */
  }
}
db0.close()

const PLAN_MARKDOWN = [
  '# 计划：加登录页',
  '',
  '## 目标',
  '给项目加一个登录页。',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  `| t1 | ${taskOwner} | 后端 | 实现登录页 | MEMBER-DONE.txt | - | echo ok> MEMBER-DONE.txt | dev |`,
  '',
  '## 验收标准',
  '- 登录页文件存在',
  '',
  '## 约定',
  '无',
].join('\n')

let planRequests = 0
let taskRequests = 0
/** 任务轮（非规划）请求里的提示词文本：用来断言身份块真的发给了成员 */
let taskPromptText = ''
const mock = await startMockLlm(({ body, tools, hasToolResult, toolCall, send, end }) => {
  const toolNames = tools.map((t) => String(t?.function?.name ?? t?.name ?? ''))
  // 2026-11-26：计划轮复用主会话后，`exit_plan_mode` 会**一直留在工具表里**
  // （DSH 的 plan 投影 `entered` 是粘性的，防止审批流半路丢工具）。
  // 所以"是不是计划轮"不能只看工具表，还要看 plan:policy 是否真的进了 system prompt。
  const sysText = (Array.isArray(body?.messages) ? body.messages : [])
    .filter((m) => m.role === 'system')
    .map((m) => String(m.content ?? ''))
    .join('\n')
  const isPlanTurn = toolNames.includes('exit_plan_mode') && sysText.includes('计划模式')
  if (isPlanTurn) {
    planRequests += 1
    if (!hasToolResult) {
      toolCall('exit_plan_mode', { plan: PLAN_MARKDOWN }, 'call_plan_1')
    } else {
      send({ choices: [{ index: 0, delta: { content: '计划已提交，等审批。' } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
  } else {
    taskRequests += 1
    taskPromptText +=
      '\n' + (Array.isArray(body?.messages) ? body.messages.map((m) => String(m.content ?? '')).join('\n') : '')
    if (!hasToolResult && toolNames.includes('write')) {
      // 每次写不同内容：否则同名文件内容没变，快照 diff 视为"没交付"，会触发换人重派
      // 2026-11-27：观察策略要求"覆盖已存在文件前先 read"。这里测的是派活/计划审批，
      // 不是文件策略 —— 每枪前清掉上一轮的同名交付物，让 write 始终是新建。
      rmSync(join(WS, 'MEMBER-DONE.txt'), { force: true })
      toolCall('write', { file_path: 'MEMBER-DONE.txt', content: `ok-${Date.now()}-${Math.random()}` }, 'call_task_write_1')
    } else {
      send({ choices: [{ index: 0, delta: { content: '任务完成。' } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
  }
  send({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 6 } })
  end()
})
const MOCK_PORT = mock.port
const db1 = new DatabaseSync(dbPath)
db1.prepare('UPDATE agents SET base_url=?1').run(`http://127.0.0.1:${MOCK_PORT}`)
db1.close()

const logPath = join(RUN, 'server.log')
const child = spawn(process.execPath, ['--expose-internals', '--experimental-strip-types', join(ROOT, 'backend-ts', 'server.ts')], {
  cwd: ROOT,
  env: {
    ...process.env,
    AT_ROOT: ROOT,
    AT_DB: dbPath,
    AT_TS_PORT: String(PORT),
    AT_DSH_SESSIONS: join(RUN, 'sessions'),
    AT_CONV_DIR: join(RUN, 'conv'),
    AT_PLAN_REVIEW_TIMEOUT_MS: '30000',
    AT_DSH_ASK_TIMEOUT_MS: '10000',
    AT_PLAN_AUTO_REVIEW: '0',
    AT_AUTO_MERGE: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
child.stdout.on('data', (d) => appendFileSync(logPath, String(d)))
child.stderr.on('data', (d) => appendFileSync(logPath, String(d)))

// 启动后主线程还要同步补表、迁移账本/工单事件；大库上 40 秒会偶发“日志已
// listening、/health 还没轮到处理”的假失败。给启动完成留足余量。
const health = await waitHealth(PORT, 90000)
check('server 起来了', health, existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-800) : '')
if (!health) {
  killTree(child)
await mock.close()
  process.exit(1)
}

// ★ 2026-11-26：订阅 /events 的 live 流，验证计划草稿/审批问题是**推过来的**。
//   以前前端只能每 1.2 秒轮询 questionList —— 用户体感就是"审批卡出现得慢"。
const live = openLiveCollector(PORT, GID)
await live.ready

const pending = postJson(PORT, { cmd: 'send', groupId: GID, text: '给项目加一个登录页 ZZPLANZZ' })
let review = null
let reviewAnswer = ''
for (let i = 0; i < 150; i += 1) {
  const list = await postJson(PORT, { cmd: 'questionList', groupId: GID, status: 'pending' })
  const items = list?.value?.items ?? []
  review = items.find((item) => String(item.kind ?? '') === 'plan-review') ?? null
  if (review) break
  await new Promise((r) => setTimeout(r, 200))
}
check('规划轮挂出了计划评审问题', !!review, JSON.stringify((await postJson(PORT, { cmd: 'questionList', groupId: GID, status: 'pending' }))?.value?.items?.map((x) => x.kind)))
// live 推送：问题帧 + 计划草稿帧（不依赖轮询）
if (review) {
  for (let i = 0; i < 60 && !live.frames.some((f) => f.question?.id === review.id); i += 1) {
    await new Promise((r) => setTimeout(r, 50))
  }
  check(
    '审批问题是 /events 推过来的（live question 帧）',
    live.frames.some((f) => f.question?.id === review.id && String(f.question?.kind ?? '') === 'plan-review'),
    JSON.stringify(live.frames.map((f) => Object.keys(f))).slice(0, 300),
  )
}
if (review) {
  let options = []
  try {
    options = JSON.parse(review.options ?? '[]')
  } catch {
    /* ignore */
  }
  check('问题带 Approve / Keep planning', options.join(',') === 'Approve,Keep planning', JSON.stringify(options))
  check('detail 是整份 Markdown 计划', String(review.detail ?? '').startsWith('# 计划：'), String(review.detail ?? '').slice(0, 80))
  {
    // 等审批不能被巡检说成"正在调用工具/卡住"
    const th = await postJson(PORT, { cmd: 'thread', groupId: GID })
    const acts = Array.isArray(th?.value?.activity) ? th.value.activity : []
    check(
      '等审批时活动显示等待批准',
      acts.some((a) => String(a.text ?? '').includes('等待你批准计划')),
      JSON.stringify(acts).slice(0, 300),
    )
  }
  // 真实项目的运行产物一直在变：H2 数据库、测试日志、缓存和 Agent Teams
  // 自己的状态文件都不能把用户刚确认的计划判成过期。
  for (const dir of ['.agentteams', '.agentctx', '.cache/npm', 'backend/data', 'tests']) {
    mkdirSync(join(WS, dir), { recursive: true })
  }
  writeFileSync(join(WS, '.agentteams', 'state.json'), `{"noise":${Date.now()}}\n`)
  writeFileSync(join(WS, '.agentctx', 'noise.md'), `noise-${Date.now()}\n`)
  writeFileSync(join(WS, '.cache', 'npm', 'debug.log'), `noise-${Date.now()}\n`)
  writeFileSync(join(WS, 'backend', 'data', 'balance.mv.db'), `noise-${Date.now()}\n`)
  writeFileSync(join(WS, 'tests', 'last-run.log'), `noise-${Date.now()}\n`)
  const ans = await postJson(PORT, { cmd: 'questionAnswer', groupId: GID, questionId: review.id, answer: 'Approve', by: '用户' })
  reviewAnswer = JSON.stringify(ans?.value ?? ans?.error ?? '')
  // 回答落库 → 服务端推 question:null，所有窗口立刻收卡（不靠轮询）
  for (let i = 0; i < 60 && !live.frames.some((f) => 'question' in f && f.question === null); i += 1) {
    await new Promise((r) => setTimeout(r, 50))
  }
  check(
    '回答后推出收卡帧（question:null）',
    live.frames.some((f) => 'question' in f && f.question === null),
    JSON.stringify(live.frames.filter((f) => 'question' in f).map((f) => (f.question === null ? null : f.question?.id))).slice(0, 300),
  )
}
const sendRes = await pending
const replies = Array.isArray(sendRes?.value?.replies) ? sendRes.value.replies : []
const dispatched = Array.isArray(sendRes?.value?.dispatched) ? sendRes.value.dispatched : []
const serverLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''

check('send 返回 ok', sendRes?.ok === true, JSON.stringify(sendRes?.error ?? sendRes).slice(0, 400))
check('提问/回答链路成功', reviewAnswer.includes('ok'), reviewAnswer.slice(0, 200))
check('规划轮走了 plan mode（请求里有 exit_plan_mode）', planRequests >= 1, `planRequests=${planRequests}`)
check('批准后解析出任务并派活', dispatched.length >= 1, JSON.stringify(dispatched).slice(0, 400))
check('派出的任务是 Markdown 任务表里的负责人', dispatched.some((t) => String(t.to ?? '') === taskOwner), `owner=${taskOwner} ${JSON.stringify(dispatched).slice(0, 400)}`)
check('成员任务执行完成', dispatched.some((t) => t.ok === true && t.blocked !== true), JSON.stringify(dispatched).slice(0, 400))
check('成员请求带身份块', taskPromptText.includes('【你的身份】'), taskPromptText.slice(0, 300))
check('成员请求带计划里的角色', taskPromptText.includes('「后端」'), taskPromptText.slice(0, 400))
check('成员请求带底层模型', taskPromptText.includes('底层模型是 mock-model'), taskPromptText.slice(0, 500))
check('成员请求带团队名册', taskPromptText.includes('团队名册'), taskPromptText.slice(0, 400))
check(
  '成员提示带"能力不足就明说"的退出口',
  taskPromptText.includes('ask_coordinator') && taskPromptText.includes('不要写占位'),
  taskPromptText.slice(0, 800),
)
// 2026-11-26 抄 DSH：长命令必须后台 / 带超时；互不依赖的工具调用可以并行发。
check(
  '任务卡写了长命令要后台/带超时（run_in_background + timeoutMs）',
  taskPromptText.includes('run_in_background') && taskPromptText.includes('timeoutMs'),
  taskPromptText.slice(-800),
)
check(
  '任务卡允许并行发独立工具调用',
  taskPromptText.includes('互不依赖的调用可以在同一条消息里并行发'),
  taskPromptText.slice(-800),
)
{
  const roleDb = new DatabaseSync(dbPath, { readOnly: true })
  const roleRow = roleDb
    .prepare(
      "SELECT COALESCE(ga.role,'') AS role FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 AND a.name=?2",
    )
    .get(GID, taskOwner)
  const recruited = Number(
    roleDb
      .prepare(
        'SELECT COUNT(*) AS c FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 AND a.name=?2',
      )
      .get(GID, taskOwner)?.c ?? 0,
  )
  roleDb.close()
  check('计划里的角色写进了成员档案', String(roleRow?.role ?? '') === '后端', String(roleRow?.role ?? ''))
  check('组外负责人被真的拉进了团队', outsideName === '' || recruited === 1, `outside=${outsideName} recruited=${recruited}`)
}
{
  const agentsMd = existsSync(join(WS, 'AGENTS.md')) ? readFileSync(join(WS, 'AGENTS.md'), 'utf8') : ''
  check('AGENTS.md 名册带角色', agentsMd.includes(`${taskOwner}（后端）`), agentsMd.slice(0, 400))
}
check('没有落旧计划卡（pending_plans 为空或表不存在）', countPendingPlans(dbPath, GID) === 0)
check('轨迹命中 plan-approved', serverLog.includes('plan-approved'), serverLog.split(/\r?\n/).filter((l) => l.includes('plan')).slice(-5).join(' | '))
check('成员任务真的被调起', taskRequests >= 1, `taskRequests=${taskRequests}`)
check(
  '运行产物变化没有让批准失效',
  serverLog.includes('plan-workspace-check approved=1 changed=0'),
  serverLog.split(/\r?\n/).filter((l) => l.includes('plan-workspace')).slice(-5).join(' | '),
)

// ── 记忆只有一池（2026-11-24：agent_memory 并入 memory_pool）────────────────
const memAdd = await postJson(PORT, { cmd: 'memoryAdd', groupId: GID, content: 'E2E 手动记忆' })
check('手动记忆写入记忆池', memAdd?.ok === true && memAdd?.value?.ok === true, JSON.stringify(memAdd).slice(0, 200))
const memList = await postJson(PORT, { cmd: 'memories', groupId: GID, query: 'E2E 手动记忆' })
const memItems = Array.isArray(memList?.value?.items) ? memList.value.items : []
check(
  '记忆列表读得到刚写的那条',
  memItems.some((m) => String(m.content || '').includes('E2E 手动记忆')),
  JSON.stringify(memItems).slice(0, 300),
)
{
  const memDb = new DatabaseSync(dbPath, { readOnly: true })
  let oldRows = 0
  try {
    oldRows = Number(memDb.prepare('SELECT COUNT(*) AS c FROM agent_memory').get().c)
  } catch {
    oldRows = 0 // 表都不建了，更说明没写
  }
  memDb.close()
  check('不再写 agent_memory（0 行或表不存在）', oldRows === 0, String(oldRows))
}

// ── 工单事件并入 run_events（2026-11-24）────────────────────────────────
{
  const evDb = new DatabaseSync(dbPath, { readOnly: true })
  const legacy = evDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ticket_events'")
    .get()
  const ticketRows = Number(
    evDb.prepare("SELECT COUNT(*) AS c FROM run_events WHERE type='ticket'").get().c,
  )
  evDb.close()
  check(
    'ticket_events 已迁入 run_events 并删表',
    !legacy && ticketRows > 0,
    `legacy=${Boolean(legacy)} ticket=${ticketRows}`,
  )
}

// ── 随时加人（2026-11-26）：不经过规划轮，直接 recruitMember ──────────────
{
  if (extraRecruitName) {
    const rr = await postJson(PORT, {
      cmd: 'recruitMember',
      groupId: GID,
      agentName: extraRecruitName,
      role: '测试',
    })
    check('随时加人 RPC 成功', rr?.value?.ok === true && rr?.value?.added === true, JSON.stringify(rr).slice(0, 300))
    const adb = new DatabaseSync(dbPath, { readOnly: true })
    const row = adb
      .prepare(
        "SELECT COALESCE(ga.role,'') AS role FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 AND a.name=?2",
      )
      .get(GID, extraRecruitName)
    adb.close()
    check('随时加人角色落库', String(row?.role ?? '') === '测试', String(row?.role ?? ''))
  } else {
    check('随时加人 RPC 成功（测试库没有第二个组外 AI，跳过）', true, '')
  }
}

// ── 小修直达（2026-11-26）：skip plan mode，直接单任务修 ──────────────
{
  const planBeforeFast = planRequests
  const fastRes = await postJson(PORT, {
    cmd: 'send',
    groupId: GID,
    text: '修一个小问题：ZZFASTZZ 这个字段名写错了',
    fastFix: true,
  })
  const fastDispatched = Array.isArray(fastRes?.value?.dispatched) ? fastRes.value.dispatched : []
  check('小修直达返回 ok', fastRes?.ok === true, JSON.stringify(fastRes?.error ?? fastRes).slice(0, 400))
  check('小修直达没有走计划模式', planRequests === planBeforeFast, `planBefore=${planBeforeFast} after=${planRequests}`)
  check('小修直达直接派了任务', fastDispatched.length >= 1, JSON.stringify(fastDispatched).slice(0, 400))
  const fastLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check('小修直达命中 quick lane=fix', fastLog.includes('lane=fix'), fastLog.slice(-300))
  const fastPending = await postJson(PORT, { cmd: 'questionList', groupId: GID, status: 'pending' })
  const fastReviews = (fastPending?.value?.items ?? []).filter((x) => String(x.kind ?? '') === 'plan-review')
  check('小修直达没有弹计划评审卡', fastReviews.length === 0, JSON.stringify(fastReviews).slice(0, 200))
  const fastReplyText = String((fastRes?.value?.replies ?? [])[0]?.text ?? '')
  check('小修直达返回分通道耗时', fastReplyText.includes('耗时'), fastReplyText.slice(-300))
}

// ── 直接指派：跳过负责人规划，任务落到指定成员（2026-11-26）──────────
if (extraRecruitName) {
  const planBeforeAssign = planRequests
  const assignRes = await postJson(PORT, {
    cmd: 'send',
    groupId: GID,
    text: 'ZZDIRECTZZ 直接改这个字段',
    directTo: extraRecruitName,
  })
  const assignDispatched = Array.isArray(assignRes?.value?.dispatched) ? assignRes.value.dispatched : []
  check('直接指派返回 ok', assignRes?.ok === true, JSON.stringify(assignRes?.error ?? assignRes).slice(0, 400))
  check('直接指派没有走计划模式', planRequests === planBeforeAssign, `before=${planBeforeAssign} after=${planRequests}`)
  check(
    '直接指派任务落到指定成员',
    assignDispatched.length >= 1 && String(assignDispatched[0]?.to ?? '') === extraRecruitName,
    JSON.stringify(assignDispatched).slice(0, 400),
  )
  const assignLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check('直接指派命中 quick lane=assign', assignLog.includes('lane=assign'), assignLog.slice(-300))
}

// ── 批量修复：一次贴两条错误 → 两张单（2026-11-26）───────────────
{
  const batchRes = await postJson(PORT, {
    cmd: 'send',
    groupId: GID,
    text:
      '1. VendorMapper.java:46 报错 Exception: multiple keys\n' +
      '2. VendorList.vue:88 Error: undefined is not a function',
    fastFix: true,
  })
  const batchDispatched = Array.isArray(batchRes?.value?.dispatched) ? batchRes.value.dispatched : []
  check('批量修复返回 ok', batchRes?.ok === true, JSON.stringify(batchRes?.error ?? batchRes).slice(0, 400))
  check('批量修复拆成 ≥2 张单', batchDispatched.length >= 2, JSON.stringify(batchDispatched).slice(0, 500))
  const batchLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check('批量修复命中 issues=2', batchLog.includes('issues=2'), batchLog.slice(-300))
}

// ── 报错短消息自动走小修，不再弹计划（2026-11-26）───────────────
{
  const planBeforeAuto = planRequests
  const autoRes = await postJson(PORT, {
    cmd: 'send',
    groupId: GID,
    text:
      'The getKey method should only be used when a single key is returned. ' +
      'The current key entry contains multiple keys: [{ID=1, CREATED_AT=2026-11-24 01:30:48.023282}]',
  })
  const autoDispatched = Array.isArray(autoRes?.value?.dispatched) ? autoRes.value.dispatched : []
  check('报错短消息返回 ok', autoRes?.ok === true, JSON.stringify(autoRes?.error ?? autoRes).slice(0, 400))
  check('报错短消息没有走计划模式', planRequests === planBeforeAuto, `before=${planBeforeAuto} after=${planRequests}`)
  check('报错短消息自动派活', autoDispatched.length >= 1, JSON.stringify(autoDispatched).slice(0, 400))
  const autoLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check('报错短消息命中 lane=auto', autoLog.includes('lane=auto'), autoLog.slice(-300))
}

// ── 停止后不应再留 pending 高危审批（2026-11-26）───────────────
{
  const adb = new DatabaseSync(dbPath)
  adb.exec('PRAGMA busy_timeout=3000')
  adb
    .prepare(
      `INSERT OR REPLACE INTO approvals
       (id,gid,kind,ref_id,title,payload,status,requested_by,decided_by,created_at,decided_at,expires_at)
       VALUES ('ap-stop-test',?1,'destructive','ref-stop','【deepseek】exit_plan_mode','{}','pending','deepseek','',?2,'','')`,
    )
    .run(GID, new Date().toISOString())
  adb.close()
  const stopRes = await postJson(PORT, { cmd: 'stop', groupId: GID })
  const sdb = new DatabaseSync(dbPath, { readOnly: true })
  const stopRow = sdb.prepare("SELECT status FROM approvals WHERE id='ap-stop-test'").get()
  sdb.close()
  check('停止把 pending 高危审批拒掉', stopRes?.ok === true && String(stopRow?.status ?? '') === 'rejected', JSON.stringify(stopRow))
}

live.close()
killTree(child)
await mock.close()
console.log(`\n${failures === 0 ? '产品级 plan mode 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1

/**
 * 订阅 /events 的 live 流并收集帧（2026-11-26）。
 * 用来证明计划草稿/审批问题是**推过来的**，不是前端轮询出来的。
 */
function openLiveCollector(port, gid) {
  const frames = []
  let ws
  const ready = new Promise(async (resolve) => {
    try {
      const { WebSocket } = await import('ws')
      ws = new WebSocket(`ws://127.0.0.1:${port}/events?gid=${encodeURIComponent(gid)}`)
    } catch {
      return resolve()
    }
    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({ type: 'open', stream: 'live', gid }))
      } catch {
        /* ignore */
      }
      resolve()
    })
    ws.on('message', (raw) => {
      try {
        const m = JSON.parse(String(raw))
        if (m?.type === 'item' && m.stream === 'live' && m.value) frames.push(m.value)
      } catch {
        /* ignore */
      }
    })
    ws.on('error', () => resolve())
  })
  return {
    frames,
    ready,
    close: () => {
      try {
        ws?.close()
      } catch {
        /* ignore */
      }
    },
  }
}

function countPendingPlans(dbFile, gid) {
  try {
    const d = new DatabaseSync(dbFile, { readOnly: true })
    const row = d.prepare('SELECT COUNT(*) AS c FROM pending_plans WHERE gid=?1').get(gid)
    d.close()
    return Number(row?.c ?? 0)
  } catch {
    // 表还没建（老库删了这张表）也是"没有旧计划卡"
    return 0
  }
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

function killTree(proc) {
  try {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
  }
}
