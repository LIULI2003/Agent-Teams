/**
 * 换人可见性单测（`core/reassign.ts`，2026-11-27）
 *
 * 用法：node backend-ts/verify-reassign.mjs
 *
 * 调度器判"该换人"之后，用户必须能看见三样东西，这条用例逐项钉住：
 *   ① `task/reassign` 事件按 run/task 落库（谁换成谁、为什么、第几次尝试后）；
 *   ② 聊天里一条系统消息（"GLM 两次无产出，已由 Qwen 接手"）；
 *   ③ 任务卡/工人卡的 owner：账本 work_run_items.who + 工单 assignee 一起改。
 *
 * 反例也要钉：没有工单 / 数据库不可用时不能抛 —— 换人记录失败不能把任务带崩。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendRunEvent, ensureLedgerTables, listRunEvents, loadRun, openRun } from './core/runledger.ts'
import { applyTaskReassign } from './core/reassign.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-reassign-'))
const db = new DatabaseSync(join(dir, 't.db'))
ensureLedgerTables(db)
// 只建这条用例需要的最小 tickets 结构（真实表由老库/迁移负责）
db.exec('CREATE TABLE tickets (id TEXT PRIMARY KEY, assignee TEXT NOT NULL DEFAULT \'\', updated_at TEXT NOT NULL DEFAULT \'\')')
db.prepare("INSERT INTO tickets (id,assignee,updated_at) VALUES ('tk-1','GLM','')").run()

const GID = 'g-reassign'
const RUN = 'wr-reassign'
openRun(db, GID, '写两个接口', RUN, [
  { id: 't1', who: 'GLM', task: '写后端', deliverable: [], deps: [] },
  { id: 't2', who: 'GLM', task: '写前端', deliverable: [], deps: [] },
])
appendRunEvent(db, RUN, GID, 'task_attempt', 't1', 'attempt=1 owner=GLM dispatch=t1#1#a')

const notices = []
const steps = []
const res = applyTaskReassign(
  {
    db,
    runId: RUN,
    gid: GID,
    ticketOf: (taskId) => (taskId === 't1' ? 'tk-1' : undefined),
    notify: (text) => notices.push(text),
    step: (info) => steps.push(info),
  },
  { taskId: 't1', from: 'GLM', to: 'Qwen', reason: '两次尝试都没有任何产出证据', notice: 'GLM 两次无产出，已由 Qwen 接手', attempt: 2 },
)

check('返回结果：事件/账本/工单/消息都记账', res.event && res.ledger === 1 && res.ticket && res.messaged, JSON.stringify(res))

const events = listRunEvents(db, RUN, 100).filter((e) => e.type === 'task/reassign')
check('落了 1 条 task/reassign 事件', events.length === 1, String(events.length))
const payload = (() => {
  try {
    return JSON.parse(String(events[0]?.payload ?? '{}'))
  } catch {
    return {}
  }
})()
check('事件带 taskId/from/to/reason/attempt', payload.taskId === 't1' && payload.from === 'GLM' && payload.to === 'Qwen' && /产出证据/.test(String(payload.reason)) && payload.attempt === 2, JSON.stringify(payload))
check('事件挂在正确的 task_id 上', events[0]?.taskId === 't1', String(events[0]?.taskId))

check('聊天系统消息就是那句可显示的话', notices.length === 1 && notices[0] === 'GLM 两次无产出，已由 Qwen 接手', JSON.stringify(notices))
check('步骤流里也有一条换人', steps.length === 1 && steps[0].to === 'Qwen', JSON.stringify(steps))

const tk = db.prepare('SELECT assignee FROM tickets WHERE id=?1').get('tk-1')
check('工单 assignee 改成接手人（任务卡 owner）', tk.assignee === 'Qwen', String(tk.assignee))
const row = db.prepare('SELECT who FROM work_run_items WHERE run_id=?1 AND task_id=?2').get(RUN, 't1')
check('账本 who 改成接手人（工人卡 owner）', row.who === 'Qwen', String(row.who))
check('loadRun 读出来也是接手人（续跑/卡片同一口径）', loadRun(db, RUN)?.tasks.find((t) => t.id === 't1')?.who === 'Qwen')
check('别的任务没被误改', loadRun(db, RUN)?.tasks.find((t) => t.id === 't2')?.who === 'GLM')

// 没有工单 / 没有 db 也不能抛（换人记录失败不该带崩任务）
{
  let threw = null
  try {
    const r = applyTaskReassign(
      { db: null, runId: RUN, gid: GID, ticketOf: () => undefined, notify: () => {} },
      { taskId: 't2', from: 'GLM', to: 'Kimi', reason: 'x', notice: 'GLM 两次无产出，已由 Kimi 接手' },
    )
    if (r.messaged !== true) threw = 'notify 没被调用'
  } catch (e) {
    threw = String(e?.message ?? e)
  }
  check('db 为空时不抛且仍然发系统消息', threw === null, String(threw))

  let threw2 = null
  try {
    applyTaskReassign(
      { db, runId: RUN, gid: GID, ticketOf: () => 'tk-missing', notify: () => {} },
      { taskId: 't2', from: 'GLM', to: 'Kimi', reason: 'x', notice: '' },
    )
  } catch (e) {
    threw2 = String(e?.message ?? e)
  }
  check('工单不存在时不抛', threw2 === null, String(threw2))
}

// ── 接线：调度器的换人回调真的接到了 applyTaskReassign ────────────────
{
  const serverSrc = readFileSync(new URL('./server.ts', import.meta.url), 'utf8')
  check(
    'server 的 onTaskReassign 接到 applyTaskReassign（事件/消息/卡片一起改）',
    /onTaskReassign: \(info\) => \{[\s\S]{0,600}?applyTaskReassign\(/.test(serverSrc),
  )
  check('server 记录换人 trace', /task-reassign \$\{info\.taskId\}/.test(serverSrc))
  check('任务结束推 worker/closed', /closeWorkerTask\(\{ db: db as never, runId, gid \}, o\)/.test(serverSrc))
}

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '换人可见性校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
