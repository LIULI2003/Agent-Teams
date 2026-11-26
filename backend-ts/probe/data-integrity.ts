/**
 * 真实库的跨表引用完整性检查（只读）。
 *
 * 用法：node --experimental-strip-types backend-ts/probe/data-integrity.ts
 *
 * 为什么需要它：`verify-*` 用的是"临时库 + 造的数据"，永远不会有孤儿行。
 * 但真实库跑了几百轮任务之后，可能出现：工单指向已删的团队 / 成员、成员绑定指向已删的成员、
 * 委派指向已删的工单、消息属于已删的团队……
 *
 * 做法：列名不写死 —— 每张表在 `gid` / `group_id` 里自动找；
 * 没有这两个列的表用显式 SQL（如 `work_run_items` 只能通过 `run_id` 关联 `work_runs.gid`）。
 *
 * 只读，不修数据。发现孤儿只报告，删不删由人定。
 */
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import fs from 'node:fs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DB = path.join(ROOT, 'Release/data/agentteams.db')

if (!fs.existsSync(DB)) {
  console.log('没有库，跳过')
  process.exit(2)
}

const db = new DatabaseSync(DB, { readOnly: true })
const has = (t: string) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n > 0
const ids = (t: string) => (has(t) ? new Set(db.prepare(`SELECT id FROM ${t}`).all().map((r) => String(r.id))) : new Set<string>())
const cols = (t: string) => (has(t) ? db.prepare(`PRAGMA table_info(${t})`).all().map((r) => String(r.name)) : [])

// 刻意不参与"团队引用"检查的表：
//   · token_usage   —— 全局按（成员 + 天）记账，usage 面板不按团队过滤；按 gid 删会抹掉历史用量
//   · group_agents  —— 由 deleteGroup 在 purgeTeamData 之后自己删（不在 purgeTeamData 里）
const INTENTIONAL_SKIP = new Set(['token_usage', 'group_agents'])
const groups = ids('groups')
const agents = ids('agents')
// delegations 的 agent / parent 存的是**成员名**（不是 id）：单独建一个名字集合来查
const agentNames = has('agents')
  ? new Set((db.prepare('SELECT name FROM agents').all() as Array<{ name: unknown }>).map((r) => String(r.name)))
  : new Set<string>()
const tickets = ids('tickets')
const runs = ids('work_runs')

/** 一条检查：从 table 里取候选列的不同值，看是否都在 ref 里 */
function checkColumn(table: string, ref: Set<string>, label: string) {
  if (!has(table)) return
  if (INTENTIONAL_SKIP.has(table) && ref === groups) {
    console.log(`· ${label}：按设计跳过（见文件头 INTENTIONAL_SKIP）`)
    return
  }
  const c = cols(table)
  const col = ['gid', 'group_id'].find((x) => c.includes(x))
  if (!col) {
    console.log(`· ${label}：${table} 没有 gid/group_id 列，跳过`)
    return
  }
  const rows = db.prepare(`SELECT DISTINCT ${col} AS v FROM ${table}`).all() as Array<{ v: unknown }>
  report(label, rows.map((r) => r.v), ref)
}

/** 一条检查：任意 SQL 取出一列值（列不存在就跳过，不当失败） */
function checkSql(sql: string, ref: Set<string>, label: string) {
  let rows: Array<{ v: unknown }> = []
  try {
    rows = db.prepare(sql).all() as Array<{ v: unknown }>
  } catch {
    console.log(`· ${label}：列不匹配，跳过`)
    return
  }
  report(label, rows.map((r) => r.v), ref)
}

let bad = 0
function report(label: string, values: unknown[], ref: Set<string>) {
  const real = values.filter((v) => v != null && v !== '')
  const orphans = [...new Set(real.filter((v) => !ref.has(String(v))))]
  if (orphans.length) {
    bad++
    console.log(`✗ ${label}：${orphans.length} 个孤儿引用 → ${orphans.slice(0, 4).map(String).join(', ')}`)
  } else {
    console.log(`✓ ${label}：${real.length} 个引用全部有效`)
  }
}

checkColumn('tickets', groups, '工单 → 团队')
checkColumn('messages', groups, '消息 → 团队')
checkColumn('conv_sessions', groups, '会话 → 团队')
checkColumn('delegations', groups, '委派 → 团队')
checkColumn('memory_pool', groups, '记忆池 → 团队')
checkColumn('board_msgs', groups, '信箱 → 团队')
checkColumn('run_events', groups, '运行事件 → 团队')
checkColumn('approvals', groups, '审批 → 团队')

if (has('group_agents')) checkColumn('group_agents', groups, '成员绑定 → 团队')
if (has('group_agents')) checkSql('SELECT DISTINCT agent_id AS v FROM group_agents', agents, '成员绑定 → 成员')
if (has('delegations')) checkSql('SELECT DISTINCT agent AS v FROM delegations', agentNames, '委派 → 成员名')

// 没有 gid 的表：通过父表关联
if (has('work_run_items') && has('work_runs')) {
  checkSql(
    'SELECT DISTINCT r.gid AS v FROM work_run_items i JOIN work_runs r ON r.id = i.run_id',
    groups,
    '运行明细 → 团队（经 work_runs）',
  )
  checkSql('SELECT DISTINCT run_id AS v FROM work_run_items', runs, '运行明细 → 运行')
}
if (has('board_events')) checkSql('SELECT DISTINCT gid AS v FROM board_events', groups, '唤醒游标 → 团队')

// 按"实体"再查两条：
// ① 工单事件（type='ticket'）的 task_id 必须是现存工单 —— 删工单时事件要跟着删（2026-11-25 修的）
// ② 委派的 parent 必须是现存**成员名**（2026-11-25 更正：parent 存的是父成员名，
//    不是委派 id；以前拿它跟 delegations.id 比，对真实数据是稳定误报）
if (has('run_events')) {
  checkSql("SELECT DISTINCT task_id AS v FROM run_events WHERE type='ticket'", tickets, '工单事件 → 工单')
}
if (has('delegations')) {
  checkSql("SELECT DISTINCT parent AS v FROM delegations WHERE COALESCE(parent,'') <> ''", agentNames, '委派 → 父成员名')
}

console.log(bad === 0 ? '\n没有跨表孤儿引用' : `\n${bad} 类孤儿引用（只报告，未修改数据）`)
db.close()
