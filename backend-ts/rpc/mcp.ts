/**
 * MCP 面板 RPC（从 server.ts 的 handlers + environment.ts 拆出，2026-11-25）
 *
 * 五个 RPC 覆盖「设置 → MCP」页的全部动作：
 *   mcp        列出已配置的服务器 + 命令能不能解析（诊断）
 *   mcpTools   连上去拉工具列表（"测试"按钮）
 *   mcpCall    连上去调一个工具（"调用"按钮）
 *   mcpCalls   最近 30 次调用记录（mcp.calls.jsonl）
 *   saveMcp    保存服务器配置（只校验 JSON 合法性）
 *
 * MCP 协议本身走 engine 的 `mcp-mcp-client`（面板动作在 `own/mcpPanel.ts`，
 * 成员轮由 `dshRuntime` boot 时按配置挂载）—— 这里只做"配置 + 面板"这一层。
 */
import { existsSync, readFileSync } from 'node:fs'
import { callMcpTool, listMcpTools } from '../own/mcpPanel.ts'

type Row = Record<string, unknown>

export interface McpRpcDeps {
  ROOT_DIR: string
  resolvePath: (...parts: string[]) => string
  /** 读 settings 表的一项 */
  setting: (key: string) => string | null | undefined
  /** 写 settings 表的一项 */
  setSetting: (key: string, value: string) => void
  /** 把命令解析成绝对路径（找不到返回 null） */
  resolveExecutable: (cmd: string) => string | null
}

interface McpServer {
  name: string
  command: string
  args: string[]
}

export function createMcpRpc(deps: McpRpcDeps) {
  const { ROOT_DIR, resolvePath, setting, setSetting, resolveExecutable } = deps

  /** 从 settings.mcp_servers 里按名字找服务器 */
  const findMcpServer = (name: string): McpServer | null => {
    let items: Array<Record<string, unknown>> = []
    try {
      const parsed = JSON.parse(setting('mcp_servers') ?? '[]')
      items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
    } catch {
      items = []
    }
    const hit = items.find((s) => String(s.name ?? '') === name)
    if (!hit) return null
    const args = Array.isArray(hit.args) ? (hit.args as unknown[]).map((a) => String(a)) : []
    return { name, command: String(hit.command ?? ''), args }
  }

  return {
    mcp: () => {
        const raw = setting('mcp_servers') ?? '[]'
        let items: Array<Record<string, unknown>> = []
        try {
          const parsed = JSON.parse(raw)
          items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
        } catch {
          items = []
        }
        const probe = items.map((srv) => {
          const cmd = String(srv.command ?? '')
          const resolved = resolveExecutable(cmd)
          return {
            name: srv.name ?? null,
            command: cmd,
            args: srv.args ?? [],
            found: Boolean(resolved),
            resolved: resolved ?? '',
          }
        })
        let toolCount = 0
        try {
          const toolsPath = resolvePath(ROOT_DIR, 'Release/data/mcp.tools.json')
          if (existsSync(toolsPath)) {
            const arr = JSON.parse(readFileSync(toolsPath, 'utf8')) as Array<Record<string, unknown>>
            toolCount = arr.filter((x) => String(x.tool ?? '') !== '').length
          }
        } catch {
          toolCount = 0
        }
        return { raw, items, probe, toolCount }
      },

    mcpTools: async (body) => {
      const name = String(body.name ?? '')
      const server = findMcpServer(name)
      if (!server) return { ok: false, error: '没有这个 MCP 服务器' }
      try {
        const tools = await listMcpTools({ name, command: server.command, args: server.args, timeoutMs: 8000 })
        return { ok: true, server: name, tools, count: tools.length }
      } catch (e) {
        return { ok: false, server: name, error: String((e as Error).message ?? e) }
      }
    },

    mcpCall: async (body) => {
      const name = String(body.name ?? '')
      const tool = String(body.tool ?? '')
      const args = (body.args ?? {}) as Record<string, unknown>
      const server = findMcpServer(name)
      if (!server) return { ok: false, error: '没有这个 MCP 服务器' }
      try {
        const text = await callMcpTool({ name, command: server.command, args: server.args, timeoutMs: 15000 }, tool, args)
        return { ok: true, server: name, tool, text }
      } catch (e) {
        return { ok: false, error: String((e as Error).message ?? e) }
      }
    },

    mcpCalls: () => {
      const path = resolvePath(ROOT_DIR, 'Release/data/mcp.calls.jsonl')
      const items: unknown[] = []
      try {
        const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim() !== '')
        for (const line of lines.slice(-30).reverse()) {
          try {
            items.push(JSON.parse(line))
          } catch {
            /* 跳过坏行 */
          }
        }
      } catch {
        /* 没有记录文件就是空列表 */
      }
      return { items, path }
    },

    saveMcp: (body) => {
      const raw = String(body.raw ?? '[]')
      try {
        JSON.parse(raw)
      } catch {
        return { ok: false, error: '不是合法 JSON' }
      }
      setSetting('mcp_servers', raw)
      return { ok: true }
    },
  }
}
