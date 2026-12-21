/** 输入框操作区验收：已移除负责人分派下拉与直接修按钮。 */
import fs from 'node:fs'
import path from 'node:path'

const root = import.meta.dirname
const composer = fs.readFileSync(path.join(root, 'src/components/composer.jsx'), 'utf8')
const main = fs.readFileSync(path.join(root, 'src/main.jsx'), 'utf8')
const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

check('输入框不再显示负责人分派下拉', !composer.includes('负责人分派') && !composer.includes('dock-assign'))
check('输入框不再显示直接修按钮', !composer.includes('直接修') && !composer.includes('dock-quickfix'))
check('输入框不再维护 assignTo 状态', !composer.includes('assignTo'))
check('主界面不再向输入框传 workMode', !main.includes('workMode={sidePage === "home"}'))
check('删除后的样式不再残留', !css.includes('.dock-assign') && !css.includes('.dock-quickfix'))
check('普通发送和停止仍在', composer.includes('onSend(body, model') && composer.includes('onStop()'))
check('@成员直达仍然可用', composer.includes('directTo: target'))

console.log(`\n${failed === 0 ? '输入框操作区验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
