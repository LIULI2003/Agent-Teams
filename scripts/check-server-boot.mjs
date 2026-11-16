#!/usr/bin/env node
/**
 * 后端启动自检：真实 spawn server.ts 并等 /health。
 *
 * `node --check` 和模块 import 都抓不到 server.ts 内部的 TypeScript 语法错误，
 * 例如在非 async handler 里写 await（resumeVerify 就曾因此让后端启动即崩）。
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const root = resolve(process.cwd())
const dir = mkdtempSync(join(tmpdir(), 'at-boot-check-'))
const db = join(dir, 'agentteams.db')
try {
  cpSync(join(root, 'Release', 'data', 'agentteams.db'), db)
} catch {
  /* 没库也能空启动 */
}
const port = 48000 + Math.floor(Math.random() * 800)
const child = spawn(
  process.execPath,
  ['--expose-internals', '--experimental-strip-types', join(root, 'backend-ts', 'server.ts')],
  {
    cwd: root,
    env: {
      ...process.env,
      AT_ROOT: root,
      AT_DB: db,
      AT_TS_PORT: String(port),
      AT_BOOT_CHECK: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
)
let stderr = ''
child.stderr.on('data', (d) => {
  stderr += String(d)
})
let ok = false
try {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (child.exitCode !== null) break
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`)
      if (r.ok) {
        ok = true
        break
      }
    } catch {
      /* not ready */
    }
  }
} finally {
  try {
    child.kill()
  } catch {
    /* ignore */
  }
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}
if (!ok) {
  console.error('后端启动自检失败')
  console.error(stderr.split('\n').slice(-12).join('\n'))
  process.exit(1)
}
console.log('后端启动自检通过：/health 200')
