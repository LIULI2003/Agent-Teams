/**
 * 文档数字守卫
 *
 * 用法：node backend-ts/verify-docs-facts.mjs
 *
 * 起因：2026-11-25 复核发现四份文档里的数字**全过期了**（server.ts 10,185、CSS 21,710、
 * 用例 41、handlers 1,600 行…），而且这些数字是"手抄"的 —— 代码一动，文档就开始撒谎。
 *
 * 这个用例只钉四个最常被引用的数字（不追求覆盖全部，追求"别静悄悄地错"）：
 *   · `server.ts` 行数
 *   · 七个 CSS 文件合计行数
 *   · `!important` 个数
 *   · 用例总数
 * 任何一处对不上就失败，并告诉你该改成什么。
 *
 * 加数字时**别加进来** —— 只钉这四个，否则维护成本超过收益。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const c = (f) => fs.readFileSync(f, 'utf8').split('\n').length - 1
const fmt = (n) => n.toLocaleString('en-US')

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
const backendCases = fs.readdirSync('backend-ts').filter((f) => /^verify-.*\.mjs$/.test(f) && f !== 'verify-all.mjs').length
const uiCases = fs.readdirSync('ui-react').filter((f) => /^verify-.*\.mjs$/.test(f)).length
const totalCases = backendCases + uiCases

const read = (f) => fs.readFileSync(f, 'utf8')

// ── 1) server.ts 行数在文档里一致 ──
{
  const want = fmt(serverLines)
  for (const f of ['docs/HANDOFF.md', 'ARCHITECTURE.md', 'docs/AUDIT-STATUS.md', 'docs/SUMMARY.md']) {
    const t = read(f)
    // 接受 "10,151 行" 或 "**10,151 行**"
    const ok = t.includes(`${want} 行`)
    check(`${f} 里的 server.ts 行数是最新的（${want}）`, ok, ok ? '' : `改成 ${want}`)
  }
}

// ── 2) CSS 合计行数 ──
{
  const want = fmt(cssLines)
  for (const f of ['docs/HANDOFF.md', 'ARCHITECTURE.md', 'docs/AUDIT-STATUS.md', 'docs/SUMMARY.md']) {
    const t = read(f)
    const ok = t.includes(want)
    check(`${f} 里的 CSS 行数是最新的（${want}）`, ok, ok ? '' : `改成 ${want}`)
  }
}

// ── 3) !important 个数 ──
{
  const want = fmt(important)
  const t = read('docs/AUDIT-STATUS.md')
  check(`AUDIT-STATUS 里的 !important 个数是最新的（${want}）`, t.includes(want), `改成 ${want}`)
}

// ── 3b) DECISIONS 的编号：连续、不重复、倒序 ──
{
  const decisions = read('docs/DECISIONS.md')
  const nums = [...decisions.matchAll(/^## D(\d+)\./gm)].map((m) => Number(m[1]))
  const sorted = [...nums].sort((a, b) => b - a)
  check('DECISIONS 每条都有编号', nums.length > 0, `${nums.length} 条`)
  check('DECISIONS 编号不重复', new Set(nums).size === nums.length, `${nums.length} 条里有 ${new Set(nums).size} 个不同编号`)
  check(
    'DECISIONS 编号连续（从 1 到最大值）',
    nums.length > 0 && Math.max(...nums) === nums.length,
    `最大 ${Math.max(...nums)}，共 ${nums.length} 条`,
  )
  check(
    'DECISIONS 按编号倒序排列（最近的在前）',
    JSON.stringify(nums) === JSON.stringify(sorted),
    `实际顺序：${nums.map((n) => `D${n}`).join(' ')}`,
  )
}

// ── 4) 用例总数 ──
{
  // 两处都在讲"跑哪些用例"：运行说明（docs/README）和架构文档（ARCHITECTURE）
  for (const [file, pattern] of [
    ['docs/README.md', `= ${totalCases} 个`],
    ['ARCHITECTURE.md', `全部 ${totalCases} 个用例`],
  ]) {
    const t = read(file)
    const ok = t.includes(pattern)
    check(`${file} 里的用例总数是最新的（${totalCases}）`, ok, ok ? '' : `改成包含「${pattern}」`)
  }
}

console.log(`\n实测：server ${fmt(serverLines)} 行 / CSS ${fmt(cssLines)} 行（${cssFiles.length} 文件）/ !important ${fmt(important)} / 用例 ${totalCases}`)
console.log(`${failures === 0 ? '文档数字校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
