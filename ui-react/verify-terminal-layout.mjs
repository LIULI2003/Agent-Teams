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
const bridge = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8')
const server = fs.readFileSync(path.join(root, '../backend-ts/server.ts'), 'utf8')
const css = fs.readFileSync(path.join(root, 'src/chat.css'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

// 底坞终端与右侧终端面板互斥：stagePane 是终端时底坞不渲染。
// （2026-12-21 切页签不堆叠后条件写法从「dockTerm ?」变成「dockTerm && stagePane !== "terminal"」，
//  这里跟着改判据，别再按旧字面量卡。）
check(
  '文件模式只渲染一个终端面板',
  (main.match(/<DockTerminal/g) || []).length === 2 &&
    main.includes('{dockTerm && stagePane !== "terminal" ? <DockTerminal'),
)
check('终端顶部只有一层紧凑标签栏', !pty.includes('className="pty-bar"') && main.includes('className="dock-term-head"'))
check('终端操作收进右侧图标组', main.includes('className="dock-term-actions"') && main.includes('aria-label="收起终端"'))
check('终端标签显示当前工作区', main.includes('className="dock-term-tab-label"') && main.includes('const shellLabel'))
check('默认只有一个 PowerShell 标签', main.includes('useState(() => [{ id: "shell-1", title: "PowerShell" }])'))
check('新建按钮增加独立终端标签', main.includes('const addShell = () =>') && main.includes('onClick={addShell}'))
check('Shell 和进程标签都有删除按钮', (main.match(/className="dock-term-tab-x"/g) || []).length === 2)
check('已退出的进程不生成标签', main.includes('.filter((it) => it.alive && !dismissedProcesses.has(it.key))'))
check('浅色终端主题随应用主题切换', pty.includes('terminalTheme(document.body.hasAttribute("data-ds-dark-theme"))') && pty.includes('new MutationObserver'))
check('切换标签时只显示当前终端会话', /\.dock-term-pty\s*\{[^}]*display:\s*none/s.test(css) && /\.dock-term-pty\.active\s*\{[^}]*display:\s*flex/s.test(css))
check('React 直接控制活动会话显示', main.includes('style={{ display: activeTab === tab.id ? "flex" : "none" }}'))
check('终端正文区域可填满剩余高度', /\.pty-wrap\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s.test(css))
check('PTY 只由 onOpen 发送一次 open', bridge.includes('if (s !== "pty")') && !bridge.includes('for (const s of streams) send({ type: "open", stream: s'))
check('后端拒绝并发的重复 PTY open', server.includes('let ptyStarting = false') && server.includes('if (term || ptyStarting) return'))

class MockWebSocket {
  static last = null
  constructor() {
    MockWebSocket.last = this
    this.readyState = 1
    this.sent = []
    setTimeout(() => this.onopen?.(), 0)
  }
  send(raw) {
    this.sent.push(JSON.parse(raw))
  }
  close() {
    this.readyState = 3
  }
}
globalThis.window = { __AT_BRIDGE__: null }
globalThis.WebSocket = MockWebSocket
const { connectEvents } = await import('./src/bridge.js')
let conn = null
conn = connectEvents('', {
  streams: ['pty'],
  onOpen() {
    conn.ptyOpen({ cwd: 'D:\\Agent Project', cols: 100, rows: 30, shell: 'powershell' })
  },
})
await new Promise((resolve) => setTimeout(resolve, 10))
const ptyOpens = MockWebSocket.last.sent.filter((m) => m.type === 'open' && m.stream === 'pty')
check('一次连接只创建一个 PTY 会话', ptyOpens.length === 1, JSON.stringify(ptyOpens))
check('PTY open 带上真实工作区', ptyOpens[0]?.cwd === 'D:\\Agent Project', JSON.stringify(ptyOpens[0]))
conn.close()

console.log(`\n${failures === 0 ? '终端布局验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
