/**
 * 清理历史脏数据（默认 dry-run，`--apply` 才动手，动前自动备份）
 *
 * 用法：
 *   node backend-ts/cleanup-stale-state.mjs                          # 只报告
 *   node backend-ts/cleanup-stale-state.mjs --apply                  # 执行（先备份库）
 *   node backend-ts/cleanup-stale-state.mjs --prune-events 90        # 额外：删 90 天前的 run_events
 *   node backend-ts/cleanup-stale-state.mjs --apply --prune-events 90
 *
 * 它处理两类问题，都是 2026-11-25 体检发现的**历史遗留**（不是当前代码的 bug，
 * 当前代码已经有回收器：`reapStaleDelegations` / `closeRun` 收尾 / 启动时 `expireApprovals`）：
 *
 *  A. 状态机不收尾
 *     · run_checkpoints：所属轮次已结束，检查点还挂着 running/pending
 *     · delegations：running 且 30 分钟没动
 *     · approvals：pending 且 expires_at 已过
 *
 *  B. 跨表孤儿引用（团队/成员已删，但行还在）
 *     · messages / conv_sessions / run_events / approvals / group_agents / memory_pool / board_*
 *
 * 只改"可以证明是垃圾"的行；不删任何有归属的数据。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = path.resolve(import.meta.dirname, '..')
const DB = path.join(ROOT, 'Release/data/agentteams.db')
const APPLY = process.argv.includes('--apply')
const ONLY = process.argv.includes('--orphans') ? 'orphans' : process.argv.includes('--states') ? 'states' : 'all'
// 事件保留期：**默认不动**。运行记录（run_events）目前没有自动保留策略（见 DEBT D-17），
// 想瘦身时显式传天数，例如 --prune-events 90。
const pruneIdx = process.argv.indexOf('--prune-events')
const PRUNE_DAYS = pruneIdx > 0 ? Number(process.argv[pruneIdx + 1]) : 0

if (!fs.existsSync(DB)) {
  console.error(`没有库：${DB}`)
  process.exit(2)
}

const db = new DatabaseSync(DB)
const has = (t) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n > 0
const cols = (t) => (has(t) ? db.prepare(`PRAGMA table_info(${t})`).all().map((r) => String(r.name)) : [])
const count = (sql, ...args) => Number(db.prepare(sql).get(...args).n)

const tasks = []

// ─── A. 状态机不收尾 ───────────────────────────────────────────────
if (ONLY !== 'orphans') {
  if (has('run_checkpoints') && has('work_runs')) {
    const n = count(
      "SELECT COUNT(*) AS n FROM run_checkpoints c WHERE c.status IN ('running','pending') AND c.run_id IN (SELECT id FROM work_runs WHERE status IN ('done','interrupted'))",
    )
    tasks.push({
      key: 'checkpoints-of-closed-runs',
      label: `检查点：所属轮次已结束，仍挂 running/pending（${n} 行）`,
      sql: "UPDATE run_checkpoints SET status='interrupted', updated_at=?1 WHERE status IN ('running','pending') AND run_id IN (SELECT id FROM work_runs WHERE status IN ('done','interrupted'))",
      args: [new Date().toISOString()],
      n,
    })
  }
  if (has('delegations')) {
    const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString()
    const n = count("SELECT COUNT(*) AS n FROM delegations WHERE status='running' AND updated_at < ?1", cutoff)
    tasks.push({
      key: 'stale-delegations',
      label: `委派：running 且 30 分钟没动（${n} 行）`,
      sql: "UPDATE delegations SET status='failed', result=?2, updated_at=?1 WHERE status='running' AND updated_at < ?1",
      args: [cutoff, '历史残留：服务重启时这条委派没结束，已标记失败'],
      n,
    })
  }
  if (has('approvals')) {
    const now = new Date().toISOString()
    const n = count("SELECT COUNT(*) AS n FROM approvals WHERE status='pending' AND COALESCE(expires_at,'')<>'' AND expires_at < ?1", now)
    tasks.push({
      key: 'expired-approvals',
      label: `审批：pending 但已过期（${n} 行）`,
      sql: "UPDATE approvals SET status='expired', decided_at=?1 WHERE status='pending' AND COALESCE(expires_at,'')<>'' AND expires_at < ?1",
      args: [now],
      n,
    })
  }
}

// ─── B. 跨表孤儿 ───────────────────────────────────────────────────
if (ONLY !== 'states') {
  const groupTables = [
    ['messages', 'group_id'],
    ['conv_sessions', 'group_id'],
    ['run_events', 'gid'],
    ['approvals', 'gid'],
    ['memory_pool', 'gid'],
    ['board_msgs', 'gid'],
    ['board_cursor', 'gid'],
    ['board_events', 'gid'],
    ['group_agents', 'group_id'],
    ['tickets', 'gid'],
    ['delegations', 'gid'],
  ]
  for (const [table, col] of groupTables) {
    if (!has(table)) continue
    if (!cols(table).includes(col)) continue
    const n = count(`SELECT COUNT(*) AS n FROM ${table} WHERE COALESCE(${col},'')<>'' AND ${col} NOT IN (SELECT id FROM groups)`)
    if (n === 0) continue
    tasks.push({
      key: `orphan-${table}`,
      label: `孤儿行：${table}.${col} 指向已删除的团队（${n} 行）`,
      sql: `DELETE FROM ${table} WHERE COALESCE(${col},'')<>'' AND ${col} NOT IN (SELECT id FROM groups)`,
      args: [],
      n,
    })
  }
  if (has('group_agents') && has('agents')) {
    const n = count("SELECT COUNT(*) AS n FROM group_agents WHERE COALESCE(agent_id,'')<>'' AND agent_id NOT IN (SELECT id FROM agents)")
    if (n > 0) {
      tasks.push({
        key: 'orphan-group_agents',
        label: `孤儿行：group_agents.agent_id 指向已删除的成员（${n} 行）`,
        sql: "DELETE FROM group_agents WHERE COALESCE(agent_id,'')<>'' AND agent_id NOT IN (SELECT id FROM agents)",
        args: [],
        n,
      })
    }
  }
}

// ─── C. 可选：裁剪历史运行事件（默认不动） ──────────────────────────
if (PRUNE_DAYS > 0 && has('run_events') && cols('run_events').includes('created_at')) {
  const cutoff = new Date(Date.now() - PRUNE_DAYS * 24 * 3600 * 1000).toISOString()
  const n = count('SELECT COUNT(*) AS n FROM run_events WHERE created_at < ?1', cutoff)
  tasks.push({
    key: `prune-events-${PRUNE_DAYS}d`,
    label: `运行事件：删 ${PRUNE_DAYS} 天前的记录（${n} 行）`,
    sql: 'DELETE FROM run_events WHERE created_at < ?1',
    args: [cutoff],
    n,
  })
}

// ─── 报告 / 执行 ───────────────────────────────────────────────────
const todo = tasks.filter((t) => t.n > 0)
console.log(`库：${DB}\n`)
if (!todo.length) {
  console.log('没有需要清理的行。')
  db.close()
  process.exit(0)
}
console.log(`待处理 ${todo.length} 类：`)
for (const t of todo) console.log(`  · ${t.label}`)
console.log(`  合计 ${todo.reduce((n, t) => n + t.n, 0)} 行\n`)

if (!APPLY) {
  console.log('（dry-run；加 --apply 才会执行，执行前会自动备份库）')
  db.close()
  process.exit(0)
}

// 备份
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const backup = `${DB}.bak-${stamp}`
try {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
} catch {
  /* 应用正在写时会失败，不影响 copy */
}
fs.copyFileSync(DB, backup)
for (const suffix of ['-wal', '-shm']) if (fs.existsSync(DB + suffix)) fs.copyFileSync(DB + suffix, backup + suffix)
console.log(`已备份：${backup}（${(fs.statSync(backup).size / 1024 / 1024).toFixed(2)} MB）\n`)

let changed = 0
for (const t of todo) {
  try {
    const res = db.prepare(t.sql).run(...t.args)
    const n = Number(res.changes ?? 0)
    changed += n
    console.log(`  ✓ ${t.key}：${n} 行`)
  } catch (e) {
    console.error(`  ✗ ${t.key}：${String(e?.message ?? e)}`)
  }
}

const left = new DatabaseSync(DB, { readOnly: true })
const remaining = left
  .prepare("SELECT COUNT(*) AS n FROM run_checkpoints c WHERE c.status IN ('running','pending') AND c.run_id IN (SELECT id FROM work_runs WHERE status IN ('done','interrupted'))")
  .get().n
left.close()
db.close()

console.log(`\n共处理 ${changed} 行；清理后"已结束轮次里挂着的检查点"剩 ${remaining} 行`)
console.log('下一步：node --experimental-strip-types backend-ts/probe/state-audit.ts（应该全绿）')
process.exitCode = 0
