/**
 * 卡住的委派要被回收（`reapStaleDelegations`）
 *
 * 用法：node --experimental-strip-types backend-ts/verify-delegations-reap.mjs
 *
 * 背景（2026-11-25 实测）：真实库里有条委派 `status='running'` 挂了 **481 小时**。
 * 服务在委派执行中途重启，没人回来收尾 —— 于是它永远 running：面板一直转圈、
 * `get_delegation_status` 一直说没完成、统计里永远不算失败。
 *
 * 这条用例覆盖三件事：
 *   1. 陈旧（超过阈值）的 running 会被标成 failed，并写明原因；
 *   2. **刚建**的 running 不动（不能误杀正在跑的）；
 *   3. 已经 completed / failed 的不动。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { reapStaleDelegations } from './core/delegations.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-reap-'))
const db = new DatabaseSync(join(dir, 'test.db'))
db.exec(`
  CREATE TABLE delegations (
    id TEXT PRIMARY KEY, gid TEXT, parent TEXT, agent TEXT, task TEXT, status TEXT,
    result TEXT DEFAULT '', progress TEXT DEFAULT '', depth INTEGER DEFAULT 1,
    created_at TEXT, updated_at TEXT
  );
`)

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString()
const ins = (id, status, updatedAgo, createdAtAgo = updatedAgo) =>
  db
    .prepare(
      'INSERT INTO delegations (id, gid, parent, agent, task, status, result, progress, depth, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10)',
    )
    .run(id, 'g1', '负责人', 'a1', 't', status, '', '', iso(createdAtAgo), iso(updatedAgo))

const HOUR = 3600 * 1000
ins('stuck-20d', 'running', 481 * HOUR) // ← 真实库里的那条
ins('stuck-2h', 'running', 2 * HOUR)
ins('fresh', 'running', 1 * 60 * 1000) // 1 分钟前还在写 progress
ins('done', 'completed', 5 * HOUR)
ins('failed', 'failed', 5 * HOUR)

const getDb = () => db
const n = reapStaleDelegations(getDb, 30 * 60 * 1000)
check('回收了 2 条（20 天 + 2 小时的）', n === 2, `实际 ${n}`)

const row = (id) => db.prepare('SELECT status, result FROM delegations WHERE id=?1').get(id)
check('20 天的那条已标失败', row('stuck-20d').status === 'failed', row('stuck-20d').status)
check('失败原因写清楚了', String(row('stuck-20d').result).includes('服务重启'), String(row('stuck-20d').result).slice(0, 40))
check('2 小时的那条也标失败', row('stuck-2h').status === 'failed', row('stuck-2h').status)
check('刚建的 running 不动', row('fresh').status === 'running', row('fresh').status)
check('completed 不动', row('done').status === 'completed', row('done').status)
check('failed 不动', row('failed').status === 'failed', row('failed').status)

// 二次调用应该没有可回收的（幂等）
check('再跑一次回收 0 条（幂等）', reapStaleDelegations(getDb, 30 * 60 * 1000) === 0)

// 没库时不能炸
check('没有数据库句柄时返回 0', reapStaleDelegations(() => null) === 0)

db.close()
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  /* ignore */
}

console.log(`\n${failures === 0 ? '卡住委派的回收校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
