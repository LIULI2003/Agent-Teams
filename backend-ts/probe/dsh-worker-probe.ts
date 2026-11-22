/**
 * dsh worker 存活探针：复现「worker 已退出」。
 *
 * 用法：
 *   cd backend-ts
 *   node --experimental-strip-types dsh-worker-probe.ts            # 用当前 DSH_HOME
 *   node --experimental-strip-types dsh-worker-probe.ts --clean    # 先清理陈旧锁再跑
 *
 * 关键：workerFor 的第 6 个参数 onLog 会把子进程 stderr 透出来，
 * server.ts 里聊天路径没传这个参数，所以之前 worker 为什么死是黑盒。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { workerFor, disposeWorkers } from '../core/dsh_sdk.ts'
import { agentKeys } from '../core/dpapi.ts'
import { clearStaleLocks, homeFor, pidAlive } from '../core/dsh_home.ts'

process.env.AT_ROOT = resolve(process.cwd(), '..')
const ROOT = process.env.AT_ROOT as string
const CLEAN = process.argv.includes('--clean')

const db = new DatabaseSync(join(ROOT, 'Release', 'data', 'agentteams.db'), { readOnly: true })
const rows = db.prepare('select id, name, base_url, model, api_key from agents').all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
}>
db.close()

const keys = await agentKeys(rows as never)
const target = rows.find((r) => /minimax/i.test(r.name + r.model + r.base_url))
if (!target) {
  console.error('没有 MiniMax 成员')
  process.exit(2)
}
const apiKey = keys.get(target.id) ?? ''
console.log(`成员=${target.name} baseUrl=${target.base_url} model=${target.model} key长度=${apiKey.length}`)

const HOME = join(ROOT, 'Release', 'data', 'dsh-home')
// worker 实际用的是 per-worker 独立 home（见 dsh_home.ts / dsh_sdk.ts）
const WORKER_HOME = homeFor(`sdk|${target.base_url}|${target.model}|2000`, ['sdk'])

/** 锁里记的 pid */
function readPid(file: string): number | null {
  try {
    const m = /^(\d+)\s*$/.exec(readFileSync(file, 'utf8'))
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

function listLocks(home: string): string[] {
  try {
    return readdirSync(home).filter((f) => f.startsWith('.credentials.yaml.lock'))
  } catch {
    return []
  }
}

console.log('\n--- 锁状态 ---')
for (const [label, home] of [
  ['base home', HOME],
  ['worker home', WORKER_HOME],
] as const) {
  for (const f of listLocks(home)) {
    const pid = readPid(join(home, f))
    console.log(
      `  [${label}] ${f} pid=${pid ?? '?'} ${pid !== null && !pidAlive(pid) ? '(已死)' : '(存活)'}`,
    )
  }
}

if (CLEAN) {
  for (const home of [HOME, WORKER_HOME]) {
    for (const f of listLocks(home)) {
      const pid = readPid(join(home, f))
      if (pid !== null && !pidAlive(pid)) {
        rmSync(join(home, f), { force: true })
        console.log(`  已删除陈旧锁 ${f}（${home}）`)
      }
    }
  }
}

console.log('\n--- 启动 worker ---')
let stderrBuf = ''
const workspace = join(ROOT, 'Release', 'data', 'dsh-e2e')
const w = workerFor(target.base_url, target.model, apiKey, workspace, 2000, (msg) => {
  stderrBuf += msg
  const line = msg.trim()
  if (line) console.log(`  [stderr] ${line.slice(0, 300)}`)
})

const t0 = Date.now()
try {
  await w.initialize(workspace, 2000)
  console.log(`\ninitialize 成功：${Date.now() - t0}ms`)
} catch (e) {
  console.log(`\ninitialize 失败：${String(e).slice(0, 300)}`)
  console.log('\n--- 累计 stderr ---')
  console.log(stderrBuf.slice(-3000))
  disposeWorkers()
  process.exit(1)
}

const sid = `probe-${Date.now()}`
const r = await w.turn(sid, '只回复两个字：你好', 120000)
console.log(`turn ok=${r.ok} 首字=${r.firstTextMs ?? '-'}ms 总=${r.elapsedMs}ms 文本=${JSON.stringify(r.text.slice(0, 60))} 错误=${r.error ?? '无'}`)
if (r.error) {
  console.log('\n--- 累计 stderr ---')
  console.log(stderrBuf.slice(-3000))
}
disposeWorkers()
process.exit(r.ok ? 0 : 1)
