/**
 * 任务状态机验收（纯函数 + 账本落库，不需要网关）
 *
 * 对应 CrewVela `domain.rs` 的 TaskStatus / RunStatus 与 executor 的状态迁移，
 * 落到我们 `work_run_items.state` 上。重点钉三件事：
 *   ① 结果 → 状态的口径（交付了但没验收 / 等回答 / 真阻塞 不再混成一个 blocked）；
 *   ② 非法迁移不覆盖先到的结论（终态任务不会被迟到回调翻回 running）；
 *   ③ 老库没有 state 列时补列、历史行按 done 给出合理状态。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-task-state.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { coerceTaskTransition, isTaskStatus, taskStatusOfOutcome } from './core/taskState.ts'
import { ensureLedgerTables, loadRun, markTask, openRun } from './core/runledger.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── ① 结果 → 状态 ──
check('产物齐 + 验收过 → done', taskStatusOfOutcome({ ok: true, verified: true }) === 'done')
check(
  '产物齐但验收没过 → in_review（待复核，不是 blocked）',
  taskStatusOfOutcome({ ok: true, verified: false }) === 'in_review',
)
check(
  '等回答 → running（不装成失败，run 层才是 waiting_input）',
  taskStatusOfOutcome({ ok: false, verified: false, blocked: true, awaitingInput: true }) === 'running',
)
check(
  '等审批 → waiting_approval',
  taskStatusOfOutcome({ ok: false, verified: false, awaitingApproval: true }) === 'waiting_approval',
)
check(
  '没产出 → blocked（还能重派）',
  taskStatusOfOutcome({ ok: false, verified: false, blocked: true }) === 'blocked',
)
check(
  '没产出且重试耗尽 → failed',
  taskStatusOfOutcome({ ok: false, verified: false, blocked: true, attemptsExhausted: true }) === 'failed',
)
check('状态值识别：合法值', isTaskStatus('changes_requested') && isTaskStatus('done'))
check('状态值识别：脏值', !isTaskStatus('running!') && !isTaskStatus(''))

// ── ② 迁移守卫 ──
check('running → in_review 合法', coerceTaskTransition('running', 'in_review') === 'in_review')
check(
  'in_review → changes_requested 合法',
  coerceTaskTransition('in_review', 'changes_requested') === 'changes_requested',
)
check('changes_requested → running 合法（返工）', coerceTaskTransition('changes_requested', 'running') === 'running')
check('done 是终态：迟到的 running 不覆盖', coerceTaskTransition('done', 'running') === 'done')
check('failed 是终态：迟到的 done 不覆盖', coerceTaskTransition('failed', 'done') === 'failed')
check('空状态（老库）放行', coerceTaskTransition('', 'done') === 'done')
check('未知旧状态不会把任务丢掉', isTaskStatus(coerceTaskTransition('weird', 'blocked')))

// ── ③ 账本：状态与 done 一起落库 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-task-state-'))
const dbPath = path.join(tmp, 'ledger.db')
const db = new DatabaseSync(dbPath)
try {
  ensureLedgerTables(db)
  openRun(db, 'g1', '重构登录', 'wr-1', [
    { id: 't1', who: 'GLM', task: '写登录接口', deliverable: ['src/auth.ts'], deps: [] },
    { id: 't2', who: 'Qwen', task: '写登录页', deliverable: ['src/Login.vue'], deps: ['t1'] },
  ])
  let run = loadRun(db, 'wr-1')
  check('新建任务初始为 ready', run.tasks[0].state === 'ready' && run.tasks[1].state === 'ready', JSON.stringify(run.tasks.map((t) => t.state)))

  markTask(db, 'wr-1', 't1', false, '开跑', '', 'running')
  run = loadRun(db, 'wr-1')
  check('开工 → running', run.tasks[0].state === 'running', run.tasks[0].state)

  markTask(db, 'wr-1', 't1', true, '产物齐、验收没过', '', 'in_review')
  run = loadRun(db, 'wr-1')
  check('交付待复核 → in_review 且 done=1', run.tasks[0].state === 'in_review' && run.tasks[0].done === true)

  markTask(db, 'wr-1', 't1', true, '返工后通过', '', 'done')
  markTask(db, 'wr-1', 't1', false, '迟到的旧回调', '', 'running')
  run = loadRun(db, 'wr-1')
  check('终态不被迟到回调覆盖', run.tasks[0].state === 'done', run.tasks[0].state)

  markTask(db, 'wr-1', 't2', false, '没产出', '', 'blocked')
  markTask(db, 'wr-1', 't2', false, '重新排队', '', 'ready')
  run = loadRun(db, 'wr-1')
  check('blocked → ready 合法（恢复后重新排队）', run.tasks[1].state === 'ready', run.tasks[1].state)
} finally {
  db.close()
}

// ── ④ 老库补列：没有 state 的历史行按 done 给状态 ──
const legacyPath = path.join(tmp, 'legacy.db')
const legacy = new DatabaseSync(legacyPath)
try {
  legacy.exec(`CREATE TABLE work_run_items (
    run_id TEXT NOT NULL, task_id TEXT NOT NULL, who TEXT NOT NULL, task TEXT NOT NULL,
    deliverable TEXT NOT NULL DEFAULT '[]', deps TEXT NOT NULL DEFAULT '[]',
    verify TEXT NOT NULL DEFAULT '', output TEXT NOT NULL DEFAULT '', ticket_id TEXT NOT NULL DEFAULT '',
    done INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (run_id, task_id)
  )`)
  legacy.exec(`CREATE TABLE work_runs (
    id TEXT PRIMARY KEY, gid TEXT NOT NULL, request TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    auto INTEGER NOT NULL DEFAULT 0, round INTEGER NOT NULL DEFAULT 0,
    stop_reason TEXT NOT NULL DEFAULT '', phase TEXT NOT NULL DEFAULT 'execute'
  )`)
  legacy.exec(`INSERT INTO work_run_items (run_id,task_id,who,task,done,updated_at)
    VALUES ('wr-old','t1','GLM','已完成','1','2026-11-01'), ('wr-old','t2','Qwen','没做完','0','2026-11-01')`)
  legacy.exec(`INSERT INTO work_runs (id,gid,request,status,created_at,updated_at)
    VALUES ('wr-old','g1','旧轮','running','2026-11-01','2026-11-01')`)
  ensureLedgerTables(legacy)
  const cols = legacy.prepare('PRAGMA table_info(work_run_items)').all().map((r) => String(r.name ?? ''))
  check('老库自动补 state 列', cols.includes('state'), cols.join(','))
  const old = loadRun(legacy, 'wr-old')
  check(
    '历史行：done=1 → done，done=0 → ready',
    old.tasks[0].state === 'done' && old.tasks[1].state === 'ready',
    JSON.stringify(old.tasks.map((t) => t.state)),
  )
} finally {
  legacy.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '任务状态机验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
