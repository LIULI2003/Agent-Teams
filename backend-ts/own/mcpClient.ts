/**
 * MCP 客户端（2026-11-22）
 *
 * 干什么：连一个**外部 MCP server**（用户自己配的，比如数据库 / 内部系统 / 第三方工具），
 * 把它的工具变成 `AgentTool`，塞进自有引擎的工具集。
 *
 * 协议：newline-delimited JSON-RPC 2.0 over stdio（MCP 标准传输）。
 *   → initialize → notifications/initialized → tools/list
 *   → tools/call（每次工具调用一轮请求）
 *
 * 为什么自己写：这层 DSH 有（@deepseek-ai/dsh-mcp-client，5,300 行），
 * 但我们只需要「连一个 stdio server、拉工具列表、按名字调工具」这一条最小路径。
 * 5,300 行里大半是 OAuth、资源订阅、sampling、elicitation —— 我们用不到。
 *
 * 可靠性：
 *   · 每条请求带超时（默认 60s），超时 reject 而不是永久挂住
 *   · 进程退出 → 所有 pending 请求立刻 reject（不让调用方等到天荒地老）
 *   · 工具名加前缀（`mcp__<server>__<tool>`），避免和内置工具撞名
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { AgentTool } from './toolTypes.ts'

export interface McpServerConfig {
  /** 给这个 server 起个短名（会进工具名前缀） */
  name: string
  /** 可执行文件 */
  command: string
  /** 参数 */
  args?: string[]
  /** 额外环境变量 */
  env?: Record<string, string>
  /** 工作目录 */
  cwd?: string
  /** 单条请求超时（毫秒），默认 60s */
  timeoutMs?: number
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

export interface McpConnection {
  /** 已包装成 AgentTool 的远端工具 */
  tools: AgentTool[]
  /** 远端报的 server 名/版本（诊断用） */
  serverInfo: { name: string; version: string }
  /** 断开（杀子进程） */
  close: () => void
  /** 还活着吗 */
  alive: () => boolean
}

function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    /* ignore */
  }
}

/**
 * 连一个 MCP server 并拉取它的工具列表。
 *
 * @throws 起不来 / 握手失败 / tools/list 失败
 */
