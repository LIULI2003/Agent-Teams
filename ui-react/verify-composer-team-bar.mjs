/**
 * 输入框里的团队栏 · 渲染层守卫（2026-12-22）
 *
 * 背景：团队栏（团队名 + 成员头像胶囊 + ＋）在 2026-12-21 被挪成「输入框正上方单独一行」，
 * 用户反馈「成员跑输入框上面去了」。2026-12-22 搬回输入框内，落在 .dock-box 的下排。
 * verify-team-bar.mjs 守的是源码结构，这里守的是**画出来之后**的位置。
 *
 * 验证：
 *   1. .team-bar 渲染出来了，且是 .dock-box 的后代（真在输入框里，不是框外一行）；
 *   2. 输入框本体（textarea / 发送键）还在 .dock-box 里，没被挤走；
 *   3. 团队栏在 DOM 里排在发送键前面 → 下排里它靠左；
 *   4. 轮次块（.ou-round）不再锁死 680px —— 宽度跟着聊天列铺满（用户：没顶满格）。
 *
 * 用法：cd ui-react && node verify-composer-team-bar.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'

const { JSDOM } = await import('jsdom')
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.getComputedStyle = dom.window.getComputedStyle
globalThis.ResizeObserver = dom.window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addListener() {}, removeListener() {} }))

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const SRC = join(import.meta.dirname, 'src')
const read = (p) => fs.readFileSync(join(SRC, p), 'utf8')
/** 取某个选择器的规则体（只取它自己那一块，避免正则一路跨到后面的规则） */
const block = (css, sel) =>
  (css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')) || ['', ''])[1]

// ── 桩：composer.jsx 会 import { ask }，真去连后端会挂 ────────────────
const stub = join(import.meta.dirname, '.verify-bridge-stub.mjs')
fs.writeFileSync(
  stub,
  'export async function ask() { return { data: {} } }\n' +
    'export function onPush() { return () => {} }\n' +
    'export function bindPush() {}\n',
  'utf8',
)

const { createServer } = await import('vite')
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const act = React.act

const server = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
  plugins: [
    {
      // composer.jsx 里是相对 import { ask } from "../bridge.js"，
      // 用 resolveId 直接把这条 import 指向桩文件（alias 对相对路径不生效）。
      name: 'at-verify-bridge-stub',
      enforce: 'pre',
      resolveId(source, importer) {
        if (!importer) return null
        if (!/bridge\.js$/.test(source)) return null
        if (!importer.includes('src')) return null
        return stub
      },
    },
  ],
})

try {
  const mod = await server.ssrLoadModule('/src/components/composer.jsx')
  const host = document.getElementById('host')
  const root = createRoot(host)
  const h = React.createElement

  const TeamBar = () =>
    h('div', { className: 'team-bar' },
      h('button', { className: 'team-bar-lead', type: 'button' }, '552'),
      h('button', { className: 'team-bar-add', type: 'button' }, '+'),
    )

  await act(async () => {
    root.render(
      h(mod.Composer, {
        busy: false,
        onSend: () => {},
        onStop: () => {},
        teamBar: h(TeamBar),
        members: [],
      }),
    )
  })

  const bar = host.querySelector('.team-bar')
  const box = host.querySelector('.dock-box')

  // ── 1. 团队栏在输入框里 ──────────────────────────────────────────────
  check('团队栏渲染出来了', !!bar)
  check('输入框本体 .dock-box 在', !!box)
  check('团队栏是 .dock-box 的后代（在输入框内）', !!bar && !!box && box.contains(bar))
  check(
    '团队栏不在输入框外面（不是 .dock / .dock-stack / .composer-wrap 的直接子级）',
    !!bar && !['dock', 'dock-stack', 'composer-wrap'].includes(bar.parentElement?.className || ''),
    bar?.parentElement?.className || '',
  )
  check('团队栏在 .dock-box 的直接子级里', !!bar && !!box && bar.parentElement === box)

  // ── 2. 输入框本体没被挤走 ────────────────────────────────────────────
  check('输入框 textarea 还在 .dock-box 里', !!box && !!box.querySelector('textarea'))
  check('发送键还在 .dock-box 里', !!box && !!box.querySelector('.dock-send'))

  // ── 3. 下排里团队栏靠左（DOM 里排在发送键前面） ───────────────────────
  check(
    '团队栏排在发送键前面',
    !!bar && !!host.querySelector('.dock-send') &&
      (bar.compareDocumentPosition(host.querySelector('.dock-send')) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  )

  // ── 4. 轮次块宽度：跟着聊天列铺满，不锁 680px ────────────────────────
  const round = block(read('output.css'), '.ou-round')
  check('轮次块不再锁死 680px', !/max-width:\s*680px/.test(round), round)
  check('轮次块宽度交给聊天列（width: 100%）', /width:\s*100%/.test(round), round)
} finally {
  await server.close()
  try { fs.unlinkSync(stub) } catch { /* 桩删不掉也不影响 */ }
}

console.log('')
if (failures) {
  console.error(`✗ 输入框团队栏渲染校验：${failures} 项失败`)
  process.exitCode = 1
} else {
  console.log('✓ 输入框团队栏渲染校验通过')
}
