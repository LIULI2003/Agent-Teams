#!/usr/bin/env node
/**
 * 后端运行时导入自检。
 *
 * `node --check` 只看语法，不解析 ESM 导入；`harvestShadow` 漏 export 就是
 * 这样漏到真实启动才炸的。这个脚本按模块真实 import 一遍（跳过会启动服务的
 * server.ts），把 missing export / 缺失依赖在启动前暴露出来。
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.cwd(), 'backend-ts')
// inproc 用 AT_ROOT 找 vendor；自检时指向项目根，避免读成上一级目录
process.env.AT_ROOT = process.cwd()
const skip = new Set(['server.ts', 'server.test.ts'])
const noisy = /(probe|check|capture|verify|models|effort|quota|compat|loop|fix-|share|ico2png|gateway-|minimax-|qwen-|rs-read|enc-|sdk-|dsh-worker)/i
const files = readdirSync(root)
  .filter(
    (f) =>
      f.endsWith('.ts') &&
      !f.endsWith('.test.ts') &&
      !f.startsWith('_') &&
      !skip.has(f) &&
      (f === 'verify.ts' || !noisy.test(f)),
  )
  .sort()

let failed = 0
for (const f of files) {
  const p = join(root, f)
  try {
    await import(pathToFileURL(p).href)
    console.log(`  ✓ ${f}`)
  } catch (e) {
    failed += 1
    console.error(`  ✗ ${f}`)
    console.error(`    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`)
  }
}
if (failed) {
  console.error(`\n后端导入自检失败：${failed}/${files.length}`)
  process.exit(1)
}
console.log(`\n后端导入自检通过：${files.length} 个模块`)
