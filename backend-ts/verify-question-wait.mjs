/**
 * 等回答桥单测（`capability/questions.ts`）
 *
 * 用法：node backend-ts/verify-question-wait.mjs
 *
 * 这段代码 2026-11-26 从 server.ts 的 askUserThroughProduct 搬出来（server 有行数预算），
 * 搬完必须有一份**真正调用它**的用例，钉住四条语义：
 *   · 回答到了就返回答案，并通知前端收卡（onClosed）；
 *   · 计划评审先回调 onPlanReview（Approve 才算批准）；
 *   · 回调抛错 = Keep planning 的系统校验反馈：写回 answer 并返回反馈文本；
 *   · 取消 / 超时会标状态、收卡、抛错。
 */
import { waitQuestionAnswer } from './capability/questions.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

/** 假库：get 按次数返回不同状态；run 记录写操作 */
function fakeDb(rows) {
  const writes = []
  let gets = 0
  return {
    writes,
    prepare(sql) {
      return {
        get: () => {
          const row = typeof rows === 'function' ? rows(gets) : rows
          gets += 1
          return row
        },
        run: (...args) => {
          writes.push({ sql, args })
          return { changes: 1 }
        },
      }
    },
  }
}

const base = { id: 'q1', approveLabel: 'Approve', detail: '# 计划：修登录\n', timeoutMs: 2000, pollMs: 5 }

// ── 1) 回答到了：返回答案 + 收卡；计划评审回调拿到整份计划 ──────────────
{
  const db = fakeDb({ status: 'answered', answer: 'Approve' })
  let closed = 0
  const reviews = []
  const answer = await waitQuestionAnswer({
    ...base,
    db: db,
    isPlanReview: true,
    onClosed: () => { closed += 1 },
    onPlanReview: (r) => reviews.push(r),
  })
  check('回答到了就返回答案', answer === 'Approve', answer)
  check('计划评审回调拿到整份计划与批准标记', reviews.length === 1 && reviews[0].plan.includes('修登录') && reviews[0].approved === true, JSON.stringify(reviews))
  check('回答后通知前端收卡', closed === 1, String(closed))
}

// ── 2) 非批准答案：approved=false 但不抛 ────────────────────────────
{
  const reviews = []
  const answer = await waitQuestionAnswer({
    ...base,
    db: fakeDb({ status: 'answered', answer: '再想想' }),
    isPlanReview: true,
    onPlanReview: (r) => reviews.push(r),
  })
  check('非批准答案原样返回', answer === '再想想', answer)
  check('非批准答案 approved=false', reviews[0]?.approved === false, JSON.stringify(reviews[0]))
}

// ── 3) 系统校验不通过（onPlanReview 抛错）= Keep planning 反馈 ──────────
{
  const db = fakeDb({ status: 'answered', answer: 'Approve' })
  let closed = 0
  const feedback = await waitQuestionAnswer({
    ...base,
    db: db,
    isPlanReview: true,
    onClosed: () => { closed += 1 },
    onPlanReview: () => {
      throw new Error('Keep planning\n\n任务表少了负责人')
    },
  })
  check(
    '校验失败把完整反馈带回（Keep planning 前缀保留给模型，写库时去掉）',
    feedback.includes('Keep planning') && feedback.includes('任务表少了负责人'),
    feedback,
  )
  check('反馈写回 answer 列时去掉 Keep planning 前缀', db.writes.some((w) => w.sql.includes('UPDATE pending_questions') && String(w.args[0]).includes('任务表少了负责人') && !String(w.args[0]).includes('Keep planning')), JSON.stringify(db.writes))
  check('校验失败也收卡', closed === 1, String(closed))
}

// ── 4) 取消：标 cancelled + 收卡 + 抛错 ──────────────────────────────
{
  const db = fakeDb({ status: 'pending', answer: '' })
  const ctl = new AbortController()
  ctl.abort()
  let closed = 0
  let msg = ''
  try {
    await waitQuestionAnswer({ ...base, db: db, isPlanReview: false, signal: ctl.signal, onClosed: () => { closed += 1 } })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('取消时抛错', /取消/.test(msg), msg)
  check('取消把行标成 cancelled', db.writes.some((w) => w.sql.includes("status='cancelled'")), JSON.stringify(db.writes))
  check('取消也收卡', closed === 1, String(closed))
}

// ── 4b) 行已被新请求作废：直接抛“取消”，不再轮询到超时 ────────────────
{
  const db = fakeDb({ status: 'cancelled', answer: '' })
  let closed = 0
  let msg = ''
  try {
    await waitQuestionAnswer({ ...base, db: db, isPlanReview: true, onClosed: () => { closed += 1 } })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('旧计划已被新请求取消时立刻收卡', /取消/.test(msg), msg)
  check('取消状态也收卡', closed === 1, String(closed))
}

// ── 4c) 审批卡换 run / 文件变更：直接作废，不执行旧计划 ───────────────
{
  for (const [name, row, opts] of [
    ['旧 run 的计划卡', { status: 'answered', answer: 'Approve', run_id: 'wr-old', workspace_hash: 'h1' }, { expectedRunId: 'wr-new' }],
    ['workspace 已变更的计划卡', { status: 'answered', answer: 'Approve', run_id: 'wr-new', workspace_hash: 'h1' }, { expectedRunId: 'wr-new', expectedWorkspaceHash: 'h2' }],
  ]) {
    let closed = 0
    let msg = ''
    try {
      await waitQuestionAnswer({ ...base, db: fakeDb(row), isPlanReview: true, onClosed: () => { closed += 1 }, ...opts })
    } catch (e) {
      msg = String(e?.message ?? e)
    }
    check(`${name}被作废`, /过期|取消/.test(msg), msg)
    check(`${name}收卡`, closed === 1, String(closed))
  }
}

// ── 5) 超时：标 timeout + 收卡 + 抛错 ───────────────────────────────
{
  const db = fakeDb({ status: 'pending', answer: '' })
  let closed = 0
  let msg = ''
  try {
    await waitQuestionAnswer({ ...base, timeoutMs: 20, pollMs: 5, db: db, isPlanReview: true, onClosed: () => { closed += 1 } })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('超时抛"等待计划审批超时"', msg.includes('超时'), msg)
  check('超时把行标成 timeout', db.writes.some((w) => w.sql.includes("status='timeout'")), JSON.stringify(db.writes))
  check('超时也收卡', closed === 1, String(closed))
}

// ── 6) 先 pending 后 answered：轮询会重试 ───────────────────────────
{
  const db = fakeDb((n) => (n === 0 ? { status: 'pending', answer: '' } : { status: 'answered', answer: '是' }))
  const answer = await waitQuestionAnswer({ ...base, db: db, isPlanReview: false, timeoutMs: 500, pollMs: 5 })
  check('轮询重试后拿到答案', answer === '是', answer)
}

// ── 7) 只读查询失败（库忙）不算失败，继续等 ─────────────────────────
{
  const db = {
    prepare(sql) {
      return {
        get: () => {
          throw new Error('database is locked')
        },
        run: () => ({ changes: 0 }),
      }
    },
  }
  let msg = ''
  try {
    await waitQuestionAnswer({ ...base, timeoutMs: 20, pollMs: 5, db: db, isPlanReview: false })
  } catch (e) {
    msg = String(e?.message ?? e)
  }
  check('查询一直失败会走到超时，而不是立刻崩', msg.includes('超时'), msg)
}

console.log(`\n${failures === 0 ? '等回答桥校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
