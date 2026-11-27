/**
 * 渲染层验收：产品 Markdown 组件/CSS 不许悄悄漂移。
 *
 * 2026-11-26 变更：原来逐字节对比 vendor 里的 DSH 上游副本
 * （`ui-primitives/src/markdown/*.css`），但那份源码已随 vendor 清理删除，
 * npm 上的 `@deepseek-ai/dsh-client-ui-primitives` 只发布编译产物（没有 src CSS）。
 * 所以这里退化成**钉住当时与上游一致的两个哈希**：
 * 改了这两个文件就必须同步改 EXPECTED_CSS_SHA，并在 PROGRESS 里说明为什么。
 * 若以后重新引入上游源码，把比对换回文件对比。
 */
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const product = join(ROOT, 'ui-react', 'src', 'markdown')
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

/** 2026-11-26 与 DSH ui-primitives 对齐时的快照（sha256） */
const EXPECTED_CSS_SHA = {
  'MarkdownText.module.css': '4c0680b3966e71b4ee7df38bc9c93efda240c05d2ea4c0174252e25f41488f24',
  'CodeBlock.module.css': '2c02318e7f43d24c1acd0400221b63e9ba85b6bffc004ed9b212e994f2535677',
}

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

for (const [file, want] of Object.entries(EXPECTED_CSS_SHA)) {
  const a = join(product, file)
  const got = existsSync(a) ? sha(a) : '(missing)'
  check(`${file} 与 2026-11-26 的上游快照一致`, got === want, `${a} 现在是 ${got}；改了 CSS 请同步 EXPECTED_CSS_SHA`)
}
for (const file of ['MarkdownText.tsx', 'render.tsx', 'CodeBlock.tsx', 'parse.ts', 'katex.tsx']) {
  check(`${file} 已复制`, existsSync(join(product, file)))
}
const main = readFileSync(join(ROOT, 'ui-react', 'src', 'main.jsx'), 'utf8')
// 2026-11-27：聊天正文从 main.jsx 的内联气泡搬到 DSH 时间线的 AssistantMessage 行，
// 渲染组件仍是同一个 MarkdownText（不是换了渲染器），所以入口从 main 换成 rows.jsx。
const chatRows = readFileSync(join(ROOT, 'ui-react', 'src', 'components', 'dsh-chat', 'rows.jsx'), 'utf8')
check(
  '聊天正文使用 MarkdownText',
  main.includes('ChatTimeline') && chatRows.includes('<MarkdownText text='),
  '聊天时间线必须走 components/dsh-chat/rows.jsx 里的 MarkdownText',
)

const typography = readFileSync(join(product, 'typography.css'), 'utf8')
for (const token of [
  '--dsw-font-family',
  '--ds-font-family-code',
  '--dsw-font-markdown-base:',
  '--dsw-font-markdown-h1:',
  '--dsw-font-markdown-table:',
  '--dsw-font-markdown-table-head:',
  '--dsw-font-markdown-code:',
  '--dsw-font-markdown-code-block:',
]) {
  check(`排版 token ${token}`, typography.includes(token))
}
check('main.jsx 引入排版 token', main.includes('markdown/typography.css'))
console.log(`\n${failures === 0 ? 'Markdown 渲染层验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
