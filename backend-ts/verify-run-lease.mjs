/**
 * 租约 / 心跳 / 重试退避 / 停止未确认验收（照 CrewVela executor，2026-11-27）
 *
 * 钉四件事：
 *   ① 退避序列：base·2^(n-1)，上限 1 小时，base=0 不等待；
 *   ② 心跳续租、过期回收只收"真过期且不是 stopUnverified"的 running 检查点；
 *   ③ 停止未确认：写 stop_unverified=1 + interrupted，租约回收会跳过它；
 *   ④ 调度器按 maxAttempts 重试，并把"下一次重试时间"报给上层落库。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-run-lease.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { retryDelayMs } from './core/taskState.ts'
import {
  ensureLedgerTables,
  heartbeatCheckpoint,
  listCheckpoints,
  markStopUnverified,
  recoverExpiredLeases,
  saveCheckpoint,
  scheduleTaskRetry,
} from './core/runledger.ts'
import { runTaskGraph } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── ① 退避数学 ──
check('第 1 次重试等 base（5s）', retryDelayMs(1, 5) === 5_000, String(retryDelayMs(1, 5)))
check('第 2 次重试等 10s', retryDelayMs(2, 5) === 10_000, String(retryDelayMs(2, 5)))
check('第 3 次重试等 20s', retryDelayMs(3, 5) === 20_000, String(retryDelayMs(3, 5)))
check('指数上限 1 小时', retryDelayMs(50, 5) === 3_600_000, String(retryDelayMs(50, 5)))
check('base=0 不等待', retryDelayMs(3, 0) === 0, String(retryDelayMs(3, 0)))

// ── ②~③ 账本：心跳 / 回收 / stopUnverified / 重试排期 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-lease-'))
const db = new DatabaseSync(path.join(tmp, 'lease.db'))
try {
  ensureLedgerTables(db)
  const RUN = 'wr-lease'
  const mk = (attempt) =>
    saveCheckpoint(db, { runId: RUN, phase: 'execute', taskId: 't1', attempt, status: 'running', output: `attempt ${attempt}` })

  // 心跳续 120s
  mk(1)
  heartbeatCheckpoint(db, RUN, 't1', 1, 120)
  let cp = listCheckpoints(db, RUN).find((c) => c.attempt === 1)
  const now = Date.now()
  check('心跳写入 last_heartbeat_at', Number(cp?.lastHeartbeatAt) > 0, JSON.stringify(cp))
  check('心跳续出 120s 租约', Number(cp?.leaseExpiresAt) > now + 100_000, `expires=${cp?.leaseExpiresAt} now=${now}`)
  check('未到期的租约不会被回收', recoverExpiredLeases(db, now).recovered === 0)

  // 过期回收
  const rec = recoverExpiredLeases(db, Number(cp.leaseExpiresAt) + 1)
  check('过期租约被回收 1 条', rec.recovered === 1 && rec.tasks[0] === `${RUN}:t1#1`, JSON.stringify(rec))
  cp = listCheckpoints(db, RUN).find((c) => c.attempt === 1)
  check('回收后状态 interrupted 且留证据', cp?.status === 'interrupted' && /租约过期回收/.test(String(cp?.output)), JSON.stringify(cp))

  // stopUnverified：不自动回收、不装成正常结束
  mk(2)
  heartbeatCheckpoint(db, RUN, 't1', 2, 1) // 1s 后过期，方便验证"过期也不收"
  markStopUnverified(db, RUN, 't1', 2, '用户终止，句柄未确认')
  cp = listCheckpoints(db, RUN).find((c) => c.attempt === 2)
  check('stop_unverified 落库', cp?.stopUnverified === true, JSON.stringify(cp))
  check('stop_unverified 状态是 interrupted', cp?.status === 'interrupted', JSON.stringify(cp))
  check('stop_unverified 带原因', /用户终止/.test(String(cp?.output)), String(cp?.output))
  check(
    '过期也不回收 stop_unverified',
    recoverExpiredLeases(db, Number(cp?.leaseExpiresAt) + 60_000).recovered === 0,
  )

  // 重试排期
  mk(3)
  const at = Date.now() + 12_345
  scheduleTaskRetry(db, RUN, 't1', 3, at)
  cp = listCheckpoints(db, RUN).find((c) => c.attempt === 3)
  check('next_retry_at 落库', cp?.nextRetryAt === at, JSON.stringify(cp?.nextRetryAt))
} finally {
  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── ④ 调度器：尝试上限 + 重试排期回调 ──
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'at-lease-ws-'))
try {
  let calls = 0
  const scheduled = []
  const outcomes = await runTaskGraph(
    [{ id: 't1', title: '写接口', owner: 'GLM', ask: '写接口', deps: [], deliverable: ['never.ts'] }],
    {
      workspace: ws,
      concurrency: 1,
      maxAttempts: 3,
      retryBackoffSeconds: 0.01,
      allMembers: [],
      handoffOf: () => '',
      addHandoff: () => {},
      call: async () => {
        calls += 1
        return { text: '没写出来', ok: false }
      },
      taskWrites: () => [],
      onTaskRetryScheduled: (t, attempt, nextRetryAt) => scheduled.push({ taskId: t.id, attempt, nextRetryAt }),
      log: () => {},
    },
  )
  check('按 maxAttempts=3 尝试 3 次', calls === 3 && outcomes[0]?.attempt === 3, `calls=${calls} attempt=${outcomes[0]?.attempt}`)
  check('重试排期回调 2 次', scheduled.length === 2, JSON.stringify(scheduled))
  check('排期 attempt 递增', scheduled[0]?.attempt === 1 && scheduled[1]?.attempt === 2, JSON.stringify(scheduled))
  check(
    '排期时间按退避递增',
    Number(scheduled[1]?.nextRetryAt) > Number(scheduled[0]?.nextRetryAt),
    JSON.stringify(scheduled),
  )
  check('最终判 blocked（有重试上限，不死循环）', outcomes[0]?.blocked === true, JSON.stringify(outcomes[0]))
} finally {
  fs.rmSync(ws, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '租约/心跳/重试验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
