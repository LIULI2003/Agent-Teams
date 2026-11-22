/**
 * dsh 引擎桥（TypeScript 版）
 *
 * 现在：spawn 一个 Node/Electron 进程跑 `dsh --profile headless --json`，解析 NDJSON。
 * 目标：这一步验证通过后，把 spawn 换成"同进程调用"（Electron 主进程里直接加载 harness）。
 *
 * 与 Rust 版 dsh_engine.rs 的对应关系：
 *   buildPatch()      ↔ write_patch()      按 agent 的 base_url/model/key 生成 --patch
 *   shellPaths()      ↔ shell_paths()      把 Git Bash / PowerShell 目录补进 PATH
 *   runEngine()       ↔ dsh_engine::run()  解析 session/status/thinking/tool_call/tool_result/text/final
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { clearStaleLocks, homeFor } from './dsh_home.ts'

export interface EngineRequest {
  prompt: string
  model: string
  baseUrl: string
  apiKey: string
  workspace: string
  permission: 'read-only' | 'workspace-write' | 'danger-full-access'
  maxTokens: number
  /**
   * 模型的真实上下文窗口（2026-11-07）。
   *
   * 以前这里写死 262144 —— 纯拍的常量，五个模型在 pi-ai 目录里都不存在
   * （都是自建/代理模型名），DSH 既拿不到真实值也没人去核实。
   * 后果：compaction 阈值按 0.5×262144≈131K 算，请求稳定停在 13~16 万 token，
   * 每次预填充几十秒 —— 这就是"干什么都慢"的直接原因。
   *
   * 现在按"成员自己的 context_window 字段"传；没设就保守取 131072。
   */
  contextWindow?: number
  timeoutSecs: number
  /**
   * 团队组 id + 成员名 —— 注入给 headless 通道挂的 MCP（2026-11-04）。
   *
   * headless 是**独立子进程**，一个进程只跑一个成员，所以 MCP 挂在全局层就行，
   * 身份通过 env 传进去（inproc 走 per-agent scope 挂载，路径不同但目的相同）。
   */
  gid?: string
  agentName?: string
  /** 事件回调：调用方用来写 steps / stream */
  onThinking?: (text: string) => void
  onToolCall?: (call: { id: string; tool: string; input: Record<string, unknown> }) => void
  onToolResult?: (res: { id: string; tool: string; ok: boolean; detail: string; ms: number }) => void
  onText?: (chunk: string) => void
  /** 拿到"杀掉这个子进程"的句柄，供 stop 命令使用 */
  onSpawn?: (kill: () => void) => void
}

export interface EngineResult {
  ok: boolean
  text: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  sessionId: string | null
  error: string | null
  elapsedMs: number
}

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')
const CLI = join(VENDOR, 'apps', 'cli', 'lib', 'bin.js')

/** 找出可用的 Node 运行时：优先应用自带 Electron（44.7.0），其次随包 node.exe */
export function nodeRuntime(): { exe: string; electron: boolean } | null {
  const electronExe = process.env.AT_NODE_EXE
  if (electronExe && existsSync(electronExe)) return { exe: electronExe, electron: true }
  const bundled = join(ROOT, 'vendor', 'node', 'node.exe')
  if (existsSync(bundled)) return { exe: bundled, electron: false }
  return null
}

/** Windows 上 bash 不在 PATH：把 Git Bash / PowerShell 目录补进去 */
export function shellPaths(): string[] {
  const dirs: string[] = []
  // ★ 优先随包工具（2026-11-09）：让"没有 DSH / 没装开发工具"的机器也能干活
  //   装机版会把 JDK、Maven 放进 vendor/，这里把它们排到 PATH 最前面，
  //   成员和系统侧的 mvn/java 就能直接命中，不再依赖用户机器上是否装过。
  for (const rel of ['vendor/jdk/bin', 'vendor/maven/bin', 'vendor/git/cmd', 'vendor/python']) {
    const p = join(ROOT, rel)
    if (existsSync(p)) dirs.push(p)
  }
  const candidates = [
    'C:\\Program Files\\Git\\bin',
    'C:\\Program Files\\Git\\usr\\bin',
    'C:\\Program Files (x86)\\Git\\bin',
  ]
  for (const c of candidates) if (existsSync(join(c, 'bash.exe'))) dirs.push(c)
  for (const drive of ['D:\\', 'C:\\', 'E:\\']) {
    if (!existsSync(drive)) continue
    try {
      for (const entry of require('node:fs').readdirSync(drive) as string[]) {
        const p = join(drive, entry)
        if (existsSync(join(p, 'bin', 'bash.exe'))) dirs.push(join(p, 'bin'))
        if (existsSync(join(p, 'Git', 'bin', 'bash.exe'))) dirs.push(join(p, 'Git', 'bin'))
      }
    } catch {
      /* 某些盘符不可读，跳过 */
    }
  }
  dirs.push('C:\\Windows\\System32\\WindowsPowerShell\\v1.0')
  return dirs
}

