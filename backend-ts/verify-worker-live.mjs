/**
 * 工人卡收尾单测（`core/live.ts` 的 worker/closed，2026-11-27）
 *
 * 用法：node backend-ts/verify-worker-live.mjs
 *
 * 要钉的行为：
 *   ① 任务 end blocked → 推 worker/closed，执行卡状态变 blocked；
 *   ② live 全量快照里也带 workers（刷新页面/断线重连后仍显示 blocked，不会退回"正在调用工具"）；
 *   ③ 同一成员下一次 beginRun 清掉终态（不会永远停在 blocked）；
 *   ④ 落一条 run_events(type='worker/closed')。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureLedgerTables, listRunEvents } from './core/runledger.ts'
import { beginRun, endRun } from './capability/watchdog.ts'
import { closeWorkerTask, liveSnapshot, subscribeLive } from './core/live.ts'
import { rt } from './core/runtime.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const GID = `g-worker-${Date.now().toString(36)}`

// ── 1) 推送 + 快照 ────────────────────────────────────────────────
{
  const patches = []
  const off = subscribeLive(GID, (p) => patches.push(p))
  closeWorkerTask({ db: null, runId: 'wr-live', gid: GID }, { id: 't1', owner: 'GLM', blocked: true, text: '两次都没有产出' })
  check('终态状态是 blocked', rt(GID).workers.get('GLM')?.status === 'blocked', JSON.stringify([...rt(GID).workers.values()]))
  check('runtime 里记了工人卡终态', rt(GID).workers.get('GLM')?.status === 'blocked')
  const snap = liveSnapshot(GID)
  check('live 全量快照带 workers（重连后仍显示 blocked）', snap.workers.GLM?.status === 'blocked' && snap.workers.GLM?.taskId === 't1', JSON.stringify(snap.workers))
  check('blocked 终态带原因（卡片能显示为什么）', String(snap.workers.GLM?.reason ?? '').includes('产出'), String(snap.workers.GLM?.reason))

  await new Promise((r) => setTimeout(r, 90))
  check('增量补丁推了 workers 字段', patches.some((p) => p.workers?.GLM?.status === 'blocked'), JSON.stringify(patches))
  off()

  // 同一成员下一次调用开始 → 清掉终态
  beginRun(GID, 'GLM', 'dsh')
  check('beginRun 清掉上一单的 blocked', !rt(GID).workers.has('GLM'), JSON.stringify([...rt(GID).workers.keys()]))
  endRun(GID, 'GLM', true)
}

// ── 2) closeWorkerTask：blocked 收尾 + 事件落库 ───────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'at-worker-'))
  const db = new DatabaseSync(join(dir, 't.db'))
  ensureLedgerTables(db)
  const RUN = 'wr-worker'
  closeWorkerTask({ db, runId: RUN, gid: GID }, { id: 't2', owner: 'Qwen', blocked: true, text: '空返回' })
  check('closeWorkerTask 写 blocked 终态', rt(GID).workers.get('Qwen')?.status === 'blocked', JSON.stringify([...rt(GID).workers.values()]))
  const evs = listRunEvents(db, RUN, 50).filter((e) => e.type === 'worker/closed')
  check('落了 worker/closed 事件', evs.length === 1 && evs[0].taskId === 't2', JSON.stringify(evs))
  check('事件 payload 带 agent/status', /"agent":"Qwen"/.test(String(evs[0]?.payload)) && /"status":"blocked"/.test(String(evs[0]?.payload)), String(evs[0]?.payload))

  closeWorkerTask({ db, runId: RUN, gid: GID }, { id: 't3', owner: 'Kimi', actualOwner: 'DeepSeek', blocked: false })
  check('实际干活的人不同时，终态挂在实际 owner 上', rt(GID).workers.get('DeepSeek')?.status === 'done', JSON.stringify([...rt(GID).workers.values()]))
  check('完成的任务也清掉运行态（status=done）', rt(GID).workers.get('Kimi') === undefined)

  // db 为空时不能抛
  let threw = null
  try {
    closeWorkerTask({ db: null, runId: RUN, gid: GID }, { id: 't4', owner: 'GLM', blocked: true })
  } catch (e) {
    threw = String(e?.message ?? e)
  }
  check('db 为空时 closeWorkerTask 不抛', threw === null, String(threw))
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '工人卡收尾校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
