/**
 * 文档相对链接检查
 *
 * 用法：node backend-ts/verify-docs-links.mjs
 *
 * 审计的最后一条抱怨是"文档四套、数据过时"。数据过时靠重写解决，**链接腐烂**靠这个。
 * 删文件/改路径之后，文档里指向它的链接会静默失效 —— 读者点进去 404，比没有链接更糟。
 *
 * 规则：
 *   · 只查 Markdown 里的**相对**链接（http/https/锚点/代码块内不管）；
 *   · 目标必须存在（文件或目录）；
 *   · 历史文档（PROGRESS.md、docs/archive/）里提到已经不存在的文件属于"记录历史"，
 *     但为了避免误判，这里只对**现役文档**严格，历史文档只打印不失败。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = resolve(import.meta.dirname, '..')

/** 现役文档：链接必须全部有效 */
const ACTIVE = ['README.md', 'ARCHITECTURE.md', 'docs/README.md', 'docs/SUMMARY.md', 'docs/HANDOFF.md', 'docs/DECISIONS.md', 'docs/DEBT.md', 'docs/ROADMAP.md', 'docs/DATA-DICTIONARY.md', 'docs/AUDIT-STATUS.md', 'docs/RUNTIME.md', 'docs/ADR-plan-mode.md', 'docs/WORK-MODE.md', 'backend-ts/probe/README.md']
/** 历史记录：链接失败只提示 */
const HISTORICAL = ['PROGRESS.md', 'docs/archive']

function mdFiles(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (!['node_modules', '.run', 'dist', 'vendor', 'engine'].includes(e.name)) out.push(...mdFiles(p))
    } else if (e.name.endsWith('.md')) out.push(p)
  }
  return out
}

