/**
 * 技术债预算守卫
 *
 * 用法：node backend-ts/verify-debt-budget.mjs
 *
 * 配套 [`docs/DEBT.md`](../docs/DEBT.md) 的 D-1 ~ D-4。这几项都是"清理完的成果"，
 * 会随着日常开发**缓慢长回去** —— 不设上限的话，半年后又会变回审计时的样子。
 *
 * 规则：**不是不许涨，是涨之前要先想一下**。真要涨：
 *   1. 改这里的预算值；
 *   2. 在提交说明里写一句为什么；
 *   3. 同步 `docs/DEBT.md` 里的表格。
 * 数字守卫（`verify-docs-facts`）会核对文档和实测是否一致，这条只管"有没有越线"。
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from '../engine/node_modules/typescript/lib/typescript.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const c = (f) => fs.readFileSync(f, 'utf8').split('\n').length - 1
const fmt = (n) => n.toLocaleString('en-US')

// ── 预算（改动前请读 docs/DEBT.md 的说明）──
const BUDGET = {
  serverLines: 11700, // D-1（2026-12-24 再上调 +100：插话功能——steer RPC 整块拆到 rpc/steer.ts，server.ts 只留 callMember 的重跑接线（+51 行）；上一档 11,600，来自 Orca R3——dispatch 落库/栅栏/心跳，  11,500）
  cssLines: 28800, // D-2（2026-12-22 再上调 +200：选择团队弹窗改「横向长方形/去分割线/四向光晕/单列行」—— 单列行与暗色约 +100 行；上一档 28,600，来自 IDE 体验层——Search Everywhere 命令面板 / Git 面板 + 并排 diff / 调试面板 DAP / 文件头 logo 与文件树打磨，files.css 净增约 530 行；2026-12-08 上调：聊天过程行卡片化 + 团队实时面板 team-live.css，  27,526）
  important: 3450, // D-3（2026-11-25 收紧：  3,244）
  handlersLines: 2100, // D-4（2026-11-25 收紧：  1,834）
}

// ── 实测 ──
const serverLines = c('backend-ts/server.ts')

const cssFiles = fs.readdirSync('ui-react/src').filter((f) => f.endsWith('.css'))
let cssLines = 0
let important = 0
for (const f of cssFiles) {
  const t = fs.readFileSync(path.join('ui-react/src', f), 'utf8')
  cssLines += t.split('\n').length - 1
  important += (t.match(/!important/g) || []).length
}

const src = fs.readFileSync('backend-ts/server.ts', 'utf8')
const sf = ts.createSourceFile('s.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
const decl = sf.statements.find(
  (s) => ts.isVariableStatement(s) && s.declarationList.declarations[0]?.name?.getText?.(sf) === 'handlers',
)
const obj = decl.declarationList.declarations[0].initializer
const start = obj.getStart(sf)
const end = obj.getEnd()
const handlersLines = src.slice(start, end).split('\n').length

// ── 逐项判定 ──
const rows = [
  ['server.ts 行数（D-1）', serverLines, BUDGET.serverLines],
  ['CSS 行数（D-2）', cssLines, BUDGET.cssLines],
  ['!important 个数（D-3）', important, BUDGET.important],
  ['handlers 对象行数（D-4）', handlersLines, BUDGET.handlersLines],
]
for (const [name, actual, budget] of rows) {
  check(`${name}：${fmt(actual)} ≤ ${fmt(budget)}`, actual <= budget, `超出 ${fmt(actual - budget)}，见 docs/DEBT.md`)
}

// ── 文档与预算一致（避免"文档说 11,000、脚本写 12,000"）──
{
  const doc = fs.readFileSync('docs/DEBT.md', 'utf8')
  for (const [label, budget] of [
    ['D-1', BUDGET.serverLines],
    ['D-2', BUDGET.cssLines],
    ['D-3', BUDGET.important],
    ['D-4', BUDGET.handlersLines],
  ]) {
    check(`docs/DEBT.md 的 ${label} 预算与本文件一致（${fmt(budget)}）`, doc.includes(fmt(budget)), `文档里没写 ${fmt(budget)}`)
  }
}

console.log(`\n实测：server ${fmt(serverLines)} / CSS ${fmt(cssLines)} / !important ${fmt(important)} / handlers ${fmt(handlersLines)}`)
console.log(`${failures === 0 ? '技术债预算校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
