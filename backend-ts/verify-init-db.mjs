/**
 * 用 schema.sql 初始化空库 → 后端能正常启动并服务（D-9 的"新机器跑不起来"验证）
 *
 * 用法：node backend-ts/verify-init-db.mjs
 *
 * 这条用例回答一个具体问题：**全新机器上，只靠仓库里的文件，能不能把库建起来并跑通？**
 *
 * 步骤：
 *   1. 临时目录里跑 `init-db.mjs` 建一个空库（来自 schema.sql）；
 *   2. 用这个库启动真实后端（AT_DB 指向它）；
 *   3. 断言：健康检查 200、日志 `db=ok`（不是 missing）、日志里没有 `no such table`；
 *   4. 断言：要库的 RPC（`agents` / `overview`）返回成功而不是"数据库不可用"。
 *
 * 只要这条绿，"新克隆 + 一个命令 → 能用"就成立；DEBT D-9 从"阻塞"降级成"文档问题"。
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-initdb-'))
const dbPath = path.join(tmp, 'fresh.db')
const PORT = 47993

// ── 1) 建库 ──
const init = spawn(process.execPath, [path.join(ROOT, 'backend-ts/init-db.mjs'), dbPath, '--force'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
})
let initOut = ''
init.stdout.on('data', (d) => (initOut += d.toString()))
init.stderr.on('data', (d) => (initOut += d.toString()))
const initCode = await new Promise((r) => init.on('exit', r))
check('init-db 退出码 0', initCode === 0, initOut.split('\n').slice(-4).join(' | '))
check('建出了 29 张表', /建成 29 张表/.test(initOut), initOut.split('\n').find((l) => l.includes('张表')) ?? '')
check('没有失败的语句', /0 条失败/.test(initOut), initOut.split('\n').find((l) => l.includes('条失败')) ?? '')
check('库文件存在', fs.existsSync(dbPath))

// ── 2) 用它启动后端 ──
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

let healthy = false
for (let i = 0; i < 80; i++) {
  await new Promise((r) => setTimeout(r, 300))
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`)
    if (res.ok) {
      healthy = true
      break
    }
  } catch {
    /* 还在起 */
  }
}
check('后端起来了（/health 200）', healthy, out.split('\n').slice(-6).join(' | '))
check('日志是 db=ok（不是 missing）', /db=ok/.test(out), out.split('\n').find((l) => l.includes('db=')) ?? '')
check('启动过程没有 no such table', !/no such table/i.test(out), out.split('\n').find((l) => /no such table/i.test(l)) ?? '')

// ── 3) 要库的 RPC 能用 ──
const rpc = async (cmd, body = {}) => {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/cmd`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd, id: cmd, ...body }),
    })
    return await res.json()
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}

const agents = await rpc('agents')
check('agents RPC 成功（空库返回空列表）', agents && agents.ok !== false, JSON.stringify(agents).slice(0, 160))

const overview = await rpc('overview')
check('overview RPC 成功', overview && overview.ok !== false, JSON.stringify(overview).slice(0, 160))

const groupsMissing = JSON.stringify([agents, overview]).includes('数据库不可用')
check('没有任何 RPC 报"数据库不可用"', !groupsMissing, '说明库被正确打开')

shutdown()
// 等子进程真的退出（Windows 上文件句柄没释放会 EPERM）
await new Promise((r) => {
  if (child.exitCode !== null) return r()
  child.once('exit', r)
  setTimeout(r, 5000)
})
for (let i = 0; i < 10; i++) {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
    break
  } catch {
    await new Promise((r) => setTimeout(r, 300))
  }
}

console.log(`\n${failures === 0 ? '空库初始化校验通过（新机器可用：node backend-ts/init-db.mjs）' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
