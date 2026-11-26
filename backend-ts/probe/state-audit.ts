/**
 * 状态机体检：哪些行停在"非终态"、停了多久、有没有回收器
 *
 * 用法：node --experimental-strip-types backend-ts/probe/state-audit.ts [--hours 24]
 *
 * 为什么需要它：2026-11-25 连着修了三处"状态机没人收尾"（成员静默消失、
 * 委派挂 481 小时、检查点挂 45 行 running）。这三处都不是某一张表的问题，
 * 而是"有状态却没有统一收尾约定"这一整类问题。手工查一次就完了，
 * 下次改动又会冒出来 —— 所以做成脚本，随时能跑。
 *
 * 做法：对每张带状态的表声明「终态集合」，把停在非终态且超过阈值的行列出来，
 * 并标注这个状态**应不应该**被自动回收（`expect` 字段）：
 *   · auto  —— 有回收器（启动 sweep / closeRun / 懒过期），出现陈旧行就是 bug
 *   · human —— 等人处理（待验收 / 待回答 / 待合并），陈旧是正常业务状态
 *
 * 只读，不写库。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DB = path.join(ROOT, 'Release/data/agentteams.db')
if (!fs.existsSync(DB)) {
  console.log('没有库，跳过')
  process.exit(2)
}

const argHours = process.argv.indexOf('--hours')
const HOURS = argHours > 0 ? Number(process.argv[argHours + 1]) || 24 : 24

const db = new DatabaseSync(DB, { readOnly: true })
const has = (t) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n > 0
const cols = (t) => (has(t) ? db.prepare(`PRAGMA table_info(${t})`).all().map((r) => String(r.name)) : [])

/**
 * spec: 表 / 状态列 / 非终态集合 / 回收方式 / 时间列
 */
const SPEC = [
  { table: 'work_runs', col: 'status', active: ['running'], expect: 'auto', time: 'updated_at', why: '启动 recoverRunCheckpoints / closeRun 收尾' },
  { table: 'delegations', col: 'status', active: ['running'], expect: 'auto', time: 'updated_at', why: '启动 reapStaleDelegations（2026-11-25 加）' },
  { table: 'run_checkpoints', col: 'status', active: ['running', 'pending'], expect: 'auto', time: 'updated_at', extra: "AND run_id IN (SELECT id FROM work_runs WHERE status='running')", why: 'closeRun 收尾（2026-11-25 加）；只查所属轮次仍在跑的，历史行不算' },
  { table: 'approvals', col: 'status', active: ['pending'], expect: 'auto', time: 'created_at', extra: "AND COALESCE(expires_at,'')<>''", why: 'expireApprovals 懒过期（ttl=0 的高危确认按设计不过期，已排除）' },
  { table: 'tickets', col: 'status', active: ['verify', 'new', 'assigned', 'testing', 'fixing'], expect: 'human', time: 'updated_at', why: '等人验收/推进' },
  { table: 'pending_questions', col: 'status', active: ['pending'], expect: 'human', time: 'created_at', why: '等成员提问被回答' },
  { table: 'pending_merges', col: 'status', active: ['pending', 'blocked'], expect: 'human', time: 'created_at', why: '等合并确认' },
  { table: 'ralph_runs', col: 'status', active: ['running'], expect: 'auto', time: 'created_at', why: '应由收尾逻辑标 stopped' },
]

const now = Date.now()
const ageH = (ts) => {
  const t = Date.parse(String(ts ?? '').replace(' ', 'T'))
  return Number.isFinite(t) ? Math.round((now - t) / 3600000) : null
}

let suspicious = 0
console.log(`状态机体检（阈值 ${HOURS} 小时）\n`)

for (const s of SPEC) {
  if (!has(s.table)) {
    console.log(`· ${s.table}: 表不存在，跳过`)
    continue
  }
  const c = cols(s.table)
  if (!c.includes(s.col)) {
    console.log(`· ${s.table}: 没有 ${s.col} 列，跳过`)
    continue
  }
  const timeCol = c.includes(s.time) ? s.time : c.includes('updated_at') ? 'updated_at' : 'created_at'
  const byStatus = db
    .prepare(`SELECT ${s.col} AS st, COUNT(*) AS n FROM ${s.table} GROUP BY ${s.col} ORDER BY n DESC`)
    .all()
  const activeList = s.active.map((a) => `'${a}'`).join(',')
  // extra：按设计本就"不该被自动收尾"的行在 SQL 里就排掉（如 approvals ttl=0、已结束轮次的历史检查点）
  const extra = String((s as { extra?: string }).extra ?? '')
  const stale = db
    .prepare(`SELECT COUNT(*) AS n FROM ${s.table} WHERE ${s.col} IN (${activeList}) ${extra}`)
    .get().n
  const oldRows = db
    .prepare(`SELECT ${s.col} AS st, ${timeCol} AS ts FROM ${s.table} WHERE ${s.col} IN (${activeList}) ${extra}`)
    .all()
    .map((r) => ({ st: String(r.st), h: ageH(r.ts) }))
    .filter((r) => typeof r.h === 'number')
  const oldest = oldRows.sort((a, b) => b.h - a.h)[0]
  const bad = s.expect === 'auto' ? oldRows.filter((r) => r.h >= HOURS) : []

  const statusText = byStatus.map((r) => `${r.st}=${r.n}`).join(' ')
  console.log(`${bad.length ? '✗' : '✓'} ${s.table.padEnd(18)} ${statusText}`)
  console.log(`   非终态 ${stale} 行${oldest ? `，最老 ${oldest.h}h（${oldest.st}）` : ''}  回收方式：${s.expect === 'auto' ? '自动' : '等人'}`)
  if (s.expect === 'auto') console.log(`   说明：${s.why}`)
  if (bad.length) {
    suspicious += bad.length
    const top = bad.sort((a, b) => b.h - a.h).slice(0, 3).map((r) => `${r.st}/${r.h}h`)
    console.log(`   ✗ ${bad.length} 行超过 ${HOURS}h 仍在非终态：${top.join(', ')} —— 应收尾但没收`)
  }
}

db.close()
console.log(
  suspicious === 0
    ? `\n没有"该收尾却没收"的行（等人处理的状态不算）`
    : `\n${suspicious} 行该收尾却没收 —— 看上面标 ✗ 的表`,
)
process.exitCode = suspicious === 0 ? 0 : 1
