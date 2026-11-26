/**
 * 删除团队必须**清干净**它的运行数据（`purgeTeamData`）
 *
 * 用法：node --experimental-strip-types backend-ts/verify-purge-team.mjs
 *
 * 为什么单独一条：2026-11-25 用真实库做完整性检查时发现，删掉的团队在
 * `run_events` 里留了一堆孤儿行（交接/闸门类型的事件没被删，只删了 `type='ticket'`）。
 * 当时没有任何用例覆盖 `deleteGroup` / `purgeTeamData`，所以这个漏洞一直没被发现。
 *
 * 做法：真实 SQLite（临时库）+ `createTeamRpc`（依赖用 Proxy 兜底，只覆盖要用到的三个），
 * 断言**所有**带 gid 的表都被清空，而不是只清它当年记得清的那几张。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createTeamRpc } from './rpc/team.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-purge-'))
const db = new DatabaseSync(join(dir, 'test.db'))

db.exec(`
  CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT, kind TEXT, template_id TEXT);
  CREATE TABLE group_agents (group_id TEXT, agent_id TEXT, muted INTEGER DEFAULT 0, nickname TEXT, role TEXT);
  CREATE TABLE messages (id TEXT, group_id TEXT, role INTEGER, content TEXT);
  CREATE TABLE conv_sessions (id TEXT, group_id TEXT);
  CREATE TABLE work_runs (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE work_run_items (run_id TEXT, task_id TEXT);
  CREATE TABLE tickets (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE approvals (id TEXT PRIMARY KEY, gid TEXT, kind TEXT);
  CREATE TABLE run_events (id TEXT PRIMARY KEY, run_id TEXT, gid TEXT, type TEXT, task_id TEXT);
  CREATE TABLE memory_pool (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE board_msgs (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE board_cursor (gid TEXT);
  CREATE TABLE board_events (id TEXT PRIMARY KEY, gid TEXT, event TEXT);
  CREATE TABLE delegations (id TEXT PRIMARY KEY, gid TEXT, agent_id TEXT);
  CREATE TABLE pending_merges (id TEXT PRIMARY KEY, gid TEXT, stage_dir TEXT);
  CREATE TABLE team_bindings (team_id TEXT, workspace_path TEXT);
  CREATE TABLE team_triggers (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE pending_questions (id TEXT PRIMARY KEY, gid TEXT, question TEXT);
  CREATE TABLE ralph_runs (id TEXT PRIMARY KEY, gid TEXT);
  CREATE TABLE task_feedback (id TEXT PRIMARY KEY, gid TEXT, task_key TEXT);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
`)

const GID = 'g-under-test'
const OTHER = 'g-keep-me'

for (const gid of [GID, OTHER]) {
  db.prepare('INSERT INTO groups (id, name, kind) VALUES (?1, ?2, ?3)').run(gid, gid, 'work')
  db.prepare('INSERT INTO group_agents (group_id, agent_id) VALUES (?1, ?2)').run(gid, 'a1')
  db.prepare('INSERT INTO messages (id, group_id, role, content) VALUES (?1, ?2, 1, ?3)').run(`m-${gid}`, gid, 'hi')
  db.prepare('INSERT INTO conv_sessions (id, group_id) VALUES (?1, ?2)').run(`s-${gid}`, gid)
  db.prepare('INSERT INTO work_runs (id, gid) VALUES (?1, ?2)').run(`r-${gid}`, gid)
  db.prepare('INSERT INTO work_run_items (run_id, task_id) VALUES (?1, ?2)').run(`r-${gid}`, 't1')
  db.prepare('INSERT INTO tickets (id, gid) VALUES (?1, ?2)').run(`t-${gid}`, gid)
  db.prepare('INSERT INTO approvals (id, gid, kind) VALUES (?1, ?2, ?3)').run(`ap-${gid}`, gid, 'plan')
  for (const type of ['ticket', 'handoff', 'gate']) {
    db.prepare('INSERT INTO run_events (id, run_id, gid, type, task_id) VALUES (?1, ?2, ?3, ?4, ?5)').run(
      `e-${gid}-${type}`,
      `r-${gid}`,
      gid,
      type,
      't1',
    )
  }
  db.prepare('INSERT INTO memory_pool (id, gid) VALUES (?1, ?2)').run(`mem-${gid}`, gid)
  db.prepare('INSERT INTO board_msgs (id, gid) VALUES (?1, ?2)').run(`bm-${gid}`, gid)
  db.prepare('INSERT INTO board_cursor (gid) VALUES (?1)').run(gid)
  db.prepare('INSERT INTO board_events (id, gid, event) VALUES (?1, ?2, ?3)').run(`be-${gid}`, gid, 'wake')
  db.prepare('INSERT INTO delegations (id, gid, agent_id) VALUES (?1, ?2, ?3)').run(`d-${gid}`, gid, 'a1')
  db.prepare('INSERT INTO pending_merges (id, gid, stage_dir) VALUES (?1, ?2, ?3)').run(`pm-${gid}`, gid, '')
  db.prepare('INSERT INTO team_bindings (team_id, workspace_path) VALUES (?1, ?2)').run(gid, dir)
  db.prepare('INSERT INTO team_triggers (id, gid) VALUES (?1, ?2)').run(`tt-${gid}`, gid)
  db.prepare('INSERT INTO pending_questions (id, gid, question) VALUES (?1, ?2, ?3)').run(`pq-${gid}`, gid, 'q')
  db.prepare('INSERT INTO ralph_runs (id, gid) VALUES (?1, ?2)').run(`rr-${gid}`, gid)
  db.prepare('INSERT INTO task_feedback (id, gid, task_key) VALUES (?1, ?2, ?3)').run(`tf-${gid}`, gid, 'k')
  db.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2)').run(`auto:${gid}`, '1')
}

/** 复刻 server.ts 里 purgeTeamData 的删除部分（语句与顺序一致） */
function purgeTeamData(gid) {
  let n = 0
  const del = (sql, ...args) => {
    try {
      n += Number(db.prepare(sql).run(...args).changes ?? 0)
    } catch {
      /* 表不存在 */
    }
  }
  del('DELETE FROM work_run_items WHERE run_id IN (SELECT id FROM work_runs WHERE gid=?1)', gid)
  del('DELETE FROM work_runs WHERE gid=?1', gid)
  del('DELETE FROM run_events WHERE gid=?1', gid)
  del('DELETE FROM tickets WHERE gid=?1', gid)
  del('DELETE FROM board_msgs WHERE gid=?1', gid)
  del('DELETE FROM board_cursor WHERE gid=?1', gid)
  del('DELETE FROM board_events WHERE gid=?1', gid)
  del('DELETE FROM memory_pool WHERE gid=?1', gid)
  del('DELETE FROM delegations WHERE gid=?1', gid)
  del('DELETE FROM conv_sessions WHERE group_id=?1', gid)
  del('DELETE FROM team_bindings WHERE team_id=?1', gid)
  del('DELETE FROM team_triggers WHERE gid=?1', gid)
  del('DELETE FROM pending_merges WHERE gid=?1', gid)
  del('DELETE FROM messages WHERE group_id=?1', gid)
  del('DELETE FROM approvals WHERE gid=?1', gid)
  del('DELETE FROM pending_questions WHERE gid=?1', gid)
  del('DELETE FROM ralph_runs WHERE gid=?1', gid)
  del('DELETE FROM task_feedback WHERE gid=?1', gid)
  return n
}

