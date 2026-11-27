/**
 * 换人重派（task/reassign，2026-11-27）
 *
 * 调度器只负责判"这个任务该不该换人"（证据门在 core/orchestrator.ts）。
 * 换人之后要留下三样东西，少了任何一样用户都会觉得"人怎么突然变了"：
 *   ① `task/reassign` 事件（按 run/task 落库）—— 谁换成了谁、为什么；
 *   ② 聊天里一条系统消息 —— "GLM 两次无产出，已由 Qwen 接手"；
 *   ③ 任务卡/工人卡的 owner —— 账本 work_run_items.who + 工单 assignee 一起改，
 *      卡片和续跑都只认这个，不再读计划里的初始 owner。
 *
 * 这一段不依赖"当前工作区"，只依赖 run/task id：用户切到别的工作区再看这一轮，
 * 换人记录和 owner 仍然在。
 */
import { appendRunEvent, updateRunTaskOwner, type LedgerDb } from './runledger.ts'

export interface ReassignInfo {
  taskId: string
  from: string
  to: string
  /** 证据口径（为什么判定"没干活"） */
  reason: string
  /** 给用户看的那句话 */
  notice: string
  /** 换人发生在第几次尝试之后 */
  attempt?: number
}

export interface ReassignDeps {
  db: LedgerDb | null
  runId: string
  gid: string
  /** 任务 id → 工单 id（工单 assignee 是任务卡 owner 的来源） */
  ticketOf: (taskId: string) => string | undefined
  /** 落一条聊天系统消息 */
  notify: (text: string) => void
  /** 往步骤流里加一条可见记录（AI 交互面板）；可选 */
  step?: (info: ReassignInfo) => void
}

function nowStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/**
 * 执行一次换人收尾。返回落库结果（给测试/日志用）。
 *
 * 每一步都独立 try/catch：换人的**记录**失败不能把任务本身带崩 ——
 * 调度器已经决定重派了，这里抛错只会让整轮中断。
 */
export function applyTaskReassign(
  deps: ReassignDeps,
  info: ReassignInfo,
): { event: boolean; ledger: number; ticket: boolean; messaged: boolean } {
  const taskId = String(info.taskId ?? '')
  const from = String(info.from ?? '')
  const to = String(info.to ?? '')
  const out = { event: false, ledger: 0, ticket: false, messaged: false }
  if (!taskId || !to) return out

  if (deps.db && deps.runId) {
    try {
      appendRunEvent(
        deps.db,
        deps.runId,
        deps.gid,
        'task/reassign',
        taskId,
        JSON.stringify({
          taskId,
          from,
          to,
          reason: String(info.reason ?? ''),
          attempt: Number(info.attempt ?? 0) || 0,
        }),
      )
      out.event = true
    } catch {
      /* 事件落库失败不影响重派 */
    }
    try {
      out.ledger = updateRunTaskOwner(deps.db, deps.runId, taskId, to)
    } catch {
      /* ignore */
    }
    // 任务卡的 owner 读的是工单 assignee：一起改，卡片才不会还挂着原成员
    try {
      const ticket = deps.ticketOf(taskId)
      if (ticket) {
        const r = deps.db
          .prepare('UPDATE tickets SET assignee=?1, updated_at=?2 WHERE id=?3')
          .run(to, nowStamp(), ticket)
        out.ticket = Number(r.changes ?? 0) > 0
      }
    } catch {
      /* 工单可能是老数据/已被删：不影响重派 */
    }
  }

  try {
    const notice = String(info.notice ?? '').trim()
    if (notice) {
      deps.notify(notice)
      out.messaged = true
    }
  } catch {
    /* 消息落库失败不影响重派 */
  }

  try {
    deps.step?.(info)
  } catch {
    /* ignore */
  }
  return out
}
