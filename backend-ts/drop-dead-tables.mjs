/**
 * 删除"已废弃"的空表
 *
 * 用法：
 *   node backend-ts/drop-dead-tables.mjs            # 默认 dry-run，只报告
 *   node backend-ts/drop-dead-tables.mjs --apply    # 真正删（会先备份库）
 *
 * 删什么：代码里**完全不再引用**、且当前**0 行**的历史表。名单写死在下面，
 * 每条都必须同时满足两个条件才会被删：
 *   · 行数 === 0；
 *   · 代码里没有 `CREATE TABLE` 也没有 `INSERT/UPDATE/DELETE FROM`（只看注释不算引用）。
 *
 * 安全措施：
 *   1. 先复制一份 `agentteams.db.bak-<时间戳>`；
 *   2. 任何一张表不满足条件就跳过（不删）；
 *   3. `--apply` 才动手，默认只报告。
 *
 * 删完记得重新导出 schema：`node backend-ts/export-schema.mjs`
 * （`verify-schema-sql` 会立刻提示你）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = path.resolve(import.meta.dirname, '..')
const DB = path.join(ROOT, 'Release/data/agentteams.db')
const APPLY = process.argv.includes('--apply')

/** 候选表：为什么它们算废弃 */
const CANDIDATES = {
  decision_gates: '旧"决策闸门"，功能整条删除（DECISIONS D2），代码 0 引用',
  pending_plans: '旧 JSON 计划卡，随旧计划卡删除（DECISIONS D4），代码 0 引用',
  project_memory: '项目模式专属，功能整条删除，代码 0 引用',
  projects: '项目模式，功能整条删除，代码 0 引用',
  project_tasks: '项目模式，功能整条删除，代码 0 引用',
  agent_memory: '旧 KV 记忆，已并入 memory_pool，代码 0 引用',
  board_tasks: '旧看板表，由 tickets 取代，代码 0 引用',
  team_runs: '旧团队运行账本，由 work_runs 取代，代码 0 引用',
  team_run_items: '旧账本明细，由 work_run_items 取代，代码 0 引用',
}

if (!fs.existsSync(DB)) {
  console.error(`❌ 没有库：${DB}`)
  process.exit(2)
}

// ── 收集代码引用（排除注释行）──
const files = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) {
      if (!['node_modules', 'dist', 'probe'].includes(e.name)) walk(p)
    } else if (e.name.endsWith('.ts')) files.push(p)
  }
}
walk(path.join(ROOT, 'backend-ts'))
const codeLines = []
for (const f of files) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const t = line.trim()
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue
    codeLines.push(t)
  }
}
const codeText = codeLines.join('\n')

const db = new DatabaseSync(DB)
const plan = []
for (const [table, why] of Object.entries(CANDIDATES)) {
  const exists = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(table).n > 0
  if (!exists) {
    plan.push({ table, why, action: 'skip', reason: '表不存在' })
    continue
  }
  const rows = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n
  const referenced = new RegExp(`\\b(?:FROM|INTO|UPDATE|TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?)${table}\\b`, 'i').test(codeText)
  if (rows > 0) plan.push({ table, why, action: 'skip', reason: `${rows} 行，不为空` })
  else if (referenced) plan.push({ table, why, action: 'skip', reason: '代码里还有语句引用' })
  else plan.push({ table, why, action: 'drop', reason: '0 行 + 代码 0 引用' })
}

console.log(`库：${DB}\n`)
for (const p of plan) {
  const mark = p.action === 'drop' ? '🗑 ' : '· '
  console.log(`${mark}${p.table.padEnd(18)} ${p.action === 'drop' ? '将删除' : `跳过（${p.reason}）`}`)
  console.log(`   ${p.why}`)
}

const toDrop = plan.filter((p) => p.action === 'drop')
console.log(`\n可删 ${toDrop.length} 张 / 候选 ${plan.length} 张`)

if (!APPLY) {
  db.close()
  console.log('\n（dry-run；加 --apply 才会真删，删前会自动备份）')
  process.exit(0)
}

if (!toDrop.length) {
  db.close()
  console.log('没有可删的表。')
  process.exit(0)
}

// ── 备份 ──
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const backup = `${DB}.bak-${stamp}`
try {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)') // 尽量把 WAL 合并进主库，备份才完整
} catch {
  /* 应用正在写时可能失败，不影响后续 copy */
}
fs.copyFileSync(DB, backup)
for (const suffix of ['-wal', '-shm']) {
  if (fs.existsSync(DB + suffix)) fs.copyFileSync(DB + suffix, backup + suffix)
}
console.log(`\n已备份：${backup}（${(fs.statSync(backup).size / 1024 / 1024).toFixed(2)} MB）`)

// ── 删 ──
let dropped = 0
for (const p of toDrop) {
  try {
    db.exec(`DROP TABLE "${p.table}"`)
    dropped++
    console.log(`  ✓ 删除 ${p.table}`)
  } catch (e) {
    console.error(`  ✗ 删除 ${p.table} 失败：${String(e?.message ?? e)}`)
  }
}
db.close()

const left = fs.existsSync(DB) ? new DatabaseSync(DB, { readOnly: true }) : null
const remaining = left ? left.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n : -1
left?.close()

console.log(`\n删除 ${dropped} 张；库里剩 ${remaining} 张表`)
console.log('下一步：node backend-ts/export-schema.mjs（重新导出结构快照）')
process.exitCode = dropped === toDrop.length ? 0 : 1
