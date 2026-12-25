/**
 * 工具步骤账本验收（2026-11-27）
 *
 * 目标：证明"进程重启后历史工具行还在"不是靠 runtime 内存，而是靠 append-only 事件：
 *   1. start/end 各追加一行（不 update、不覆盖历史）；
 *   2. 读取时按 callId/签名折叠成一条 Step，end 的 ok/ms/tail 生效；
 *   3. 只有 start 没 end 的保留 ok:null（由 thread 在空闲时标中断）；
 *   4. 会话隔离、条数上限、坏 payload 不炸。
 *
 * 用法：node backend-ts/verify-chat-step-ledger.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chatStepKey,
  loadChatSteps,
  recordChatLoopStep,
  recordChatStepEnd,
  recordChatStepStart,
} from './core/chatStepLedger.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-chat-steps-'))
const db = new DatabaseSync(join(dir, 'steps.db'))
db.exec(`
  CREATE TABLE run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    gid TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL,
    task_id TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
`)

const base = {
  agent: 'GLM',
  name: 'read',
  label: '读取',
  target: 'src/Login.vue',
  ok: null,
  ms: 0,
  ts: '10:00:00',
  startedAt: 1000,
  callId: 'c1',
  detail: '',
  tail: '',
}

recordChatStepStart(db, 'g1', base)
recordChatStepEnd(db, 'g1', { ...base, ok: true, ms: 1200, tail: 'READ OK' })

const appended = db.prepare('SELECT type,run_id FROM run_events ORDER BY id').all()
check('start/end 各追加一行（append-only）', appended.length === 2, JSON.stringify(appended))
check('run_id 用 chat:<gid> 占位，不污染 work run', appended.every((row) => row.run_id === 'chat:g1'))

const steps = loadChatSteps(db, 'g1')
check('折叠成一条 Step', steps.length === 1, JSON.stringify(steps))
check('end 覆盖 ok/ms/tail', steps[0]?.ok === true && steps[0]?.ms === 1200 && steps[0]?.tail === 'READ OK', JSON.stringify(steps[0]))
check('保留展示字段', steps[0]?.agent === 'GLM' && steps[0]?.target === 'src/Login.vue' && steps[0]?.startedAt === 1000)

// 没有 callId 的用签名折叠（own 引擎 / 老调用）
const noCall = { ...base, callId: '', name: 'edit', target: 'b.ts', startedAt: 2000 }
recordChatStepStart(db, 'g1', noCall)
recordChatStepEnd(db, 'g1', { ...noCall, ok: false, ms: 340, target: 'b.ts' })
check('无 callId 时按签名折叠', chatStepKey(noCall) === chatStepKey({ ...noCall, ok: false }))
const afterNoCall = loadChatSteps(db, 'g1')
check('两条工具都在（按开始时间排序）', afterNoCall.length === 2 && afterNoCall[1].name === 'edit', JSON.stringify(afterNoCall.map((s) => s.name)))
check('失败态保留', afterNoCall[1].ok === false && afterNoCall[1].ms === 340)

// 只有 start：重启/取消
const orphan = { ...base, callId: 'c3', name: 'pwsh', target: 'npm test', startedAt: 3000 }
recordChatStepStart(db, 'g1', orphan)
const afterOrphan = loadChatSteps(db, 'g1')
check('只有 start 的保留 ok:null（由 thread 标中断）', afterOrphan.find((s) => s.callId === 'c3')?.ok === null)

// end 先到（老数据/丢帧）也能补一条
recordChatStepEnd(db, 'g1', { ...base, callId: 'c4', name: 'grep', startedAt: 4000, ok: true, ms: 22 })

// 会话隔离
recordChatStepStart(db, 'g2', { ...base, callId: 'x1' })
check('按 gid 隔离', loadChatSteps(db, 'g1').every((s) => s.callId !== 'x1') && loadChatSteps(db, 'g2').length === 1)

// 坏 payload 不炸、limit 取最近的
db.prepare(
  'INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
).run('chat:g1', 'g1', 'chat-tool/start', '', '{oops', new Date().toISOString())
for (let i = 0; i < 6; i += 1) {
  recordChatStepStart(db, 'g1', { ...base, callId: `n${i}`, name: 'read', startedAt: 5000 + i })
}
const limited = loadChatSteps(db, 'g1', 3)
check('坏 payload 被跳过而不是抛错', Array.isArray(limited))
check('limit 只取最近 N 条', limited.length === 3 && limited.every((s) => String(s.callId).startsWith('n')), JSON.stringify(limited.map((s) => s.callId)))
check('返回结果按 startedAt 升序', limited[0].startedAt < limited[2].startedAt)

check('空 gid 返回空数组', loadChatSteps(db, '').length === 0)

// 同一 gid 换了会话（"新会话"）：按 sessionId 隔离，老数据（无 sessionId）不过滤
recordChatStepStart(db, 'g3', { ...base, callId: 's1-c1' }, 's1')
recordChatStepEnd(db, 'g3', { ...base, callId: 's1-c1', ok: true, ms: 10 }, 's1')
recordChatStepStart(db, 'g3', { ...base, callId: 's2-c1' }, 's2')
recordChatStepEnd(db, 'g3', { ...base, callId: 's2-c1', ok: true, ms: 20 }, 's2')
recordChatStepStart(db, 'g3', { ...base, callId: 'old-c1' })
const s1Steps = loadChatSteps(db, 'g3', 300, 's1')
check(
  '按 sessionId 隔离（别的会话不混进来，老数据保留）',
  s1Steps.length === 2 && s1Steps.some((s) => s.callId === 's1-c1') && !s1Steps.some((s) => s.callId === 's2-c1'),
  JSON.stringify(s1Steps.map((s) => s.callId)),
)
check('不传 sessionId 时能读到所有会话', loadChatSteps(db, 'g3').length === 3, JSON.stringify(loadChatSteps(db, 'g3').map((s) => s.callId)))
check('老数据没有 sessionId 时不过滤', loadChatSteps(db, 'g3', 300, 's1').some((s) => s.callId === 'old-c1'))

// ── 总体 ReAct 的步（派活 / 交回 / 换人）也落同一本账本 ──
// 以前这三步只进进程内 runtime.steps —— 进程一重启就丢，
// 于是聊天里的轮次块只剩工具步，交回（成员原话）那条读不到。
const loopStep = {
  agent: '负责人',
  name: 'delegate_result',
  kind: 'deliver',
  label: '交付 ← Qwen',
  target: '收尾做完了',
  fullTarget: '收尾做完了\n产物 1 个：a.txt',
  model: 'Qwen',
  taskId: 'tk-1',
  ticketNo: 2,
  ok: true,
  ms: 1200,
  ts: '10:10:00',
  startedAt: 5000,
  detail: '',
}
recordChatLoopStep(db, 'g4', loopStep)
const loopSteps = loadChatSteps(db, 'g4')
check('总体 ReAct 的步也落账本', loopSteps.length === 1 && loopSteps[0]?.name === 'delegate_result', JSON.stringify(loopSteps))
check(
  '交回原文留得住（fullTarget 不截）',
  loopSteps[0]?.fullTarget === '收尾做完了\n产物 1 个：a.txt',
  JSON.stringify(loopSteps[0]?.fullTarget),
)
check(
  '交回挂得回任务（kind / taskId / ticketNo）',
  loopSteps[0]?.kind === 'deliver' && loopSteps[0]?.taskId === 'tk-1' && loopSteps[0]?.ticketNo === 2,
  JSON.stringify(loopSteps[0]),
)
check('总体步与工具步互不干扰', loadChatSteps(db, 'g1').every((s) => s.name !== 'delegate_result'))

// 接线守卫：server 的工具开始/结束都要真的写账本（否则测试全绿、重启后照样丢）
const serverSrc = readFileSync(join(process.cwd(), 'backend-ts', 'server.ts'), 'utf8')
check('server 工具开始写账本', serverSrc.includes('recordChatStepStart('))
check('server 工具结束写账本', serverSrc.includes('recordChatStepEnd('))
check('server 把总体 ReAct 的步写进账本', serverSrc.includes('recordChatLoopStep('))
const threadSrc = readFileSync(join(process.cwd(), 'backend-ts', 'rpc', 'thread.ts'), 'utf8')
check('thread 读账本并与 runtime 合并', threadSrc.includes('loadChatSteps(') && threadSrc.includes('chatStepKey('))

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '工具步骤账本验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
