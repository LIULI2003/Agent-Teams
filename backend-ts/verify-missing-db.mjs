/**
 * 没有数据库时的降级行为
 *
 * 用法：node backend-ts/verify-missing-db.mjs
 *
 * 起因（2026-11-25 实测）：全新机器上没有 `Release/data/agentteams.db` 时，后端**照样起来了**，
 * `/health` 也说 ok，但所有要库的 RPC 都会失败 —— 而且日志里只有一句 `db=missing`，
 * 排障的人根本不知道该怎么办。种子库不在 git 里（`.gitignore` 忽略了 `Release/` 和 `*.db`），
 * 所以"新机器跑不起来"是真实会发生的场景。
 *
 * 这个用例锁定三件事：
 *   1. 没有库时进程**不崩**（/health 仍然 200）；
 *   2. 日志里有**说得清怎么办**的中文告警（含期望路径）；
 *   3. 要库的 RPC 返回结构化的 `ok:false`，而不是挂住或 500。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-nodb-'))
const dbPath = path.join(tmp, 'nope.db')
const PORT = 47992

const child = spawn(process.execPath, ['--experimental-strip-types', path.join(ROOT, 'backend-ts/server.ts')], {
  cwd: ROOT,
  env: { ...process.env, AT_ROOT: tmp, AT_DB: dbPath, AT_TS_PORT: String(PORT), AT_MOCK: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let out = ''
child.stdout.on('data', (d) => (out += d.toString()))
child.stderr.on('data', (d) => (out += d.toString()))

const shutdown = () => {
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}
process.on('exit', shutdown)

// 1) 等健康检查
let healthy = false
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 300))
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`)
    if (res.ok) {
      healthy = true
      break
    }
  } catch {
    /* 还没起来 */
  }
}
check('没有库时进程仍然能起来（/health 200）', healthy, healthy ? '' : out.split('\n').slice(-6).join(' | '))

// 2) 日志里有可操作的告警
check('日志提示"数据库不存在"', out.includes('数据库不存在'), out.split('\n').slice(-4).join(' | '))
check('告警里带了期望路径', out.includes(dbPath), dbPath)
check('告警里说了怎么办（拷一份库 / 恢复备份）', /拷一份|恢复备份/.test(out))

// 3) 要库的 RPC：结构化失败而不是 500/挂住
let rpcResult = null
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd: 'thread', id: 'r1', groupId: 'g1' }),
  })
  rpcResult = { status: res.status, body: await res.json() }
} catch (e) {
  rpcResult = { status: 0, body: String(e?.message ?? e) }
}
check('要库的 RPC 有响应（没挂住）', rpcResult !== null)
check(
  '要库的 RPC 返回 ok:false 且提到数据库',
  Boolean(rpcResult && rpcResult.body && rpcResult.body.ok === false && /数据库/.test(JSON.stringify(rpcResult.body))),
  JSON.stringify(rpcResult).slice(0, 200),
)

shutdown()
fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n${failures === 0 ? '无库降级行为校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
