#!/usr/bin/env node
/**
 * 拉取 DawnUI 固定提交到本地（走 jsDelivr 镜像，GitHub 直连在部分网络下不可用）。
 *
 * 用法：
 *   node scripts/refresh-dawnui-snapshot.mjs
 *   $env:DAWNUI_COMMIT="<sha>"; node scripts/refresh-dawnui-snapshot.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const COMMIT = process.env.DAWNUI_COMMIT || 'adbee9041d7f74d7f44da250656eef1cdcaa86be'
const REPO = 'csuyincs-creator/dawnui'
const OUT = join(ROOT, '.tmp-dawnui', `dawnui-${COMMIT}`)
const MIRROR = 'https://cdn.jsdelivr.net/gh'
const LIST = `https://data.jsdelivr.com/v1/package/gh/${REPO}@${COMMIT}/flat`

/** 只取组件库需要的那部分：lib/ 全部 + 目录元数据 + 许可证。 */
function wanted(name) {
  return name.startsWith('lib/')
    || name === 'site/catalog.js'
    || name === 'LICENSE.md'
    || name === 'README.md'
}

async function fetchBuffer(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'agent-teams-snapshot' } })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} — ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

const listingResponse = await fetch(LIST, { headers: { 'user-agent': 'agent-teams-snapshot' } })
if (!listingResponse.ok) {
  throw new Error(`文件列表接口 ${listingResponse.status} — ${LIST}`)
}
const listing = await listingResponse.json()
const files = (listing.files || [])
  .map((file) => String(file.name || '').replace(/^\//, ''))
  .filter(wanted)
  .sort()
if (!files.length) throw new Error(`镜像没有返回 ${REPO}@${COMMIT} 的文件列表`)

mkdirSync(OUT, { recursive: true })
let bytes = 0
for (const name of files) {
  const target = join(OUT, name)
  mkdirSync(dirname(target), { recursive: true })
  const data = await fetchBuffer(`${MIRROR}/${REPO}@${COMMIT}/${name}`)
  writeFileSync(target, data)
  bytes += data.length
}
console.log(`DawnUI 源已就位：${OUT}`)
console.log(`${files.length} 个文件 / ${(bytes / 1024 / 1024).toFixed(2)} MB`)
