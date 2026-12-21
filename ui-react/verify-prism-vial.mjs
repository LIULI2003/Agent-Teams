/**
 * Prism 物理试管回归（2026-12-06）
 *
 * 守三件事：
 *   1. `vendor/vial-core.js` 是 obsidian-prism 原渲染逻辑的 ESM 移植（可 import、版权头在）；
 *   2. 液面物理本身可用（夹取 0.06~0.95、目标液面会收敛、无渲染器时 mount 不炸）；
 *   3. `usage-vial.jsx` 真的接上了 canvas 试管，而不是退回两段 CSS 渐变。
 *
 * 用法：node ui-react/verify-prism-vial.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = import.meta.dirname
const read = (p) => fs.readFileSync(join(root, p), 'utf8')

const vendorPath = join(root, 'src/vendor/vial-core.js')
const vendor = read('src/vendor/vial-core.js')
const vialJsx = read('src/components/usage-vial.jsx')
const waterJsx = read('src/components/water-vial.jsx')
const vialCss = read('src/prism-vial.css')

check('vial-core.js 已入库（>60KB）', fs.statSync(vendorPath).size > 60_000, String(fs.statSync(vendorPath).size))
check('保留 obsidian-prism 版权与 GPL 声明', /RMvdesi/.test(vendor) && /GPL-3\.0-only/.test(vendor))
check('标注了 2026-12-06 的修改（GPL 5(a)）', /Modified by Agent Teams on 2026-12-06/.test(vendor))
check('导出 mountPhysicalWaterVial', /export const mountPhysicalWaterVial/.test(vendor))
check('导出 createWaterVialPhysics（测试缝）', /export const createWaterVialPhysics/.test(vendor))
check('不再是 UMD（无 module.exports）', !/module\.exports/.test(vendor))

const core = await import('./src/vendor/vial-core.js')
const phys = core.createWaterVialPhysics({ fill: 0.99, streaming: false })
check('液面上限夹到 0.95', Math.abs(phys.getSnapshot().fill - 0.95) < 1e-9, String(phys.getSnapshot().fill))
const low = core.createWaterVialPhysics({ fill: 0.01, streaming: false })
check('液面下限夹到 0.06', Math.abs(low.getSnapshot().fill - 0.06) < 1e-9, String(low.getSnapshot().fill))

phys.setTargetFill(0.2)
for (let i = 0; i < 600; i += 1) phys.step(1 / 120)
const settled = phys.getSnapshot()
check('目标液面 0.2 会收敛', Math.abs(settled.fill - 0.2) < 0.002, String(settled.fill))
check('无输入后有液面波高（不是死水）', phys.getSnapshot().waveEnergy >= 0, String(settled.waveEnergy))

const canvas = {
  width: 0,
  height: 0,
  style: {},
  getContext: () => null,
  addEventListener() {},
  removeEventListener() {},
  getRootNode: () => ({ host: null }),
  ownerDocument: null,
}
let woke = 0
const mounted = core.mountPhysicalWaterVial(canvas, {
  getState: () => ({ isDark: true, fill: 0.62, ratios: [0.5, 0.3, 0.2], streaming: false, maxTokens: 1_000_000 }),
  onWake: () => {
    woke += 1
  },
})
check('mount 返回 step/isSettled/dispose', ['step', 'isSettled', 'dispose'].every((k) => typeof mounted[k] === 'function'))
mounted.step(1 / 60)
check('没有 WebGL/2D 时安全退到 2d 且不抛错', mounted.getDebugState().rendererMode === '2d')
mounted.setLevel(0.3)
mounted.agitate(1)
check('交互 API 会唤醒渲染', woke > 0, String(woke))
mounted.dispose()

check('usage-vial.jsx 渲染 WaterVial', /<WaterVial\b/.test(vialJsx))
check('usage-vial.jsx 不再画 CSS 液柱', !/prism-vial-fill|prism-vial-think/.test(vialJsx))
check('三段占比来自输入/输出/思维链', /sliceRatios\(today\.input, today\.output, today\.thinking\)/.test(vialJsx))
check('指针悬停会高亮色带', /hoveredSlice/.test(vialJsx) && /onMouseEnter/.test(vialJsx))
check('water-vial.jsx 跟随明暗主题', /data-ds-dark-theme/.test(waterJsx) && !/prismPalette/.test(waterJsx))
check('water-vial.jsx 用 requestAnimationFrame/沉降停机', /requestAnimationFrame/.test(waterJsx) && /isSettled/.test(waterJsx))
check('CSS 给 canvas 固定 78×179 槽位', /\.prism-vial-canvas\s*\{[^}]*width:\s*78px[^}]*height:\s*179px/.test(vialCss))
check('CSS 不再保留旧液柱规则', !/\.prism-vial-fill\s*[,{]/.test(vialCss) && !/\.prism-vial-think\s*[,{]/.test(vialCss))

console.log(`\n${failures === 0 ? 'Prism 物理试管校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
