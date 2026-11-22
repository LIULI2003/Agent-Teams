/**
 * 任务板 + 信箱 RPC（从 server.ts 拆出，2026-11-22）
 *
 * 这一族 handler 的共同点：全部围绕 core/board.ts 的数据操作，
 * 只依赖 currentGroupId / db / auditLog，以及两个 server.ts 内部工具
 * （expandMailGroup 组地址展开、withIdempotency 幂等回放）。
 *
 * 依赖走工厂注入：db / currentGroupId / auditLog / expandMailGroup / withIdempotency
 * 都是 server.ts 的模块内私有，直接 import 会形成循环依赖。
 */
import {
  ackMsgs,
  claimTaskResult,
  listBoard,
  newMsgs,
  postMsg,
  publishTask,
  tasksOf,
  touchConflicts,
  updateTaskResult,
  waitBoardChange,
} from '../core/board.ts'
import { addTrigger, removeTrigger } from '../capability/auto.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown
    run: (...args: unknown[]) => unknown
  }
}

export type BoardRpcDeps = {
  currentGroupId: (body: Row) => string
  auditLog: (action: string, detail: string) => void
  getDb: () => Db | null
  triggerRows: (gid: string) => unknown
  /** 组地址展开（@all / @idle / @<成员>） */
  expandMailGroup: (gid: string, group: string, from: string) => string[]
  /** 幂等：同一个 requestId 重放不会重复执行 */
  withIdempotency: <T>(gid: string, op: string, requestId: unknown, run: () => Promise<T> | T) => Promise<T>
}

export function createBoardRpc(deps: BoardRpcDeps) {
  /** 取 db，没有就直接抛（和原实现一致） */
  const needDb = (): Db => {
    const db = deps.getDb()
    if (!db) throw new Error('数据库不可用')
    return db
  }

  return {
    // ── 定时触发器 ────────────────────────────────────────────────
    triggers: (body: Row) => ({ gid: deps.currentGroupId(body), items: deps.triggerRows(deps.currentGroupId(body)) }),

    triggerAdd: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      const rawKind = String(body.kind ?? 'interval')
      const kind = rawKind === 'daily' ? 'daily' : rawKind === 'watch' ? 'watch' : 'interval'
      const spec = String(body.spec ?? (kind === 'daily' ? '09:00' : '30')).trim()
      const text = String(body.text ?? '').trim()
      if (!text) throw new Error('触发时要发的话不能为空')
      const id = addTrigger(db as never, gid, kind, spec, text)
      deps.auditLog('triggerAdd', `${gid} ${kind}:${spec}`)
      return { ok: true, id, items: deps.triggerRows(gid) }
    },

    triggerDel: (body: Row) => {
      const db = needDb()
      const id = String(body.id ?? '')
      if (!id) throw new Error('id 为空')
      removeTrigger(db as never, id)
      return { ok: true, items: deps.triggerRows(deps.currentGroupId(body)) }
    },

    // ── 共享任务板 ────────────────────────────────────────────────
    boardPublish: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const title = String(body.title ?? '').trim()
      if (!title) throw new Error('title 为空')
      const t = publishTask(db as never, gid, {
        title,
        detail: String(body.detail ?? ''),
        deliverable: Array.isArray(body.deliverable) ? body.deliverable.map(String) : [],
        deps: Array.isArray(body.deps) ? body.deps.map(String) : [],
        touchPaths: Array.isArray(body.touchPaths) ? body.touchPaths.map(String) : [],
        createdBy: String(body.createdBy ?? ''),
      })
      return {
        ok: Boolean(t),
        task: t,
        warnings: t ? touchConflicts(db as never, gid, t.touchPaths, t.id) : [],
      }
    },

    boardList: (body: Row) => {
      const db = deps.getDb()
      if (!db) return []
      const gid = deps.currentGroupId(body)
      if (!gid) return []
      const who = String(body.who ?? '')
      const limit = Number(body.limit ?? 20)
      const all = listBoard(db as never, gid, limit)
      return {
        open: all.filter((t) => t.status === 'open'),
        mine: who ? tasksOf(db as never, gid, who) : [],
      }
    },

    boardClaim: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const expected = body.expectedRevision !== undefined ? Number(body.expectedRevision) : undefined
      return claimTaskResult(
        db as never,
        gid,
        String(body.taskId ?? ''),
        String(body.who ?? ''),
        Number.isFinite(expected as number) ? (expected as number) : undefined,
      )
    },

    boardUpdate: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      return updateTaskResult(db as never, gid, String(body.taskId ?? ''), {
        status: String(body.status ?? '') as never,
        result: body.result !== undefined ? String(body.result) : undefined,
        expectedRevision:
          body.expectedRevision !== undefined && Number.isFinite(Number(body.expectedRevision))
            ? Number(body.expectedRevision)
            : undefined,
        who: String(body.who ?? ''),
      })
    },

    boardWait: async (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      return waitBoardChange(db as never, gid, Number(body.after ?? 0), Number(body.timeoutMs ?? 20000))
    },

    // ── 信箱 ─────────────────────────────────────────────────────
    mailSend: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const send = () => {
        const to = String(body.to ?? '').trim()
        if (!to) throw new Error('收件人为空')
        const from = String(body.who ?? body.from ?? '')
        // A 档第 4 条（照 Orca 的组寻址）：@all / @idle / @<成员> 展开成多个收件人
        if (to.startsWith('@')) {
          const rcpts = deps.expandMailGroup(gid, to, from)
          if (!rcpts.length) throw new Error(`组地址 ${to} 没有可投递的成员`)
          const sent = rcpts.map((name) =>
            postMsg(db as never, gid, { from, to: name, subject: String(body.subject ?? ''), body: String(body.body ?? '') }),
          )
          return { ok: true, group: to, recipients: rcpts, msgs: sent }
        }
        const m = postMsg(db as never, gid, {
          from,
          to,
          subject: String(body.subject ?? ''),
          body: String(body.body ?? ''),
        })
        return { ok: true, msg: m }
      }
      // B 档第 3 条：带 requestId 就幂等（重放不会发第二封）
      return deps.withIdempotency(gid, 'mailSend', body.requestId, send)
    },

    mailInbox: (body: Row) => {
      const db = deps.getDb()
      if (!db) return []
      const gid = deps.currentGroupId(body)
      if (!gid) return []
      // B 档第 1 条：peek=true 只看不动游标（照 Orca 的 --peek）
      return newMsgs(db as never, gid, String(body.who ?? ''), Number(body.limit ?? 20), { peek: body.peek === true })
    },

    /** 显式确认收件（B 档第 1 条，照 Orca 的 --ack） */
    mailAck: (body: Row) => {
      const db = needDb()
      const gid = deps.currentGroupId(body)
      const who = String(body.who ?? '').trim()
      const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map(String) : []
      if (!gid || !who) throw new Error('缺少 gid/who')
      const n = ackMsgs(db as never, gid, who, ids)
      return { ok: true, acked: n }
    },
  }
}
