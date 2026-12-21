/**
 * 成员头像展示验收（2026-11-27）
 *
 * 模型 Logo 的原始比例、留白和底色各不相同。会话头部此前用 cover 强制裁满，
 * 会出现图形被切掉、不同成员视觉重量不一致的问题。
 * 头部删掉后，成员头像改由输入框里的团队按钮（.team-chip-ava）与团队面板（.team-pop-ava）承载，
 * 验收跟着挪到这两个容器上。
 *
 * 用法：node verify-avatar-presentation.mjs（cwd=ui-react）
 */
import fs from 'node:fs'
import path from 'node:path'

const root = import.meta.dirname
const avatar = fs.readFileSync(path.join(root, 'src/components/avatar.jsx'), 'utf8')
const skin = fs.readFileSync(path.join(root, 'src/app-skin.css'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('图片加载失败后仍回退首字母', avatar.includes('onError={() => setBad(true)}'))
check('头像地址变化时会重置失败态', /useEffect\(\(\) => setBad\(false\), \[src\]\)/.test(avatar))
check('头像图片禁用原生拖拽', avatar.includes('draggable={false}'))
// 只读「这个选择器自己的规则块」：用 `[^{}]*` 把匹配限定在同一条规则的选择器与花括号内，
// 不能用 `[\s\S]*?`（那样会一路匹配到文件后面任何一条 cover/contain，断言等于没写）。
const blocks = (selector) =>
  [...skin.matchAll(new RegExp(`${selector}[^{}]*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join('\n')
const avaBoxCss = blocks('\\.team-chip-ava \\.avatar') + '\n' + blocks('\\.team-pop-ava \\.avatar')
const avaImgCss = blocks('\\.team-chip-ava \\.avatar img') + '\n' + blocks('\\.team-pop-ava \\.avatar img')

check('会话头像使用完整显示（contain）', /object-fit:\s*contain\s*!important/.test(avaImgCss), avaImgCss)
check('会话头像使用中性描边', /border:\s*1px solid var\(--dsw-alias-border-l2\)/.test(avaBoxCss), avaBoxCss)
check('会话头像不再使用 cover 裁切', avaImgCss.length > 0 && !/object-fit:\s*cover/.test(avaImgCss), avaImgCss)

console.log(`\n${failures === 0 ? '成员头像展示验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
