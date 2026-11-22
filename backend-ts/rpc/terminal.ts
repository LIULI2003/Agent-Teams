/**
 * 成员终端 RPC（从 server.ts 拆出，2026-11-22）
 *
 * 为什么单独成文件：server.ts 有 15,137 行、195 个 RPC，改一处要在两万行里找。
 * 这里先按"域"抽一个最小、最独立的域（终端，6 个 handler），
 * 验证"依赖注入 + 展开"这个模式可行，再批量抽其它域。
 *
 * 依赖注入：server.ts 的 db / currentGroupId / auditLog 都是模块内私有，
 * 所以这里用工厂函数把它们传进来，而不是 import（import 会形成循环依赖）。
 */
import {
  closeTerminal,
  listTerminals,
  openTerminal,
  readTerminal,
  sendTerminal,
  signalTerminal,
} from '../capability/terminals.ts'

export type TerminalRpcDeps = {
  /** server.ts 的 currentGroupId */
  currentGroupId: (body: Record<string, unknown>) => string
  /** server.ts 的 auditLog */
  auditLog: (action: string, detail: string) => void
  /** 取当前数据库连接（可能为 null） */
  getDb: () => { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } } | null
  /** 没有工作区时的兜底目录 */
  fallbackCwd: () => string
}

export function createTerminalRpc(deps: TerminalRpcDeps) {
  /** 从 body 里取"我是谁"（MCP 会把 agent 名带上来） */
  const who = (body: Record<string, unknown>): string =>
    String(body.agent ?? body.parentAgent ?? 'unknown')

  return {
    terminalOpen: (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      const agent = who(body)
      let cwd = String(body.cwd ?? '').trim()
      if (!cwd) {
        const db = deps.getDb()
        if (db) {
          const row = db
            .prepare("SELECT COALESCE(workspace_path,'') AS ws FROM groups WHERE id=?1")
            .get(gid) as { ws?: string } | undefined
          cwd = String(row?.ws ?? '')
        }
      }
      if (!cwd) cwd = deps.fallbackCwd()
      const r = openTerminal(gid, agent, { cwd, name: String(body.name ?? '') })
      deps.auditLog('terminalOpen', `gid=${gid} agent=${agent} sid=${r.session.sessionId} cwd=${cwd}`)
      return { ok: true, ...r.session, motd: r.motd }
    },
    terminalSend: async (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      return await sendTerminal(gid, who(body), String(body.sessionId ?? ''), String(body.text ?? ''), {
        runInBackground: !!body.runInBackground,
        silenceMs: body.silenceMs as number | undefined,
        timeoutMs: body.timeoutMs as number | undefined,
      })
    },
    terminalRead: (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      return readTerminal(gid, who(body), String(body.sessionId ?? ''))
    },
    terminalSignal: (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      const sig = String(body.signal ?? 'SIGINT') === 'SIGTERM' ? 'SIGTERM' : 'SIGINT'
      return signalTerminal(gid, who(body), String(body.sessionId ?? ''), sig)
    },
    terminalClose: (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      return closeTerminal(gid, who(body), String(body.sessionId ?? ''))
    },
    terminalList: (body: Record<string, unknown>) => {
      const gid = deps.currentGroupId(body)
      return { sessions: listTerminals(gid, who(body)) }
    },
  }
}

/** 这个 RPC 域的名字（给日志/诊断用） */
export const TERMINAL_RPC_NAMES = [
  'terminalOpen',
  'terminalSend',
  'terminalRead',
  'terminalSignal',
  'terminalClose',
  'terminalList',
] as const
