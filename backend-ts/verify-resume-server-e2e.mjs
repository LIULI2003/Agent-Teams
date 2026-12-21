/**
 * 续跑契约产品级对跑（2026-11-27）
 *
 * 用法：node backend-ts/verify-resume-server-e2e.mjs
 *
 * 回答的是回归清单里的 resume 用例：
 *   **跑 run A → 切到工作区 B → 续跑 A → contract 仍存在**
 *
 * 做法（不花钱、不碰真实库）：
 *   1. 复制真实库到 .run/，挑一个工作区组，把工作区改成临时目录 A；
 *   2. 直接按 run_id 种一轮"未完成"的 run A：work_runs + work_run_items +
 *      work_run_meta（契约正文里带 E2E-CONTRACT-XYZ 标记）；
 *   3. 把组的工作区改成临时目录 B（模拟用户切了侧栏工作区）；
 *   4. 起真 server + 假网关，发一句「继续」；
 *   5. 断言：假网关收到的任务提示词里仍有 A 的契约；文件写在 B；契约没有被覆盖。
 *
 * 这条链路以前断在 `resumeState` 只恢复任务清单、不恢复 contract ——
 * 用户换工作区后一续跑，成员就只能各自发明字段。
 *
 * 起真后端较慢：verify-all 里按名字含 `server-e2e` 归到慢用例（--fast 跳过）。
 */
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { ensureLedgerTables } from './core/runledger.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = resolve(process.cwd())
// 目录带 pid：并行会话可能同时跑同一用例，共用目录会互相 rmSync / 抢库锁
const RUN = join(ROOT, '.run', `resume-e2e-${process.pid}`)
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })
const WS_A = join(RUN, 'ws-A')
const WS_B = join(RUN, 'ws-B')
mkdirSync(WS_A, { recursive: true })
mkdirSync(WS_B, { recursive: true })

const SRC_DB = join(ROOT, 'Release', 'data', 'agentteams.db')
if (!existsSync(SRC_DB)) {
  console.log('跳过：没有 Release/data/agentteams.db（真实库副本）')
  process.exit(2)
}

const CONTRACT = '【项目契约】GET /api/v1/resume 返回 {"ok":true}；字段名只准用 id/ok（E2E-CONTRACT-XYZ）'
const RUN_ID = `wr-resume-e2e-${Date.now().toString(36)}`
const PORT = Number(process.env.AT_RESUME_E2E_PORT ?? 47991)
const TOOL_FILE = 'resume-ok.txt'

// ── 1) 选组 / 种一轮未完成的 run ──────────────────────────────────
const dbPath = join(RUN, 'agentteams.db')
for (const suffix of ['', '-wal', '-shm']) {
  if (existsSync(SRC_DB + suffix)) copyFileSync(SRC_DB + suffix, dbPath + suffix)
}
const db = new DatabaseSync(dbPath)
ensureLedgerTables(db)
const gid = String(process.env.AT_RESUME_E2E_GID ?? '').trim() || (() => {
  const work = db.prepare("SELECT id FROM groups WHERE kind='work' AND COALESCE(workspace_path,'')<>'' ORDER BY created_at DESC LIMIT 1").get()
  if (work?.id) return String(work.id)
  const any = db
    .prepare(
      'SELECT g.id AS id FROM groups g JOIN group_agents ga ON ga.group_id=g.id GROUP BY g.id ORDER BY COUNT(*) DESC LIMIT 1',
    )
    .get()
  return String(any?.id ?? '')
})()
if (!gid) {
  db.close()
  console.log('跳过：库里没有可用的组')
  process.exit(2)
}
const members = db
  .prepare('SELECT a.name AS name FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1 ORDER BY a.name LIMIT 4')
  .all(gid)
  .map((r) => String(r.name))
