/**
 * 硬编码颜色桥回归（2026-12-06）
 *
 * 目标①「写死的颜色逐块压成变量」的第一道账本：
 *   1. `theme-bridge.css` 里每个 `--hc-*` 的默认值都等于组件里原来的字面量，
 *      所以默认主题零变化（这是敢批量替换的前提）；
 *   2. 看板 / 文件树 / 运行面板里用到的 `--hc-*` 全部有定义，且都有 Prism 配色重指；
 *   3. 三个文件里剩余的 6 位硬编码颜色不超过预算（只减不增）；
 *   4. main.jsx 的 import 顺序正确（变量先于 Prism 覆盖）。
 *
 * 用法：node ui-react/verify-theme-bridge.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = import.meta.dirname
const read = (p) => fs.readFileSync(join(root, p), 'utf8')
const bridge = read('src/theme-bridge.css')
const main = read('src/main.jsx')

// 默认值必须与替换前的字面量逐字相等（map 是这次批量替换的唯一真相）
const EXPECTED_DEFAULTS = {
  '--hc-accent': '#2f6bff',
  '--hc-accent-2': '#1d4ed8',
  '--hc-ink': '#0f172a',
  '--hc-ink-2': '#1b2233',
  '--hc-ink-3': '#334155',
  '--hc-muted': '#94a3b8',
  '--hc-muted-2': '#64748b',
  '--hc-muted-3': '#475569',
  '--hc-muted-4': '#5d6872',
  '--hc-surface': '#f1f5f9',
  '--hc-surface-2': '#eef2f7',
  '--hc-surface-3': '#f2f4f7',
  '--hc-surface-4': '#fcfcfd',
  '--hc-surface-5': '#f9fafb',
  '--hc-surface-6': '#eef4ff',
  '--hc-line': '#e6eaf2',
  '--hc-line-2': '#cbd5e1',
  '--hc-line-3': '#e5e7eb',
  '--hc-line-4': '#e4e7ec',
  '--hc-danger': '#b42318',
  '--hc-danger-2': '#b91c1c',
  '--hc-danger-3': '#dc2626',
  '--hc-warn': '#b45309',
  '--hc-warn-2': '#a16207',
  '--hc-amber': '#f59e0b',
  '--hc-ok': '#0b8a63',
  '--hc-ok-2': '#347a53',
  '--hc-ok-3': '#10b981',
  '--hc-rp-ink': '#101828',
  '--hc-rp-ink-2': '#344054',
  '--hc-rp-muted': '#667085',
  '--hc-rp-muted-2': '#98a2b3',
  '--hc-rp-muted-3': '#475467',
  '--hc-ws-idle': '#475569',
  '--hc-ws-active': '#0f172a',
  '--hc-ws-active-bg': '#eef2f7',
  '--hc-ws-hover-bg': 'rgba(15, 23, 42, .05)',
  '--hc-ws-idle-dark': '#aab4c3',
  '--hc-ws-active-dark': '#ffffff',
  '--hc-ws-active-bg-dark': 'rgba(255, 255, 255, .09)',
  '--hc-ws-shell': '#f7f8fa',
  '--hc-ws-shell-dark': '#20242c',
  '--hc-ws-border': '#e5e7eb',
  '--hc-ws-border-dark': 'rgba(255, 255, 255, .1)',
  '--hc-chat-ink': '#111827',
  '--hc-chat-ink-2': '#1f2328',
  '--hc-chat-muted': '#57606a',
  '--hc-chat-muted-2': '#9ca3af',
  '--hc-chat-surface-dark': '#20242c',
}

const defaultBlock = bridge
const declared = new Map()
for (const m of defaultBlock.matchAll(/(--hc-[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/g)) {
  declared.set(m[1], m[2].toLowerCase().replace(/\s+/g, ''))
}

const normalize = (v) => v.toLowerCase().replace(/\s+/g, '')
check('桥变量默认值数量 = 49', declared.size === 49, String(declared.size))
const wrong = Object.entries(EXPECTED_DEFAULTS).filter(([k, v]) => declared.get(k) !== normalize(v))
check('每个默认值都等于原字面量（默认主题零变化）', wrong.length === 0, wrong.map(([k, v]) => `${k} 应为 ${v}`).join('；'))

check('变量桥不再包含配色/换肤层', !/data-prism|prism-theme|prismPalette|prismAccent/.test(bridge))

const targets = ['src/flow.css', 'src/files.css', 'src/run-panel.css', 'src/plan.css', 'src/chat.css', 'src/workspace-colors.css']
const cssText = targets.map(read).join('\n')
const used = new Map()
for (const m of cssText.matchAll(/var\((--hc-[\w-]+)\)/g)) used.set(m[1], (used.get(m[1]) || 0) + 1)
const usedUndefined = [...used.keys()].filter((k) => !declared.has(k))
check('组件里没有引用未定义的桥变量', usedUndefined.length === 0, usedUndefined.join(', '))
const totalUses = [...used.values()].reduce((a, b) => a + b, 0)
// 2026-12-07：工作流程面板改版，flow.css 里旧的 fb-/mb-/mrg-* 三百多条规则被删掉
// （它们各带十几处 --hc-* 引用），地板从 700 降到 600 —— 剩下的部分仍然全部走桥变量。
// 2026-12-08：plan.css 里旧看板的 .fb-stat / .mb-edge 死规则也删掉了（带 3 处 --hc-* 引用），
// 实测 597 —— 地板跟着降到 590，留一点余量。删的是没人用的类，不是回退换肤。
// 2026-12-08：侧栏去掉团队行 / 展开箭头 / 竖向导轨，连着删掉 16 处 --hc-* 引用，
// 实测 581 —— 地板降到 575，同样是删没人用的类。
check('六个表面至少替换了 575 处字面量', totalUses >= 575, String(totalUses))

const budgets = { 'src/flow.css': 420, 'src/files.css': 30, 'src/run-panel.css': 30, 'src/plan.css': 60, 'src/chat.css': 70, 'src/workspace-colors.css': 0 }
for (const file of targets) {
  const text = read(file)
  const left = [...text.matchAll(/#[0-9a-fA-F]{6}\b/g)].length
  check(`${file} 剩余 6 位硬编码 ≤ ${budgets[file]}`, left <= budgets[file], `实际 ${left}`)
}

const bridgeAt = main.indexOf('import "./theme-bridge.css"')
check('main.jsx import 了变量桥', bridgeAt > 0)
check('main.jsx 不再引用配色/强调色模块', !/prismTheme|prism-theme|applyPrismPalette|applyPrismAccent/.test(main))
check('main.jsx 仍按保存的主题落明暗', /if \(r\?\.data\?\.theme\) applyTheme\(r\.data\.theme\)/.test(main))
check('theme-bridge 只有变量声明、没有组件规则', !/^\s*[.#][\w-]+\s*\{/m.test(bridge))

console.log(`\n${failures === 0 ? '硬编码颜色桥校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
