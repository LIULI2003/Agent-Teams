/**
 * 文件邮箱浏览 RPC（M3「面板显示邮箱消息」）：读工作区 `.agentteams/team/` 的
 * inbox / outbox / tasks / board，返回结构化消息给前端面板。
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { listTasks, mailboxRoot, readBoard, readInbox, readOutbox } from '../core/mailbox.ts'

type Row = Record<string, unknown>

export function createMailboxRpc(deps: { workspacePath: (body: Row) => string }) {
  return {
    /** 读文件邮箱全貌：任务 + 各成员 inbox + 各任务 outbox + board.md */
    mailboxList: (body: Row) => {
      const ws = deps.workspacePath(body)
      const root = mailboxRoot(ws)
      const tasks = listTasks(ws)
      // inbox 成员：读 inbox/*.jsonl 的文件名（成员名 = 去掉后缀）
      const members: string[] = []
      try {
        members.push(
          ...readdirSync(join(root, 'inbox'))
            .filter((f) => f.endsWith('.jsonl'))
            .map((f) => f.slice(0, -'.jsonl'.length)),
        )
      } catch {
        /* 没有 inbox 目录 */
      }
      const inbox = members.map((m) => ({ member: m, messages: readInbox(ws, m) }))
      const outbox = tasks.map((t) => ({ taskId: t.taskId, result: readOutbox(ws, t.taskId) }))
      return { ok: true, root: ws, tasks, inbox, outbox, board: readBoard(ws) }
    },
  }
}
