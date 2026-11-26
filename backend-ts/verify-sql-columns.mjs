/**
 * SQL 列名与 schema 对账
 *
 * 用法：node backend-ts/verify-sql-columns.mjs
 *
 * 背景：代码里的 SQL 是**字符串**，写错列名不会有任何静态报错 —— 只会在运行时
 * `no such column`。这类错误测试也未必覆盖（只有走到那条分支才炸）。
 *
 * schema 的来源要合并三处，否则会大量误报：
 *   ① 代码里的 `CREATE TABLE`（新库靠它建）；
 *   ② 代码里的 `ALTER TABLE … ADD COLUMN`（老库升级靠它补）；
 *   ③ 真实库 `Release/data/agentteams.db`（`tickets` / `agents` / `groups` 这些老表只在库里）。
 *
 * 只查 `INSERT INTO t (a,b,c)` 和 `UPDATE t SET a=…` —— 列名写死、可静态提取。
 * 动态拼接的列（含 `${` / `+` / 引号）直接跳过，宁漏不误报。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')

// ── 收集代码文件 ──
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

const schema = new Map() // table -> Set(cols)
const add = (t, c) => {
  if (!schema.has(t)) schema.set(t, new Set())
  schema.get(t).add(c.toLowerCase())
}

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  // CREATE TABLE t ( … )：取到配对的右括号
  for (const m of src.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s*\(/gi)) {
    const table = m[1].toLowerCase()
    const start = m.index + m[0].length
    let depth = 1
    let i = start
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
      i++
    }
    const body = src.slice(start, i - 1)
    for (const line of body.split(',')) {
      const col = line.trim().split(/\s+/)[0]?.replace(/["`]/g, '')
      if (!col) continue
      if (/^(PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|CHECK|KEY)$/i.test(col)) continue
      if (!/^[a-z_][a-z0-9_]*$/i.test(col)) continue
      add(table, col)
    }
  }
  // ALTER TABLE t ADD COLUMN c
  for (const m of src.matchAll(/ALTER\s+TABLE\s+([a-z_][a-z0-9_]*)\s+ADD\s+(?:COLUMN\s+)?([a-z_][a-z0-9_]*)/gi)) {
    add(m[1], m[2])
  }
}
const fromCode = schema.size

// ── 真实库（有就合并）──
const DB = path.join(ROOT, 'Release/data/agentteams.db')
let fromDb = 0
if (fs.existsSync(DB)) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(DB, { readOnly: true })
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
  for (const { name } of tables) {
    fromDb++
    for (const c of db.prepare(`PRAGMA table_info("${name}")`).all()) add(name, c.name)
  }
  db.close()
}
check('schema 有来源', schema.size > 15, `代码 ${fromCode} 张 / 库里 ${fromDb} 张（合并后 ${schema.size}）`)

// ── 扫语句 ──
const problems = []
const unknownTables = new Set()
const isDynamic = (s) => /[$`'"+]/.test(s)

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f)

  for (const m of src.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([a-z_][a-z0-9_]*)\s*\(/gi)) {
    const table = m[1].toLowerCase()
    // 取括号内容
    const start = m.index + m[0].length
    let depth = 1
    let i = start
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
      i++
    }
    const raw = src.slice(start, i - 1)
    if (isDynamic(raw)) continue
    const known = schema.get(table)
    if (!known) {
      unknownTables.add(table)
      continue
    }
    for (const c of raw.split(',').map((x) => x.trim().replace(/["`]/g, '').toLowerCase())) {
      if (!/^[a-z_][a-z0-9_]*$/.test(c)) continue
      if (!known.has(c)) problems.push(`${rel}: INSERT ${table}(${c})`)
    }
  }

  for (const m of src.matchAll(/UPDATE\s+([a-z_][a-z0-9_]*)\s+SET\s+([\s\S]{0,300}?)\bWHERE\b/gi)) {
    const table = m[1].toLowerCase()
    const known = schema.get(table)
    if (!known) {
      unknownTables.add(table)
      continue
    }
    for (const part of m[2].split(',')) {
      const col = part.split('=')[0].trim().replace(/["`]/g, '').toLowerCase()
      if (!/^[a-z_][a-z0-9_]*$/.test(col)) continue
      if (!known.has(col)) problems.push(`${rel}: UPDATE ${table} SET ${col}`)
    }
  }
}

check('所有 INSERT / UPDATE 的列名都在 schema 里', problems.length === 0, `\n    ${problems.slice(0, 10).join('\n    ')}`)
if (unknownTables.size) console.log(`  （代码引用了 schema 里没有的表：${[...unknownTables].join(', ')}）`)

console.log(`\n对账 ${files.length} 个文件；问题 ${problems.length} 处`)
console.log(`${failures === 0 ? 'SQL 列名校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
