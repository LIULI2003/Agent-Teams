/**
 * schema 漂移检查
 *
 * 用法：node backend-ts/verify-schema-sql.mjs
 *
 * 背景：`backend-ts/schema.sql` 是从真实库导出的结构快照（26 张表 / 14 个索引）。
 * 它有两个用途：① 审查"库现在长什么样"；② 给"全新机器没有库"提供备选方案（DEBT D-9）。
 *
 * 但**快照会过期** —— 谁加了表/列却没重新导出，这份文件就开始骗人。
 * 这条守卫把"漂移"变成可见的：
 *
 *   · 库里有的表，schema.sql 里必须有；
 *   · schema.sql 里有的表，库里必须还有（除非是明确标注的历史表）；
 *   · 两边表数量一致。
 *
 * 库不存在时跳过（CI 里可能没有 Release 目录）。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const SQL = path.join(ROOT, 'backend-ts/schema.sql')
const DB = path.join(ROOT, 'Release/data/agentteams.db')

check('backend-ts/schema.sql 存在', fs.existsSync(SQL), '跑 node backend-ts/export-schema.mjs 生成')

if (!fs.existsSync(DB)) {
  console.log('跳过：没有 Release/data/agentteams.db（漂移比对需要它）')
  process.exit(failures === 0 ? 0 : 1)
}

const sqlTables = new Set(
  [...fs.readFileSync(SQL, 'utf8').matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`]?([a-z_][a-z0-9_]*)["'`]?/gi)].map((m) =>
    m[1].toLowerCase(),
  ),
)
check('schema.sql 里有表定义', sqlTables.size > 20, `${sqlTables.size} 张`)

const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(DB, { readOnly: true })
const dbTables = new Set(
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name.toLowerCase()),
)
db.close()
check('读到了真实库', dbTables.size > 20, `${dbTables.size} 张`)

const missingInSql = [...dbTables].filter((t) => !sqlTables.has(t)).sort()
check('库里的表都在 schema.sql 里（没漏导出）', missingInSql.length === 0, `\n    缺：${missingInSql.join(', ')}`)

const missingInDb = [...sqlTables].filter((t) => !dbTables.has(t)).sort()
check('schema.sql 里的表在库里都还在（没多写）', missingInDb.length === 0, `\n    多：${missingInDb.join(', ')}`)

check('两边表数一致', sqlTables.size === dbTables.size, `schema ${sqlTables.size} / 库 ${dbTables.size}`)

// ── 数据字典必须覆盖所有表（新表加了却没人写用途，字典就开始骗人）──
{
  const DICT = path.join(ROOT, 'docs/DATA-DICTIONARY.md')
  if (!fs.existsSync(DICT)) {
    check('docs/DATA-DICTIONARY.md 存在', false, '每张表都该有一句用途说明')
  } else {
    const dict = fs.readFileSync(DICT, 'utf8')
    const documented = new Set([...dict.matchAll(/^\|\s*`([a-z_][a-z0-9_]*)`\s*\|/gm)].map((m) => m[1].toLowerCase()))
    const missing = [...sqlTables].filter((t) => !documented.has(t)).sort()
    check('数据字典覆盖了所有表', missing.length === 0, `\n    未写用途：${missing.join(', ')}`)
    const stale = [...documented].filter((t) => !sqlTables.has(t)).sort()
    check('数据字典里没有已不存在的表', stale.length === 0, `\n    该删：${stale.join(', ')}`)
    console.log(`数据字典覆盖 ${documented.size} / ${sqlTables.size} 张表`)
  }
}

console.log(`\nschema.sql ${sqlTables.size} 张表 / 真实库 ${dbTables.size} 张表`)
console.log(`${failures === 0 ? 'schema 漂移检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
