/**
 * 成员头像展示验收（2026-11-27）
 *
 * 模型 Logo 的原始比例、留白和底色各不相同。会话头部此前用 cover 强制裁满，
 * 会出现图形被切掉、不同成员视觉重量不一致的问题。
 *
 * 用法：node verify-avatar-presentation.mjs（cwd=ui-react）
 */
import fs from 'node:fs'
import path from 'node:path'

const root = import.meta.dirname
const avatar = fs.readFileSync(path.join(root, 'src/components/avatar.jsx'), 'utf8')
const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('图片加载失败后仍回退首字母', avatar.includes('onError={() => setBad(true)}'))
check('头像地址变化时会重置失败态', /useEffect\(\(\) => setBad\(false\), \[src\]\)/.test(avatar))
check('头像图片禁用原生拖拽', avatar.includes('draggable={false}'))
check('会话头像使用完整显示（contain）', /\.thread-members \.tm-ava img\s*\{[\s\S]*?object-fit:\s*contain\s*!important/.test(css))
check('会话头像使用中性描边', /\.thread-members \.tm-ava\s*\{[\s\S]*?border:\s*1px solid var\(--dsw-alias-border-l2\)/.test(css))
check('会话头像不再使用 cover 裁切', !/\.thread-members \.tm-ava img\s*\{[\s\S]*?object-fit:\s*cover/.test(css))

console.log(`\n${failures === 0 ? '成员头像展示验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