/** 抽出 (链接, 行号) —— 忽略代码块与行内代码 */
function linksOf(text) {
  const out = []
  let inFence = false
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    const cleaned = line.replace(/`[^`]*`/g, '')
    for (const m of cleaned.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) out.push({ href: m[1], line: i + 1 })
  })
  return out
}

function checkDoc(rel, strict) {
  const abs = join(ROOT, rel)
  if (!existsSync(abs)) return { checked: 0, broken: [] }
  const text = readFileSync(abs, 'utf8')
  const broken = []
  let checked = 0
  for (const { href, line } of linksOf(text)) {
    if (/^(https?:|mailto:|#)/.test(href)) continue
    const target = href.split('#')[0]
    if (!target) continue
    checked++
    const resolved = resolve(dirname(abs), decodeURIComponent(target))
    if (!existsSync(resolved)) broken.push({ href, line })
  }
  if (broken.length) {
    const mark = strict ? '✗' : '·'
    for (const b of broken.slice(0, 6)) console.log(`  ${mark} ${rel}:${b.line} → ${b.href}`)
    if (broken.length > 6) console.log(`  ${mark} …还有 ${broken.length - 6} 条`)
  }
  return { checked, broken }
}

let totalChecked = 0
let strictBroken = 0
for (const rel of ACTIVE) {
  const { checked, broken } = checkDoc(rel, true)
  totalChecked += checked
  strictBroken += broken.length
  check(`${rel} 链接有效`, broken.length === 0, `${broken.length} 条失效 / 共 ${checked} 条`)
}

// 历史文档：只统计不失败
let histBroken = 0
for (const rel of HISTORICAL) {
  const files = existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isDirectory() ? mdFiles(join(ROOT, rel)).map((p) => p.slice(ROOT.length + 1)) : [rel]
  for (const f of files) histBroken += checkDoc(f.replace(/\\/g, '/'), false).broken.length
}

// 索引必须覆盖 docs/ 下的每一份文档（否则新文档等于没人找得到）
{
  const readme = readFileSync(join(ROOT, 'docs/README.md'), 'utf8')
  const missing = []
  for (const f of readdirSync(join(ROOT, 'docs'))) {
    if (!f.endsWith('.md') || f === 'README.md') continue
    if (!readme.includes(`(${f})`)) missing.push(f)
  }
  check('docs/README.md 索引覆盖了 docs/ 下所有文档', missing.length === 0, `\n    漏了：${missing.join(', ')}`)
}

// Markdown 表格结构：每行竖线数必须和表头一致（缺一个竖线在 GitHub 上会整表错位）
{
  const mdFiles = [
    ...readdirSync(join(ROOT, 'docs'))
      .filter((f) => f.endsWith('.md'))
      .map((f) => `docs/${f}`),
    'ARCHITECTURE.md',
    'PROGRESS.md',
  ].filter((rel) => existsSync(join(ROOT, rel)))

  const bad = []
  for (const rel of mdFiles) {
    const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n')
    let headerBars = 0
    let inTable = false
    lines.forEach((line, i) => {
      const t = line.trim()
      const bars = (t.match(/\|/g) || []).length
      const isRow = t.startsWith('|')
      const isSep = /^\|[\s:|-]+\|$/.test(t) && t.includes('-')
      if (!inTable) {
        if (isRow && isSep === false) {
          // 可能是表头（下一行是分隔行）
          const next = (lines[i + 1] ?? '').trim()
          if (/^\|[\s:|-]+\|$/.test(next) && next.includes('-')) {
            inTable = true
            headerBars = bars
          }
        }
        return
      }
      if (!isRow) {
        inTable = false
        return
      }
      if (bars !== headerBars) bad.push(`${rel}:${i + 1}（表头 ${headerBars} 竖线，这行 ${bars}）`)
    })
  }
  check('Markdown 表格每行的竖线数和表头一致', bad.length === 0, `\n    ${bad.slice(0, 6).join('\n    ')}`)
}

// 文档里提到的守卫脚本必须真的存在（删了守卫却没改文档 → 接手的人照着跑会失败）
{
  const docsToScan = [
    ...readdirSync(join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
    'ARCHITECTURE.md',
  ].filter((rel) => existsSync(join(ROOT, rel)))

  // 守卫脚本不只在 backend-ts / ui-react：Electron 主进程侧也有（electron/verify-editors.mjs），
  // 漏扫目录会把真实存在的守卫误报成"文档提到但文件没了"。
  const guardDirs = ['backend-ts', 'ui-react', 'electron'].filter((d) => existsSync(join(ROOT, d)))
  const guards = new Set(
    guardDirs.flatMap((d) =>
      readdirSync(join(ROOT, d))
        .filter((f) => /^verify-.*\.mjs$/.test(f))
        .map((f) => `${d}/${f}`),
    ),
  )

  const phantom = []
  for (const rel of docsToScan) {
    const text = readFileSync(join(ROOT, rel), 'utf8')
    for (const m of text.matchAll(/(?:backend-ts\/|ui-react\/)?(verify-[a-z-]+\.mjs)/g)) {
      const name = m[1]
      if (name === 'verify-all.mjs') continue
      const found = [...guards].some((g) => g.endsWith(`/${name}`))
      if (!found) phantom.push(`${rel} → ${name}`)
    }
  }
  check('文档里提到的守卫脚本都存在', phantom.length === 0, `\n    ${[...new Set(phantom)].slice(0, 6).join('\n    ')}`)
}

// "结构防线 N 道"这个说法必须和 HANDOFF 防线表的行数一致
{
  const handoff = readFileSync(join(ROOT, 'docs/HANDOFF.md'), 'utf8')
  const rows = [...handoff.matchAll(/^\|\s*`(verify-[a-z-]+)\.mjs`/gm)].length
  const claims = []
  for (const rel of ['docs/README.md', 'docs/SUMMARY.md', 'docs/HANDOFF.md']) {
    const text = readFileSync(join(ROOT, rel), 'utf8')
    // 散文里的写法是「**23 道是"结构防线"**」——旧正则要求"防线"后面紧跟 **，
    // 遇上那个引号就整条不匹配，等于这道检查一直是空转（2026-12-21 修）。
    for (const m of text.matchAll(/\*\*(\d+)\s*道[^*]{0,16}防线[^*]{0,4}\*\*/g)) claims.push({ rel, n: Number(m[1]) })
  }
  const wrong = claims.filter((c) => c.n !== rows)
  check(
    `文档里"结构防线 N 道"和 HANDOFF 表行数一致（${rows} 道）`,
    wrong.length === 0,
    `\n    ${wrong.map((c) => `${c.rel} 写了 ${c.n}`).join('\n    ')}`,
  )
}

console.log(`\n现役文档链接 ${totalChecked} 条，其中失效 ${strictBroken} 条；历史文档另有 ${histBroken} 条失效链接（不判失败）`)
console.log(`${failures === 0 ? '文档链接校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
