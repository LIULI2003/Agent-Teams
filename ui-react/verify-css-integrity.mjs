/**
 * CSS 完整性检查（防止手工编辑把样式表改坏）
 *
 * 用法：node ui-react/verify-css-integrity.mjs
 *
 * 检查四件事：
 *   1. 花括号/注释配平（最容易在批量删除时踩到）
 *   2. 没有空规则体 `sel { }`
 *   3. 同一 at-rule 上下文里没有"完全重复的声明"（同选择器 + 同属性 + 同值 + 同 important）
 *      —— 这类重复纯属噪音，保留最后一条即可
 *   4. 每个文件以换行结尾、没有 3 个以上连续空行
 */
import fs from 'node:fs'
import { join } from 'node:path'

// 不依赖 cwd：runner 会用 ui-react 作为工作目录启动本文件
const SRC = join(import.meta.dirname, 'src')
const FILES = ['styles.css', 'flow.css', 'chat.css', 'plan.css', 'files.css', 'browser.css', 'plan-dsh.css', 'design.css', 'app-skin.css', 'qoder-skin.css', 'team-live.css', 'refine-skin.css']
let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const norm = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim()

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
}

function parseLevel(text, from, to) {
  const out = []
  let i = from
  let s = from
  while (i < to) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2)
      i = e < 0 ? to : e + 2
      continue
    }
    if (text[i] === '{') {
      const sel = text.slice(s, i)
      let d = 1
      let j = i + 1
      while (j < to && d > 0) {
        if (text[j] === '{') d++
        else if (text[j] === '}') d--
        j++
      }
      const node = { bodyStart: i + 1, bodyEnd: j - 1, sel: norm(sel) }
      if (sel.trim().startsWith('@')) {
        if (/^@(media|supports|container|layer)/i.test(sel.trim())) node.children = parseLevel(text, node.bodyStart, node.bodyEnd)
      }
      out.push(node)
      i = j
      s = j
      continue
    }
    i++
  }
  return out
}

/** 把规则体拆成 "属性|归一化后的值" 键（引号/括号内的分号不算分隔；空白全部归一） */
function declKeys(body) {
  const keys = []
  let i = 0
  while (i < body.length) {
    while (i < body.length && /[\s;]/.test(body[i])) i++
    if (i >= body.length) break
    const start = i
    let quote = ''
    let paren = 0
    while (i < body.length) {
      const c = body[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '(') paren++
      else if (c === ')') paren = Math.max(0, paren - 1)
      else if (c === ';' && paren === 0) break
      i++
    }
    const raw = body.slice(start, i)
    const idx = raw.indexOf(':')
    if (idx > 0) {
      const prop = raw.slice(0, idx).trim()
      const value = norm(raw.slice(idx + 1))
      if (prop && value) keys.push(`${prop}|${value}`)
    }
    if (i < body.length) i++
  }
  return keys
}

function walkDup(level) {
  const seen = new Set()
  const dups = []
  for (const n of level) {
    if (!n.sel.startsWith('@')) {
      for (const k of declKeys(n.bodyText)) {
        const key = `${n.sel}|${k}`
        if (seen.has(key)) dups.push(key)
        seen.add(key)
      }
    }
    if (n.children) dups.push(...walkDup(n.children))
  }
  return dups
}

for (const f of FILES) {
  const p = join(SRC, f)
  const text = fs.readFileSync(p, 'utf8')
  const clean = stripComments(text)

  const open = (clean.match(/\{/g) || []).length
  const close = (clean.match(/\}/g) || []).length
  check(`${f}: 花括号配平`, open === close, `${open} 个 { / ${close} 个 }`)
  check(`${f}: 注释配平`, (text.match(/\/\*/g) || []).length === (text.match(/\*\//g) || []).length)

  const level = parseLevel(text, 0, text.length)
  const attach = (nodes) => {
    for (const n of nodes) {
      n.bodyText = stripComments(text.slice(n.bodyStart, n.bodyEnd))
      if (n.children) attach(n.children)
    }
  }
  attach(level)

  const empty = []
  const collectEmpty = (nodes) => {
    for (const n of nodes) {
      if (!n.sel.startsWith('@') && !n.bodyText.trim()) empty.push(n.sel)
      if (n.children) collectEmpty(n.children)
    }
  }
  collectEmpty(level)
  check(`${f}: 没有空规则体`, empty.length === 0, empty.slice(0, 3).join(', '))

  const dups = walkDup(level)
  check(`${f}: 没有完全重复的声明`, dups.length === 0, dups.slice(0, 3).join(' / '))

  check(`${f}: 以换行结尾`, text.endsWith('\n'))
  check(`${f}: 没有 3 个以上连续空行`, !/\n{4,}/.test(text))
}

console.log('\n── CSS 结构检查结束，继续查 class 与 CSS Module ──')

// ─────────────────────────────────────────────────────────────────────────────
// 5. JSX 引用的 class 不能在 CSS 里凭空消失（防"删样式删多了"）
//
// 做法：扫所有 .jsx/.js 里 className="a b" 与 className={`a ${x}`} 的静态部分，
// 和所有 CSS（含 markdown/ 下的 CSS Modules）里出现的 .class 选择器对账。
//
// 允许未定义的有两类：
//   1. 纯语义钩子（给测试/查询用，本来就没样式）；
//   2. 2026-11 之前就没样式的历史遗留。
// 下面这份名单是 2026-11-25 实测出来的 39 个，**已逐个回查 git HEAD 确认：它们在当时也没有样式**，
// 所以不是这轮删掉的。名单只许变短（补上样式后从名单里删），**不许变长** ——
// 变长说明有人删了还在用的样式规则，或者加了没样式的 class。
const UNSTYLED_ALLOW = new Set([
  'pty-fail', 'pty-fail-msg', 'solo',
  'fp-problems', 'fp-prob-pos', 'fp-prob-msg', 'fp-runout', 'fp-runout-head', 'fp-runout-body',
  'wf-task', 'rt-agent', 'rt-type', 'rt-task', 'tg-apply-deps',
  'tk-evidence-btn', 'sheet-title', 'act-text', 'ws-act-more', 'code-files-restore',
])

function cssDefinedClasses() {
  const out = new Set()
  const walkCss = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walkCss(p)
      else if (e.name.endsWith('.css')) {
        const clean = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
        for (const m of clean.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(m[1])
      }
    }
  }
  walkCss(SRC)
  return out
}

function jsxUsedClasses() {
  const used = new Map()
  const walkJsx = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walkJsx(p)
      else if (/\.(jsx|js)$/.test(e.name)) {
        const rel = p.slice(SRC.length + 1)
        fs.readFileSync(p, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            const add = (cls) => {
              if (!cls || !/^-?[_a-zA-Z][\w-]*$/.test(cls)) return
              if (!used.has(cls)) used.set(cls, `${rel}:${i + 1}`)
            }
            for (const m of line.matchAll(/className\s*=\s*["'`]([^"'`]*)["'`]/g)) {
              for (const cls of m[1].split(/\s+/)) if (!cls.includes('$')) add(cls)
            }
            for (const m of line.matchAll(/className\s*=\s*\{`([^`]*)`\}/g)) {
              for (const part of m[1].split(/\$\{[^}]*\}/)) for (const cls of part.split(/\s+/)) add(cls)
            }
          })
      }
    }
  }
  walkJsx(SRC)
  return used
}

