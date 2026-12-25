/**
 * 团队栏验收（2026-12-21；2026-12-22 改成「在输入框里」）
 *
 * 设计：团队名 + 头像胶囊 + ＋ 图标钮，**在输入框的下排**（用户：成员跑输入框上面去了）。
 *   · 2026-12-21 曾经改成「输入框正上方单独一行」，2026-12-22 搬回框内下排；
 *   · 团队名 + 头像胶囊点开还是原来那个团队弹层（成员 / 模式 / 自检 / 轨迹 / 清空）；
 *   · ＋ 单独做「添加团队」（有工作区走 pickGroup，没有就开团队面板）。
 *
 * 验证：
 *   1. 结构：main.jsx 通过 teamBar 插槽把栏交给 <Composer>；
 *      composer.jsx 在 .dock-box 里渲染它（不再在 .composer-wrap 里单独一行）。
 *   2. 头像胶囊：最多 3 个头像，超出的人写 +N，用的是 Avatar 组件。
 *   3. ＋ 钮：复用「添加团队」入口（有工作区 → pickGroup，否则 → setShowTeam）。
 *   4. 老结构删干净：main.jsx / composer.jsx 里不再有 .team-chip / teamBtn。
 *   5. 弹层仍然开得起来：.team-bar-lead 挂着 teamBtnRef / teamPop，「点外面就关」也认新 class。
 *   6. 样式：.team-bar* 规则齐全、.team-chip* 规则已删；颜色走 --fx-* 令牌，不写死；
 *      框内那一条 .dock-box > .team-bar 把宽度/外边距归零（按框内控件算）。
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
// 精修层（refine-skin.css）最后 import，同权重靠「后写的赢」接手 —— 团队栏现在的
// 实际外观看它，不看 app-skin（上游那层还留着发丝边，由精修层撤掉）。
const refine = read('refine-skin.css')

// ── 1. 结构：栏通过 teamBar 插槽进 <Composer>，在 .dock-box 里渲染 ──
const barAt = main.indexOf('className="team-bar"')
const composerAt = main.indexOf('<Composer')
const slotPropAt = main.indexOf('teamBar={')
const dockBoxAt = composer.indexOf('className="dock-box"')
const renderAt = composer.indexOf('{teamBar || null}', dockBoxAt)
const takeoverAt = composer.indexOf('{teamBar || null}')
check('main.jsx 有团队栏容器 .team-bar', barAt > 0)
check('团队栏通过 teamBar 插槽交给 <Composer>', slotPropAt > 0 && barAt > slotPropAt)
check('teamBar 插槽写在 <Composer> 的属性里', composerAt > 0 && slotPropAt > composerAt)
check('composer.jsx 在 .dock-box 里渲染 teamBar（下排）', dockBoxAt > 0 && renderAt > dockBoxAt)
check('计划接管态（没有输入框）也留着团队栏', takeoverAt >= 0 && takeoverAt < dockBoxAt)
check('团队栏只有一处，不留双份', main.split('className="team-bar"').length - 1 === 1)
check('团队栏不再单独渲染在 .composer-wrap 里', !/composer-wrap[\s\S]{0,300}className="team-bar"/.test(main))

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
  const inBox = block(skin, '.dock-box > .team-bar')
  check('框内那条把宽度/外边距归零（按框内控件算）', inBox.length > 0 && /width:\s*auto/.test(inBox) && /margin:\s*0/.test(inBox), inBox)
  check('框内那条允许收缩，不撑破输入框', /flex:\s*0 1 auto/.test(inBox))
  const avas = block(skin, '.team-bar-avas')
  // ★ 2026-12-25（用户：「这个也是同样的道理，修一下」）：跟输入框同一套口径 ——
  //   这一排不要一圈线，靠阴影浮着。真正生效的是最后 import 的精修层。
  const rAvas = block(refine, '.team-bar-avas')
  const rAva = block(refine, '.team-bar-ava .avatar')
  const rAdd = block(refine, '.team-bar-add')
  check('头像那一排没有底色块', !/background:\s*var\(--fx-sunken\)/.test(avas))
  check('头像外框不描边（精修层 border: 0）', /border:\s*0\s*!important/.test(rAvas), rAvas)
  check('头像片子不描边，靠阴影浮着', /border:\s*0\s*!important/.test(rAva) && /box-shadow:[^;]*!important/.test(rAva), rAva)
  check('＋ 钮不描边', /border:\s*0\s*!important/.test(rAdd), rAdd)
  check('阴影走令牌（不写死颜色）', /box-shadow:\s*var\(--rf-shadow-xs\)/.test(rAva) && /box-shadow:\s*var\(--rf-shadow-xs\)/.test(rAdd))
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