/**
 * 查模型目录里的真实 contextWindow 辅助函数在前，buildPatch 在后。
 * （原注释：生成一次性补丁：把模型路由指向这条 agent 的网关）
 */
/**
 * ★ 查模型目录里的真实 contextWindow（2026-11-07）
 *
 * DSH 的做法：模型在安装的 catalog 里就用 catalog 的值，不在才退回默认。
 * 我们之前直接写死 262144 —— 而且我一度以为"这些模型都不在目录里"，
 * 实际查了才发现五个全都在（qwen-token-plan.json / zai.json / minimax.json）：
 *
 *   deepseek-v4-pro   1,000,000
 *   kimi-k2.7-code      262,144
 *   glm-5.3           1,000,000
 *   qwen3.8-max       1,000,000
 *   MiniMax-M3        1,000,000
 *
 * 但"目录值"是模型能力上限，不等于"我们愿意为它付多少上下文" ——
 * 1M 窗口按 0.5 阈值算就是 50 万 token 才压缩，那才是真的烧钱。
 * 所以策略是：**成员自己配的值优先**；没配（0）才去查目录；目录也没有就 131072。
 */
let catalogCache: Map<string, number> | null = null

function catalogContextWindow(model: string): number {
  const id = String(model ?? '').trim()
  if (!id) return 0
  if (!catalogCache) {
    const out = new Map<string, number>()
    try {
      const dir = join(ROOT, 'vendor', 'deepseek-harness', 'packages', 'llm', 'llm-pi-ai',
        'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.json') || f.startsWith('.')) continue
        try {
          const doc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>
          for (const models of Object.values(doc)) {
            if (!models || typeof models !== 'object') continue
            for (const [key, m] of Object.entries(models as Record<string, unknown>)) {
              if (!m || typeof m !== 'object') continue
              const entry = m as { id?: string; contextWindow?: number }
              const mid = String(entry.id ?? key.split(':').pop() ?? '')
              const cw = Number(entry.contextWindow ?? 0)
              if (mid && cw > 0) out.set(mid, Math.round(cw))
            }
          }
        } catch {
          /* 单个目录文件坏了就跳过 */
        }
      }
    } catch {
      /* 没有目录就用默认 */
    }
    catalogCache = out
  }
  return catalogCache.get(id) ?? 0
}