{
  const defined = cssDefinedClasses()
  const used = jsxUsedClasses()
  const missing = [...used.entries()].filter(([c]) => !defined.has(c) && !UNSTYLED_ALLOW.has(c))
  check(
    `JSX 用到的 class 都还有样式（${used.size} 个 class，允许 ${UNSTYLED_ALLOW.size} 个历史无样式）`,
    missing.length === 0,
    `\n    ${missing.slice(0, 8).map(([c, where]) => `${c}  ← ${where}`).join('\n    ')}`,
  )

  // 名单只许变短：真补上样式了就该从名单里删掉
  const nowStyled = [...UNSTYLED_ALLOW].filter((c) => defined.has(c))
  check('允许名单里没有"其实已经有样式"的项', nowStyled.length === 0, `从名单删掉：${nowStyled.join(', ')}`)
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. "运行时生成 class"的样式必须在（2026-11-25 事故）
//
// 当天我用"源码里 grep 不到这个 class"作为判据清理死规则，**误删了 86 行 `.hljs-*`** ——
// 那是 highlight.js 在运行时生成的（`hljs-keyword` 等），源码里当然 grep 不到。
// 代码高亮会因此全变成纯黑。
//
// 这条守卫是"金丝雀"：这些前缀的规则必须存在，谁删了就红。
const RUNTIME_CLASS_PATTERNS = [
  [/\.hljs-[a-z]/, 'highlight.js 生成的 .hljs-* 高亮类'],
  [/\.code-line\b/, '代码行包装（渲染器运行时生成）'],
]
{
  const allCss = fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(join(SRC, f), 'utf8'))
    .join('\n')
  const noComment = allCss.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [re, label] of RUNTIME_CLASS_PATTERNS) {
    check(`运行时生成的样式还在：${label}`, re.test(noComment), '这类 class 源码里 grep 不到，不能用"没引用"判死')
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//
// 2026-11-25 实测：`markdown/` 子树里 45 个 CSS Module 有 36 个**全仓库没人 import**
// （Menu / JsonTree / TerminalBlock / Toast … 这些组件根本不在这个仓库里），
// 合计 2,981 行。删掉后构建照过。
const SKIP_MODULE_DIRS = ['node_modules', 'dist']
{
  const allCode = []
  const walkCode = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_MODULE_DIRS.includes(e.name)) walkCode(p)
      } else if (/\.(ts|tsx|jsx|js)$/.test(e.name)) allCode.push([p, fs.readFileSync(p, 'utf8')])
    }
  }
  walkCode(SRC)

  const orphanModules = []
  const walkCss = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_MODULE_DIRS.includes(e.name)) walkCss(p)
      } else if (e.name.endsWith('.module.css')) {
        const rel = p.slice(SRC.length + 1)
        const referenced = allCode.some(([f, t]) => !f.endsWith('.css') && t.includes(e.name))
        if (!referenced) orphanModules.push(`${rel}（${fs.readFileSync(p, 'utf8').split('\n').length - 1} 行）`)
      }
    }
  }
  walkCss(SRC)

  check('没有没人 import 的 CSS Module', orphanModules.length === 0, `\n    ${orphanModules.slice(0, 6).join('\n    ')}`)
}

// ⚠️ 2026-12-19 修：原来的 process.exitCode 写在第 5 节末尾（结构检查之后），
// 后面第 6/7/8 节的检查（class 丢失 / 运行时高亮类 / CSS Module 孤儿）红了也**不影响退出码** ——
// 守卫形同虚设（2026-12-19 实测：`aw-panel-log` / `aw-panel-charts` 两个 class 早就没样式，
// 脚本却一直报「通过」）。退出码必须放在所有检查之后。
console.log(`\n${failures === 0 ? 'CSS 完整性检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1

