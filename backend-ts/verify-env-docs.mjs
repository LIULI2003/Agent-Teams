/**
 * 环境开关文档守卫
 *
 * 用法：node backend-ts/verify-env-docs.mjs
 *
 * 审计抱怨"87 个 AT_* 环境变量，配置面比功能面还大"。清理后剩 56 个，
 * 但其中 **45 个在文档里根本没提过** —— 等于"能调但没人知道"。
 *
 * `docs/RUNTIME.md` 末尾现在有一张**自动生成**的全量表（BEGIN/END 标记之间）。
 * 这个用例保证两件事：
 *   1. 代码里读的每个 `AT_*` 都在 `docs/RUNTIME.md` 里出现过；
 *   2. 那张表是最新的（记录数对得上、每个开关都在表里）—— 过期就重新生成。
 *
 * 重新生成的办法：跑 `node .run/_env-into-docs.mjs`（脚本在 .run 里），或按表格式手补。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')

// 代码里的开关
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
const inCode = new Set()
for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/AT_[A-Z0-9_]+/g)) inCode.add(m[0])
check('扫到了开关', inCode.size > 30, `${inCode.size} 个`)

const runtime = fs.readFileSync(path.join(ROOT, 'docs/RUNTIME.md'), 'utf8')
const documented = new Set([...runtime.matchAll(/AT_[A-Z0-9_]+/g)].map((m) => m[0]))

const undocumented = [...inCode].filter((v) => !documented.has(v)).sort()
check(
  '代码读的每个开关都在 docs/RUNTIME.md 里',
  undocumented.length === 0,
  `\n    缺文档：${undocumented.join(', ')}`,
)

// 表是否最新
const BEGIN = '<!-- BEGIN:env-table（自动生成，别手改） -->'
const END = '<!-- END:env-table -->'
const hasTable = runtime.includes(BEGIN) && runtime.includes(END)
check('RUNTIME.md 里有自动生成的开关总表', hasTable)

// 手写段落里提到的开关，必须真的还存在 —— 除非它被明确记为"已退役"
{
  /**
   * 已退役的开关（文档里保留它们的名字，是为了说明"为什么不用再找它"）。
   * 这份名单只许变短；里面每一条都必须**确实不在代码里**。
   */
  const RETIRED = new Set([
    'AT_ALLOW_HEADLESS',
    'AT_CONTEXT_MODE',
    'AT_DSH_RUNTIME',
    'AT_OWN_ENGINE',
    'AT_MEMBER_CARD',
    'AT_PLAN_APPROVE',
    'AT_PLAN_AUTO_REVIEW',
    'AT_PLAN_FLOW',
    'AT_PLAN_HUMAN_REVIEW',
    'AT_PLAN_PROBE',
    'AT_TOOL_GUARD',
  ])

  const handWritten = runtime.slice(0, runtime.indexOf(BEGIN) >= 0 ? runtime.indexOf(BEGIN) : runtime.length)
  const mentioned = new Set([...handWritten.matchAll(/`?(AT_[A-Z0-9_]+)`?/g)].map((m) => m[1]))
  const gone = [...mentioned].filter((v) => !inCode.has(v) && !RETIRED.has(v)).sort()
  check(
    '手写段落提到的开关都还存在（或已登记为退役）',
    gone.length === 0,
    `\n    已不存在但文档还写着、且没登记退役：${gone.join(', ')}`,
  )

  const phantom = [...RETIRED].filter((v) => inCode.has(v))
  check('退役名单里没有"其实还在代码里"的开关', phantom.length === 0, `恢复或从名单删掉：${phantom.join(', ')}`)
}

if (hasTable) {
  const block = runtime.slice(runtime.indexOf(BEGIN), runtime.indexOf(END))
  const rows = [...block.matchAll(/^\| `(AT_[A-Z0-9_]+)`/gm)].map((m) => m[1])
  const inTable = new Set(rows)
  const missingInTable = [...inCode].filter((v) => !inTable.has(v)).sort()
  check('总表覆盖了所有开关（过期就重新生成）', missingInTable.length === 0, `\n    表里缺：${missingInTable.join(', ')}`)
  const extra = [...inTable].filter((v) => !inCode.has(v))
  check('总表里没有已删除的开关', extra.length === 0, `\n    建议删：${extra.join(', ')}`)
  console.log(`\n表里 ${rows.length} 行 / 代码里 ${inCode.size} 个`)
}

console.log(`${failures === 0 ? '环境开关文档校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
