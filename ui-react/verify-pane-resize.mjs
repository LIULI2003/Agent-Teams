/**
 * 右侧面板分隔线 · 回归守卫（2026-12-22）
 *
 * 背景：外层那条线（聊天列 ↔ 文件/代码面板）拖不动 —— 面板宽度永远卡在 min-width 380px，
 * 代码区只剩 ~190px。根因是 flex 的分配：
 *   · 聊天列 `.grid > .stage-main` 写的是 `flex: 1 1 auto`，basis=auto 意味着
 *     「基准宽 = 内容的固有宽」→ 聊天列先把整条空间抢走；
 *   · 面板 `flex: 0 1 var(--pane-w)` 带 shrink=1 → 空间不够时它被压缩回 min-width。
 *   于是 --pane-w 改了也没用（实测：--pane-w 从空变成 500px，面板还是 380px）。
 *
 * 修法（本脚本守的就是这几条）：
 *   1. 聊天列 basis 改 0 → 只吃「面板让出来的剩余」，不再靠内容宽度抢地；
 *   2. 拖拽上限按「网格宽 − 聊天列最小宽」算 → 拖宽不会把聊天顶出屏幕；
 *   3. 文件树宽度被容器夹紧时不再写回持久化 → 不会被永久钉死在 160px。
 *
 * 用法：cd ui-react && node verify-pane-resize.mjs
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

const chatCss = read('chat.css')
const main = read('main.jsx')
const fws = read('components/file-workspace.jsx')

// ── 1. 聊天列 basis 必须是 0 ─────────────────────────────────────────
{
  // chat.css 里 `.grid > .stage-main` 有好几条（宽度、过渡、flex 各一条），
  // 逐条看：只要有一条还写着 `flex: 1 1 auto` 就会把空间抢回去。
  const all = [...chatCss.matchAll(/\.grid\s*>\s*\.stage-main\s*\{([^}]*)\}/g)].map((m) => m[1])
  check('找到 .grid > .stage-main 规则', all.length > 0)
  const withAuto = all.filter((b) => /flex:\s*1 1 auto\b/.test(b))
  const withZero = all.filter((b) => /flex:\s*1 1 0\b/.test(b))
  check(
    '没有任何一条还写 flex: 1 1 auto（basis=auto 会用内容固有宽抢空间）',
    withAuto.length === 0,
    withAuto.map((b) => b.replace(/\s+/g, ' ').trim()).join(' || '),
  )
  check('至少一条用 flex: 1 1 0（basis=0，只吃剩余空间）', withZero.length > 0)
  check(
    '聊天列仍有最小宽保护（min-width 不能被清掉）',
    all.some((b) => /min-width:\s*\d+px/.test(b)),
  )
}

// ── 2. 拖拽上限按可用空间算 ─────────────────────────────────────────
{
  const onDown = main.indexOf('const onPaneResizeDown')
  const chunk = main.slice(onDown, onDown + 1400)
  check('找到 onPaneResizeDown', onDown > 0)
  check('拖拽时读了聊天列的 min-width', /minWidth/.test(chunk))
  check('拖拽上限 = 网格宽 − 聊天列最小宽', /gridW\s*-\s*chatMin/.test(chunk), chunk.replace(/\s+/g, ' ').slice(0, 260))
  check('上限还有 320 / 900 的硬边界（900 跟 CSS 的 max-width 对齐）', /320/.test(chunk) && /900/.test(chunk))
}

// ── 3. 文件树宽度不再被夹紧后写回 ───────────────────────────────────
{
  check('有独立的 sideCap（容器允许的上限）', /const \[sideCap, setSideCap\] = useState/.test(fws))
  const clampAt = fws.indexOf('const clampToBox')
  const clampChunk = fws.slice(clampAt, clampAt + 700)
  check('clampToBox 只更新 sideCap', /setSideCap\(/.test(clampChunk), clampChunk.replace(/\s+/g, ' ').slice(0, 260))
  check('clampToBox 不再把夹紧值写回 sideW', !/setSideW\(/.test(clampChunk))
  check('持久化的 160（旧版本被容器挤出来的下限）视为未设置', /v\s*>\s*160/.test(fws))
  check('实际生效宽度 = min(sideW, sideCap)', /Math\.min\(sideW,\s*sideCap\s*\?\?\s*sideW\)/.test(fws))
}

// ── 4. 两条线的拖拽事件都还在 ───────────────────────────────────────
check('外层面板线还在（.pane-resizer + onPaneResizeDown）', main.includes('className="pane-resizer"') && main.includes('onPaneResizeDown'))
check('内层文件树线还在（.fws-side-resizer + startSideResize）', fws.includes('className="fws-side-resizer"') && fws.includes('startSideResize'))

console.log('')
if (failures) {
  console.error(`✗ 面板分隔线验收：${failures} 项失败`)
  process.exitCode = 1
} else {
  console.log('✓ 面板分隔线验收通过')
}
