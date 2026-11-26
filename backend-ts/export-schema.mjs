// 从真实库导出完整 schema（DDL），写成 backend-ts/schema.sql。
// 用途：① 给"种子库要不要进仓库"这个决策提供可直接用的产物；② 作为 schema 漂移检查的基准。
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const DB = 'Release/data/agentteams.db'
const OUT = 'backend-ts/schema.sql'

if (!fs.existsSync(DB)) {
  console.log('没有库，跳过')
  process.exit(2)
}

const db = new DatabaseSync(DB, { readOnly: true })
const rows = db
  .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name")
  .all()

const header = `-- 这份文件由 backend-ts/schema.sql 的生成脚本从 Release/data/agentteams.db 导出（2026-11-25）
--
-- 用途：
--   1. 记录"当前库长什么样"（表 / 索引 / 视图），供审查与迁移比对；
--   2. 给"全新机器没有库"这个问题提供一个可执行的备选方案（见 docs/DEBT.md D-9）；
--   3. verify-schema-sql.mjs 用它做**漂移检查**：库结构变了但这份没更新 → 测试红。
--
-- 重新生成：node backend-ts/export-schema.mjs（脚本见同目录，或询问维护者）
-- 注意：本文件**不会**被服务自动执行 —— 是否改成"启动时建库"是待决策项（DEBT D-9）。

`

const parts = [header]
for (const r of rows) {
  parts.push(`${r.sql.trim()};\n`)
}
fs.writeFileSync(OUT, parts.join('\n'), 'utf8')

const tables = rows.filter((r) => r.type === 'table').length
const indexes = rows.filter((r) => r.type === 'index').length
const views = rows.filter((r) => r.type === 'view').length
console.log(`已写 ${OUT}：${tables} 表 / ${indexes} 索引 / ${views} 视图，${parts.join('\n').split('\n').length} 行`)
db.close()
