/**
 * 测试关卡端到端集成验证（对数据库副本跑，不碰真库）
 * 用法：node --experimental-strip-types backend-ts/probe/gate-integration-check.ts
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TICKET_STATES, ticketStatusOk } from '../core/ticketflow.ts'

// DB 路径要稳：从本文件位置向上找项目根（含 Release/data/agentteams.db），
// 不能靠 cwd + '../' —— 换个目录跑就找不到了。
function findDb(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const p = join(dir, 'Release', 'data', 'agentteams.db')
    if (existsSync(p)) return p
    dir = dirname(dir)
  }
  throw new Error('找不到 Release/data/agentteams.db')
}

const src = findDb()
const dir = mkdtempSync(join(tmpdir(), 'gate-int-'))
const dbPath = join(dir, 'copy.db')
copyFileSync(src, dbPath)
const db = new DatabaseSync(dbPath)

const GID = '01a19fbe0c0365e166aa'
const now = () => new Date().toISOString()
let newId = 0
const nid = () => `e${++newId}`

function createDispatchTicket(hostName: string, memberName: string, ask: string, taskKey: string): string {
  const id = `tk-test-${Math.random().toString(36).slice(2, 9)}`
  const row = db.prepare('SELECT COALESCE(MAX(no),0) AS mx FROM tickets WHERE gid=?1').get(GID) as { mx?: number }
  const no = Number(row?.mx ?? 0) + 1
  const title = ask.replace(/\s+/g, ' ').trim().slice(0, 60)
  db.prepare(
    `INSERT INTO tickets (id,gid,no,title,kind,severity,side,status,repro,expected,actual,evidence,impact,
                          created_by,assignee,created_at,updated_at)
     VALUES (?1,?2,?3,?4,'task','','','assigned','','','','','',?5,?6,?7,?7)`,
  ).run(id, GID, no, title, hostName, memberName, now())
  db.prepare('UPDATE tickets SET deps=?1, deliverable=?2, task_key=?3 WHERE id=?4').run(
    JSON.stringify([]), JSON.stringify(['src/app.ts']), taskKey, id,
  )
  db.prepare(
    `INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at)
     VALUES ('',?1,'ticket',?2,?3,?4)`,
  ).run(GID, id, JSON.stringify({ from: 'new', to: 'assigned', by: memberName }), now())
  return id
}

function moveTicket(id: string, to: string, actor: string, evidence = ''): void {
  const row = db.prepare('SELECT status FROM tickets WHERE id=?1').get(id) as { status?: string } | undefined
  if (!row) throw new Error('找不到工单')
  const from = String(row.status ?? '')
  if (!TICKET_STATES.includes(to)) throw new Error(`未知状态：${to}`)
  if (!ticketStatusOk(from, to)) throw new Error(`不允许的状态流转：${from} → ${to}`)
  db.prepare('UPDATE tickets SET status=?1, evidence=?2, updated_at=?3 WHERE id=?4').run(to, evidence, now(), id)
  db.prepare(
    `INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at)
     VALUES ('',?1,'ticket',?2,?3,?4)`,
  ).run(GID, id, JSON.stringify({ from, to, by: actor }), now())
}

const show = (id: string) => {
  const t = db.prepare('SELECT no,title,status,created_by,assignee,evidence FROM tickets WHERE id=?1').get(id) as any
  const ev = (
    db.prepare("SELECT payload FROM run_events WHERE type='ticket' AND task_id=?1 ORDER BY id").all(id) as any[]
  ).map((r) => {
    try {
      return JSON.parse(String(r.payload ?? '{}'))
    } catch {
      return {}
    }
  })
  console.log(`  工单 #${t.no} ${t.title}`)
  console.log(`  状态=${t.status}  创建人=${t.created_by}  经手人=${t.assignee}`)
  console.log(`  流转链：${ev.map((e) => `${e.from}→${e.to}(${e.by})`).join(' | ')}`)
  console.log(`  证据：${String(t.evidence).slice(0, 90)}`)
  return t
}

console.log('=== 场景 A：测试通过 → 允许进负责人验收 ===')
const devTk = createDispatchTicket('kimi', 'deepseek', '【任务】搭出前端骨架', 't1')
const testTk = createDispatchTicket('deepseek', 'GLM', '【测试】搭出前端骨架', 't1#test')
moveTicket(devTk, 'testing', 'GLM')
moveTicket(testTk, 'testing', 'GLM')
moveTicket(testTk, 'verify', 'kimi', '测试通过：产物齐全')
moveTicket(devTk, 'verify', 'GLM', '【测试通过】用例全部通过')
const a = show(devTk)
show(testTk)
const okA = a.status === 'verify' && a.created_by === 'kimi' && a.assignee === 'deepseek'

console.log('\n=== 场景 B：测试不通过 → 打回开发 ===')
const devTk2 = createDispatchTicket('kimi', 'Qwen', '【任务】实现登录接口', 't2')
const testTk2 = createDispatchTicket('Qwen', 'GLM', '【测试】实现登录接口', 't2#test')
moveTicket(devTk2, 'testing', 'GLM')
moveTicket(testTk2, 'testing', 'GLM')
moveTicket(testTk2, 'fixing', 'kimi', '缺陷：缺少参数校验')
moveTicket(devTk2, 'fixing', 'GLM', '【测试未通过】缺少参数校验')
const b = show(devTk2)
show(testTk2)
const okB = b.status === 'fixing'

console.log('\n=== 场景 C：返工后复测通过 ===')
moveTicket(devTk2, 'testing', 'GLM')
moveTicket(devTk2, 'verify', 'GLM', '【测试通过】已修复')
const c = show(devTk2)
const okC = c.status === 'verify'

console.log('\n=== 场景 D：跳过测试直接进验收（应被拒） ===')
const devTk3 = createDispatchTicket('kimi', 'deepseek', '【任务】直接验收', 't3')
let blocked = false
try {
  moveTicket(devTk3, 'verify', 'kimi')
} catch (e) {
  blocked = true
  console.log('  ✅ 被状态机拦下：', String((e as Error).message))
}
const d = db.prepare('SELECT status FROM tickets WHERE id=?1').get(devTk3) as { status: string }
console.log('  工单仍停在：', d.status)

console.log('\n=== AI 交互面板会看到的交接（createdBy → assignee）===')
const rows = db.prepare(
  "SELECT no,title,created_by,assignee,status FROM tickets WHERE id IN (?,?,?,?,?) ORDER BY no",
).all(devTk, testTk, devTk2, testTk2, devTk3) as any[]
for (const r of rows) console.log(`  ${String(r.created_by).padEnd(9)} → ${String(r.assignee).padEnd(9)}｜#${r.no} ${r.title}｜${r.status}`)

const ok = okA && okB && okC && blocked && d.status === 'assigned'
console.log('\n集成结果：', ok ? '✅ 全部通过' : '❌ 有失败')
db.close()
process.exit(ok ? 0 : 1)
