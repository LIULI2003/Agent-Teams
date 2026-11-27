/**
 * MCP 面板的 DSH 原生实现（2026-11-27）
 *
 * 以前 `own/mcpClient.ts` 自己实现了一套 newline-delimited JSON-RPC（handshake /
 * tools/list / tools/call），和 engine 里的 `mcp-mcp-client` 是**两份协议实现**。
 * 现在统一走 DSH：
 *   · 设置页「列工具 / 调工具」→ 起一个最小 cordis Context（systemPrompt + tools +
 *     mcp-client），连一次、用一次、销毁；
 *   · 成员轮的工具注入 → dshRuntime boot 时按 `mcpServers` 挂 mcp-client（见 dshRuntime）。
 *
 * 为什么动态 import engine：server.ts 在启动时就加载这个模块（RPC 工厂要接线），
 * 静态 import 会把 core-tools / mcp-client 拖进启动图；面板动作是低频的，按需加载即可。
 */

/** 产品设置里的 MCP 服务器（settings.mcp_servers 的一项）。 */
export interface McpServerConfig {
  name: string
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  /** 单条请求超时（毫秒），默认 60s */
  timeoutMs?: number
}

/**
 * DSH `mcp-client` 要求的 serverName（`^[A-Za-z0-9_-]{1,32}$`）。
 * 产品允许用户起中文/带空格的名字，这里归一成安全 token；工具名前缀随之变化。
 */
export function safeMcpServerName(name: string): string {
  const clean = String(name ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
  return clean || 'mcp'
}

/** 产品配置 → DSH `mcp-client` 的 Config（stdio）。 */
export function toDshMcpServer(cfg: McpServerConfig, serverName?: string): Record<string, unknown> {
  const timeoutMs = Math.max(2000, Number(cfg.timeoutMs ?? 60_000) || 60_000)
  return {
    transport: 'stdio',
    serverName: serverName ?? safeMcpServerName(cfg.name),
    command: String(cfg.command ?? ''),
    args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
    ...(cfg.env && typeof cfg.env === 'object' ? { env: cfg.env } : {}),
    ...(cfg.cwd ? { cwd: String(cfg.cwd) } : {}),
    toolCallTimeoutMs: timeoutMs,
    // 起不来不拖垮 boot；面板那边用 failOnStartupError: true 单独报错
    failOnStartupError: false,
    reconnect: { enabled: false },
  }
}

/**
 * `settings.mcp_servers`（JSON 文本）→ DSH `mcpServers` 列表（2026-11-27）。
 *
 * 放在这里而不是 `server.ts`：映射 + 归一化 + 撞名处理是纯函数，
 * 成员轮 boot 和面板单测都能直接用；server 只留一行接线。
 */
export function mcpServersFromSetting(raw: string | null | undefined): Array<Record<string, unknown>> {
  let items: Array<Record<string, unknown>> = []
  try {
    const parsed = JSON.parse(String(raw ?? '[]'))
    items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
  } catch {
    return []
  }
  const out: Array<Record<string, unknown>> = []
  // DSH 的 serverName 必须是 [A-Za-z0-9_-]{1,32}：中文名会被归一化，可能撞名。
  // 撞了就加序号，保证每个 server 一个唯一实例（工具前缀也随之唯一）。
  const used = new Set<string>()
  for (const srv of items) {
    const name = String(srv.name ?? '').trim()
    const command = String(srv.command ?? '').trim()
    if (!name || !command) continue
    const base = safeMcpServerName(name)
    let serverName = base
    for (let index = 2; used.has(serverName); index += 1) {
      serverName = `${base.slice(0, 28)}_${index}`
    }
    used.add(serverName)
    out.push(
      toDshMcpServer(
        {
          name,
          command,
          args: Array.isArray(srv.args) ? (srv.args as unknown[]).map(String) : [],
          ...(srv.env && typeof srv.env === 'object' ? { env: srv.env as Record<string, string> } : {}),
          ...(srv.cwd ? { cwd: String(srv.cwd) } : {}),
          ...(Number(srv.timeoutMs) > 0 ? { timeoutMs: Number(srv.timeoutMs) } : {}),
        },
        serverName,
      ),
    )
  }
  return out
}

/** 起一个只跑一次 MCP 动作的最小 Context；动作完就 dispose。 */
async function withDshMcp<T>(cfg: McpServerConfig, run: (ctx: any, serverName: string) => Promise<T>): Promise<T> {
  if (!String(cfg.command ?? '').trim()) throw new Error('MCP 服务器没有配置 command')
  const [{ Context }, { default: SystemPrompt }, { default: ToolsService }, McpClient] = await Promise.all([
    import('../../engine/cordis/lib/index.js'),
    import('../../engine/core-system-prompt/lib/index.js'),
    import('../../engine/core-tools/lib/index.js'),
    import('../../engine/mcp-mcp-client/lib/index.js'),
  ])
  const serverName = safeMcpServerName(cfg.name)
  const ctx: any = new Context()
  try {
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false })
    await ctx.plugin(ToolsService, {})
    await ctx.plugin(McpClient, { ...toDshMcpServer(cfg), failOnStartupError: true })
    return await run(ctx, serverName)
  } finally {
    try {
      await ctx.fiber.dispose()
    } catch {
      /* 释放失败不改变调用结果 */
    }
  }
}

