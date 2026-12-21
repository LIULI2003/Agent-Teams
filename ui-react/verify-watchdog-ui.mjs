/** 卡死巡检提示条已从界面移除；后台 watchdog 仍保留。 */
import fs from 'node:fs'
import path from 'node:path'

const root = import.meta.dirname
const main = fs.readFileSync(path.join(root, 'src/main.jsx'), 'utf8')
const styles = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')
const chat = fs.readFileSync(path.join(root, 'src/chat.css'), 'utf8')
const watchdog = fs.readFileSync(path.join(root, '../backend-ts/capability/watchdog.ts'), 'utf8')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

check('界面不再渲染巡检条', !main.includes('className="watchdog-bar"') && !main.includes('wd-title'))
check('巡检条样式已删除', !styles.includes('.watchdog-bar') && !styles.includes('.wd-run'))
check('聊天样式里没有残留巡检规则', !chat.includes('.watchdog-bar') && !chat.includes('.wd-run'))
check('后台卡死检测仍然保留', watchdog.includes('state.stalled = true') && watchdog.includes('startWatchdog'))

console.log(`\n${failed === 0 ? '巡检提示条移除验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
