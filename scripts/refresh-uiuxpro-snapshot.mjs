#!/usr/bin/env node
/**
 * 从 UIUXProMax 官方 MIT 仓库拉取固定提交的数据快照，并重新生成规范化 JSON。
 *
 * 用法：
 *   node scripts/refresh-uiuxpro-snapshot.mjs
 *   $env:UIUXPRO_MAX_COMMIT="<40位提交号>"; node scripts/refresh-uiuxpro-snapshot.mjs
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = join(ROOT, 'ui-react', 'src', 'data', 'uiuxpro')
const COMMIT = process.env.UIUXPRO_MAX_COMMIT || '968fb3156775cd86f2b2be8652fa25971b9ecacd'
if (!/^[0-9a-f]{40}$/i.test(COMMIT)) throw new Error('UIUXPRO_MAX_COMMIT 必须是 40 位 Git 提交号')

const BASE = `https://raw.githubusercontent.com/nextlevelbuilder/ui-ux-pro-max-skill/${COMMIT}`
const FILES = [
  'styles.csv',
  'products.csv',
  'colors.csv',
  'typography.csv',
  'ux-guidelines.csv',
  'app-interface.csv',
  'catalog-summary.json',
]

async function download(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'AgentTeams-UIUXProMax-Adapter' },
    signal: AbortSignal.timeout(45_000),
  })
  if (!response.ok) throw new Error(`下载失败 ${response.status}: ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

mkdirSync(DATA_DIR, { recursive: true })
for (const file of FILES) {
  const bytes = await download(`${BASE}/src/ui-ux-pro-max/data/${file}`)
  if (!bytes.length) throw new Error(`下载结果为空：${file}`)
  writeFileSync(join(DATA_DIR, file), bytes)
  console.log(`已下载 ${file} (${bytes.length} bytes)`)
}

const license = await download(`${BASE}/LICENSE`)
if (!/MIT License/i.test(license.toString('utf8'))) {
  throw new Error('UIUXProMax 上游许可证不再是 MIT，停止接入')
}
writeFileSync(join(DATA_DIR, 'LICENSE'), license)
console.log(`已校验 MIT 许可证 (${license.length} bytes)`)

const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-uiuxpro-snapshot.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, UIUXPRO_MAX_COMMIT: COMMIT },
})
if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout || '快照生成失败\n')
  process.exit(result.status || 1)
}
process.stdout.write(result.stdout)
