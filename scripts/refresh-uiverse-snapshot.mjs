#!/usr/bin/env node
/**
 * 下载 Uiverse Galaxy 固定提交并重新生成后端组件快照。
 * 用法：node scripts/refresh-uiverse-snapshot.mjs
 */
import { spawnSync } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const COMMIT = process.env.UIVERSE_COMMIT || 'adbd2adde0a299a3956ea288fb444ec01891ca41'
if (!/^[0-9a-f]{40}$/i.test(COMMIT)) throw new Error('UIVERSE_COMMIT 必须是 40 位 Git 提交号')
const temp = join(ROOT, '.tmp-uiverse-galaxy')
mkdirSync(temp, { recursive: true })
const archive = join(temp, `galaxy-${COMMIT}.tar.gz`)
const response = await fetch(`https://codeload.github.com/uiverse-io/galaxy/tar.gz/${COMMIT}`, {
  signal: AbortSignal.timeout(120_000),
})
if (!response.ok) throw new Error(`下载失败：${response.status}`)
await pipeline(Readable.fromWeb(response.body), createWriteStream(archive))
const extracted = spawnSync('tar', ['-xzf', archive, '-C', temp], { encoding: 'utf8' })
if (extracted.status !== 0) throw new Error(extracted.stderr || '解压失败')
const built = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-uiverse-snapshot.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, UIVERSE_COMMIT: COMMIT },
})
if (built.status !== 0) throw new Error(built.stderr || built.stdout || '生成快照失败')
process.stdout.write(built.stdout)