export async function connectMcp(cfg: McpServerConfig): Promise<McpConnection> {
  const timeoutMs = Math.max(2000, Number(cfg.timeoutMs ?? 60_000))
  const prefix = `mcp__${String(cfg.name).replace(/[^A-Za-z0-9_-]+/g, '_')}__`

  const child = spawn(cfg.command, cfg.args ?? [], {
    cwd: cfg.cwd,
    env: { ...process.env, ...(cfg.env ?? {}) },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as ChildProcessWithoutNullStreams

  let alive = true
  let buf = ''
  let seq = 0
  const pending = new Map<number, Pending>()

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buf += chunk
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const id = Number(msg.id)
      if (!Number.isFinite(id)) continue // 通知（无 id）直接忽略
      const p = pending.get(id)
      if (!p) continue
      pending.delete(id)
      clearTimeout(p.timer)
      if (msg.error) {
        const err = msg.error as Record<string, unknown>
        p.reject(new Error(String(err.message ?? JSON.stringify(err)).slice(0, 500)))
      } else {
        p.resolve(msg.result)
      }
    }
  })
  // stderr 只用于诊断，不外抛（有些 server 会往 stderr 打日志）
  child.stderr.on('data', () => {})

  const failAll = (reason: string): void => {
    alive = false
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    pending.clear()
  }
  child.on('exit', (code) => failAll(`MCP server 已退出（code=${code}）`))
  child.on('error', (e) => failAll(`MCP server 启动失败：${String(e.message ?? e)}`))

  const request = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (!alive) {
        reject(new Error('MCP server 不可用'))
        return
      }
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP 请求超时：${method}（${timeoutMs}ms）`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch (e) {
        clearTimeout(timer)
        pending.delete(id)
        reject(new Error(`写入 MCP 进程失败：${String((e as Error)?.message ?? e)}`))
      }
    })

  const notify = (method: string, params: Record<string, unknown>): void => {
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
    } catch {
      /* ignore */
    }
  }

  // ── 握手 ────────────────────────────────────────────────────────
  let serverInfo = { name: '', version: '' }
  try {
    const init = (await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'agentteams-own-engine', version: '1.0.0' },
    })) as Record<string, unknown>
    const si = (init?.serverInfo ?? {}) as Record<string, unknown>
    serverInfo = { name: String(si.name ?? ''), version: String(si.version ?? '') }
    notify('notifications/initialized', {})
  } catch (e) {
    killTree(child.pid)
    throw new Error(`MCP 握手失败（${cfg.name}）：${String((e as Error)?.message ?? e).slice(0, 300)}`)
  }

  // ── 拉工具列表 ──────────────────────────────────────────────────
  let list: Array<Record<string, unknown>> = []
  try {
    const res = (await request('tools/list', {})) as Record<string, unknown>
    list = Array.isArray(res?.tools) ? (res.tools as Array<Record<string, unknown>>) : []
  } catch (e) {
    killTree(child.pid)
    throw new Error(`MCP tools/list 失败（${cfg.name}）：${String((e as Error)?.message ?? e).slice(0, 300)}`)
  }

  const tools: AgentTool[] = list.map((t) => {
    const rawName = String(t.name ?? '')
    const desc = String(t.description ?? '').slice(0, 1200)
    const schema = (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>
    return {
      def: {
        name: `${prefix}${rawName}`,
        description: `[MCP:${cfg.name}] ${desc}`,
        parameters: schema,
      },
      run: async (args) => {
        const res = (await request('tools/call', { name: rawName, arguments: args })) as Record<string, unknown>
        const content = Array.isArray(res?.content) ? (res.content as Array<Record<string, unknown>>) : []
        const text = content
          .map((c) => (c.type === 'text' ? String(c.text ?? '') : `[${String(c.type ?? '?')}]`))
          .join('\n')
        const flag = res?.isError === true ? '（MCP 报告失败）\n' : ''
        return (flag + text).slice(0, 30_000) || '(MCP 工具无文本输出)'
      },
    }
  })

  return {
    tools,
    serverInfo,
    close: () => {
      failAll('连接已关闭')
      killTree(child.pid)
    },
    alive: () => alive,
  }
}

/** 和 connectMcp 里生成工具前缀的规则保持一致。 */
function toolPrefix(name: string): string {
  return `mcp__${String(name).replace(/[^A-Za-z0-9_-]+/g, '_')}__`
}

/**
 * 只列工具（设置面板的「测试」按钮用）——拉完就断开。
 *
 * 2026-11-25：以前 server.ts 里另有一份 mcpSession / mcpHandshake / mcpCallTool
 * （约 150 行），和这个文件重复实现了同一套 JSON-RPC 握手。现在两处都走这里。
 */
export async function listMcpTools(
  cfg: McpServerConfig,
): Promise<Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>> {
  const conn = await connectMcp(cfg)
  try {
    const prefix = toolPrefix(cfg.name)
    return conn.tools.map((t) => {
      const full = String(t.def.name ?? '')
      return {
        // 面板展示用的是"原始工具名"（不带 mcp__server__ 前缀），这里还原回去
        name: full.startsWith(prefix) ? full.slice(prefix.length) : full,
        description: String(t.def.description ?? ''),
        inputSchema: (t.def.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      }
    })
  } finally {
    conn.close()
  }
}

/**
 * 调一次远端工具（设置面板的「调用」用）——调完就断开。
 *
 * @throws 服务器起不来 / 没有这个工具 / 工具执行失败
 */
export async function callMcpTool(
  cfg: McpServerConfig,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const conn = await connectMcp(cfg)
  try {
    const prefix = toolPrefix(cfg.name)
    const want = String(tool ?? '')
    const hit =
      conn.tools.find((t) => String(t.def.name) === `${prefix}${want}`) ??
      conn.tools.find((t) => String(t.def.name) === want)
    if (!hit) throw new Error(`这个 MCP 服务器没有工具 ${want}`)
    return await hit.run(args)
  } finally {
    conn.close()
  }
}
