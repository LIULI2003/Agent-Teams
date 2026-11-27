#!/usr/bin/env node
/** 用真实 Electron 窗口验证文件工作台并截取当前界面。 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const arg = process.argv.find((x) => x.startsWith('--cdp='))
const cdp = Number(arg?.slice(6) || 9231)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let page = null
for (let i = 0; i < 40 && !page; i += 1) {
  try {
    const list = await fetch(`http://127.0.0.1:${cdp}/json/list`).then((r) => r.json())
    page = list.find((x) => x.type === 'page' && String(x.title || '').includes('Agent Teams'))
  } catch {
    /* Electron 还在启动 */
  }
  if (!page) await sleep(500)
}
if (!page) throw new Error(`找不到 Agent Teams 页面（CDP ${cdp}）`)

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})
let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
})
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}

await call('Runtime.enable')
await call('Page.enable')
const alreadyOpen = await evaluate(`!!document.querySelector('.fws')`)
if (!alreadyOpen) {
  // 2026-11-26：标题栏不再有「文件」入口；从输入框上方的工作区菜单「打开文件」进入。
  const openedMenu = await evaluate(`(() => {
    const chip = document.querySelector('.ws-tabchip');
    if (!chip) return false;
    chip.click();
    return true;
  })()`)
  if (!openedMenu) throw new Error('找不到工作区菜单入口（.ws-tabchip）')
  await sleep(350)
  const clicked = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.ws-act')].find((x) => x.innerText.trim() === '打开文件');
    if (!b) return false;
    b.click();
    return true;
  })()`)
  if (!clicked) throw new Error('工作区菜单里找不到「打开文件」')
  await sleep(1200)
}

const opened = await evaluate(`(() => {
  if (!document.querySelector('.fws')) return false;
  const row = document.querySelector('.fws-tree-row:not(.dir), .fws-hit');
  if (row) row.click();
  return true;
})()`)
if (!opened) throw new Error('文件工作台没有打开')
await sleep(1000)

const state = await evaluate(`(() => ({
  chatVisible: getComputedStyle(document.querySelector('.stage-main')).display !== 'none',
  tabs: document.querySelectorAll('.fws-tab').length,
  breadcrumb: !!document.querySelector('.fws-breadcrumb'),
  sidebar: !!document.querySelector('.fws-sidebar'),
  content: !!document.querySelector('.fws-diff, .fws-editor .code-pre, .fws-editor .code-scroll-wrap'),
  changed: document.querySelectorAll('.fws-tab-dot').length,
  text: document.querySelector('.fws')?.innerText.slice(0, 400) || ''
}))()`)
if (!state.chatVisible) throw new Error('默认打开文件时聊天区被挤掉了')
if (!state.breadcrumb || !state.sidebar) throw new Error('文件工作台缺少面包屑或右侧文件树')
if (!state.content) throw new Error('没有打开文件内容或差异')

const expandClicked = await evaluate(`(() => {
  const b = document.querySelector('.fws-expand');
  if (!b) return false;
  b.click();
  return true;
})()`)
if (!expandClicked) throw new Error('找不到展开文件页按钮')
await sleep(350)
if (!(await evaluate(`getComputedStyle(document.querySelector('.stage-main')).display === 'none'`))) {
  throw new Error('点击展开后没有进入整页模式')
}
await evaluate(`document.querySelector('.fws-expand')?.click()`)
await sleep(350)
if (!(await evaluate(`getComputedStyle(document.querySelector('.stage-main')).display !== 'none'`))) {
  throw new Error('还原分栏后聊天区没有回来')
}

const filterWorked = await evaluate(`(async () => {
  const input = document.querySelector('.fws-filter input');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'AGENTS');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`)
if (!filterWorked) throw new Error('文件筛选框不可用')
let filterHits = 0
for (let i = 0; i < 10 && !filterHits; i += 1) {
  await sleep(300)
  filterHits = Number(await evaluate(`document.querySelectorAll('.fws-hit').length`)) || 0
}
if (!filterHits) {
  throw new Error('文件筛选没有返回结果')
}
await evaluate(`(() => {
  const input = document.querySelector('.fws-filter input');
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '');
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`)

const editClicked = await evaluate(`(() => {
  const b = document.querySelectorAll('.fws-actions > button')[1];
  if (!b) return false;
  b.click();
  return true;
})()`)
if (!editClicked) throw new Error('找不到编辑文件按钮')
await sleep(500)
if (!(await evaluate(`!!document.querySelector('.fws-editor .code-pre')`))) {
  throw new Error('编辑模式没有显示代码编辑器')
}
const diffClicked = await evaluate(`(() => {
  const b = document.querySelectorAll('.fws-actions > button')[0];
  if (!b) return false;
  b.click();
  return true;
})()`)
if (!diffClicked) throw new Error('找不到查看差异按钮')
await sleep(500)
const diffShown = await evaluate(`!!document.querySelector('.fws-diff') || (document.querySelector('.fws-editor')?.innerText || '').includes('没有改动')`)
if (!diffShown) {
  const detail = await evaluate(`({
    actions: [...document.querySelectorAll('.fws-actions > button')].map((x) => x.className),
    editor: document.querySelector('.fws-editor')?.innerText.slice(0, 200) || '',
    editorHtml: document.querySelector('.fws-editor')?.innerHTML.slice(0, 300) || ''
  })`)
  throw new Error(`差异模式没有显示 diff 面板：${JSON.stringify(detail)}`)
}

await evaluate(`(() => {
  const b = document.querySelectorAll('.fws-actions > button')[1];
  if (b) b.click();
})()`)
await sleep(400)

// 2026-11-26：窗口按钮（最小化/最大化/关闭）下面是**文件开关图标**。
// 面板开着 → 箭头朝右、aria=收回右侧面板；点一下收回聊天区后 → 箭头朝左、aria=展开文件页。
const toggle = await evaluate(`(() => {
  const btn = document.querySelector('.win-file-toggle');
  const win = document.querySelector('.win-ctrl');
  if (!btn || !win) return { ok: false, has: !!btn, win: !!win };
  const b = btn.getBoundingClientRect();
  const w = win.getBoundingClientRect();
  return {
    ok: true,
    label: btn.getAttribute('aria-label') || '',
    text: btn.innerText.trim(),
    icon: !!btn.querySelector('svg'),
    below: Math.round(b.top) >= Math.round(w.bottom),
    rightAligned: Math.abs(Math.round(b.right) - Math.round(w.right)) <= 8,
    flat: getComputedStyle(btn).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(btn).borderTopWidth === '0px',
    rect: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) },
    winBottom: Math.round(w.bottom),
  };
})()`)
if (!toggle.ok || toggle.label !== '收回右侧面板') throw new Error(`面板开着时图标应为收回：${JSON.stringify(toggle)}`)
if (toggle.text !== '') throw new Error(`图标按钮不该带文字：${JSON.stringify(toggle)}`)
if (!toggle.icon) throw new Error('文件开关缺少 svg 图标')
if (!toggle.below) throw new Error(`文件开关不在窗口按钮下面：${JSON.stringify(toggle)}`)
if (!toggle.rightAligned) throw new Error(`文件开关没和窗口按钮右对齐：${JSON.stringify(toggle)}`)
if (!toggle.flat) throw new Error(`文件开关还有按钮底色/边框（应为透明图标）：${JSON.stringify(toggle)}`)
const closedByToggle = await evaluate(`(() => {
  const btn = document.querySelector('.win-file-toggle');
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`)
if (closedByToggle !== 'clicked') throw new Error(`文件开关点不到：${closedByToggle}`)
await sleep(500)
if (await evaluate(`!!document.querySelector('.stage-pane')`)) throw new Error('点收回后右侧面板还在')
if (!(await evaluate(`!!document.querySelector('.stage-main')`))) throw new Error('收回面板后聊天区不见了')
// 面板关着时同一个图标变成"展开文件页"
const openEntry = await evaluate(`(() => {
  const btn = document.querySelector('.win-file-toggle');
  if (!btn) return 'no-button';
  const label = btn.getAttribute('aria-label') || '';
  btn.click();
  return label;
})()`)
if (openEntry !== '展开文件页') throw new Error(`展开文件入口不对：${openEntry}`)
await sleep(1000)
if (!(await evaluate(`!!document.querySelector('.stage-pane.mode-files')`))) throw new Error('点「展开文件」没有打开文件页')

const shot = await call('Page.captureScreenshot', { format: 'png', fromSurface: true })
const outDir = join(process.cwd(), 'screenshots')
mkdirSync(outDir, { recursive: true })
const out = join(outDir, 'file-workspace-v1.png')
writeFileSync(out, Buffer.from(shot.result.data, 'base64'))

ws.close()
console.log(JSON.stringify({ ...state, screenshot: out }, null, 2))
