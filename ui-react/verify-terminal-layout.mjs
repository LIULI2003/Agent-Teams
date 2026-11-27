/**
 * 终端布局验收（2026-11-27）
 *
 * 参考 IDE 内嵌终端：只有一条紧凑标签栏，终端正文占满剩余高度。
 * 以前文件模式会重复渲染两个 DockTerminal，且 PTY 自己还有一条连接状态栏。
 */
import fs from 'node:fs'
import path from 'node:path'

const root = import.meta.dirname
const main = fs.readFileSync(path.join(root, 'src/main.jsx'), 'utf8')
const pty = fs.readFileSync(path.join(root, 'src/pty.jsx'), 'utf8')
const css = fs.readFileSync(path.join(root, 'src/chat.css'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('文件模式只渲染一个终端面板', (main.match(/\{dockTerm \? <DockTerminal/g) || []).length === 1)
check('终端顶部只有一层紧凑标签栏', !pty.includes('className="pty-bar"') && main.includes('className="dock-term-head"'))
check('终端操作收进右侧图标组', main.includes('className="dock-term-actions"') && main.includes('aria-label="收起终端"'))
check('终端标签显示当前工作区', main.includes('className="dock-term-tab-label"') && main.includes('const shellLabel'))
check('浅色终端主题随应用主题切换', pty.includes('terminalTheme(document.body.hasAttribute("data-ds-dark-theme"))') && pty.includes('new MutationObserver'))
check('终端正文区域可填满剩余高度', /\.pty-wrap\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s.test(css))

console.log(`\n${failures === 0 ? '终端布局验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
