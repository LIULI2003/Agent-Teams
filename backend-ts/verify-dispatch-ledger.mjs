/**
 * Dispatch 账本验收（Orca 对齐 R3）
 *
 * 钉住「一次任务尝试 = 一个 dispatch，完成权属于 dispatchId」：
 *   ① 开跑插行、同任务旧 started 自动标 stale；
 *   ② 心跳只续还活着的那次；
 *   ③ 旧 dispatch 的迟到收口 / 迟到心跳被丢弃；
 *   ④ 进程重启后从表里读回当前 dispatch（DB 是事实源）；
 *   ⑤ outbox 带 dispatchId：缺失（必填时）/ 不匹配 → 收口作废。
 *
 * 用临时 SQLite + 临时工作区，不碰产品库、不依赖网络。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-dispatch-ledger.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  closeDispatch,
  currentDispatch,
  ensureDispatchTable,
  getDispatch,
  heartbeatDispatch,
  isCurrentDispatch,
  listDispatches,
  openDispatch,
  stalledDispatches,
} from './core/dispatchLedger.ts'
import { collectOutcome, writeOutbox } from './core/mailbox.ts'
import { startWatchdog, snapshot as watchSnapshot, stopWatchdog } from './capability/watchdog.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-dispatch-'))
const dbPath = path.join(tmp, 'dispatch.db')
let db = new DatabaseSync(dbPath)

try {
  ensureDispatchTable(db)
  ensureDispatchTable(db)
  check('建表幂等（重复 ensure 不报错）', true)

  const d1 = openDispatch(db, { id: 't1#1#a', runId: 'wr-1', taskId: 't1', attempt: 1, member: 'GLM', worktree: '/wt/t1' })
  check('开跑落一行 started', d1 === true && currentDispatch(db, 'wr-1', 't1')?.id === 't1#1#a')
  check('字段写全（attempt/member/worktree）', (() => {
    const r = getDispatch(db, 't1#1#a')
    return r?.attempt === 1 && r?.member === 'GLM' && r?.worktree === '/wt/t1' && r?.status === 'started'
  })())

  check('心跳续到 started 行', heartbeatDispatch(db, 't1#1#a') === true && Boolean(getDispatch(db, 't1#1#a')?.lastHeartbeatAt))

  openDispatch(db, { id: 't1#2#b', runId: 'wr-1', taskId: 't1', attempt: 2, member: 'Qwen', worktree: '' })
  check('新一次尝试把旧 started 标 stale', getDispatch(db, 't1#1#a')?.status === 'stale' && getDispatch(db, 't1#1#a')?.endedAt)
  check('当前 dispatch 切到新一次', currentDispatch(db, 'wr-1', 't1')?.id === 't1#2#b')

  check('旧 dispatch 迟到收口被拒绝', closeDispatch(db, 't1#1#a', 'succeeded') === false && getDispatch(db, 't1#1#a')?.status === 'stale')
  check('旧 dispatch 迟到心跳不生效', heartbeatDispatch(db, 't1#1#a') === false)
  check('新 dispatch 正常收口', closeDispatch(db, 't1#2#b', 'succeeded', { ok: true }) === true)
  check('收口写状态 + 结果 JSON', getDispatch(db, 't1#2#b')?.status === 'succeeded' && getDispatch(db, 't1#2#b')?.resultJson.includes('"ok":true'))
  check('重复收口不覆盖终态', closeDispatch(db, 't1#2#b', 'failed') === false && getDispatch(db, 't1#2#b')?.status === 'succeeded')
  check('isCurrentDispatch 只认当前那次', isCurrentDispatch(db, 'wr-1', 't1', 't1#2#b') === true && isCurrentDispatch(db, 'wr-1', 't1', 't1#1#a') === false)

  openDispatch(db, { id: 't2#1#c', runId: 'wr-1', taskId: 't2', attempt: 1, member: 'kimi' })
  check('另一个任务互不影响', currentDispatch(db, 'wr-1', 't2')?.id === 't2#1#c' && currentDispatch(db, 'wr-1', 't1')?.id === 't1#2#b')
  const list = listDispatches(db, 'wr-1', 't1')
  check('按任务列出历史（新的在前）', list.length === 2 && list[0]?.id === 't1#2#b' && list[1]?.id === 't1#1#a')

  // 重启：关库再开，状态仍在
  db.close()
  db = new DatabaseSync(dbPath)
  check('重启后能读回当前 dispatch（DB 是事实源）', currentDispatch(db, 'wr-1', 't2')?.id === 't2#1#c' && getDispatch(db, 't1#2#b')?.status === 'succeeded')

  // ── watchdog 只读 run_dispatches：活跃 run 里心跳停了的 started 行 ──
  db.exec('CREATE TABLE IF NOT EXISTS work_runs (id TEXT PRIMARY KEY, gid TEXT NOT NULL, status TEXT NOT NULL)')
  db.prepare("INSERT OR REPLACE INTO work_runs (id,gid,status) VALUES ('wr-1','g1','running')").run()
  const stalled = stalledDispatches(db, 1)
  check('stalledDispatches：只报活跃 run 的 started', stalled.some((d) => d.id === 't2#1#c' && d.gid === 'g1'), JSON.stringify(stalled.map((d) => d.id)))
  check('stalledDispatches：已收口的不报', !stalled.some((d) => d.id === 't1#2#b'))
  closeDispatch(db, 't2#1#c', 'succeeded')
  check('收口后不再算卡住', stalledDispatches(db, 1).length === 0)

  // watchdog 订阅 dispatchProbe：把心跳停了写进巡检事件
  startWatchdog({
    checkMs: 20,
    stallMs: 50,
    onStall: () => {},
    dispatchProbe: () => [{ gid: 'g1', id: 'd-x', runId: 'wr-1', taskId: 't9', member: 'GLM', idleMs: 999 }],
  })
  await new Promise((r) => setTimeout(r, 90))
  const snap = watchSnapshot('g1')
  stopWatchdog()
  check('watchdog 用 dispatchProbe 落 stall 事件（只读表）', snap.events.some((e) => e.kind === 'stall' && e.detail.includes('dispatch t9')), JSON.stringify(snap.events.slice(-3)))

  // ── outbox dispatchId 校验 ──
  const ws = path.join(tmp, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const task = {
    taskId: 't1',
    owner: 'GLM',
    role: '',
    ask: '',
    deliverable: ['out.txt'],
    deps: [],
    verify: '',
    phase: 'dev',
    attempt: 1,
    createdAt: '',
  }
  fs.writeFileSync(path.join(ws, 'out.txt'), 'x', 'utf8')
  const base = { taskId: 't1', status: 'done', summary: 'ok', files: ['out.txt'], handoff: '', questions: [], verify: '' }

  writeOutbox(ws, { ...base, dispatchId: 't1#2#b' })
  check('outbox dispatchId 匹配 → 正常交付', collectOutcome(ws, task, { expectedDispatchId: 't1#2#b', requireDispatchId: true }).ok === true)

  const late = collectOutcome(ws, task, { expectedDispatchId: 't1#3#d', requireDispatchId: true })
  check('旧 dispatch 写 outbox → stale 且交付作废', late.ok === false && late.stale === true && late.dispatchError.includes('t1#2#b'), late.dispatchError)

  writeOutbox(ws, { ...base })
  const missing = collectOutcome(ws, task, { expectedDispatchId: 't1#3#d', requireDispatchId: true })
  check('必填时 outbox 缺 dispatchId → stale', missing.ok === false && missing.stale === true && missing.dispatchError.includes('dispatchId'))

  check('不开开关时保持旧行为（不要求 dispatchId）', collectOutcome(ws, task).ok === true)
} finally {
  try {
    db.close()
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

console.log(`\n${failures === 0 ? 'Dispatch 账本验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
