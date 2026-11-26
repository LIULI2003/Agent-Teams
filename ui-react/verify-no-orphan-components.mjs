/**
 * 死组件检查（可达性版）
 *
 * 用法：node ui-react/verify-no-orphan-components.mjs
 *
 * 第一版只查"有没有别处出现 `<X`"。2026-11-25 发现这个判据有盲区：
 * `MiniDock`（189 行）本身从没被渲染，但它的函数体里渲染了 `StepTimeline` /
 * `TicketBoard` / `WorkerCards` —— 于是这三个组件"看起来有人用"，
 * 直到把 MiniDock 删掉才暴露出来。
 *
 * 现在改成**可达性分析**：
 *   1. 从入口 `main.jsx` 出发，把 `<X ...>`、`{X}`、`{cond && <X/>}` 里出现的组件当边；
 *   2. 能被走到的组件才算活；走不到的判死。
 * 另外：组件"被 import 但没渲染"同样算死（半死）。
 */
import fs from 'node:fs'
import { join } from 'node:path'

const SRC = join(import.meta.dirname, 'src')

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 收集源码
const files = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(jsx|js)$/.test(e.name)) files.push(p)
  }
}
walk(SRC)
const textOf = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]))

// 组件定义：export function X / export default function X
const comps = new Map() // name -> file
for (const [f, t] of textOf) {
  for (const m of t.matchAll(/^export (?:default )?function\s+([A-Z]\w*)\s*\(/gm)) comps.set(m[1], f)
}
check('扫到了组件', comps.size > 10, `${comps.size} 个`)

// 逐文件收集"渲染了哪些组件"
const rendersIn = (text) => {
  const out = new Set()
  for (const m of text.matchAll(/<([A-Z]\w*)[\s/>]/g)) out.add(m[1])
  return out
}

// 从 main.jsx 出发做 BFS
const ENTRY = files.find((f) => f.endsWith(`${join('src', 'main.jsx')}`)) ?? files.find((f) => f.endsWith('main.jsx'))
check('找到入口 main.jsx', Boolean(ENTRY))

const reachable = new Set()
const queue = []
if (ENTRY) {
  for (const name of rendersIn(textOf.get(ENTRY))) queue.push(name)
}
while (queue.length) {
  const name = queue.pop()
  if (reachable.has(name)) continue
  reachable.add(name)
  const file = comps.get(name)
  if (!file) continue
  for (const child of rendersIn(textOf.get(file))) queue.push(child)
}

const dead = [...comps.entries()].filter(([name]) => !reachable.has(name))
const reachableComps = [...comps.keys()].filter((n) => reachable.has(n)).length
const detail = dead.map(([n, f]) => `${n}（${f.slice(SRC.length + 1)}）`).join('；')
check(`没有不可达的组件（${comps.size} 个组件，可达 ${reachableComps} 个）`, dead.length === 0, detail)

// 半死：被 import 但从未在别处渲染
const halfDead = []
for (const [name, file] of comps) {
  const importedElsewhere = [...textOf].some(([f, t]) => f !== file && new RegExp(`import[^\\n]*\\b${name}\\b`).test(t))
  const renderedElsewhere = [...textOf].some(([f, t]) => f !== file && new RegExp(`<${name}[\\s/>]`).test(t))
  if (importedElsewhere && !renderedElsewhere) halfDead.push(name)
}
check('没有"import 了但不渲染"的组件', halfDead.length === 0, halfDead.join(', '))

console.log(`\n${failures === 0 ? '死组件检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
