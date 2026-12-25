/**
 * 图标生成器（2026-12-25）
 *
 * 一份数据生成三样东西：icon.svg（矢量源）、icon-<size>.png（各尺寸位图）、icon.ico（打包）。
 *
 * 设计（用户：「给我设计一个，我要白色的」）：
 *   白色圆角牌 + 三根逐级升高的信号柱（矮=中灰 → 中=深灰 → 高=墨黑）。
 *   柱子的高度和明度一起往上走 —— 一眼是「团队在涨」，也跟应用内那套
 *   黑白极简 + 暖中性灰阶（--rf-ink / --rf-ink-2 / --rf-ink-3）对得上。
 *   牌底不是纯平：加一层很淡的落影（12% 黑），浅色任务栏上白牌才立得住。
 *
 * 为什么重做：以前 electron/icon/ 里的 icon.svg 是手写的本项目图标（墨色 squircle + 三根信号柱），
 * 但 PNG/ICO 还停在早期那版 Orca 三角标（蓝点那张 —— 借来的视觉语言，不是本项目的）；
 * 而 electron/package.json 的 build.files 里又**没有 icon/**，打包版窗口根本没有图标，
 * 任务栏 / Alt-Tab 落回 Electron 默认图标。所以「项目还没有自己的图标」。
 *
 * 现在：SVG 与位图**同源**（同一份常量渲染出来），不会再跑偏；
 * 打包时带上 icon/ 并给 electron-builder 指 win.icon。
 *
 * 用法：node make-icon.mjs
 * 不依赖任何第三方库：PNG 自己编码（只用 node:zlib），ICO 由 make-ico.js 再打包一次。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))

/* ── 设计（1024 × 1024 坐标系）─────────────────────────────────────────────
 * 白牌：48 → 976，圆角 208（≈20%，跟 Windows 图标的圆角比例接近）。
 * 柱子：宽 132、间距 48，三根共 492 → 左右各留 218；底边 820，上边 200（牌内上下留白 152 / 156）。 */
const TILE = { x: 48, y: 48, w: 928, h: 928, r: 208, fill: '#ffffff' }
const BARS = [
  { x: 266, y: 520, w: 132, h: 300, r: 66, fill: '#8a8782' }, // 矮 · 中灰
  { x: 446, y: 360, w: 132, h: 460, r: 66, fill: '#55534f' }, // 中 · 深灰
  { x: 626, y: 200, w: 132, h: 620, r: 66, fill: '#141414' }, // 高 · 墨黑
]
const SHADOW = { dy: 20, blur: 46, alpha: 0.14 } // 牌底落影（向下一点点，很淡）
const SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024]
const CANVAS = 1024

