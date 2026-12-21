/**
 * 决策队列 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 审计 #5 说"人工决策队列有 5 套"。现在剩三套真实在用的：approvals（审批）、
 * pending_questions（成员提问）、pending_merges（合并确认在这层的入口叫 approvalDecide）。
 * 这一面就是前两套的入口：
 *
 *   approvals       列出待确认的审批（顺手把过期的标掉）
 *   approvalDecide  批准 / 拒绝
 *   askCoordinator  成员提问（落 pending_questions，并让模型立刻结束本轮）
 *   questionAnswer  负责人回答（投一封信 + 重开任务 + 唤醒整轮）
 *
 * `questionAnswer` 需要"回答完自动接着干活"，所以它依赖 `sendTurn`（就是 handlers.send）。
 * 用一个函数把循环依赖收成一条单向边：decisions → send，而 send 不反向依赖 decisions。
 */
import { appendRunEvent, findLatestRun } from '../core/runledger.ts'
import { expireApprovals, listApprovals, decideApproval, type ApprovalKind } from '../capability/approvals.ts'
import { postMsg } from '../core/board.ts'
import { publishQuestion } from '../core/live.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

type QuestionRow = {
  id: string
  gid: string
  run_id: string
  task_id: string
  asked_by: string
  question: string
  status: string
  answer: string
}

export interface DecisionsRpcDeps {
  db: Db | null
  currentGroupId: (body: Row) => string
  /** 建 pending_questions 表（幂等） */
  ensureQuestionsTable: () => void
  /** 唤醒一整轮（handlers.send 的薄包装） */
  sendTurn: (body: Row) => Promise<unknown>
}

export function createDecisionsRpc(deps: DecisionsRpcDeps) {
  const { db, currentGroupId, ensureQuestionsTable, sendTurn } = deps

  return {
    approvals: (body) => {
      const gid = currentGroupId(body)
      if (!db) return { gid, pending: [], history: [] }
      expireApprovals(db as never, gid)
      return {
        gid,
        pending: listApprovals(db as never, gid, 'pending', 50),
        history: listApprovals(db as never, gid, undefined, 50),
      }
    },

    approvalDecide: (body) => {
      const gid = currentGroupId(body)
      const kind = String(body.kind ?? '') as ApprovalKind
      const refId = String(body.refId ?? body.id ?? '')
      const decision = String(body.decision ?? '') === 'approved' ? 'approved' : 'rejected'
      if (!['plan', 'merge', 'blocked', 'destructive'].includes(kind)) {
        throw new Error(`未知审批类型：${kind}`)
      }
      return decideApproval(db as never, gid, refId, kind, decision, 'user')
    },

    askCoordinator: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      const question = String(body.question ?? '').trim()
      const askedBy = String(body.who ?? body.from ?? '').trim()
      if (!gid) throw new Error('还没有选中会话')
      if (!question) throw new Error('问题为空')
      const taskId = String(body.taskId ?? '').trim()
      const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
      ensureQuestionsTable()
      const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const options = JSON.stringify(Array.isArray(body.options) ? body.options.map(String) : [])
      db.prepare(
        'INSERT INTO pending_questions (id,gid,run_id,task_id,dispatch_id,asked_by,question,options,status,answer,answered_by,created_at,answered_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,\'pending\',\'\',\'\',?9,\'\')',
      ).run(id, gid, runId, taskId, String(body.dispatchId ?? ''), askedBy, question, options, new Date().toISOString())
      try {
        appendRunEvent(db as never, runId, gid, 'question_open', taskId, `${askedBy}：${question.slice(0, 160)}`)
      } catch {
        /* ignore */
      }
      return {
        ok: true,
        questionId: id,
        // 关键：让模型**立刻结束本轮**，答案会作为下一轮的开场消息回来（不阻塞）
        instruction:
          '问题已经记下。现在**立刻结束本轮**，不要等待、不要重复提问；' +
          '负责人回答后，答案会作为下一轮的开场消息发给你。',
      }
    },

    questionAnswer: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      const id = String(body.questionId ?? '').trim()
      const answer = String(body.answer ?? '').trim()
      const by = String(body.by ?? '负责人').trim()
      if (!id) throw new Error('缺少 questionId')
      if (!answer) throw new Error('回答不能为空')
      ensureQuestionsTable()
      const row = db.prepare('SELECT * FROM pending_questions WHERE id=?1 AND gid=?2').get(id, gid) as
        | QuestionRow
        | undefined
      if (row && String(row.status || '') !== 'pending') {
        if (String(row.status || '') === 'answered') {
          return {
            ok: true,
            id,
            askedBy: row.asked_by,
            taskId: row.task_id,
            resumeStatus: String(row.status || ''),
            idempotent: true,
          }
        }
        throw new Error('这个问题已关闭，不能重复提交')
      }
      if (!row) throw new Error('找不到这个问题')
      const updated = db.prepare(
        "UPDATE pending_questions SET status='answered', answer=?1, answered_by=?2, answered_at=?3 WHERE id=?4 AND status='pending'",
      ).run(answer, by, new Date().toISOString(), id)
      if (Number((updated as { changes?: number } | undefined)?.changes ?? 0) === 0) {
        return {
          ok: true,
          id,
          askedBy: row.asked_by,
          taskId: row.task_id,
          resumeStatus: 'already-answered',
          idempotent: true,
        }
      }
      // 2026-11-26：回答一落库就推"收起这张卡"，其它窗口/另一端不用等轮询
      publishQuestion(gid, null)
      // 答案作为一封信投给提问的成员：下一轮开场它会读到（这就是"唤醒"）
      try {
        postMsg(db as never, gid, {
          from: by,
          to: row.asked_by,
          subject: '回答你的问题',
          body: `【问题】${row.question}\n\n【回答】${answer}`,
        })
      } catch {
        /* 投递失败不影响已记录的回答 */
      }
      try {
        appendRunEvent(db as never, row.run_id, gid, 'question_answered', row.task_id, `${by}：${answer.slice(0, 160)}`)
      } catch {
        /* ignore */
      }
      // ★ B 档第 2 条「重调起」：回答完不等人说「继续」，直接把那个任务重开并唤醒整轮。
      //   成员下一轮开场会先读到这封信（答案），然后接着没做完的活干。
      if (row.task_id && row.run_id) {
        try {
          db.prepare("UPDATE work_run_items SET done=0, output='' WHERE run_id=?1 AND task_id=?2").run(
            row.run_id,
            row.task_id,
          )
        } catch {
          /* 重开失败不阻断回答 */
        }
        void sendTurn({
            groupId: gid,
            text: '继续',
            __trigger: true,
            __triggerReason: `「${row.asked_by}」的问题已答，继续没做完的活（${row.task_id}）`,
          })
          .catch((e) => {
            console.warn('[question] 重调起失败：', String((e as Error)?.message ?? e))
          })
      }
      return {
        ok: true,
        id,
        askedBy: row.asked_by,
        taskId: row.task_id,
        resumeStatus: row.task_id && row.run_id ? 'reopened' : 'released',
      }
    },
  }
}
