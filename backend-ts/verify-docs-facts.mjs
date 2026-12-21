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
 * 判据（2026-12-21 改严）：**只认权威行，不认整篇文档里的任意子串**。
 * 之前是 `t.includes(want)` —— 只要文档任意角落出现过这个数字就算过，于是
 * 「表格行写旧值 + 记录行写新值」会静悄悄放行（实测就是这样：四份文档的表格行
 * 还写着 CSS 27,970 行，脚本却报"通过"）。现在按每份文档选权威行：
 *   · 有对应表格行（`| CSS …`、`| \`server.ts\` …`）→ 就看那一行：
 *     CSS 行必须**恰好有一个**加粗的「**N 行**」且 N = 实测；
 *     server.ts 行必须含实测值。
 *   · 没有表格行（现役文档里是 AUDIT-STATUS）→ 看**最后一条** `<!-- … -->` 记录行。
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

/**
 * 一份文档里某个数字的"权威行"：
 *   · 有对应的表格行 → 就用那一行（表格里写的就是当前值）
 *   · 没有表格行 → 用最后一条 `<!-- … -->` 记录行（现役文档靠它声明当前状态）
 */
function authorityLine(text, { row, rec }) {
  const lines = text.split('\n')
  const rows = lines.map((l) => l.trim()).filter((l) => row.test(l))
  if (rows.length) return { where: '表格行', line: rows[rows.length - 1] }
  const recs = lines.filter((l) => l.includes('<!--') && rec.test(l))
  if (recs.length) return { where: '最后一条记录', line: recs[recs.length - 1].trim() }
  return { where: '没找到', line: '' }
}

// ── 1) server.ts 行数：权威行里必须写的是实测值 ──
{
  const want = fmt(serverLines)
  for (const f of ['docs/HANDOFF.md', 'ARCHITECTURE.md', 'docs/AUDIT-STATUS.md', 'docs/SUMMARY.md']) {
    const t = read(f)
    const { where, line } = authorityLine(t, {
      row: /^\|\s*`?(?:backend-ts\/)?server\.ts`?/,
      rec: /server\.ts\s+\d[\d,]*\s*行/,
    })
    let ok = false
    let detail = ''
    if (!line) {
      detail = '找不到 server.ts 那一行'
    } else if (where === '表格行') {
      ok = line.includes(want)
      detail = ok ? '' : `那一行写的是 ${line.replace(/\s+/g, ' ').slice(0, 90)}，改成 ${want}`
    } else {
      const got = (line.match(/server\.ts\s+(\d[\d,]*)\s*行/) || [])[1]
      ok = got === want
      detail = ok ? '' : `最后一条记录里写的是 ${got || '没写'}，改成 ${want}`
    }
    check(`${f} 里的 server.ts 行数是最新的（${want}，按${where}判）`, ok, detail)
  }
}

// ── 2) CSS 合计行数：表格行里必须恰好有一个加粗的「**N 行**」且 N = 实测 ──
{
  const want = fmt(cssLines)
  for (const f of ['docs/HANDOFF.md', 'ARCHITECTURE.md', 'docs/AUDIT-STATUS.md', 'docs/SUMMARY.md']) {
    const t = read(f)
    const { where, line } = authorityLine(t, {
      row: /^\|\s*CSS/,
      rec: /CSS\s+\d[\d,]*\s*行/,
    })
    let ok = false
    let detail = ''
    if (!line) {
      detail = '找不到 CSS 那一行'
    } else if (where === '表格行') {
      const bold = [...line.matchAll(/\*\*(\d[\d,]*)\s*行\*\*/g)].map((m) => m[1])
      ok = bold.length === 1 && bold[0] === want
      detail = ok
        ? ''
        : bold.length
          ? `那一行里的当前值是 ${bold.join(' / ')}，改成 ${want}`
          : `那一行没有加粗的「${want} 行」`
    } else {
      const got = (line.match(/CSS\s+(\d[\d,]*)\s*行/) || [])[1]
      ok = got === want
      detail = ok ? '' : `最后一条记录里写的是 ${got || '没写'}，改成 ${want}`
    }
    check(`${f} 里的 CSS 行数是最新的（${want}，按${where}判）`, ok, detail)
  }
}

// ── 3) !important 个数：现役文档靠最后一条记录声明当前状态 ──
{
  const want = fmt(important)
  const t = read('docs/AUDIT-STATUS.md')
  const recs = t.split('\n').filter((l) => l.includes('<!--') && /!important/.test(l))
  const last = recs[recs.length - 1] || ''
  const got = (last.match(/!important\s+(\d[\d,]*)/) || [])[1]
  check(`AUDIT-STATUS 最后一条记录里的 !important 个数是最新的（${want}）`, got === want, `改成 ${want}`)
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
