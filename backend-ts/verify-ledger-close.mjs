/**
 * 轮次结束时，检查点不能还挂着 running
 *
 * 用法：node --experimental-strip-types backend-ts/verify-ledger-close.mjs
 *
 * 背景（2026-11-25 实测）：真实库 `run_checkpoints` 里有 **45 行 status='running'**，
 * 而它们所属的 run 早就 done/interrupted 了（最近的一条也是 37 小时前）。
 * 原因是 `closeRun` 只改 work_runs 的状态，没管检查点 —— 于是 "running" 这个状态
 * 对已结束的轮次失去意义，看账本的人会以为任务还在跑。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeRun, ensureLedgerTables, saveCheckpoint } from './core/runledger.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-ledger-'))
const db = new DatabaseSync(join(dir, 'test.db'))
ensureLedgerTables(db)

db.prepare("INSERT INTO work_runs (id, gid, request, status, created_at, updated_at) VALUES ('run1','g1','r','running',?1,?1)").run(
  new Date().toISOString(),
)

const cp = (taskId, status, attempt) => ({
  runId: 'run1',
  phase: 'execute',
  taskId,
  attempt,
  status,
  workspaceHash: '',
  verifyReport: '',
  output: '',
  changes: '',
})

saveCheckpoint(db, cp('t1', 'running', 1))
saveCheckpoint(db, cp('t1', 'done', 2))
saveCheckpoint(db, cp('t2', 'running', 1))
saveCheckpoint(db, cp('t3', 'failed', 1))

const running = () => db.prepare("SELECT COUNT(*) AS n FROM run_checkpoints WHERE status='running'").get().n
const done = () => db.prepare("SELECT COUNT(*) AS n FROM run_checkpoints WHERE status='done'").get().n
check('收尾前有 2 行 running', running() === 2, String(running()))

closeRun(db, 'run1', 'done')

check('收尾后没有 running 了', running() === 0, `还剩 ${running()}`)
check('done 的那行没被改', done() === 1, String(done()))
check('失败的那行没被改', db.prepare("SELECT COUNT(*) AS n FROM run_checkpoints WHERE status='failed'").get().n === 1)
check('work_runs 已标 done', db.prepare("SELECT status FROM work_runs WHERE id='run1'").get().status === 'done')

// 老库没有 run_checkpoints 表时不能炸
const bare = new DatabaseSync(join(dir, 'bare.db'))
bare.exec("CREATE TABLE work_runs (id TEXT PRIMARY KEY, status TEXT, phase TEXT, updated_at TEXT)")
let threw = ''
try {
  closeRun(bare, 'x', 'interrupted')
} catch (e) {
  threw = String((e && e.message) || e)
}
check('没有 run_checkpoints 表时 closeRun 不抛错', threw === '', threw)
bare.close()

db.close()
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  /* ignore */
}

console.log(`\n${failures === 0 ? '轮次收尾 / 检查点状态校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
