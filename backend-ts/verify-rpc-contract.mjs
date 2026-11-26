/**
 * 前端 ↔ 后端 RPC 契约检查
 *
 * 用法：node backend-ts/verify-rpc-contract.mjs
 *
 * 背景：这轮整理删掉了不少 RPC（`mdRender`、`pendingPlan`、`reviewPlan`、`decisionGate*`、
 * `agentMemory*` …）。**如果前端还留着对它们的调用，运行时就是 404** —— 而单元测试、
 * 语法检查、e2e 都抓不到（e2e 只走少数几条路径）。
 *
 * 这个用例做双向对账：
 *   · 前端 `ask("xxx")` 调的每个名字，后端 `handlers` 里必须存在 —— 否则是**真 bug**；
 *   · 后端有、前端从没调的，只做提示（可能是给 MCP 工具或外部脚本用的，不算错）。
 *
 * handlers 的成员 = `server.ts` 里内联的 key + 18 个 `rpc/*.ts` 工厂 return 对象里的 key。
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from '../engine/node_modules/typescript/lib/typescript.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = import.meta.dirname

// ── 1) 后端 handlers 的成员名 ──
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8')
const sf = ts.createSourceFile('server.ts', serverSrc, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
const decl = sf.statements.find(
  (s) => ts.isVariableStatement(s) && s.declarationList.declarations[0]?.name?.getText?.(sf) === 'handlers',
)
const backend = new Set()
const spreadFiles = []
for (const p of decl.declarationList.declarations[0].initializer.properties) {
  if (ts.isSpreadAssignment(p)) {
    const text = p.getText(sf)
    const fn = text.match(/(create\w*Rpc)/)?.[1]
    if (fn) spreadFiles.push(fn)
    continue
  }
  const name = p.name?.getText?.(sf)
  if (name) backend.add(name.replace(/^['"]|['"]$/g, ''))
}

// 每个 rpc 工厂 return 的 key
for (const fn of spreadFiles) {
  const file = fs
    .readdirSync(path.join(ROOT, 'rpc'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(ROOT, 'rpc', f))
    .find((f) => fs.readFileSync(f, 'utf8').includes(`export function ${fn}`))
  if (!file) continue
  const src = fs.readFileSync(file, 'utf8')
  const src_sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  // 找到工厂函数体里的 return { ... } 字面量
  let ret = null
  const visit = (node) => {
    if (ret) return
    if (ts.isFunctionDeclaration(node) && node.name?.text === fn) {
      const find = (n) => {
        if (ts.isReturnStatement(n) && n.expression && ts.isObjectLiteralExpression(n.expression)) {
          ret = n.expression
          return
        }
        ts.forEachChild(n, find)
      }
      find(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(src_sf)
  if (!ret) continue
  for (const prop of ret.properties) {
    if (ts.isSpreadAssignment(prop)) continue
    const name = prop.name?.getText?.(src_sf)
    if (name) backend.add(name.replace(/^['"]|['"]$/g, ''))
  }
}

check('解析出了后端 RPC 清单', backend.size > 100, `${backend.size} 个`)

// ── 2) 前端 ask("xxx") 调的名字 ──
const uiFiles = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(jsx|js)$/.test(e.name)) uiFiles.push(p)
  }
}
walk(path.join(ROOT, '..', 'ui-react', 'src'))

const uiCalls = new Map() // name -> [file:line]
const ASK_RE = /\bask\(\s*["']([A-Za-z][\w]*)["']/g
for (const f of uiFiles) {
  const src = fs.readFileSync(f, 'utf8')
  src.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(ASK_RE)) {
      const name = m[1]
      if (!uiCalls.has(name)) uiCalls.set(name, [])
      uiCalls.get(name).push(`${path.relative(path.join(ROOT, '..'), f)}:${i + 1}`)
    }
  })
}

check('解析出了前端 RPC 调用', uiCalls.size > 50, `${uiCalls.size} 个不同命令`)

// ── 3) 前端调了但后端没有 = 404 风险（真 bug）──
const missing = [...uiCalls.entries()].filter(([name]) => !backend.has(name))
check(
  '前端调用的 RPC 后端都存在',
  missing.length === 0,
  `\n    ${missing.map(([n, locs]) => `${n}  ← ${locs.slice(0, 3).join(', ')}`).join('\n    ')}`,
)

// ── 3b) 团队成员工具调的 RPC 也必须存在 ──
// 工具的失败比 UI 更隐蔽：AI 调了一个不存在的 cmd，只会看到一句错误，没人会去查。
{
  const toolsSrc = fs.readFileSync(path.join(ROOT, 'own/teamTools.ts'), 'utf8')
  const toolCalls = new Set()
  for (const m of toolsSrc.matchAll(/\bcall\(\s*['"`]([A-Za-z][\w]*)['"`]/g)) toolCalls.add(m[1])
  const missingTools = [...toolCalls].filter((n) => !backend.has(n))
  check(
    `团队成员工具调的 RPC 后端都存在（${toolCalls.size} 个）`,
    missingTools.length === 0,
    `\n    缺：${missingTools.join(', ')}`,
  )
  if (toolCalls.size) {
    console.log(`  （teamTools 共调用 ${toolCalls.size} 个 cmd）`)
  }
}

// ── 4) 后端有但前端没调（只提示）──
const unused = [...backend].filter((n) => !uiCalls.has(n)).sort()

console.log(`\n后端 handler ${backend.size} 个（内联 ${decl.declarationList.declarations[0].initializer.properties.length - spreadFiles.length} + ${spreadFiles.length} 个 rpc 模块）`)
console.log(`前端 ask() 调用 ${uiCalls.size} 个不同命令`)
console.log(`后端有、前端没调：${unused.length} 个${unused.length ? '（可能是给工具/脚本用的，不算错）' : ''}`)
if (unused.length) console.log('  ' + unused.slice(0, 24).join(', ') + (unused.length > 24 ? ` … 还有 ${unused.length - 24}` : ''))

console.log(`\n${failures === 0 ? 'RPC 契约校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
