import { readFileSync } from 'node:fs'

const block = readFileSync(new URL('./src/workspace-colors.css', import.meta.url), 'utf8')
const bridge = readFileSync(new URL('./src/theme-bridge.css', import.meta.url), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('存在统一颜色规则', block.length > 200, String(block.length))
check(
  '未选中的工作区、会话和新建会话使用同一灰阶变量',
  /\.side \.ws-card-head,\s*\.side \.ws-session-row,\s*\.side \.ws-new-session\s*\{[\s\S]*?color:\s*var\(--hc-ws-idle\)\s*!important/.test(block),
)
check(
  '只有当前工作区和会话使用深色强调变量',
  /\.side \.ws-card\.on > \.ws-card-head,\s*\.side \.ws-session-row\.on\s*\{[\s\S]*?color:\s*var\(--hc-ws-active\)\s*!important/.test(block),
)
check('新建会话不再默认使用蓝色', !/\.side \.ws-new-session\s*\{[^}]*color:\s*(?:var\(--fg-accent\)|#2f6bff)/.test(block))
check('侧栏选中态不使用蓝色', !block.includes('#2f6bff') && !block.includes('rgba(47, 107, 255'))
check(
  '工作区和未选中会话使用同一层背景',
  /\.side \.ws-card\.open,[\s\S]*?\.side \.ws-session-row,\s*\.side \.ws-new-session\s*\{[\s\S]*?background:\s*transparent\s*!important/.test(block),
)
check('只有选中的会话使用独立背景变量', /\.side \.ws-session-row\.on\s*\{[\s\S]*?background:\s*var\(--hc-ws-active-bg\)\s*!important/.test(block))
check(
  '深色主题同样只强调选中项',
  block.includes('body[data-ds-dark-theme] .side .ws-card.on > .ws-card-head') &&
    block.includes('body[data-ds-dark-theme] .side .ws-session-row.on') &&
    block.includes('var(--hc-ws-active-bg-dark)'),
)
check(
  '设置弹窗与团队卡片共用同一表面变量',
  /\.ws-card\.team-shell,[\s\S]*?\.ov-card\.set-card[\s\S]*?background:\s*var\(--hc-ws-shell\)\s*!important/.test(block),
)
check(
  '深色下设置弹窗与团队卡片也一致',
  /body\[data-ds-dark-theme\] \.ws-card\.team-shell,[\s\S]*?body\[data-ds-dark-theme\] \.ov-card\.set-card[\s\S]*?background:\s*var\(--hc-ws-shell-dark\)\s*!important/.test(block),
)

// 侧栏不再写死颜色：所有 var(--hc-ws-*) 都必须在 theme-bridge.css 有定义
const used = [...block.matchAll(/var\((--hc-ws-[\w-]+)\)/g)].map((m) => m[1])
const defined = new Set([...bridge.matchAll(/(--hc-ws-[\w-]+)\s*:/g)].map((m) => m[1]))
const hole = [...new Set(used)].filter((v) => !defined.has(v))
check('侧栏引用的每个 --hc-ws-* 都有定义', hole.length === 0, hole.join(', '))
check('侧栏 CSS 里没有 6 位硬编码颜色', !/#[0-9a-fA-F]{6}\b/.test(block))

// 2026-12-08：侧栏不再列团队（团队在输入框上方的小按钮里管），
// 团队行相关的 class 必须连着样式一起删干净，不能留半截。
const main = readFileSync(new URL('./src/main.jsx', import.meta.url), 'utf8')
const gone = ['ws-side-team', 'ws-team-chip', 'ws-team-name', 'ws-side-dot', 'ws-more']
check('侧栏不再渲染团队行', gone.every((c) => !main.includes(c)), gone.filter((c) => main.includes(c)).join(', '))
check('侧栏颜色表里也没有团队行选择器', gone.every((c) => !block.includes(c)), gone.filter((c) => block.includes(c)).join(', '))
check('工作区行前面不再画展开箭头', !main.includes('"ws-caret"'))

console.log(`\n${failures === 0 ? '工作区选中颜色校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