export function buildPatch(req: EngineRequest): string {
  const dir = join(ROOT, 'Release', 'data', 'dsh-ts')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `patch-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.yml`)
  const m = req.model.replace(/'/g, '')
  const b = req.baseUrl.replace(/'/g, '')
  const lines: string[] = []
  lines.push('- id: llm-pi-ai')
  lines.push("  name: '@deepseek-ai/dsh-llm-pi-ai'")
  lines.push('  config:')
  lines.push('    providers:')
  lines.push('      agentteams:')
  lines.push('        api: openai-completions')
  lines.push('        apiKeyEnv: AGENTTEAMS_DSH_KEY')
  if (b.trim()) lines.push(`        baseURL: '${b}'`)
  lines.push('        models:')
  lines.push(`          - id: '${m}'`)
  const ctxWin =
    Number(req.contextWindow) > 0
      ? Math.round(Number(req.contextWindow))
      : catalogContextWindow(req.model) || 131072
  lines.push(`            contextWindow: ${ctxWin}`)
  if (req.maxTokens > 0) lines.push(`            maxTokens: ${req.maxTokens}`)

  // ★ reasoning 档位（2026-11-07）
  //
  // 之前 agents.thinking 这个字段**从来没生效过**：buildPatch 里没有它，
  // initialize 也没带 reasoningEffort，模型一直用默认推理档 —— 于是
  // "思考 1000+ 字、100 秒才产出第一段内容"。
  //
  // 各家的 wire 写法是实测定出来的（backend 的 reasoningProbe 命令）：
  //   deepseek   reasoning_effort:low  ✅(32→27)   thinking:{type:disabled} ✅
  //   kimi       reasoning_effort:low  ✅(23→9)    thinking:{disabled} → 400
  //   GLM        reasoning_effort:low  ✅(31→0)    thinking:{disabled} → 400（始终思考）
  //   Qwen       reasoning_effort:low  ✅(16→14)   enable_thinking:false ✅
  //   MiniMax    reasoning_effort:low  ✅(0→13)    thinking:{disabled} ✅
  //
  // 结论：`openai` 格式 + reasoning_effort 四家全部接受，没有任何 400；
  //       Qwen 用 `qwen` 格式更彻底（effort 为空 = enable_thinking:false）。
  const host = b.toLowerCase()
  const thinkingFormat = /qianwen|dashscope|aliyuncs/.test(host) ? 'qwen' : 'openai'
  lines.push('            reasoningEfforts:')
  lines.push('              off: null')
  lines.push('              low: low')
  lines.push('              medium: medium')
  lines.push('              high: high')
  lines.push('            compat:')
  lines.push(`              thinkingFormat: ${thinkingFormat}`)
  lines.push('              supportsReasoningEffort: true')
  lines.push('- id: agent-default-model')
  lines.push("  name: '@deepseek-ai/dsh-agent-default-model'")
  lines.push('  config:')
  lines.push('    provider: agentteams')
  lines.push(`    model: '${m}'`)
  // 额外插件（与 Rust 版 EXTRA_PLUGINS 保持一致）
  //
  // ★ row id 必须和 bundle 里的 id 一致，否则同一个插件包会被加载两次，
  // 第二次注册同名工具就炸：
  //   Error: tool "present" is already registered
  // sdk-app bundle 里 present 插件的 row id 是 `present`（不是 `tool-present`），
  // 写成 `tool-present` 就会多出一个 id → 重复注册 → 插件激活失败。
  // 同 id 则是「覆盖」，幂等且安全。
  lines.push('- insert:')
  for (const [id, name] of [
    ['tool-str-replace-editor', '@deepseek-ai/dsh-tool-str-replace-editor'],
    ['schedule', '@deepseek-ai/dsh-schedule'],
    ['tool-schedule', '@deepseek-ai/dsh-tool-schedule'],
    ['present', '@deepseek-ai/dsh-tool-present'],
    ['workspace-changes', '@deepseek-ai/dsh-workspace-changes'],
    ['deliverable-file-references', '@deepseek-ai/dsh-deliverable-file-references'],
    ['tool-ask-user', '@deepseek-ai/dsh-tool-ask-user'],
    ['skill-office', '@deepseek-ai/dsh-skill-office'],
    ['workspace', '@deepseek-ai/dsh-workspace'],
    ['session-stats', '@deepseek-ai/dsh-session-stats'],
  ] as const) {
    lines.push(`    - id: ${id}`)
    lines.push(`      name: '${name}'`)
  }

  // ★ 让 compaction 更早介入（2026-11-06）
  //
  // base bundle 默认 `thresholdRatio: 0.8` —— 按"模型声明的上下文窗口"算阈值。
  // 而我们给模型声明的是 contextWindow: 262144，于是阈值被推到约 21 万 token，
  // 实测一个任务内单次请求就吃到了 11 万输入还没触发压缩。
  //
  // 这里用同 id 覆盖（幂等）：0.5 → 到一半就开始把旧历史压成摘要。
  // 代价是压缩更频繁（多一次摘要调用），换来的是每轮不再重发十几万 token。
  lines.push('    - id: compaction-basic')
  lines.push("      name: '@deepseek-ai/dsh-compaction-basic'")
  lines.push('      config:')
  lines.push('        thresholdRatio: 0.5')
  // ★ 共享任务板 + 信箱的 MCP（2026-11-04）
  //
  // headless 是**独立子进程**，一个进程只跑一个成员 ——
  // 所以 MCP 挂在全局层就够了，身份通过 env 传进去。
  // （inproc 通道是同一个进程跑多个成员，必须走 per-agent scope 挂载，
  //   否则成员之间会冒用身份。两条路殊途同归，见 inproc.ts 的 mountAgentMcp。）
  //
  // env 是**静态 map**，不支持 ${env:XXX} 插值 ——
  // 所以值直接写死成字符串，YAML 里裸值必须加引号。
  const mcpScript = join(ROOT, 'backend-ts', 'mcp-delegate.mjs')
  if (existsSync(mcpScript)) {
    const esc = (v: string) => String(v).replace(/\\/g, '/').replace(/'/g, '')
    lines.push('- id: mcp-agentteams')
    lines.push("  name: '@deepseek-ai/dsh-mcp-client'")
    lines.push('  config:')
    lines.push('    transport: stdio')
    lines.push('    serverName: agentteams')
    lines.push(`    command: '${esc(process.execPath)}'`)
    lines.push('    args:')
    lines.push(`      - '${esc(mcpScript)}'`)
    lines.push('    env:')
    lines.push(`      AT_TS_PORT: '${process.env.AT_TS_PORT ?? '47822'}'`)
    lines.push("      AT_TS_HOST: '127.0.0.1'")
    lines.push(`      AT_GID: '${esc(req.gid ?? '')}'`)
    lines.push(`      AT_AGENT_NAME: '${esc(req.agentName ?? '')}'`)
    lines.push(`      AT_PARENT_AGENT: '${esc(req.agentName ?? '')}'`)
  }
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  return file
}

/** 跑一次引擎调用（当前实现：子进程；下一步换成同进程） */
export function runEngine(req: EngineRequest): Promise<EngineResult> {
  const runtime = nodeRuntime()
  if (!runtime) {
    return Promise.resolve({
      ok: false,
      text: '',
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      sessionId: null,
      error: '找不到 Node 运行时（AT_NODE_EXE 或 vendor/node/node.exe）',
      elapsedMs: 0,
    })
  }
  if (!existsSync(CLI)) {
    return Promise.resolve({
      ok: false,
      text: '',
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      sessionId: null,
      error: `找不到 dsh CLI：${CLI}`,
      elapsedMs: 0,
    })
  }

  const patch = buildPatch(req)
  const started = Date.now()
  const args: string[] = []
  if (runtime.electron) args.push('--expose-internals')
  args.push(CLI, '--profile', 'headless', '--patch', patch, '--json', req.prompt)

  // ★ headless 子进程也用独立 home
  // 共享 home 时，并发子进程会抢 `.credentials.yaml.lock`；
  // 而 harness 的锁接管在 Windows 上因 EPERM≠ESRCH 永久失效，
  // 一次强杀留下的陈旧锁会让之后所有 dsh 进程都起不来。
  const home = homeFor(`headless|${req.baseUrl}|${req.model}`, ['headless'])
  clearStaleLocks(home)

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: runtime.electron ? '1' : '',
    AGENTTEAMS_DSH_KEY: req.apiKey,
    DSH_PERMISSION_MODE: req.permission,
    DSH_HOME: home,
    TMP: join(home, 'tmp'),
    TEMP: join(home, 'tmp'),
    // 同 dsh_sdk.ts：不让宿主的 fs shim 劫持 dsh 子进程的 rm（锁释放依赖它）
    NODE_OPTIONS: '',
    PATH: [...shellPaths(), process.env.PATH ?? ''].join(';'),
  }
  mkdirSync(env.DSH_HOME as string, { recursive: true })
  mkdirSync(env.TMP as string, { recursive: true })

  return new Promise<EngineResult>((resolvePromise) => {
    const child = spawn(runtime.exe, args, {
      cwd: existsSync(req.workspace) ? req.workspace : dirname(patch),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    req.onSpawn?.(() => {
      try {
        child.kill()
      } catch {
        /* 已经退出 */
      }
    })

    let buffered = ''
    let text = ''
    let inputTokens = 0
    let outputTokens = 0
    let cachedTokens = 0
    let sessionId: string | null = null
    let stderrTail = ''
    const calls = new Map<string, { tool: string; at: number }>()

    const handleLine = (line: string): void => {
      if (!line.trim()) return
      let ev: Record<string, unknown>
      try {
        ev = JSON.parse(line) as Record<string, unknown>
      } catch {
        return
      }
      const type = String(ev.type ?? '')
      if (type === 'session') sessionId = (ev.sessionId as string) ?? null
      else if (type === 'thinking') req.onThinking?.(String(ev.text ?? ''))
      else if (type === 'text') {
        const t = String(ev.text ?? '')
        if (t) {
          text += t
          req.onText?.(t)
        }
      } else if (type === 'tool_call') {
        const id = String(ev.callId ?? '')
        const tool = String(ev.tool ?? 'tool')
        const input = (ev.input ?? {}) as Record<string, unknown>
        calls.set(id, { tool, at: Date.now() })
        req.onToolCall?.({ id, tool, input })
      } else if (type === 'tool_result') {
        const id = String(ev.callId ?? '')
        const known = calls.get(id)
        const tool = known?.tool ?? 'tool'
        const ok = String(ev.status ?? '') !== 'failed'
        const detail = String(ev.result ?? ev.error ?? '')
        req.onToolResult?.({ id, tool, ok, detail, ms: known ? Date.now() - known.at : 0 })
      } else if (type === 'status') {
        const usage = ev.usage as Record<string, number> | undefined
        if (usage) {
          inputTokens += Number(usage.inputTokens ?? 0)
          outputTokens += Number(usage.outputTokens ?? 0)
          cachedTokens += Number(usage.cacheReadTokens ?? 0)
        }
      } else if (type === 'final') {
        const t = String(ev.text ?? '')
        if (t) text = t
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const l of lines) handleLine(l)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000)
    })

    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
    }, Math.max(30, req.timeoutSecs) * 1000)

    child.on('exit', (code) => {
      clearTimeout(timer)
      if (buffered) handleLine(buffered)
      const ok = code === 0 && text.trim() !== ''
      resolvePromise({
        ok,
        text: text.trim(),
        inputTokens,
        outputTokens,
        cachedTokens,
        sessionId,
        error: ok ? null : stderrTail.trim() || `引擎退出码 ${code}`,
        elapsedMs: Date.now() - started,
      })
    })
  })
}