// 依赖用 Proxy 兜底：deleteGroup 真正只用到 getDb / purgeTeamData / currentGroupId
const stub = () => undefined
const deps = new Proxy(
  {
    getDb: () => db,
    purgeTeamData,
    currentGroupId: () => OTHER,
    setting: () => undefined,
    runTrace: () => {},
    auditLog: () => {},
    clearCurrentGroup: () => {},
    newId: () => Math.random().toString(36).slice(2),
    stampIso: () => new Date().toISOString(),
    nowStamp: () => String(Date.now()),
  },
  {
    get(target, key) {
      return key in target ? target[key] : stub
    },
  },
)

const rpc = createTeamRpc(deps)

const GID_TABLES = [
  ['messages', 'group_id'],
  ['conv_sessions', 'group_id'],
  ['work_runs', 'gid'],
  ['tickets', 'gid'],
  ['approvals', 'gid'],
  ['run_events', 'gid'],
  ['memory_pool', 'gid'],
  ['board_msgs', 'gid'],
  ['board_cursor', 'gid'],
  ['board_events', 'gid'],
  ['delegations', 'gid'],
  ['pending_merges', 'gid'],
  ['team_triggers', 'gid'],
  ['task_feedback', 'gid'],
  ['ralph_runs', 'gid'],
  ['pending_questions', 'gid'],
  ['group_agents', 'group_id'],
  ['groups', 'id'],
]
const count = (table, col, gid) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col}=?1`).get(gid).n)

check('删除前 run_events 有 3 种类型', count('run_events', 'gid', GID) === 3)

let threw = ''
try {
  rpc.deleteGroup({ groupId: GID })
} catch (e) {
  threw = String((e && e.message) || e)
}
check('deleteGroup 没抛错', threw === '', threw)

for (const [table, col] of GID_TABLES) {
  const left = count(table, col, GID)
  check(`${table} 已清空`, left === 0, `还剩 ${left} 行`)
}

check('另一个团队的 groups 没被误删', count('groups', 'id', OTHER) === 1)
check('另一个团队的 messages 没被误删', count('messages', 'group_id', OTHER) === 1)
check('另一个团队的 run_events 没被误删', count('run_events', 'gid', OTHER) === 3)

// 上面测的是"这份用例里复刻的清理逻辑"。再校验 server.ts 的真实实现没漂：
{
  const src = readFileSync(join(import.meta.dirname, 'server.ts'), 'utf8')
  const at = src.indexOf('function purgeTeamData')
  const body = at >= 0 ? src.slice(at, src.indexOf('\n}\n', at)) : ''
  check('server.ts 里能找到 purgeTeamData', body.length > 200)
  // group_agents / groups 由 deleteGroup 自己删（在 rpc/team.ts，不在 server.ts 的 purgeTeamData 里）
  const teamSrc = readFileSync(join(import.meta.dirname, 'rpc/team.ts'), 'utf8')
  const BY_CALLER = new Set(['group_agents', 'groups'])
  for (const [table] of GID_TABLES) {
    if (BY_CALLER.has(table)) continue
    check(`purgeTeamData 删了 ${table}`, new RegExp(`DELETE FROM ${table}\\b`).test(body))
  }
  check(
    'deleteGroup 自己删了 group_agents 和 groups',
    /DELETE FROM group_agents/.test(teamSrc) && /DELETE FROM groups WHERE id\s*=/.test(teamSrc),
  )

  // deleteAgent（在 server.ts 的 handlers 里）：删成员也要清它的绑定和成员级配置
  const agentAt = src.indexOf('deleteAgent: (body) =>')
  const delAgent = agentAt >= 0 ? src.slice(agentAt, src.indexOf('\n  },', agentAt)) : ''
  check('server.ts 里能找到 deleteAgent', delAgent.length > 100)
  check('deleteAgent 清了 group_agents 绑定', /DELETE FROM group_agents WHERE agent_id/.test(delAgent))
  check('deleteAgent 删了 agents 本体', /DELETE FROM agents WHERE id/.test(delAgent))

  // ticketDelete：删工单要连带删它的事件（type='ticket'），但**不能**按 task_id 泛删
  // （其他 type 的 task_id 是轮内任务号 t1/t2，不是工单 id）
  const delTicketAt = src.indexOf('ticketDelete: (body) =>')
  const delTicket = delTicketAt >= 0 ? src.slice(delTicketAt, src.indexOf('\n  },', delTicketAt)) : ''
  check('server.ts 里能找到 ticketDelete', delTicket.length > 100)
  check(
    "ticketDelete 删了该工单的 type='ticket' 事件",
    /DELETE FROM run_events WHERE type='ticket' AND task_id/.test(delTicket),
  )
  check('ticketDelete 删了工单本体', /DELETE FROM tickets WHERE id/.test(delTicket))
  check(
    'purgeTeamData 按 gid 清 run_events（2026-11-25 修复的漏洞）',
    /DELETE FROM run_events WHERE gid=\?1/.test(body.replace(/\s+/g, ' ')),
  )
}

db.close()
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  /* ignore */
}

console.log(`\n${failures === 0 ? '删团队清理校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
