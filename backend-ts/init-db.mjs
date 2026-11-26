/**
 * 用 schema.sql 初始化一个空数据库
 *
 * 用法：
 *   node backend-ts/init-db.mjs                    # 建到默认位置 Release/data/agentteams.db
 *   node backend-ts/init-db.mjs <路径>             # 建到指定文件
 *   node backend-ts/init-db.mjs <路径> --force     # 文件已存在也重建（会覆盖！）
 *
 * 背景：`Release/` 和 `*.db` 都被 .gitignore 忽略，所以**全新克隆没有库** ——
 * 后端起来后是 `db=missing`，所有要库的功能都不工作（见 docs/DEBT.md D-9）。
 *
 * 这个脚本是那个问题的**工具级解法**（不改启动流程、不影响已有安装）：
 * 用 `backend-ts/schema.sql`（26 张表 / 14 个索引）建一个结构完备的空库，
 * 服务和迁移在上面能正常跑。
 *
 * 注意：**建的是空库** —— 没有团队、成员、模型配置。首次使用仍需在界面里建团队。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ROOT = path.resolve(import.meta.dirname, '..')
const SCHEMA = path.join(import.meta.dirname, 'schema.sql')

const args = process.argv.slice(2)
const force = args.includes('--force')
const target = args.filter((a) => !a.startsWith('--'))[0]
const dbPath = target ? path.resolve(target) : path.join(ROOT, 'Release/data/agentteams.db')

if (!fs.existsSync(SCHEMA)) {
  console.error(`❌ 找不到 ${SCHEMA}；先跑 node backend-ts/export-schema.mjs`)
  process.exit(2)
}
if (fs.existsSync(dbPath) && !force) {
  console.error(`❌ 已存在：${dbPath}\n   要覆盖请加 --force（原文件会被删除）`)
  process.exit(2)
}

if (fs.existsSync(dbPath)) {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = dbPath + suffix
    if (fs.existsSync(f)) fs.rmSync(f)
  }
  console.log(`已删除旧库：${dbPath}`)
}
fs.mkdirSync(path.dirname(dbPath), { recursive: true })

// schema.sql 里除了 DDL 还有注释；按分号切成语句逐条执行
const ddl = fs.readFileSync(SCHEMA, 'utf8')
const noComments = ddl.replace(/^\s*--[^\n]*$/gm, '')
const statements = noComments
  .split(/;\s*(?:\r?\n|$)/)
  .map((s) => s.trim())
  .filter((s) => s.length > 0)

const db = new DatabaseSync(dbPath)
let ok = 0
let failed = 0
for (const stmt of statements) {
  try {
    db.exec(stmt)
    ok++
  } catch (e) {
    failed++
    console.error(`  ✗ 执行失败：${String(e?.message ?? e).slice(0, 80)}`)
    console.error(`    语句：${stmt.slice(0, 100).replace(/\s+/g, ' ')}`)
  }
}

const tables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n
const indexes = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'").get().n
db.close()

const size = fs.statSync(dbPath).size
console.log(`\n✅ 已初始化：${dbPath}`)
console.log(`   语句 ${ok} 条成功 / ${failed} 条失败`)
console.log(`   建成 ${tables} 张表 / ${indexes} 个索引，${(size / 1024).toFixed(1)} KB`)
console.log('\n下一步：启动后端它会在空库上跑迁移；然后在界面里建第一个团队。')
process.exitCode = failed === 0 ? 0 : 1