if (!members.length) {
  db.close()
  console.log('跳过：这个组没有成员')
  process.exit(2)
}
const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid)
const hostId = String(hostRow?.host ?? '') || String(db.prepare('SELECT id FROM agents WHERE name=?1').get(members[0])?.id ?? '')
// 真实库副本里可能还有别的交互留下的计划卡/合并卡。它们属于当前应用，
// 不应影响这个隔离用例；否则「继续」会先作废旧计划，legitimately 跳过续跑。
db.prepare("UPDATE pending_questions SET status='cancelled' WHERE gid=?1 AND status='pending'").run(gid)
db.prepare("UPDATE pending_merges SET status='discarded' WHERE gid=?1 AND status='pending'").run(gid)
db.prepare("UPDATE groups SET kind='work', mode='Work', workspace_path=?1, host_agent_id=?2 WHERE id=?3").run(WS_A, hostId, gid)
db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)").run(`perm.${gid}`, 'workspace-write')

const now = new Date().toISOString()
db.prepare(
  "INSERT OR REPLACE INTO work_runs (id,gid,request,status,phase,created_at,updated_at) VALUES (?1,?2,'写一个文件', 'running','execute',?3,?3)",
).run(RUN_ID, gid, now)
db.prepare(
  `INSERT OR REPLACE INTO work_run_items (run_id,task_id,who,task,deliverable,deps,verify,output,ticket_id,done,updated_at)
   VALUES (?1,'t0',?2,'前置任务（已完成）','[]','[]','','seed-done','',1,?4)`,
).run(RUN_ID, members[0], null, now)
db.prepare(
  `INSERT OR REPLACE INTO work_run_items (run_id,task_id,who,task,deliverable,deps,verify,output,ticket_id,done,updated_at)
   VALUES (?1,'t1',?2,'把契约落实到代码：写 ${TOOL_FILE}',?3,'["t0"]','','','',0,?4)`,
).run(RUN_ID, members[0], JSON.stringify([TOOL_FILE]), now)
db.prepare(
  "UPDATE work_run_items SET phase='dev', role='后端', milestone='M1' WHERE run_id=?1 AND task_id='t1'",
).run(RUN_ID)
db.prepare(
  'INSERT OR REPLACE INTO work_run_meta (run_id,gid,workspace_path,contract,plan_json,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?6)',
).run(
  RUN_ID,
  gid,
  WS_A,
  CONTRACT,
  JSON.stringify({
    tasks: [
      { id: 't0', to: members[0], ask: '前置任务（已完成）', deps: [] },
      { id: 't1', to: members[0], ask: `写 ${TOOL_FILE}`, deps: ['t0'] },
    ],
  }),
  now,
)
db.close()

// ── 2) 假网关：记录收到的任务提示词，第一次调 write 落盘 ─────────────
let seenContract = false
let seenTaskPrompt = ''
const mock = await startMockLlm(({ messages, hasToolResult, toolCall, text, end }) => {
  const prompt = messages.map((m) => String(m.content ?? '')).join('\n')
  if (prompt.includes('E2E-CONTRACT-XYZ')) seenContract = true
  if (prompt.includes(TOOL_FILE)) seenTaskPrompt = prompt.slice(0, 400)
  if (!hasToolResult) {
    toolCall('write', { file_path: TOOL_FILE, content: 'resume-ok' }, 'call_resume_1')
    end()
    return
  }
  text('已按契约写文件')
  end()
})

// ── 3) 切工作区：A → B（模拟用户在侧栏换了工作区）──────────────────
{
  const db2 = new DatabaseSync(dbPath)
  db2.prepare('UPDATE agents SET base_url=?1, model=?2').run(`http://127.0.0.1:${mock.port}`, 'mock-model')
  db2.prepare('UPDATE groups SET workspace_path=?1 WHERE id=?2').run(WS_B, gid)
  db2.close()
}