/* ── SVG ─────────────────────────────────────────────────────────────── */
function buildSvg() {
  const bars = BARS.map((b) => `  <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.r}" fill="${b.fill}"/>`).join('\n')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <!-- Agent Teams 应用图标：白色圆角牌 + 三根逐级升高的信号柱（团队 / 信号母题）。
       位图由 make-icon.mjs 从同一份常量渲染，改设计只改那边一处。 -->
  <defs>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="${SHADOW.dy}" stdDeviation="${(SHADOW.blur / 2).toFixed(1)}" flood-color="#000000" flood-opacity="${SHADOW.alpha}"/>
    </filter>
  </defs>
  <!-- 白牌（带一层很淡的落影，浅色任务栏上才立得住） -->
  <rect x="${TILE.x}" y="${TILE.y}" width="${TILE.w}" height="${TILE.h}" rx="${TILE.r}" fill="${TILE.fill}" filter="url(#sh)"/>
  <!-- 三根信号柱：矮→高，明度也跟着往上走 -->
${bars}
</svg>
`
}

/* ── 光栅化（4×4 超采样抗锯齿 + 盒式模糊落影）──────────────────────────── */
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]

/** 圆角矩形内测（1024 坐标系） */
function insideRR(px, py, s) {
  if (px < s.x || px > s.x + s.w || py < s.y || py > s.y + s.h) return false
  const cx = Math.min(Math.max(px, s.x + s.r), s.x + s.w - s.r)
  const cy = Math.min(Math.max(py, s.y + s.r), s.y + s.h - s.r)
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy <= s.r * s.r
}

/** 形状的覆盖度（0..1）：4×4 超采样 */
function coverage(size, shape) {
  const k = CANVAS / size
  const SS = 4
  const step = 1 / SS
  const off = step / 2
  const cov = new Float32Array(size * size)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let hit = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const X = (px + off + sx * step) * k
          const Y = (py + off + sy * step) * k
          if (insideRR(X, Y, shape)) hit++
        }
      }
      cov[py * size + px] = hit / (SS * SS)
    }
  }
  return cov
}

/** 可分离盒式模糊（跑三遍 ≈ 高斯） */
function blur(src, size, radius) {
  if (radius < 1) return src
  const tmp = new Float32Array(size * size)
  const out = new Float32Array(size * size)
  const r = radius
  const norm = 1 / (2 * r + 1)
  for (let y = 0; y < size; y++) {
    let acc = 0
    for (let i = -r; i <= r; i++) acc += src[y * size + Math.min(size - 1, Math.max(0, i))]
    for (let x = 0; x < size; x++) {
      tmp[y * size + x] = acc * norm
      const add = src[y * size + Math.min(size - 1, x + r + 1)]
      const sub = src[y * size + Math.max(0, x - r)]
      acc += add - sub
    }
  }
  for (let x = 0; x < size; x++) {
    let acc = 0
    for (let i = -r; i <= r; i++) acc += tmp[Math.min(size - 1, Math.max(0, i)) * size + x]
    for (let y = 0; y < size; y++) {
      out[y * size + x] = acc * norm
      const add = tmp[Math.min(size - 1, y + r + 1) * size + x]
      const sub = tmp[Math.max(0, y - r) * size + x]
      acc += add - sub
    }
  }
  return out
}

/** 渲染成 RGBA 像素缓冲（size × size） */
function render(size) {
  const k = CANVAS / size
  const out = Buffer.alloc(size * size * 4)
  const tileCov = coverage(size, TILE)
  const barCovs = BARS.map((b) => coverage(size, b))
  const shadowCov = blur(tileCov, size, Math.max(1, Math.round((SHADOW.blur / 2) * size / CANVAS)))
  const dy = Math.round(SHADOW.dy * size / CANVAS)
  const tileRGB = hex(TILE.fill)

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const i = py * size + px
      const ta = tileCov[i]
      // 落影：牌底形状模糊后往下挪一点
      const sy = py - dy
      const sa = sy >= 0 ? shadowCov[sy * size + px] : 0
      if (sa <= 0 && ta <= 0) continue
      // 底：黑影子 → 白牌
      let r = 0
      let g = 0
      let b = 0
      let a = sa * SHADOW.alpha
      if (ta > 0) {
        const k2 = ta / (ta + a * (1 - ta))
        r = lerp(r, tileRGB[0], k2)
        g = lerp(g, tileRGB[1], k2)
        b = lerp(b, tileRGB[2], k2)
        a = a + ta * (1 - a)
      }
      // 柱子盖在白牌上
      for (let bi = 0; bi < BARS.length; bi++) {
        const cov = barCovs[bi][i]
        if (cov <= 0) continue
        const c = hex(BARS[bi].fill)
        const ca = cov * ta
        if (ca <= 0) continue
        r = lerp(r, c[0], ca)
        g = lerp(g, c[1], ca)
        b = lerp(b, c[2], ca)
        a = Math.max(a, ca)
      }
      const o = i * 4
      out[o] = Math.round(r)
      out[o + 1] = Math.round(g)
      out[o + 2] = Math.round(b)
      out[o + 3] = Math.round(Math.min(1, a) * 255)
    }
  }
  return out
}
const lerp = (a, b, t) => a + (b - a) * t

/* ── PNG 编码（8 位 RGBA，无依赖）──────────────────────────────────────── */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/* ── 出货 ─────────────────────────────────────────────────────────────── */

/** 合成一张预览图：浅底一行 + 深底一行，各尺寸从大到小 */
function contactSheet() {
  const W = 1024
  const H = 640
  const BAND = 320
  const sheet = Buffer.alloc(W * H * 4)
  const put = (x, y, rgb) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const o = (y * W + x) * 4
    sheet[o] = rgb[0]
    sheet[o + 1] = rgb[1]
    sheet[o + 2] = rgb[2]
    sheet[o + 3] = 255
  }
  for (let y = 0; y < BAND; y++) for (let x = 0; x < W; x++) put(x, y, [245, 245, 245])
  for (let y = BAND; y < H; y++) for (let x = 0; x < W; x++) put(x, y, [20, 20, 20])

  const row = [256, 128, 96, 64, 48, 32, 24, 16]
  const gap = 24
  const total = row.reduce((s, n) => s + n, 0) + gap * (row.length - 1)
  let cx = Math.round((W - total) / 2)
  for (const n of row) {
    const icon = render(n)
    for (const baseY of [BAND - 48, H - 48]) {
      const ox = cx
      const oy = baseY - n
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const i = (y * n + x) * 4
          const a = icon[i + 3] / 255
          if (a <= 0) continue
          const o = ((oy + y) * W + (ox + x)) * 4
          sheet[o] = Math.round(icon[i] * a + sheet[o] * (1 - a))
          sheet[o + 1] = Math.round(icon[i + 1] * a + sheet[o + 1] * (1 - a))
          sheet[o + 2] = Math.round(icon[i + 2] * a + sheet[o + 2] * (1 - a))
          sheet[o + 3] = 255
        }
      }
    }
    cx += n + gap
  }
  return encodePng(W, H, sheet)
}

/** 深底大图：给 README / 发布说明用 */
function showcase() {
  const W = 512
  const icon = render(320)
  const buf = Buffer.alloc(W * W * 4)
  for (let i = 0; i < W * W; i++) {
    buf[i * 4] = 20
    buf[i * 4 + 1] = 20
    buf[i * 4 + 2] = 20
    buf[i * 4 + 3] = 255
  }
  const off = Math.round((W - 320) / 2)
  for (let y = 0; y < 320; y++) {
    for (let x = 0; x < 320; x++) {
      const i = (y * 320 + x) * 4
      const a = icon[i + 3] / 255
      const o = ((y + off) * W + (x + off)) * 4
      buf[o] = Math.round(icon[i] * a + buf[o] * (1 - a))
      buf[o + 1] = Math.round(icon[i + 1] * a + buf[o + 1] * (1 - a))
      buf[o + 2] = Math.round(icon[i + 2] * a + buf[o + 2] * (1 - a))
    }
  }
  return encodePng(W, W, buf)}

fs.writeFileSync(path.join(DIR, 'icon.svg'), buildSvg(), 'utf8')
for (const size of SIZES) {
  const png = encodePng(size, size, render(size))
  fs.writeFileSync(path.join(DIR, `icon-${size}.png`), png)
  console.log(`[make-icon] icon-${size}.png  ${png.length} bytes`)
}
fs.writeFileSync(path.join(DIR, 'preview.png'), contactSheet())
fs.writeFileSync(path.join(DIR, 'showcase.png'), showcase())
console.log('[make-icon] icon.svg / preview.png / showcase.png 已更新；接着跑 node make-ico.js 打包 icon.ico')
