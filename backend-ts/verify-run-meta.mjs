/**
 * 运行元数据 / 续跑契约单测（`core/runledger.ts` 的 work_run_meta，2026-11-27）
 *
 * 用法：node backend-ts/verify-run-meta.mjs
 *
 * 背景（真实问题）：`resumeState` 以前只恢复任务清单，**不恢复 contract**。
 * 用户跑完 run A、切到工作区 B、再说「继续」—— A 的契约就丢了，
 * 成员只能各自发明字段（2026-11-09 前后端对不上的老问题）。
 *
 * 这里钉四件事：
 *   ① work_run_meta 表结构 + save/get 往返（按 run_id 查，与当前工作区无关）；
 *   ② 空 contract 不会把已有契约覆盖掉（续跑时当前工作区可能没有契约文档）；
 *   ③ 旧 run 没 meta 时：从 plan_json / 工单交付物反推，反推不出才 source='none'；
 *   ④ 卡片/续跑的 owner 取最新 task_attempt / task/reassign 事件，不读计划初始值。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendRunEvent,
  ensureLedgerTables,
  getRunMeta,
  loadRun,
  openRun,
  resolveRunContract,
  saveRunMeta,
  updateRunTaskOwner,
} from './core/runledger.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-runmeta-'))
const db = new DatabaseSync(join(dir, 'test.db'))
ensureLedgerTables(db)
const GID = 'g-meta'

// ── 1) 表结构 ────────────────────────────────────────────────────
{
  const cols = db.prepare('PRAGMA table_info(work_run_meta)').all().map((r) => String(r.name))
  const want = ['run_id', 'gid', 'workspace_path', 'contract', 'plan_json', 'created_at', 'updated_at']
  check('work_run_meta 有 run_id/gid/workspace_path/contract/plan_json/时间戳', want.every((c) => cols.includes(c)), cols.join(','))
}

// ── 2) 写入 / 按 run_id 读取（换工作区不影响）──────────────────────
const CONTRACT_A = '【项目契约】A 项目：GET /api/v1/user 返回 {id,name}'
saveRunMeta(db, {
  runId: 'wr-a',
  gid: GID,
  workspacePath: 'D:/ws/A',
  contract: CONTRACT_A,
  planJson: JSON.stringify({ contract: 'inline-A', tasks: [{ to: 'GLM', ask: '写后端' }] }),
})
{
  const meta = getRunMeta(db, 'wr-a')
  check('getRunMeta 按 run_id 读回契约', meta?.contract === CONTRACT_A, String(meta?.contract).slice(0, 40))
  check('workspace_path 也落库了', meta?.workspacePath === 'D:/ws/A', String(meta?.workspacePath))

  // 模拟"当前工作区切到 B"：读取只给 run_id，不传工作区
  saveRunMeta(db, { runId: 'wr-b', gid: GID, workspacePath: 'D:/ws/B', contract: '【项目契约】B 项目' })
  const again = getRunMeta(db, 'wr-a')
  check('切到工作区 B 后，run A 的契约仍然存在', again?.contract === CONTRACT_A, String(again?.contract).slice(0, 40))
  check('run B 的契约是 B 的，没有串', getRunMeta(db, 'wr-b')?.contract === '【项目契约】B 项目')
}

// ── 3) 空值不覆盖已有契约（续跑时当前工作区没有契约文档）──────────
{
  saveRunMeta(db, { runId: 'wr-a', gid: GID, workspacePath: '', contract: '', planJson: '' })
  const meta = getRunMeta(db, 'wr-a')
  check('空 contract 不覆盖已定稿的契约', meta?.contract === CONTRACT_A, String(meta?.contract).slice(0, 40))
  check('空 workspace_path 不覆盖原值', meta?.workspacePath === 'D:/ws/A', String(meta?.workspacePath))
}

// ── 4) 旧 run 没 meta：从 plan_json / 工单反推，不静默变成 none ─────
{
  const plan = resolveRunContract({ ...getRunMeta(db, 'wr-a'), contract: '', planJson: JSON.stringify({ contract: '字段：id,name' }) }, null)
  check('meta 无 contract 时从 plan_json 反推', plan.source === 'plan' && plan.contract.includes('字段：id,name'), plan.source)

  const ledgerState = {
    runId: 'wr-old',
    gid: GID,
    request: '旧需求',
    status: 'interrupted',
    phase: 'execute',
    tasks: [
      { id: 't1', who: 'GLM', task: '写后端', deliverable: ['backend/src/main/java/com/x/Foo.java'], deps: [], done: false, output: '', ticketId: '' },
      { id: 't2', who: 'Qwen', task: '写前端', deliverable: ['web/src/App.vue'], deps: [], done: false, output: '', ticketId: '' },
    ],
  }
  const fromLedger = resolveRunContract(null, ledgerState)
  check('没有 meta 时从工单交付物反推', fromLedger.source === 'ledger', fromLedger.source)
  check('反推出的契约包含交付物路径', fromLedger.contract.includes('backend/src/main/java/com/x/Foo.java') && fromLedger.contract.includes('web/src/App.vue'))
  check('反推不是空的（不静默变 contract none）', fromLedger.contract.trim().length > 0)

  const none = resolveRunContract(null, { ...ledgerState, tasks: [] })
  check('实在没有信息才 source=none', none.source === 'none' && none.contract === '')
}

// ── 5) owner 取最新 attempt / reassign 事件 ────────────────────────
{
  openRun(db, GID, '写两个接口', 'wr-owner', [
    { id: 't1', who: 'GLM', task: '写后端', deliverable: [], deps: [] },
    { id: 't2', who: 'GLM', task: '写前端', deliverable: [], deps: [] },
  ])
  appendRunEvent(db, 'wr-owner', GID, 'task_attempt', 't1', 'attempt=1 owner=GLM dispatch=t1#1#a')
  check('初始 owner 来自 task_attempt', loadRun(db, 'wr-owner')?.tasks.find((t) => t.id === 't1')?.who === 'GLM')

  appendRunEvent(
    db,
    'wr-owner',
    GID,
    'task/reassign',
    't1',
    JSON.stringify({ taskId: 't1', from: 'GLM', to: 'Qwen', reason: '两次都没有产出证据', attempt: 2 }),
  )
  check('换人后卡片 owner 取 task/reassign 的 to', loadRun(db, 'wr-owner')?.tasks.find((t) => t.id === 't1')?.who === 'Qwen')

  appendRunEvent(db, 'wr-owner', GID, 'task_attempt', 't1', 'attempt=1 owner=Qwen dispatch=t1#1#b')
  check('后续 attempt 不把 owner 改回原成员', loadRun(db, 'wr-owner')?.tasks.find((t) => t.id === 't1')?.who === 'Qwen')
  check('其他任务不受影响', loadRun(db, 'wr-owner')?.tasks.find((t) => t.id === 't2')?.who === 'GLM')

  const changed = updateRunTaskOwner(db, 'wr-owner', 't2', 'Kimi')
  const row = db.prepare('SELECT who FROM work_run_items WHERE run_id=?1 AND task_id=?2').get('wr-owner', 't2')
  check('updateRunTaskOwner 直接改账本行', changed === 1 && row.who === 'Kimi', `${changed}/${row.who}`)
}

// ── 6) 接线：server 的续跑路径确实按 run_id 读 meta（纯逻辑之外最容易断的一环）──
{
  const serverSrc = readFileSync(new URL('./server.ts', import.meta.url), 'utf8')
  check('server 续跑按 run_id 读 work_run_meta', /getRunMeta\(db as never, resumeState\.runId\)/.test(serverSrc))
  check('server 用 resolveRunContract 恢复契约', /resolveRunContract\(resumeMeta/.test(serverSrc))
  check('server 派活时写 work_run_meta', /saveRunMeta\(db as never/.test(serverSrc))
  check('续跑时不再把空契约写回 meta（plan_json 保留原计划）', /planJson: resumeState \? '' : JSON\.stringify/.test(serverSrc))
}

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '运行元数据 / 续跑契约校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
