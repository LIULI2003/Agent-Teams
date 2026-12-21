/**
 * 项目任务时间线验收。
 *
 * 钉住 Agent Teams 独有的跨轮事实：
 *   · 当前轮任务、历史轮请求、验证证据进入同一时间线；
 *   · 未关闭缺陷/未消费返工进入上下文；
 *   · 提示有长度上限；
 *   · 成员任务地图说明依赖、产物和边界。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { buildWorkBrief, formatWorkBrief, renderRunTaskMap } from './core/workBrief.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = mkdtempSync(join(tmpdir(), 'at-work-brief-'))
const db = new DatabaseSync(join(root, 'brief.db'))
try {
  db.exec(`
    CREATE TABLE work_runs (
      id TEXT PRIMARY KEY, gid TEXT NOT NULL, request TEXT NOT NULL,
      status TEXT NOT NULL, phase TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE work_run_items (
      run_id TEXT NOT NULL, task_id TEXT NOT NULL, who TEXT NOT NULL, task TEXT NOT NULL,
      deliverable TEXT NOT NULL, deps TEXT NOT NULL, verify TEXT NOT NULL, output TEXT NOT NULL,
      ticket_id TEXT NOT NULL, done INTEGER NOT NULL, state TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, task_id)
    );
    CREATE TABLE tickets (
      id TEXT, gid TEXT, no INTEGER, title TEXT, status TEXT, assignee TEXT, evidence TEXT, updated_at TEXT
    );
    CREATE TABLE task_feedback (
      id TEXT, gid TEXT, run_id TEXT, task_id TEXT, kind TEXT, detail TEXT,
      created_at TEXT, consumed_at TEXT
    );
  `)
  const gid = 'g-brief'
  db.prepare(
    `INSERT INTO work_runs VALUES (?,?,?,?,?,?,?)`,
  ).run('run-old', gid, '完成登录页', 'done', 'done', '2026-11-20T00:00:00Z', '2026-11-20T01:00:00Z')
  db.prepare(
    `INSERT INTO work_runs VALUES (?,?,?,?,?,?,?)`,
  ).run('run-now', gid, '修复测试失败', 'running', 'execute', '2026-11-21T00:00:00Z', '2026-11-21T01:00:00Z')
  db.prepare(
    `INSERT INTO work_run_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'run-now',
    't2',
    'Qwen',
    '修复余额接口超时',
    '["backend/BalanceController.java"]',
    '["t1"]',
    'mvn test',
    '已验证：/balances 返回 401',
    'tk-1',
    1,
    'done',
    '2026-11-21T01:00:00Z',
  )
  db.prepare(
    'INSERT INTO tickets VALUES (?,?,?,?,?,?,?,?)',
  ).run('tk-2', gid, 7, '前端状态提示缺失', 'fixing', 'GLM', '测试截图显示空状态未出现', '2026-11-21T02:00:00Z')
  db.prepare(
    'INSERT INTO task_feedback VALUES (?,?,?,?,?,?,?,?)',
  ).run('f1', gid, 'run-now', 't2', 'test', '仍有一个测试断言失败', '2026-11-21T02:01:00Z', '')

  const brief = buildWorkBrief(db, gid, {
    currentRunId: 'run-now',
    maxRuns: 5,
    maxTasksPerRun: 10,
    maxOutputChars: 160,
  })
  check('当前轮排在最前', brief.runs[0]?.id === 'run-now', JSON.stringify(brief.runs.map((x) => x.id)))
  check('包含历史轮', brief.runs.some((run) => run.id === 'run-old'))
  check('任务状态和验证证据保留', brief.runs[0]?.tasks[0]?.state === 'done' && brief.runs[0]?.tasks[0]?.verify === 'mvn test')
  check('未关闭缺陷进入时间线', brief.issues.some((issue) => issue.no === 7 && issue.status === 'fixing'))
  check('未消费返工进入时间线', brief.feedback.some((item) => item.taskId === 't2' && item.kind === 'test'))

  const prompt = formatWorkBrief(brief)
  check('提示标明账本是事实来源', prompt.includes('应用账本事实'))
  check('提示要求区分交付与验证', prompt.includes('已交付、已验证、待复核、阻塞'))
  check('提示包含当前轮与历史轮', prompt.includes('▶ 当前轮 run-now') && prompt.includes('历史轮 run-old'))
  check('提示有硬上限', formatWorkBrief(brief, 300).length <= 300)

  const map = renderRunTaskMap([
    { id: 't1', owner: 'GLM', title: '写接口', deliverable: ['api.ts'] },
    { id: 't2', owner: 'Qwen', title: '接接口', deps: ['t1'], deliverable: ['view.vue'], milestone: 'M1' },
  ])
  check('任务地图带负责人和依赖', map.includes('t2') && map.includes('依赖 t1') && map.includes('Qwen'))
  check('任务地图带产物与越界边界', map.includes('view.vue') && map.includes('不要替其他成员重写'))
} finally {
  db.close()
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '项目任务时间线验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
