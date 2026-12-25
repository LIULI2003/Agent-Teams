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

// ★ 2026-12-25（用户：「输入框不要有一圈线，要直接是阴影悬浮」）
//   输入框（.dock-box）不再描边，靠阴影托起来；聚焦时也不画那圈彩色圆环。
//   皮肤层有三本都会命中 #root .dock-box（app-skin / qoder-skin / refine-skin，
//   后写的赢、ID 权重最高），所以三本一起扫：谁都不许再描边、谁都不许再叠圆环。
{
  const skins = ['app-skin.css', 'qoder-skin.css', 'refine-skin.css'].map((f) =>
    fs.readFileSync(path.join(root, 'src', f), 'utf8'),
  )
  const dockRules = skins.flatMap((t) => [...t.matchAll(/#root[^{]*\.dock-box[^{]*\{([^}]*)\}/g)].map((m) => m[1]))
  check('输入框的规则找得到（皮肤层里命中 #root .dock-box）', dockRules.length > 0, `${dockRules.length} 条`)
  const borderVals = dockRules.flatMap((b) => [...b.matchAll(/border:\s*([^;]+);/g)].map((m) => m[1].trim()))
  check(
    '输入框不描边（border 的值只能是 0 / none）',
    borderVals.every((v) => /^(0|none)\b/.test(v)),
    borderVals.join(' | '),
  )
  check('输入框聚焦不叠彩色圆环（--fx-ring）', dockRules.every((b) => !b.includes('--fx-ring')))
  check(
    '输入框仍靠阴影浮着（有 box-shadow）',
    dockRules.some((b) => /box-shadow:[^;]+;/.test(b)),
  )
}

console.log(`\n${failed === 0 ? '输入框操作区验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
