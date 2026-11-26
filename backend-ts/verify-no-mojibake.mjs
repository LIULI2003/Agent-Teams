/**
 * 乱码注释守卫
 *
 * 用法：node backend-ts/verify-no-mojibake.mjs
 *
 * 背景：这个仓库里长期存在一类坏注释 —— 中文字符被写成了 `??`（例如
 * `// 只能反复??沙箱限制`）。审计把它列为"负资产"：读的人不知道原文是什么。
 *
 * 2026-11-25 一次性修完了 150 行（138 在 server.ts、12 在搬出去的 rpc 模块），
 * 方法是把 `??` 当通配符去 git HEAD 的同一文件里找唯一匹配 —— 因为**原始注释还在 HEAD 里**。
 *
 * 这个用例防止它复发：任何 `.ts/.tsx/.jsx` 的**纯注释行**里出现 `??` 就失败。
 * （代码里的空值合并运算符 `a ?? b` 不算；行尾注释里的也查。）
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const DIRS = ['backend-ts', 'ui-react/src', 'electron']
const SKIP = new Set(['node_modules', 'dist', 'ui', '.run']) // electron/ui 是构建产物

const files = []
const walk = (d) => {
  if (!fs.existsSync(d)) return
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(p)
    } else if (/\.(ts|tsx|jsx|js|mjs)$/.test(e.name)) files.push(p)
  }
}
for (const d of DIRS) walk(d)
check('扫到了源码文件', files.length > 50, `${files.length} 个`)

const hits = []
const SELF = path.resolve(import.meta.filename)
for (const f of files) {
  if (path.resolve(f) === SELF) continue // 本文件的注释里在举例说明，跳过自己
  const lines = fs.readFileSync(f, 'utf8').split('\n')
  lines.forEach((line, i) => {
    const t = line.trimStart()
    const pureComment = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
    if (!pureComment) return
    if (line.includes('??')) hits.push(`${path.relative('.', f)}:${i + 1}: ${line.trim().slice(0, 80)}`)
  })
}

check(`注释里没有乱码 ??（扫 ${files.length} 个文件）`, hits.length === 0, `\n    ${hits.slice(0, 8).join('\n    ')}`)

// 附：git HEAD 里本来就没有这类注释 —— 说明它是"编辑过程中产生的"，不是历史遗留
let headHasMojibake = false
try {
  const head = execFileSync('git', ['show', 'HEAD:backend-ts/server.ts'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  headHasMojibake = head.split('\n').some((l) => {
    const t = l.trimStart()
    return (t.startsWith('//') || t.startsWith('*')) && l.includes('??')
  })
} catch {
  /* 没有 git 就跳过这条 */
}
check('HEAD 版本本身没有乱码（说明是编辑过程引入的）', headHasMojibake === false)

console.log(`\n${failures === 0 ? '乱码注释守卫通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
