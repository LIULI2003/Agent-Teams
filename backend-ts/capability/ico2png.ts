/**
 * ICO → PNG 转换（纯 Node，无外部依赖）。
 *
 * 为什么需要转：ICO 里嵌的是 **未压缩 32bit BGRA 的 BITMAPINFOHEADER**。
 * 浏览器虽然大多支持 `data:image/x-icon`，但 ICO 的 AND 掩码在
 * 圆形裁切（border-radius: 50%）等场景下容易出现边缘锯齿/黑边，
 * 而且 data URL 的体积比同等 PNG 大 3~6 倍。
 *
 * 转成 PNG 后：所有浏览器 100% 支持，透明通道正确，体积更小。
 *
 * PNG 结构（最小可用）：
 *   8 字节签名 + IHDR + IDAT(zlib) + IEND
 *   每行 = 1 字节 filter(0) + w*4 字节 RGBA
 */
import { deflateSync } from 'node:zlib'

/** CRC32（PNG 用） */
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

/** 从 ICO 里取最大的那一帧，返回 { width, height, rgba } */
function parseIco(ico: Buffer): { width: number; height: number; rgba: Buffer } | null {
  if (ico.length < 6) return null
  const count = ico.readUInt16LE(4)
  if (count === 0) return null

  // 选面积最大的那一帧
  let best = -1
  let bestArea = -1
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16
    if (off + 16 > ico.length) break
    const w = ico[off] === 0 ? 256 : ico[off]
    const h = ico[off + 1] === 0 ? 256 : ico[off + 1]
    const area = w * h
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  }
  if (best < 0) return null

  const off = 6 + best * 16
  const width = ico[off] === 0 ? 256 : ico[off]
  const height = ico[off + 1] === 0 ? 256 : ico[off + 1]
  const dataOff = ico.readUInt32LE(off + 12)
  if (dataOff + 40 > ico.length) return null

  const bmp = ico.subarray(dataOff)
  const headerSize = bmp.readUInt32LE(0)
  if (headerSize < 40) return null
  const bits = bmp.readUInt16LE(14)
  const compression = bmp.readUInt32LE(16)
  // 只支持未压缩的 32bit（BI_RGB）
  if (bits !== 32 || compression !== 0) return null

  // 像素数据起点：BITMAPINFOHEADER(40) + 调色板(0)
  const pixelStart = dataOff + headerSize
  // BMP 行是**自下而上**，且 ICO 里高度是实际的两倍（下半是 AND 掩码）
  const rowBytes = width * 4
  if (pixelStart + rowBytes * height > ico.length) return null

  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const srcRow = pixelStart + (height - 1 - y) * rowBytes
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 4
      const d = (y * width + x) * 4
      rgba[d] = ico[s + 2] // R
      rgba[d + 1] = ico[s + 1] // G
      rgba[d + 2] = ico[s] // B
      rgba[d + 3] = ico[s + 3] // A
    }
  }
  return { width, height, rgba }
}

/** RGBA 缓冲 → PNG 字节 */
function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  // 原始扫描数据：每行前加一个 filter 字节(0 = None)
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + width * 4)
    raw[dst] = 0
    rgba.copy(raw, dst + 1, y * width * 4, (y + 1) * width * 4)
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

/**
 * 把 ICO 字节转成 PNG 字节；不是 ICO 或转不了就返回 null（调用方保留原格式）。
 */
export function icoToPng(ico: Buffer): Buffer | null {
  try {
    const parsed = parseIco(ico)
    if (!parsed) return null
    return encodePng(parsed.width, parsed.height, parsed.rgba)
  } catch {
    return null
  }
}

/** data URL 版的转换：识别 image/x-icon 就转，其它格式原样返回 */
export function avatarDataUrlNormalized(dataUrl: string): string {
  if (!dataUrl.startsWith('data:image/x-icon')) return dataUrl
  try {
    const b64 = dataUrl.split(',')[1] ?? ''
    const png = icoToPng(Buffer.from(b64, 'base64'))
    if (!png) return dataUrl
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return dataUrl
  }
}