/** 从一份工具定义里取模型可见文本（DSH 的 output.render 已经处理了图片/空文本）。 */
function renderToolValue(definition: any, args: Record<string, unknown>, value: unknown): string {
  try {
    const blocks = definition?.output?.render?.(args, value)
    if (Array.isArray(blocks)) {
      return blocks
        .map((block: any) => (block?.type === 'text' ? String(block.text ?? '') : `[${String(block?.type ?? '?')}]`))
        .join('\n')
        .slice(0, 30_000)
    }
  } catch {
    /* 渲染失败退回 JSON */
  }
  return JSON.stringify(value ?? null).slice(0, 30_000)
}

/**
 * 列工具（设置面板的「测试」按钮）——连一次、拉完就断。
 * 返回**原始工具名**（不带 mcp__server__ 前缀），和旧面板的契约一致。
 */
export async function listMcpTools(
  cfg: McpServerConfig,
): Promise<Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>> {
  return withDshMcp(cfg, async (ctx, serverName) => {
    const prefix = `mcp__${serverName}__`
    const defs: any[] = ctx.tools.definitions()
    return defs
      .filter((definition) => String(definition?.name ?? '').startsWith(prefix))
      .map((definition) => {
        const full = String(definition.name)
        return {
          // 名字里可能有非法字符被 DSH 归一化（并加 hash）；这里只剥前缀，调用时两种名字都会试
          name: full.startsWith(prefix) ? full.slice(prefix.length) : full,
          description: String(definition.description ?? ''),
          inputSchema: (definition.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        }
      })
  })
}

/**
 * 调一次远端工具（设置面板的「调用」用）——连一次、调完就断。
 *
 * @throws 服务器起不来 / 没有这个工具 / 工具执行失败
 */
export async function callMcpTool(
  cfg: McpServerConfig,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  return withDshMcp(cfg, async (ctx, serverName) => {
    const { publicToolName } = await import('../../engine/mcp-mcp-client/lib/tools.js')
    const want = String(tool ?? '')
    let definition: any = ctx.tools.get(publicToolName(serverName, want))
    if (!definition) definition = ctx.tools.get(`mcp__${serverName}__${want}`)
    if (!definition) definition = ctx.tools.get(want)
    if (!definition) throw new Error(`这个 MCP 服务器没有工具 ${want}`)
    const timeoutMs = Math.max(2000, Number(cfg.timeoutMs ?? 15_000) || 15_000)
    const value = await definition.execute(args, { signal: AbortSignal.timeout(timeoutMs) })
    return renderToolValue(definition, args, value) || '(MCP 工具无文本输出)'
  })
}
