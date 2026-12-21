/**
 * 死 CSS 规则检查（第二十道防线）
 *
 * 用法：node backend-ts/verify-css-dead-rules.mjs
 *
 * 判据：一条**顶层**规则（`@media` 里的整段跳过）如果它选择器里的**所有** class
 * 在前端源码里都找不到，就认为是死规则。
 *
 * ⚠️ 关键：有些 class 是**第三方库运行时生成**的（`hljs-keyword`、`xterm-*`、`katex`…），
 * 源码里当然找不到。2026-11-25 我按"源码 grep 不到"清理死规则，误删了 86 行 `.hljs-*`，
 * 代码高亮全变单色而构建/测试全绿。所以这里必须有 RUNTIME_PREFIXES 白名单。
 *
 * 例外用 `ui-react/css-exceptions.json` 登记（每条例外写一句为什么）。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'ui-react/src')
const CSS_FILES = ['styles.css', 'flow.css', 'chat.css', 'plan.css', 'files.css', 'browser.css', 'plan-dsh.css', 'app-skin.css']

/** 运行时才生成的 class 前缀：静态源码里 grep 不到是正常的 */
const RUNTIME_PREFIXES = ['hljs', 'xterm', 'katex', 'mermaid', 'cm-', 'CodeMirror', 'shiki', 'prism', 'code-line', 'token', 'linenumber', 'line-number']

// 例外清单
const EXC_FILE = path.join(ROOT, 'ui-react/css-exceptions.json')
let exceptions = []
if (fs.existsSync(EXC_FILE)) {
  try {
    exceptions = JSON.parse(fs.readFileSync(EXC_FILE, 'utf8')).allow ?? []
  } catch (e) {
    check('ui-react/css-exceptions.json 能解析', false, String(e?.message ?? e))
  }
}

// 源码全文
const files = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(jsx|js|tsx|ts|mjs)$/.test(e.name)) files.push(p)
  }
}
walk(SRC)
const code = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n')

const cache = new Map()
const appearsInCode = (cls) => {
  if (!cache.has(cls)) {
    const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    cache.set(cls, new RegExp(`\\b${esc}\\b`).test(code))
  }
  return cache.get(cls)
}
const isRuntime = (cls) => RUNTIME_PREFIXES.some((p) => cls.startsWith(p) || cls.includes(p))
const isException = (sel) => exceptions.some((x) => sel.includes(x))

/** 只解析顶层规则（不进 @media，避免偏移问题） */
function topLevelRules(text) {
  const out = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('{', i)
    if (open < 0) break
    const sel = text.slice(i, open).trim()
    let depth = 1
    let j = open + 1
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth++
      else if (text[j] === '}') depth--
      j++
    }
    if (sel.startsWith('@')) out.push(...topLevelRules(text.slice(open + 1, j - 1)))
    else if (sel) out.push({ sel, text: text.slice(i, j) })
    i = j
  }
  return out
}

const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))

const dead = []
let total = 0
for (const f of CSS_FILES) {
  const p = path.join(SRC, f)
  if (!fs.existsSync(p)) continue
  const clean = strip(fs.readFileSync(p, 'utf8'))
  for (const r of topLevelRules(clean)) {
    if (r.sel.includes('/*')) continue
    const classes = [...r.sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1])
    if (!classes.length) continue
    total++
    const allDead = classes.every((c) => !appearsInCode(c) && !isRuntime(c))
    if (allDead && !isException(r.sel)) {
      dead.push({ file: f, sel: r.sel.replace(/\s+/g, ' ').slice(0, 80), lines: r.text.split('\n').length })
    }
  }
}

check('扫到了 CSS 规则', total > 1000, `${total} 条顶层规则`)

const deadLines = dead.reduce((n, d) => n + d.lines, 0)
check(
  '没有"选择器里的 class 在源码里全找不到"的规则',
  dead.length === 0,
  `\n    共 ${dead.length} 条 / ${deadLines} 行：\n${dead.slice(0, 8).map((d) => `      ${d.file}  ${d.sel}（${d.lines} 行）`).join('\n')}`,
)

check('例外清单不超过 10 条（多了说明在滥用）', exceptions.length <= 10, `现在 ${exceptions.length} 条`)

console.log(`\n顶层规则 ${total} 条 / 疑似死规则 ${dead.length} 条 / 例外 ${exceptions.length} 条`)
console.log(`${failures === 0 ? '死 CSS 规则检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
