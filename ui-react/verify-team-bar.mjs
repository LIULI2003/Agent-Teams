/**
 * 团队栏验收（2026-12-21）
 *
 * 设计：输入框正上方一行「团队名 + 头像胶囊 + ＋ 图标钮」。
 *   · 团队名 + 头像胶囊点开还是原来那个团队弹层（成员 / 模式 / 自检 / 轨迹 / 清空）；
 *   · ＋ 单独做「添加团队」（有工作区走 pickGroup，没有就开团队面板）；
 *   · 原来的 .team-chip（输入框内下排那个 999px 圆角胶囊按钮）整块删掉，结构不留双份。
 *
 * 验证：
 *   1. 结构：栏在 .composer-wrap 里、<Composer> 之前；名字 / 头像胶囊 / ＋ 三件套齐全。
 *   2. 头像胶囊：最多 3 个头像，超出的人写 +N，用的是 Avatar 组件。
 *   3. ＋ 钮：复用「添加团队」入口（有工作区 → pickGroup，否则 → setShowTeam）。
 *   4. 老结构删干净：main.jsx / composer.jsx 里不再有 .team-chip / teamBtn。
 *   5. 弹层仍然开得起来：.team-bar-lead 挂着 teamBtnRef / teamPop，「点外面就关」也认新 class。
 *   6. 样式：.team-bar* 规则齐全、.team-chip* 规则已删；颜色走 --fx-* 令牌，不写死；
 *      不再是 999px 圆角胶囊。
 *
 * 用法：cd ui-react && node verify-team-bar.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'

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

const main = read('main.jsx')
const composer = read('components/composer.jsx')
const skin = read('app-skin.css')

// ── 1. 结构：栏在 .composer-wrap 里、<Composer> 之前 ──
const wrapAt = main.indexOf('className={"composer-wrap"')
const barAt = main.indexOf('className="team-bar"')
const composerAt = main.indexOf('<Composer')
check('输入框上方有团队栏容器 .team-bar', barAt > 0)
check('团队栏在 .composer-wrap 里', wrapAt > 0 && barAt > wrapAt)
check('团队栏排在 <Composer> 之前（贴着输入框上方）', barAt > 0 && composerAt > 0 && barAt < composerAt)

// ── 2. 三件套：名字 / 头像胶囊 / ＋ 图标钮 ──
check('团队名（.team-bar-name）', main.includes('className="team-bar-name"'))
check('头像胶囊（.team-bar-avas）', main.includes('className="team-bar-avas"'))
check('＋ 图标钮（.team-bar-add）', main.includes('className="team-bar-add"'))
check('＋ 是图标钮不是文字钮', /className="team-bar-add"[\s\S]{0,1200}<svg/.test(main))
check('名字和头像胶囊在同一个按钮里（.team-bar-lead）', main.includes('className={"team-bar-lead"'))

// ── 3. 头像胶囊：最多 3 个 + 超出写 +N，用 Avatar 组件 ──
check('头像最多取 3 个', /\.slice\(0, 3\)\.map\(\(m, i\)/.test(main))
check('超出的成员写 +N', main.includes('className="team-bar-more"'))
check('头像用的是 Avatar 组件', /className="team-bar-ava"[\s\S]{0,200}<Avatar/.test(main))

// ── 4. ＋ 钮复用「添加团队」入口 ──
{
  const addBtn = main.slice(main.indexOf('className="team-bar-add"'), main.indexOf('className="team-bar-add"') + 900)
  check('＋ 钮走 pickGroup / setShowTeam 这条既有入口', addBtn.includes('pickGroup(curWs)') && addBtn.includes('setShowTeam(true)'))
}

// ── 5. 老结构删干净 ──
check('main.jsx 里不再有 .team-chip', !main.includes('team-chip'))
check('composer.jsx 里不再有 teamBtn 属性', !composer.includes('teamBtn'))
check('app-skin.css 里 .team-chip 规则已删', !skin.includes('.team-chip'))

// ── 6. 弹层仍然开得起来 ──
check('.team-bar-lead 挂着 teamBtnRef（弹层定位靠它）', /ref=\{teamBtnRef\}[\s\S]{0,200}className=\{"team-bar-lead"/.test(main))
check('.team-bar-lead 认 teamPop 状态', main.includes('"team-bar-lead" + (teamPop ? " on" : "")'))
check('「点外面就关弹层」的判断认新 class', main.includes('.team-bar-lead') && !main.includes('.team-chip'))

const leadBlock = main.slice(main.indexOf('className={"team-bar-lead"'), main.indexOf('className={"team-bar-lead"') + 700)
check('点名字/头像会开团队弹层', leadBlock.includes('setTeamPop(true)') && leadBlock.includes('setTeamPos('))

// ── 7. 样式 ──
for (const sel of [
  '.team-bar',
  '.team-bar-lead',
  '.team-bar-name',
  '.team-bar-avas',
  '.team-bar-ava',
  '.team-bar-more',
  '.team-bar-add',
]) {
  check(`${sel} 有样式`, block(skin, sel).length > 0)
}
{
  const bar = block(skin, '.team-bar')
  check('团队栏与输入框同宽（左右各留 20px）', /width:\s*calc\(100% - 40px\)/.test(bar) && /margin:\s*0 auto/.test(bar))
  const avas = block(skin, '.team-bar-avas')
  check('头像胶囊是发丝线描边，不是底色块', /border:\s*1px solid var\(--fx-line\)/.test(avas) && !/background:\s*var\(--fx-sunken\)/.test(avas))
  const add = block(skin, '.team-bar-add')
  check('＋ 钮走令牌颜色', /color:\s*var\(--fx-muted\)/.test(add))
  check('样式里不再有 999px 圆角胶囊', !/\.team-bar[\s\S]{0,400}border-radius:\s*999px/.test(skin))
  const hard = [...skin.matchAll(/\.team-bar[\s\S]{0,600}?\{([^}]*)\}/g)]
    .map((m) => m[1])
    .join('\n')
    .match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)
  check('团队栏样式没有写死颜色', !hard, hard ? hard.join(' ') : '')
}

console.log(`\n${failures === 0 ? '团队栏验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
