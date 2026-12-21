/**
 * 决策队列 RPC 测试（`rpc/decisions.ts`）
 *
 * 用法：node backend-ts/verify-decisions-rpc.mjs
 *
 * 重点覆盖两条"有逻辑"的路径：
 *   · askCoordinator：落 pending_questions、写 run_events、并且**要求模型立刻结束本轮**
 *     （instruction 里必须包含"结束本轮"，否则模型会原地等答案，整轮卡死）；
 *   · questionAnswer：改状态、投递"回答你的问题"的信、重开任务、**唤醒整轮**（sendTurn 被调用）。
 */
import { createDecisionsRpc } from './rpc/decisions.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const GID = 'g1'
const QUESTION = {
  id: 'q-1',
  gid: GID,
  run_id: 'run-1',
  task_id: 'T-1',
  asked_by: '甲',
  question: '要不要用 OAuth？',
  status: 'pending',
  answer: '',
}

function fakeDb(row = QUESTION) {
  const writes = []
  return {
    writes,
    exec: () => undefined,
    prepare(sql) {
      const one = sql.replace(/\s+/g, ' ').trim()
      return {
        get: () => {
          if (one.includes('FROM pending_questions')) return row
          if (one.includes('FROM approvals')) return undefined
          if (one.includes('FROM runs')) return { runId: 'run-1' }
          return undefined
        },
        all: () => [],
        run: (...args) => {
          writes.push({ sql: one, args })
          return { changes: 1 }
        },
      }
    },
  }
}

const make = (over = {}) =>
  createDecisionsRpc({
    db: over.db ?? fakeDb(),
    currentGroupId: () => GID,
    ensureQuestionsTable: () => {},
    sendTurn: over.sendTurn ?? (async () => ({ ok: true })),
    ...over,
  })

// ── 1) askCoordinator：落库 + 要求结束本轮 ──
{
  const db = fakeDb()
  const rpc = make({ db })
  const out = rpc.askCoordinator({ question: '要不要用 OAuth？', who: '甲', taskId: 'T-1', options: ['是', '否'] })
  check('askCoordinator 返回 questionId', typeof out?.questionId === 'string' && out.questionId.startsWith('q-'), JSON.stringify(out).slice(0, 80))
  check('返回 ok', out?.ok === true)
  const ins = db.writes.find((w) => w.sql.startsWith('INSERT INTO pending_questions'))
  check('写了 pending_questions', Boolean(ins), JSON.stringify(db.writes.map((w) => w.sql.slice(0, 40))))
  check('落库带了提问人', ins?.args?.includes('甲'), JSON.stringify(ins?.args))
  check('instruction 要求立刻结束本轮', /立刻结束本轮/.test(String(out?.instruction ?? '')), String(out?.instruction).slice(0, 80))
}

// ── 2) askCoordinator：空问题要拒绝 ──
{
  const rpc = make()
  let msg = null
  try {
    rpc.askCoordinator({ question: '   ' })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('空问题被拒绝', msg !== null && /为空/.test(msg), String(msg))
}

// ── 3) questionAnswer：改状态 + 写信 + 唤醒整轮 ──
{
  const db = fakeDb()
  const sent = []
  const rpc = make({ db, sendTurn: async (body) => (sent.push(body), { ok: true }) })
  const out = rpc.questionAnswer({ questionId: 'q-1', answer: '用 OAuth', by: '负责人' })
  check('questionAnswer 返回 ok', out?.ok === true, JSON.stringify(out).slice(0, 80))
  check('返回了提问人', out?.askedBy === '甲', String(out?.askedBy))

  const upd = db.writes.find((w) => w.sql.startsWith('UPDATE pending_questions'))
  check('把回答写进 pending_questions', Boolean(upd) && upd.args.includes('用 OAuth'), JSON.stringify(upd?.args))
  check('状态置为 answered', upd && String(upd.args[0]) === '用 OAuth' && /answered/.test(upd.sql))

  const reopened = db.writes.find((w) => w.sql.startsWith('UPDATE work_run_items'))
  check('重开了那个任务', Boolean(reopened), JSON.stringify(db.writes.map((w) => w.sql.slice(0, 30))))

  await new Promise((r) => setTimeout(r, 20))
  check('唤醒了整轮（sendTurn 被调用）', sent.length === 1, String(sent.length))
  check('唤醒时带 __trigger 标记', sent[0]?.__trigger === true, JSON.stringify(sent[0]).slice(0, 90))
  check('唤醒文案是"继续"', sent[0]?.text === '继续', String(sent[0]?.text))
}

// ── 4) questionAnswer：缺参数 / 找不到问题 ──
{
  const rpc = make()
  for (const [label, body, expect] of [
    ['缺 questionId', { answer: 'x' }, /缺少 questionId/],
    ['空回答', { questionId: 'q-1', answer: '  ' }, /回答不能为空/],
  ]) {
    let msg = null
    try {
      rpc.questionAnswer(body)
    } catch (e) {
      msg = String(e?.message ?? e)
    }
    check(`${label} 被拒绝`, msg !== null && expect.test(msg), String(msg))
  }

  // 注意：传 null（不是 undefined）—— undefined 会命中默认参数
  let notFound = null
  try {
    make({ db: fakeDb(null) }).questionAnswer({ questionId: 'nope', answer: 'x' })
  } catch (e) {
    notFound = String(e?.message ?? e)
  }
  check('问题不存在时报错', notFound !== null && /找不到/.test(notFound), String(notFound))
}

// ── 5) questionAnswer：重复点击是幂等的，不再重复唤醒 ──
{
  const db = fakeDb({ ...QUESTION, status: 'answered', answer: '用 OAuth' })
  const sent = []
  const rpc = make({ db, sendTurn: async (body) => (sent.push(body), { ok: true }) })
  const first = rpc.questionAnswer({ questionId: 'q-1', answer: '用 OAuth', by: '负责人' })
  const second = rpc.questionAnswer({ questionId: 'q-1', answer: '用 OAuth', by: '负责人' })
  await new Promise((r) => setTimeout(r, 20))
  check('已回答问题重复提交仍返回成功', first?.ok === true && second?.ok === true)
  check('重复提交标记为幂等', first?.idempotent === true && second?.idempotent === true)
  check('重复提交不写数据库', db.writes.length === 0, JSON.stringify(db.writes))
  check('重复提交不重复唤醒任务', sent.length === 0, String(sent.length))
}

console.log(`\n${failures === 0 ? '决策队列 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