// ── 4) 起真 server，发「继续」────────────────────────────────────
const logPath = join(RUN, 'server.log')
const child = spawn(process.execPath, ['--experimental-strip-types', join(ROOT, 'backend-ts', 'server.ts')], {
  cwd: ROOT,
  env: {
    ...process.env,
    AT_ROOT: ROOT,
    AT_DB: dbPath,
    AT_TS_PORT: String(PORT),
    AT_DSH_SESSIONS: join(RUN, 'sessions'),
    AT_CONV_DIR: join(RUN, 'conv'),
    AT_PLAN_FLOW: 'json',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
child.stdout.on('data', (d) => appendFileSync(logPath, String(d)))
child.stderr.on('data', (d) => appendFileSync(logPath, String(d)))
const kill = () => {
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }
}
const waitHealth = async (timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`)
      if (res.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return false
}
const postJson = async (body) => {
  const res = await fetch(`http://127.0.0.1:${PORT}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return await res.json()
}

try {
  const healthy = await waitHealth(60000)
  check('后端起来了（/health 200）', healthy, (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '').slice(-400))
  if (!healthy) throw new Error('server not up')

  const payload = await postJson({ cmd: 'send', groupId: gid, text: '继续' })
  const replies = Array.isArray(payload?.value?.replies) ? payload.value.replies : []
  check('「继续」被接受（不是重新规划）', payload?.ok === true, JSON.stringify(payload?.error ?? payload).slice(0, 300))
  check('假网关收到的任务提示词里有 A 的契约', seenContract, `calls=${mock.calls()} taskPrompt=${seenTaskPrompt.slice(0, 120)}`)

  const serverLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check('trace 明确是 contract resume meta', /contract resume meta/.test(serverLog), serverLog.split(/\r?\n/).filter((l) => l.includes('contract')).slice(-3).join(' | '))
  check('没有退化成 contract missing / contract none（续跑）', !/contract missing .*run=/.test(serverLog), serverLog.split(/\r?\n/).filter((l) => /contract (missing|none)/.test(l)).slice(-2).join(' | '))

  check('任务文件写在当前工作区 B', existsSync(join(WS_B, TOOL_FILE)), `B=${existsSync(join(WS_B, TOOL_FILE))}`)
  check('没有写回旧工作区 A（续跑用 run_id，不是 A 的路径）', !existsSync(join(WS_A, TOOL_FILE)))

  await new Promise((r) => setTimeout(r, 800))
  kill()
  const checkDb = new DatabaseSync(dbPath, { readOnly: true })
  const meta = checkDb.prepare('SELECT contract FROM work_run_meta WHERE run_id=?1').get(RUN_ID)
  check('work_run_meta 里的契约没被续跑覆盖', String(meta?.contract ?? '') === CONTRACT, String(meta?.contract ?? '').slice(0, 60))
  const item = checkDb.prepare('SELECT done,who,output FROM work_run_items WHERE run_id=?1 AND task_id=?2').get(RUN_ID, 't1')
  check('账本任务标记完成（没有重做/卡死）', Number(item?.done ?? 0) === 1, JSON.stringify(item).slice(0, 200))
  const resumedItem = checkDb
    .prepare('SELECT phase,role,milestone FROM work_run_items WHERE run_id=?1 AND task_id=?2')
    .get(RUN_ID, 't1')
  check(
    '续跑保留任务阶段、角色和里程碑',
    resumedItem?.phase === 'dev' && resumedItem?.role === '后端' && resumedItem?.milestone === 'M1',
    JSON.stringify(resumedItem),
  )
  const completed = checkDb
    .prepare('SELECT done,output FROM work_run_items WHERE run_id=?1 AND task_id=?2')
    .get(RUN_ID, 't0')
  check('已完成的历史任务保持不变', Number(completed?.done ?? 0) === 1 && completed?.output === 'seed-done', JSON.stringify(completed))
  check('没有误报已完成任务依赖不存在', !String(payload?.value?.replies?.[0]?.text ?? '').includes('依赖对不上'), JSON.stringify(replies).slice(0, 300))
  const evs = checkDb.prepare("SELECT type FROM run_events WHERE run_id=?1").all(RUN_ID).map((r) => String(r.type))
  check('run_events 有 task_start / task_end', evs.includes('task_start') && evs.includes('task_end'), evs.join(','))
  checkDb.close()
  check('任务回复里能看到接收人（run 没崩）', replies.length > 0 || payload?.ok === true, JSON.stringify(replies).slice(0, 160))
} catch (e) {
  console.log(`✗ 对跑异常：${String(e?.message ?? e)}`)
  failures += 1
} finally {
  kill()
  await mock.close()
  await new Promise((r) => setTimeout(r, 500))
}

console.log(`\n${failures === 0 ? '续跑契约产品级对跑通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
