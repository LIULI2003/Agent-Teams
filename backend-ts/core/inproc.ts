/**
 * 同进程引擎（in-process）：不再 spawn `dsh` 子进程，直接在本进程里 boot harness。
 *
 * 为什么这么做：
 *   · 子进程每次冷启动 6~8 秒；同进程只在后端启动时付一次
 *   · 子进程拿不到 token 级增量（CLI 的 sdk/headless 通道不转发），
 *     同进程可以直接订阅 `agent/assistant-stream`，实现真流式
 *
 * 结构：
 *   InprocEngine.ensure(configs)   按 agent 配置生成 patch 并 boot（配置变了会重启）
 *   InprocEngine.turn(req)         驱动一轮，边收增量边回调
 *   InprocEngine.dispose()         退出时释放
 *
 * 注意：harness 的 native 插件要求进程带 --expose-internals 启动（见 electron/main.js）。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { clearStaleLocks, homeFor } from './dsh_home.ts'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')
// ★ 同进程引擎也用独立 home
// harness 写凭据时用 `$DSH_HOME/.credentials.yaml.lock` 加锁，
// 而它的锁接管逻辑在 Windows 上失效（EPERM≠ESRCH），
// 一次强杀留下的陈旧锁会让引擎再也起不来。
const HOME = homeFor('inproc', ['inproc'])

export interface AgentConfig {
  agentId: string
  /** '' = 跟随模型默认；'off' = 不产生思维链 */
  thinking?: string
  baseUrl: string
  model: string
  apiKey: string
}

export interface TurnRequest {
  agentId: string
  sessionId: string
  prompt: string
  cwd: string
  maxTokens?: number
  timeoutMs?: number
  /** 使用 DSH 原生 plan mode 跑这一轮（规划/评审用） */
  planMode?: boolean
  /** 只读轮：工具层强制拒绝写入/命令类工具 */
  readOnly?: boolean
  /** 工具调用步数上限；超过后取消本轮，避免 plan/review 无限循环 */
  maxSteps?: number
  /**
   * 团队组 id —— 传给 MCP，让它知道"这是哪个组的事"。
   *
   * 为什么需要：共享任务板和信箱都是**按组隔离**的。
   * 成员调 board_claim 时，后端得知道往哪张板子上放。
   */
  gid?: string
  /**
   * 成员名 —— 传给 MCP，作为"我是谁"。
   *
   * ★ 这是 per-agent 挂载 MCP 的核心原因：
   *   看板认领和发消息都要记"谁做的"。如果所有成员共用一个 MCP 实例，
   *   身份就只能是全局的（或者干脆没有）—— 成员之间就没法互相区分。
   *   每个 agent 挂自己的实例、注入自己的名字，才谈得上"互相发消息"。
   */
  agentName?: string
  onDelta?: (text: string) => void
  /** 推理模型的思考增量（reasoning-delta）：也算"有产出"，否则会被误判卡死 */
  onReasoning?: (text: string) => void
  /** token 用量（每个 step 的 assistant/message 带 usage） */
  onUsage?: (u: { input: number; output: number; reasoning?: number }) => void
  /** 引擎压缩事件（compaction/start|summary|end）：用来在轨迹里记录"什么时候压了上下文" */
  onCompact?: (e: { type: string; data?: any }) => void
  onTool?: (event: {
    name: string
    phase: 'call' | 'result'
    detail: string
    callId?: string
    ok?: boolean
    ms?: number
  }) => void
  /**
   * 写文件工具的参数增量：正文逐段到达。
   * 用来让代码面板实时显示"正在生成的代码"，而不是等文件写完才出现。
   */
  onLiveWrite?: (event: { path: string; content: string; tool: string }) => void
}

export interface TurnResult {
  ok: boolean
  text: string
  error: string | null
  firstDeltaMs: number | null
  elapsedMs: number
}

const readOnlySessions = new Set<string>()
const readOnlyAgents = new WeakSet<object>()
const planGidBySession = new Map<string, string>()
let lastPlanGid = ''

export type PlanReviewRequest = { gid?: string; sessionId: string; plan: string; title: string }
let planReviewHandler: ((req: PlanReviewRequest) => Promise<boolean>) | null = null
export function setPlanReviewHandler(fn: ((req: PlanReviewRequest) => Promise<boolean>) | null): void {
  planReviewHandler = fn
}

function installPlanReviewAnswerer(ctx: any): void {
  if (process.env.AT_PLAN_HUMAN_REVIEW !== '1') return
  try {
    ctx.on('user-questions/request', async (request: any, next: () => Promise<unknown>) => {
      const q = request?.questions?.[0]
      const intent = q?.intent
      if (intent?.kind !== 'plan-review' || typeof intent.approve !== 'string') return next()
      const sessionId = String(request?.agent?.session?.id ?? '')
      const gid = planGidBySession.get(sessionId) || lastPlanGid
      const keep = String(q.options?.[1]?.label ?? 'Keep planning')
      console.log(`[plan-review] request session=${sessionId} gid=${gid}`)
      let ok = false
      if (planReviewHandler) {
        try {
          ok = await planReviewHandler({
            gid,
            sessionId,
            plan: String(q.detail ?? ''),
            title: String(q.detail ?? '').split('\n')[0] ?? '',
          })
        } catch (e) {
          console.warn(`[plan-review] handler error ${String((e as Error)?.message ?? e).slice(0, 160)}`)
        }
      }
      console.log(`[plan-review] decision=${ok ? 'approve' : 'keep'}`)
      return { answers: [{ id: q.id, selected: [ok ? intent.approve : keep] }] }
    })
    console.log('[inproc] plan review human answerer enabled')
  } catch (e) {
    console.warn(`[inproc] plan review answerer 安装失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
}

/**
 * 这条命令是不是"起一个长驻服务"？
 *
 * 2026-11-22：从真实事故里提炼（截图那次：负责人反复试 vite preview / pwsh，
 * 纠结 7000 多字、202 秒，一直在"确认是否 EPERM"）。根因是沙箱**禁止子进程
 * 开命名管道**，而 dev server 全是这种形态 —— 试多少次结果都一样。
 *
 * 判据只收「长驻」形态；构建/测试命令（npm run build、npm test、vite build）
 * 必须放行，否则会把正常干活也拦掉。
 */
export function looksLikeServiceCommand(cmd: string): boolean {
  const c = String(cmd ?? '')
  if (!c.trim()) return false
  // 一次性命令白名单：出现这些词就放行（它们不是长驻服务）
  if (/\b(npm|pnpm|yarn)\s+run\s+(build|test|lint|typecheck|check|compile)\b/i.test(c)) return false
  if (/\bvite\s+build\b/i.test(c)) return false
  if (/\b(mvn|gradle|gradlew)\b[^;|&]*\b(test|package|install|verify)\b/i.test(c)) return false

  return (
    /\b(npm|pnpm|yarn)\s+(run\s+)?(dev|start|serve)\b/i.test(c) ||
    /\bvite\b(?![\s\S]*\bbuild\b)/i.test(c) ||
    /\bnext\s+dev\b/i.test(c) ||
    /\bnuxt\s+dev\b/i.test(c) ||
    /\bng\s+serve\b/i.test(c) ||
    /\bwebpack(\s|-)+serve\b/i.test(c) ||
    /\bnodemon\b/i.test(c) ||
    /spring-boot:run/i.test(c) ||
    /\buvicorn\b/i.test(c) ||
    /\bflask\s+run\b/i.test(c) ||
    /\bartisan\s+serve\b/i.test(c) ||
    /\brails\s+[sS](erver)?\b/i.test(c) ||
    /\bdotnet\s+(run|watch)\b/i.test(c) ||
    /\bpython\s+-m\s+http\.server\b/i.test(c)
  )
}

/**
 * 工具守卫：想用 shell 起长驻服务时，**在执行前**直接给答案。
 *
 * 这是照 DSH 的做法来的（读它的 tool-bash-persistent 源码确认）：
 * 它把「输出被裁剪了 → 你该先搜索再重试」「shell 被重置了 → 下一条命令从干净状态开始」
 * 这类**状态说明直接写进工具结果**，模型不用猜、也不用反复试探。
 * 我们这里同理：不给模型 "EPERM" 让它自己悟，直接告诉它该用哪个工具。
 */
function installServiceCommandGuard(ctx: any): void {
  if (process.env.AT_SERVICE_GUARD === '0') return
  try {
    const tools = ctx.get('tools')
    if (!tools?.guard) return
    const SHELL_TOOLS = /^(bash|shell|pwsh|powershell|exec|run_command)$/i
    tools.guard((exec: { name?: string; arguments?: unknown }) => {
      const name = String(exec?.name ?? '')
      if (!SHELL_TOOLS.test(name)) return undefined
      // 从参数里捞命令字符串（bash: {command} / pwsh: {command} / shell: {cmd}）
      const args = (exec?.arguments ?? {}) as Record<string, unknown>
      const cmd = String(args.command ?? args.cmd ?? args.script ?? args.input ?? '')
      if (!looksLikeServiceCommand(cmd)) return undefined
      return [
        '【工具守卫】这条命令是「起一个长驻服务」，在沙箱里 spawn 会让子进程开命名管道 → EPERM，',
        '重试多少次结果都一样，不要继续试别的启动方式。',
        '',
        '改用 start_service 工具：它在后端进程里 detached 启动，不受沙箱限制。',
        '  1) start_service（可选 dir 指定子目录）',
        '  2) service_status 看日志尾部，确认出现 "Local: http://localhost:端口" 或端口监听',
        '  3) 把访问地址告诉用户；跑完或放弃时 stop_service',
        '',
        '如果只是要构建/测试一次就结束，用 npm run build / npm test（这些不会被拦）。',
      ].join('\n')
    })
    console.log('[inproc] service command guard enabled')
  } catch (e) {
    console.warn(`[inproc] service guard 安装失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
}

function installReadOnlyGuard(ctx: any): void {
  try {
    const tools = ctx.get('tools')
    if (!tools?.guard) return
    tools.guard((exec: { name?: string; agent?: object & { session?: { id?: string } } }) => {
      const sid = String(exec?.agent?.session?.id ?? '')
      const byAgent = exec?.agent !== undefined && readOnlyAgents.has(exec.agent)
      const bySession = !!sid && readOnlySessions.has(sid)
      if (!byAgent && !bySession) return undefined
      const name = String(exec?.name ?? '')
      if (/write|edit|patch|shell|bash|pwsh|powershell|exec|run|delete|remove|move|create/i.test(name)) {
        return 'AgentTeams read-only: 只读轮不允许写入或执行命令'
      }
      return undefined
    })
    console.log('[inproc] read-only tool guard enabled')
  } catch (e) {
    console.warn(`[inproc] read-only guard 安装失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
}

function installRiskyToolGuard(ctx: any): void {
  if (process.env.AT_TOOL_GUARD !== '1') return
  try {
    const tools = ctx.get('tools')
    if (!tools?.guard) return
    const RISKY =
      /(rm\s+-rf|Remove-Item[^\n]*-Recurse|git\s+reset\s+--hard|Format-Volume|DROP\s+TABLE|shutdown|Stop-Computer|del\s+\/f)/i
    tools.guard((exec: { name?: string; arguments?: unknown }) => {
      const name = String(exec?.name ?? '')
      if (!/bash|shell|pwsh|powershell|run|exec/i.test(name)) return undefined
      const strings: string[] = []
      const collect = (v: unknown, depth = 0): void => {
        if (depth > 4 || v === null || v === undefined) return
        if (typeof v === 'string') {
          strings.push(v)
          return
        }
        if (Array.isArray(v)) {
          for (const x of v) collect(x, depth + 1)
          return
        }
        if (typeof v === 'object') {
          for (const x of Object.values(v as Record<string, unknown>)) collect(x, depth + 1)
        }
      }
      collect(exec?.arguments)
      const risky = strings.find((s) => RISKY.test(s))
      if (!risky) return undefined
      // echo / Write-Output / printf 只是打印敏感文本，不是执行破坏命令
      if (/^\s*(echo|write-output|printf)\b[^;|&]*$/i.test(risky)) return undefined
      return 'AgentTeams tool guard: 高危命令已在工具执行前拦截（AT_TOOL_GUARD=1）'
    })
    console.log('[inproc] risky tool guard enabled')
  } catch (e) {
    console.warn(`[inproc] tool guard 安装失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
}

interface Booted {
  signature: string
  ctx: any
  agents: any
  sessions: any
  providerOf: Map<string, { provider: string; model: string }>
  release: () => Promise<void>
  bootedAt: number
}

let booted: Booted | null = null
let booting: Promise<Booted> | null = null
const liveAgents = new Map<string, any>()

/** cwd 指纹：同一目录 → 同一会话；换目录 → 新会话 */
function cwdTag(cwd: string): string {
  const norm = cwd.replace(/[\\/]+$/, '').toLowerCase()
  let h = 0
  for (let i = 0; i < norm.length; i++) h = (h * 31 + norm.charCodeAt(i)) >>> 0
  return `c${h.toString(36)}-`
}

/**
 * 引擎签名：决定"要不要重启整个 harness"。
 *
 * 这里刻意**只**包含成员集合（agentId + 网关 + 模型 + key 尾号）。
 *
 * 为什么不能把 maxTokens / 工作区算进来：
 *   · maxTokens：工作组 4096、聊天组 800。两个值都写进签名 ⇒ 用户在
 *     聊天组和工作组之间来回切一次，就 release + 重新 boot 一次（实测 ~3 秒）。
 *     现在两处统一用同一个值，签名里也就不需要它了。
 *   · 工作区：fs-sandbox 的 cwd 是**部署级默认**，而工具层真正用的是
 *     `ctx.workingDirectory.ensure(agent)` 按会话解析的 cwd
 *     （tool-fs/lib/index.js:175）。会话的 cwd 来自 create 时的 meta.cwd，
 *     由 inprocTurn 按 req.cwd 传入（并用 cwdTag 前缀区分会话），
 *     所以换工作区不必重启引擎。
 */
function signatureOf(configs: AgentConfig[]): string {
  return JSON.stringify(
    configs.map((c) => [c.agentId, c.baseUrl, c.model, c.apiKey.slice(-4)]).sort(),
  )
}

/**
 * 这家网关认不认"思考 token 预算"这个独立字段？
 *
 * pi-ai 的自动探测默认 false（openai-completions.js:1299），因为不是所有
 * OpenAI 兼容网关都接受这个额外参数 —— 乱发会让对方报"未知参数"。
 *
 * 这里分两档：
 *   · **百炼/通义（qwen）默认开** —— 实测（2026-11-04，qwen-budget-cap-check.ts）
 *     thinking_budget 是**硬上限**：传 64 → 思考恰好 64 token，传 1024 → 443。
 *     而且它是百炼原生参数，不认的网关会直接报"未知参数"，不会静默忽略。
 *   · **其它网关默认不开**（deepseek / kimi / GLM）：它们用 reasoning_effort
 *     控制思考长度，没有独立的预算字段；乱发反而可能被拒。
 *     若某家网关确实支持，可用环境变量 AT_THINKING_BUDGET_GATEWAYS 打开
 *     （按 baseUrl 或模型名匹配，逗号分隔）。
 *
 * 智谱（GLM）**永远不要**开：实测 thinking_budget 被 GLM-5.3 接受但完全忽略
 * （0~1024 各种值都产生同样的 ~4000 token 思考），传了等于没传。
 */
function supportsThinkingTokenBudgetOf(baseUrl: string, model: string): boolean {
  const gate = String(process.env.AT_THINKING_BUDGET_GATEWAYS ?? '')
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
  const u = `${baseUrl} ${model}`.toLowerCase()
  if (gate.some((g) => u.includes(g))) return true
  // 百炼 / 通义原生支持 thinking_budget，且实测是硬上限 → 默认开
  if (u.includes('dashscope') || u.includes('qwen') || u.includes('aliyuncs') || u.includes('qianwen')) {
    return true
  }
  return false
}

/**
 * 思考预算用哪个字段名？
 *
 * pi-ai 支持三种：thinking_token_budget / thinking_budget / thinking_budget_tokens。
 * 阿里云百炼的 OpenAI 兼容端点认 **thinking_budget**（原生参数名），
 * 实测 thinking_token_budget 虽然不报错但**完全不生效**
 * （传 512 与不传，思考长度一样）。
 */
function thinkingBudgetFieldOf(baseUrl: string, model: string): string {
  const u = `${baseUrl} ${model}`.toLowerCase()
  if (u.includes('dashscope') || u.includes('qwen') || u.includes('aliyuncs') || u.includes('qianwen')) {
    return 'thinking_budget'
  }
  return 'thinking_token_budget'
}

/**
 * 各档位的思考 token 预算。
 *
 * 为什么需要：pi-ai 的注释写得很直白 —— *"Reasoning and the answer share
 * max_tokens here, so an uncapped reasoning phase can consume the whole
 * response and leave no answer and no tool call."*
 * 也就是说思考一旦变长，正文就被截断 → 判定"没有产出"→ 走重试轮 → 反而更慢。
 *
 * 这里是"思考最多能花多少"，不是"总共能输出多少"。剩下的额度留给正文，
 * pi-ai 的 clampThinkingBudgetToAnswerRoom 还会再按 maxTokens 收敛一次。
 */
const THINKING_BUDGETS: Record<string, number> = {
  minimal: 256,
  low: 512,
  medium: 1024,
  high: 2048,
}

/** 生成 profile + patch：每个 agent 一个 provider 条目，key 走独立环境变量 */
export function writeProfileAndPatch(configs: AgentConfig[], maxTokens: number, workspacePath: string): string {
  // 思考预算不能超过总预算的 1/2，否则正文没位置写
  const cap = Math.max(256, Math.floor(maxTokens / 2))
  const budgetOf = (level: string): number => Math.min(THINKING_BUDGETS[level] ?? 512, cap)
  const dir = join(HOME, 'profiles', 'inproc')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-profile-inproc',
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
      },
      null,
      2,
    ),
    'utf8',
  )
  const rootYml = join(dir, 'cordis.yml')
  if (!existsSync(rootYml)) writeFileSync(rootYml, '# in-process profile: base bundle only\n[]\n', 'utf8')

  const lines: string[] = []
  // 部署人设（覆盖 dsh-base 的 personaPrefix: ''）
  // dsh 默认只有一句 "You are an AI agent powered by DeepSeek Harness."，
  // 不写"编程助手"；但工具清单会让它自己往"编程助手"上猜。这里给一个中性人设。
  lines.push('- id: system-prompt')
  lines.push("  name: '@deepseek-ai/dsh-system-prompt'")
  lines.push('  config:')
  // ★ 人设只留一句中性的（2026-11-07）
  //   以前这里写的是"在团队里按身份卡干活、向负责人汇报"—— 把**团队角色**写进了
  //   系统提示，后果是群聊里成员也自称"负责人"、张口就汇报。
  //   团队身份应当由 AGENTS.md + 身份卡（工作区文件）提供，系统提示只说明"你是谁"。
  lines.push("    personaPrefix: '你是一个 AI 助手，用中文回答，简洁直接；不确定就直说，不要编造。'")
  lines.push('- id: llm-pi-ai')
  lines.push("  name: '@deepseek-ai/dsh-llm-pi-ai'")
  lines.push('  config:')
  lines.push('    providers:')
  for (const c of configs) {
    // key 走环境变量，避免写进磁盘
    process.env[`AT_KEY_${c.agentId}`] = c.apiKey
    lines.push(`      p_${c.agentId}:`)
    lines.push('        api: openai-completions')
    lines.push(`        apiKeyEnv: AT_KEY_${c.agentId}`)
    // 这个成员用哪一档思考。
    // 'off' = 关掉思维链；'' = 跟随模型默认；其余是 low/medium/high。
    // 注意：原来这里把 'off' 也当成 'low'，用户想关思维链却关不掉。
    //
    // 关思维链的实现：整个 model 声明 `reasoningEfforts: false`。
    // 不能靠 route 级 `reasoning: off` —— 那一档在模型支持集里不存在，
    // resolveReasoningLevel 会直接抛 UNSUPPORTED_REASONING_EFFORT。
    const offThinking = String(c.thinking ?? '').trim() === 'off'
    // GLM-5.3 特殊：思考强制开启（关不掉），且 reasoning_effort 只认
    // low / high / max 三档。route 级与 model 级都要按它翻译，两边必须一致。
    const isGlm53 = /glm-?5\.3/i.test(c.model) || /glm-?5\.3/i.test(c.baseUrl)
    {
      const raw = String(c.thinking ?? '').trim()
      const lvl = offThinking ? 'off' : ['low', 'medium', 'high'].includes(raw) ? raw : 'low'
      // 关思维链的成员：模型声明了 reasoningEfforts: false（model.reasoning=false），
      // 此时 route 级再写 reasoning 会让 resolveReasoningLevel 抛
      // UNSUPPORTED_REASONING_EFFORT（effort='off' 不在支持集里）——
      // 所以干脆不写这个字段，走"跟随模型默认"。
      //
      // GLM-5.3 例外：它思考强制开启，关不掉。此时改成声明 low/high/max 三档
      // （见下），route 级给最轻的 low —— 至少别按智谱默认的 max 跑。
      if (offThinking) {
        if (isGlm53) lines.push(`        reasoning: low`)
      } else {
        // 走共享翻译，保证与运行时 reasoningEffort 完全一致
        lines.push(`        reasoning: ${wireThinkingLevel(c.baseUrl, c.model, lvl)}`)
      }
      // 让 pi-ai 用这家网关认的写法发"思考档位"（deepseek/zai/qwen/openai…）
      lines.push('        compat:')
      lines.push(`          thinkingFormat: ${thinkingFormatOf(c.baseUrl, c.model)}`)
      // 显式声明，避免被自动探测判成"不支持"而丢掉档位
      if (supportsReasoningEffortOf(c.baseUrl, c.model)) {
        lines.push('          supportsReasoningEffort: true')
      }
      // ── system role 强制回退（关键修复）──
      //
      // pi-ai 的 detectCompat 对"不认识的网关"走默认值：
      //   supportsDeveloperRole = !isNonStandard && !isOpenRouter
      // 而 isNonStandard 只包含 zai / moonshot / deepseek / together 这几家。
      // Qwen 用的 maas.qianwenaiapi.com 不在其中 → 被判成"标准 OpenAI" →
      // detectCompat 认定它支持 developer role →
      // openai-completions.js:905 把 system 消息改成 role:"developer" 发出去。
      //
      // 实测（2026-11-04，backend-ts/gateway-compat-probe.ts）：
      //   POST https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions
      //   → 400 {"code":"invalid_parameter_error",
      //           "message":"developer is not one of ['system','assistant','user','tool','function']"}
      //
      // 后果：**Qwen 每次调用都被网关拒绝** → 引擎判"模型没有产出任何内容" →
      // 走重试轮 → 成员永远交不出活（实测 inprocTurn 返回 ok=false）。
      //
      // 修法：显式声明 supportsDeveloperRole: false，
      // 让 pi-ai 保持 role:"system"（国产 OpenAI 兼容网关都只认 system）。
      // 对 deepseek / zai / moonshot 是冗余的（它们本来就判 false），
      // 但显式写出来能挡住 pi-ai 未来改动默认值带来的回归。
      if (needsSystemRoleOnly(c.baseUrl, c.model)) {
        lines.push('          supportsDeveloperRole: false')
      }
      // ── 百炼（Qwen）：用 thinking_budget 而不是 reasoning_effort ──
      //
      // 实测（2026-11-04，backend-ts/qwen-budget-cap-check.ts）：
      //   · thinking_budget 是**硬上限**：传 64 → 思考恰好 64 token；传 1024 → 443。
      //   · reasoning_effort 不可靠：low 给 393 token、medium 给 220（非单调），
      //     且 effort=high 时思考吃光全部 4096 额度 → **正文 0 字** →
      //     引擎判"模型没有产出任何内容"→ 走重试轮 → 更慢更贵。
      //   · 两者**不能同时发**：网关直接 400
      //     "'reasoning_effort' and 'thinking_budget' cannot be set simultaneously"
      //
      // 所以 Qwen 这条路必须：
      //   ① 关掉 supportsReasoningEffort → 不发 reasoning_effort
      //   ② 开 supportsThinkingTokenBudget + thinking_budget → 给思考封顶
      //   ③ 改用 max_tokens 字段 → 正文额度不被思考挤掉
      //      （pi-ai 默认给非 zai/deepseek/moonshot 网关发 max_completion_tokens，
      //        实测 Qwen 对它是"思考+正文合计"上限，对 max_tokens 才是纯正文上限）
      if (isQwenCompat(c.baseUrl, c.model)) {
        lines.push('          supportsReasoningEffort: false')
        lines.push('          supportsThinkingTokenBudget: true')
        lines.push("          thinkingTokenBudgetField: 'thinking_budget'")
        lines.push('          maxTokensField: max_tokens')
      }
      // 思考预算字段：pi-ai 的自动探测默认 false（openai-completions.js:1299），
      // 因为不是所有网关都认这个字段。认的网关（支持 thinking_token_budget）
      // 显式打开，就能把思考限制在固定额度内，不至于吃光正文的位置。
      //
      // 智谱（GLM）**不要**开：实测 thinking_budget 被 GLM-5.3 接受但完全忽略
      // （0~1024 各种值都产生同样的 ~101 reasoning token），
      // 传了等于没传，还可能因非正整数直接 400。GLM 的思考长度只能靠
      // reasoning_effort 档位控制（low/high）。
      if (!isGlm53 && !isQwenCompat(c.baseUrl, c.model) && supportsThinkingTokenBudgetOf(c.baseUrl, c.model)) {
        lines.push('          supportsThinkingTokenBudget: true')
        lines.push(`          thinkingTokenBudgetField: '${thinkingBudgetFieldOf(c.baseUrl, c.model)}'`)
      }
    }
    if (c.baseUrl.trim()) lines.push(`        baseURL: '${c.baseUrl.replace(/'/g, '')}'`)
    // 思考单独限额：思考与正文共享 max_tokens，思考吃光额度 → 正文被截断 →
    // 触发"没有产出"→ 走重试轮 → 反而更慢。给思考设一个上限，剩余额度留给正文。
    // clampThinkingBudgetToAnswerRoom 会再按 maxTokens 收敛，保证正文有位置。
    // 注意：thinkingBudgets 是 route 级字段（与 reasoning / compat 同级）。
    lines.push('        thinkingBudgets:')
    lines.push(`          minimal: ${budgetOf('minimal')}`)
    lines.push(`          low: ${budgetOf('low')}`)
    lines.push(`          medium: ${budgetOf('medium')}`)
    lines.push(`          high: ${budgetOf('high')}`)
    lines.push('        models:')
    lines.push(`          - id: '${c.model.replace(/'/g, '')}'`)
    // 真实窗口（2026-11-07）：以前写死 262144，压缩阈值被顶到 13 万 token
    const ctxWin =
      Number((c as unknown as { contextWindow?: number }).contextWindow) > 0
        ? Math.round(Number((c as unknown as { contextWindow?: number }).contextWindow))
        : 131072
    lines.push(`            contextWindow: ${ctxWin}`)
    // 这是"模型的默认输出上限"，真正生效的预算走请求级的
    // AgentOptions.maxTokens（见 inprocTurn 里的 agentOptions.maxTokens），
    // llm/src/index.ts:918 的 `config.maxTokens ?? info.defaultMaxTokens`
    // 会优先用请求级的值。
    // 这里给一个宽松的默认值：万一某条路径没传请求级预算，
    // 也不至于因为默认 4096 太紧而把长文档截断。
    if (maxTokens > 0) lines.push(`            maxTokens: ${Math.max(maxTokens, 16384)}`)
    // 思考等级：low / medium / high
    // 声明这三档及其线上写法（OpenAI 兼容协议就是 reasoning_effort 的三个值），
    // 再用路由级 reasoning 选定本次用哪一档 —— 模型据此产生"短/中/长"的思维链
    //
    // 缩进必须与 contextWindow / maxTokens 同列（model 条目的键都在 12 空格），
    // 否则 YAML 解析会报 "bad indentation of a mapping entry"，整个引擎起不来。
    //
    // 注意：**不要声明 off**。实测（probe-combo）：
    //   · 声明 `off: none` → clampThinkingLevel 会把 low 也降级成 off，
    //     结果请求里是 thinking:{type:'disabled'}，档位形同虚设；
    //   · 不声明 → low/medium/high 都正常下发 reasoning_effort。
    // 关思维链走另一条路：整个 model 声明 reasoningEfforts: false（见下）。
    //
    // ── GLM-5.3 的特殊处理 ──
    // 智谱 GLM-5.3 起**思考强制开启**，thinking.type 不再支持 disabled，
    // 且 reasoning_effort 只认 low / high / max 三档（默认 max）。
    // 我们的内部档位是 low/medium/high，直接透传 medium 会被智谱拒。
    // 这里按官方档位表翻译：
    //   low → low（轻量）  medium → high（增强）  high → max（深度）
    // 同时把 route 级 reasoning 也换成翻译后的值，两边必须一致，
    // 否则 route 默认档与请求档位会打架。
    if (offThinking) {
      if (isGlm53) {
        // GLM-5.3 关不掉思考：声明支持档位 + 最轻的一档，
        // 至少别让它按默认的 max 跑。
        lines.push('            reasoningEfforts:')
        lines.push('              low: low')
        lines.push('              high: high')
        lines.push('              max: max')
      } else {
        lines.push('            reasoningEfforts: false')
      }
    } else {
      lines.push('            reasoningEfforts:')
      if (isGlm53) {
        lines.push('              low: low')
        lines.push('              high: high')
        lines.push('              max: max')
      } else {
        lines.push('              low: low')
        lines.push('              medium: medium')
        lines.push('              high: high')
      }
    }  }
  // 成员真正干活的根目录（fs-local 的 cwd 默认是 process.cwd()，必须显式指到工作区）
  const wsDir = workspacePath.replace(/\\/g, '/').replace(/'/g, '')
  // ★ 常驻终端 + 持久 shell（2026-11-08 用户要求）
  //   普通 shell 工具一次调用结束就杀进程，dev server 起不来、起来了也马上死。
  //   这两个插件提供：terminals 服务（PTY）+ 模型可用的持久 shell 工具。
  lines.push('- id: terminal')
  lines.push("  name: '@deepseek-ai/dsh-terminal'")
  lines.push('- id: terminal-bash')
  lines.push("  name: '@deepseek-ai/dsh-terminal-bash'")
  lines.push('- id: tool-pwsh-persistent')
  lines.push("  name: '@deepseek-ai/dsh-tool-pwsh-persistent'")
  lines.push('  config:')
  // ★ 2026-11-20：900000（15 分钟）太长了。实测 kimi 跑测试时 `mvn spring-boot:run`
  //   前台阻塞，一次 pwsh 调用挂满 916 秒，期间界面只显示"正在调用工具…静默 Ns"，
  //   既不报错也不重试，看起来就是"卡住"。压到 240s：正常的 install/compile/测试
  //   （实测 87s 编译、2~3 分钟单测）够用，起服务这种挂住的命令 4 分钟必被掐断，
  //   模型会收到超时错误，从而改用后台方式重试，而不是无限等。
  //   参考 stallguard 的 --stall-timeout 思路：宁可有界失败，也不要无界挂起。
  lines.push('    timeoutMs: 240000')
  lines.push('    maxOutputChars: 16000')

  lines.push('- id: fs-sandbox')
  lines.push("  name: '@deepseek-ai/dsh-fs-sandbox'")
  lines.push('  config:')
  lines.push(`    cwd: '${wsDir}'`)
  // ★ 委派工具**不再全局挂**（2026-11-04）
  //
  // 以前在这里挂一个全局 MCP 实例，所有成员共用它。问题是**它没有身份**：
  //   env 里只有端口和主机，没有"我是谁"、"这是哪个组"。
  //   而看板认领、信箱发消息都要记是谁做的 —— 全局实例下这件事根本做不到。
  //
  // 现在改成**每个 agent 挂自己的实例**（见 inprocTurn 里的 setup 钩子）：
  //   · env 带上这个 agent 的 AT_GID / AT_AGENT_NAME
  //   · harness 的 scope 分层保证每个 agent 只看到自己那一份
  //     （同名 serverName 在不同 scope 下不冲突；工具层是"近者覆盖远者"）
  //
  // 保留全局实例反而有害：它会跟 per-agent 实例抢同一个 serverName
  // （serverName 的唯一性是 scope 维度的，global scope 也会被算进去）。
  // 所以这里彻底不挂。
  const first = configs[0]

  // ★ 2026-11-22 浏览器能力：直接用 DSH 官方的 provider，不自研
  //
  //   背景：成员写完前端只能靠 HTTP 状态码判断"页面能不能用"，
  //   接口 200 但页面白屏 / 报错 / 空壳，探针看不出来，用户拿到的就是坏页面。
  //
  //   DSH 的做法（读 vendor/deepseek-harness 源码确认）：
  //     · packages/browser-use/browser-use           —— 只是个注册表（register/unregister），
  //                                                     README 明确写 "adds no tools or browser operations"
  //     · packages/experimental/browser-use-*-mcp    —— 真正的 provider，通过 MCP 驱动浏览器
  //     · 全部是 experimental、base bundle 里默认不挂
  //   Release/dsh-runtime 里这些包 + @playwright/mcp 都已经装好了，只差在 patch 里挂两行。
  //
  //   开关：AT_BROWSER=1 才挂。默认关 —— provider 加载失败会让整个引擎 boot 失败
  //   （inproc 挂了就退回子进程通道，每轮慢 5 秒以上），这个代价不该默认承担。
  //   浏览器可执行文件默认找系统 Edge/Chrome，避免再下一个 130MB 的 Chromium。
  if (process.env.AT_BROWSER === '1') {
    const browserExe = (() => {
      const explicit = String(process.env.AT_BROWSER_EXE ?? '').trim()
      if (explicit) return explicit
      const cands = [
        `${process.env['ProgramFiles'] ?? 'C:/Program Files'}/Google/Chrome/Application/chrome.exe`,
        `${process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)'}/Google/Chrome/Application/chrome.exe`,
        `${process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)'}/Microsoft/Edge/Application/msedge.exe`,
        `${process.env['ProgramFiles'] ?? 'C:/Program Files'}/Microsoft/Edge/Application/msedge.exe`,
      ]
      return cands.find((p) => existsSync(p)) ?? ''
    })()
    lines.push('- id: browser-use')
    lines.push("  name: '@deepseek-ai/dsh-browser-use'")
    lines.push('- id: browser-playwright-mcp')
    lines.push("  name: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'")
    lines.push('  config:')
    lines.push('    mode: launch')
    lines.push('    headless: true')
    if (browserExe) {
      // YAML 里用正斜杠；路径里的单引号会破坏标量，去掉
      lines.push(`    executablePath: '${browserExe.replace(/\\/g, '/').replace(/'/g, '')}'`)
    }
    lines.push('')
  }

  // ★ 2026-11-22 持久 shell：用 DSH 官方的 tool-bash-persistent 替换我们自研的
  //    terminals.ts PTY（"都抄了"四项的第 ④ 项）。
  //
  //    tool-bash-persistent 给每个 agent 一个隔离 shell：cwd / 环境变量 /
  //    后台任务跨调用保留 —— 正好是成员"连着跑多条命令"的场景。
  //    （等价物是 App 自研的 terminal_open/send/read，那两个还会把
  //    命令输出缓冲延迟，见 own/shell.ts 的实测注释。）
  //
  //    挂载前提（读它的 README 确认）：
  //      · 需要 PTY 后端 dsh-terminal + dsh-terminal-bash（vendor 的包内
  //        node_modules 已含 pnpm 链接，不用另拷）
  //      · 它注册的工具名也叫 `bash`，和 base bundle 的 tool-bash 冲突
  //        （README：choose one）—— 所以先把一次性 tool-bash 禁用。
  //
  //    开关：AT_PERSISTENT_SHELL=0 可关掉。
  //    ★ 2026-11-22 改成**默认开启**：已在真实任务里验证挂载成功
  //      （[inproc] engine ready … + 成员正常跑通工作模式），
  //      持久 shell 是成员"连着跑多条命令"的基础，默认关等于自断手脚。
  //      真出问题（boot 失败回退子进程）用 AT_PERSISTENT_SHELL=0 关掉即可。
  if (process.env.AT_PERSISTENT_SHELL !== '0') {
    lines.push('- id: tool-bash')
    lines.push('  disabled: true')
    lines.push('- id: terminal')
    lines.push("  name: '@deepseek-ai/dsh-terminal'")
    lines.push('- id: terminal-bash')
    lines.push("  name: '@deepseek-ai/dsh-terminal-bash'")
    lines.push('- id: tool-bash-persistent')
    lines.push("  name: '@deepseek-ai/dsh-tool-bash-persistent'")
    lines.push('  config:')
    lines.push('    timeoutMs: 180000')
    lines.push('')
  }

  lines.push('- id: agent-default-model')
  lines.push("  name: '@deepseek-ai/dsh-agent-default-model'")
  lines.push('  config:')
  lines.push(`    provider: p_${first.agentId}`)
  lines.push(`    model: '${first.model.replace(/'/g, '')}'`)
  lines.push('')

  const patch = join(ROOT, 'Release', 'data', 'dsh-ts', `inproc-${process.pid}.yml`)
  mkdirSync(dirname(patch), { recursive: true })
  writeFileSync(patch, lines.join('\n'), 'utf8')
  pruneOldPatches(dirname(patch), 8)
  return patch
}

/**
 * 清掉旧的 profile patch 文件，只留最近 N 个。
 *
 * 为什么需要：文件名带 pid，**每次后端重启就多一个**，实测能积到几千个
 * （2026-11-22 清过 5,994 个）。这个目录没有任何人读旧文件，
 * 留着只是让 dsh-ts 无限膨胀、拖慢启动时的目录扫描。
 */
function pruneOldPatches(dir: string, keep: number): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.startsWith('inproc-') && f.endsWith('.yml'))
      .map((f) => {
        const p = join(dir, f)
        let mtime = 0
        try {
          mtime = statSync(p).mtimeMs
        } catch {
          /* ignore */
        }
        return { f, p, mtime }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const x of files.slice(keep)) {
      try {
        rmSync(x.p, { force: true })
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* 清理失败不影响主流程 */
  }
}

/** boot 一次；配置没变就复用 */

/** 每个网关的"思考"参数写法不同：pi-ai 用 thinkingFormat 选对应协议 */
function thinkingFormatOf(baseUrl: string, model: string): string {
  const u = `${baseUrl} ${model}`.toLowerCase()
  if (u.includes('deepseek')) return 'deepseek'
  if (u.includes('bigmodel') || u.includes('zhipu') || u.includes('z.ai') || u.includes('glm')) return 'zai'
  if (u.includes('dashscope') || u.includes('qwen') || u.includes('aliyuncs')) return 'qwen'
  if (u.includes('openrouter')) return 'openrouter'
  if (u.includes('moonshot') || u.includes('kimi')) return 'openai'
  return 'openai'
}

/**
 * 把我们的内部思考档位翻译成这个网关真正认的线上取值。
 *
 * 我们的档位是 low / medium / high，但不同网关支持的集合不一样：
 *   · GLM-5.3：思考强制开启，且只认 low / high / max（默认 max）。
 *     直接透传 medium 会被智谱拒；high 也得换成 max。
 *     映射：low→low、medium→high、high→max。
 *   · 其它网关：low/medium/high 一一对应。
 *
 * ⚠️ GLM-5.3 的 `max` 档必须避开（2026-11-04 实测）：
 *   reasoning_effort=max + max_tokens=4096 → 思考吃掉 4079 token，
 *   **正文 0 字** → 引擎判"模型没有产出任何内容"→ 走重试轮 → 反而更慢。
 *   `high` 档只花 30~80 token 思考，正文正常产出。
 *   而 GLM 的 thinking_budget / thinking_token_budget 都被它**完全忽略**
 *   （传 512 照样产生 4057 token 思考），所以没有"给思考封顶"这条路。
 *   → 结论：内部 high 映射到 GLM 的 `high`，而不是 `max`。
 *
 * 这个函数同时用在两处，必须保持一致：
 *   ① 生成引擎配置时的 route 级 `reasoning:` 与 model 级 `reasoningEfforts:`
 *   ② 运行时传给 agentOptions.reasoningEffort 的档位
 * 两边不一致的话，请求档位会跟模型声明的支持集对不上，
 * resolveReasoningLevel 会抛 UNSUPPORTED_REASONING_EFFORT。
 */
export function wireThinkingLevel(baseUrl: string, model: string, thinking: string | undefined): string {
  const raw = String(thinking ?? 'low').trim()
  const isGlm53 = /glm-?5\.3/i.test(model) || /glm-?5\.3/i.test(baseUrl)
  if (raw === 'off') {
    // GLM-5.3 关不掉思考，退到最轻的一档；其它网关用 'off'（不产生思维链）。
    return isGlm53 ? 'low' : 'off'
  }
  const lvl = ['low', 'medium', 'high'].includes(raw) ? raw : 'low'
  if (!isGlm53) return lvl
  // GLM-5.3：low→low、medium→high、high→high。
  // 不用 max —— 它会把输出额度全吃光导致正文为空（见上方注释）。
  return ({ low: 'low', medium: 'high', high: 'high' } as Record<string, string>)[lvl] ?? 'low'
}

/**
 * 这是不是百炼（通义）那条线？
 *
 * 实测 maas.qianwenaiapi.com 这类网关有两个特殊之处：
 *   ① 不认 `role: "developer"`（只认 system）→ 见 needsSystemRoleOnly
 *   ② `thinking_budget` 与 `reasoning_effort` **不能同时发**（400），
 *      而 thinking_budget 才是硬上限 → 见 writeProfileAndPatch 里的处理
 */
function isQwenCompat(baseUrl: string, model: string): boolean {
  const u = `${baseUrl} ${model}`.toLowerCase()
  return (
    u.includes('dashscope') ||
    u.includes('qwen') ||
    u.includes('aliyuncs') ||
    u.includes('qianwen') ||
    u.includes('tongyi')
  )
}

/**
 * 这家网关认不认 `developer` 这个 role？
 *
 * pi-ai 的 detectCompat（openai-completions.js:1274）对不认识的网关
 * 走默认值 `supportsDeveloperRole = !isNonStandard && !isOpenRouter`。
 * isNonStandard 只覆盖 zai / moonshot / deepseek / together / ant-ling /
 * nvidia / cerebras / xai / chutes 这一串，**不包括**百炼（dashscope）
 * 和它的第三方兼容网关（maas.qianwenaiapi.com）。
 *
 * 于是千问被当成"标准 OpenAI"，openai-completions.js:905 把 system 消息
 * 改写成 role:"developer" 发出去 —— 而国产网关只认 system，直接 400：
 *   "developer is not one of ['system','assistant','user','tool','function']"
 *
 * 实测结论（2026-11-04，见 backend-ts/gateway-compat-probe.ts）：
 *   · maas.qianwenaiapi.com  → 400（拒绝 developer）
 *   · open.bigmodel.cn（GLM） → 200（接受 developer，但 pi-ai 本来就发 system）
 *   · api.deepseek.com        → 200
 *   · api.moonshot.cn         → 200
 *
 * 这里返回 true 的意思是"必须用 system role"。策略是**默认都用 system**：
 * OpenAI 官方的 developer role 只是省 token 的优化，不是必需；
 * 而误发 developer 的代价是整个成员完全不可用。两害相权取轻。
 */
function needsSystemRoleOnly(baseUrl: string, model: string): boolean {
  const u = `${baseUrl} ${model}`.toLowerCase()
  // 只有 OpenAI 官方 API 明确支持 developer role，其余一律用 system。
  if (u.includes('api.openai.com')) return false
  return true
}

/**
 * 这家网关认不认 OpenAI 标准的 `reasoning_effort` 字段？
 *
 * pi-ai 的自动探测（openai-completions.js:1275）把 moonshot / zai 判成
 * "不支持"，于是走 openai 分支时档位会被静默丢掉。
 * 但实测：moonshot 的 kimi-k2.7-code 是认 reasoning_effort 的
 * （zi / qwen / deepseek 分支本身就发这个字段）。
 *
 * 显式声明可以覆盖自动探测（getCompat 的 `??` 语义），把"靠巧合生效"
 * 变成"确定生效"。这里只对实测确认过的网关打开。
 */
function supportsReasoningEffortOf(baseUrl: string, model: string): boolean {
  const u = `${baseUrl} ${model}`.toLowerCase()
  // moonshot(kimi)：实测接受 reasoning_effort
  if (u.includes('moonshot') || u.includes('kimi')) return true
  // 智谱（GLM）：**必须显式打开**。
  //
  // pi-ai 的 zai 分支（openai-completions.js:627）长这样：
  //   if (compat.thinkingFormat === 'zai' && model.reasoning) {
  //     params.thinking = { type:'enabled', clear_thinking:false }
  //     if (options?.reasoningEffort && compat.supportsReasoningEffort) {
  //       params.reasoning_effort = ...
  //     }
  //   }
  // 注意 reasoning_effort 那一行是**有条件的** —— 条件里的
  // compat.supportsReasoningEffort 来自 detectCompat，而 detectCompat
  // 把 zai 判成了 false（`!isGrok && !isZai && ...`）。
  // 于是这个分支永远走不到：请求里只有 thinking:{type:'enabled'}，
  // **没有 reasoning_effort**。
  //
  // 智谱的默认值是 max（GLM-5.3 起思考强制开启、无法关闭），
  // 所以用户把档位设成 low，实际跑的一直是 max —— 这就是 GLM
  // 特别烧钱的直接原因：思考量按 max 计价（output $4.4/M）。
  //
  // 官方文档确认 GLM-5.2 及以上支持 reasoning_effort，
  // 且 GLM-5.3 支持 low / high / max 三档。
  if (u.includes('bigmodel') || u.includes('zhipu') || u.includes('z.ai') || u.includes('glm')) return true
  // zai / qwen / deepseek 走各自专属分支，不靠这个字段
  return false
}

/**
 * 当前正在跑的 turn 数。
 *
 * ★ 为什么需要它（2026-11-04 实测踩到的坑）：
 *   引擎签名包含每个成员的网关地址/模型/key，
 *   所以**任何一个成员的配置一变，签名就变 → 整个引擎被重启**。
 *
 *   以前 ensureBooted 是直接 release 旧实例、重新 boot —— 不管当前有没有
 *   正在跑的会话。结果：任务图跑到一半，另一个调用带着不同签名进来，
 *   引擎当场被踢，正在跑的那个会话踩在已释放的 native 资源上 →
 *   **进程直接崩**（Windows 上 exit code 0xC0000409 STATUS_STACK_BUFFER_OVERRUN）。
 *
 *   这跟"工作团队一定要重头干到尾"是直接冲突的：
 *   活干到一半进程没了 = 什么都没留下。
 *
 *   所以：重启引擎前，先等正在跑的轮次跑完。
 */
let activeTurns = 0

/**
 * 引擎启动的**串行锁**。
 *
 * ★ 为什么必须有它（2026-11-04 实测踩到的坑）：
 *   后端启动时会 prewarm（预热所有成员并 boot 引擎），
 *   而用户的第一条消息往往**同时**到来 —— 两条路径都会发现"引擎还没起"，
 *   于是**同时 boot 两个 harness 实例**。
 *
 *   两个 harness 同时跑 → native 资源互相踩 → **进程直接崩**
 *   （Windows 上 exit code 0xC0000409 STATUS_STACK_BUFFER_OVERRUN）。
 *
 *   现象很有迷惑性：功能看起来全对（多级换人成功了、聊天记录也对），
 *   但进程在几十秒后就没了 —— 干活干到一半全白干。
 *
 *   所以：boot 必须串行化。
 */
let bootLock: Promise<void> = Promise.resolve()

/** 等所有正在跑的轮次结束（超时放弃，避免死等） */
async function waitTurnsIdle(timeoutMs = 180000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (activeTurns > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
  }
  if (activeTurns > 0) {
    console.warn(`[inproc] 仍有 ${activeTurns} 个轮次在跑，重启引擎已超时，继续强制重启`)
  }
}

export async function ensureBooted(configs: AgentConfig[], maxTokens = 16384, workspacePath = process.cwd()): Promise<void> {
  if (configs.length === 0) throw new Error('没有可用的 agent 配置')
  const sig = signatureOf(configs)
  if (booted && booted.signature === sig) return

  // ★ 排队：同一时刻只允许一个 boot 在跑（见 bootLock 的说明）
  const prev = bootLock
  let unlock!: () => void
  bootLock = new Promise<void>((r) => {
    unlock = r
  })
  try {
    // 等前一个 boot 跑完。放在 try 里面，
    // 这样即使等待期间出问题，finally 里的 unlock 也一定会执行，
    // 不会把整条 boot 队列卡死（卡死 = 引擎再也起不来）。
    await prev
    // 排队的这段时间里，可能已经有别人把引擎准备好了
    if (booted && booted.signature === sig) return
    if (booting) {
      // 上一次 boot 失败时这里会拿到一个 rejected promise。
      // 用 catch 兜住 → 失败不算数，继续往下重新 boot（引擎必须能重试）。
      const b = await booting.catch(() => null)
      if (b && b.signature === sig) return
    }

  booting = (async (): Promise<Booted> => {
    // ★ 先等正在跑的轮次结束，再动引擎。
    //   不等的话，任务图跑到一半被另一个调用把引擎踢掉 →
    //   正在跑的会话踩在已释放的 native 资源上 → 整个进程崩（0xC0000409）。
    await waitTurnsIdle()
    if (booted) {
      try {
        await booted.release()
      } catch {
        /* 旧实例释放失败不影响新实例 */
      }
      booted = null
      liveAgents.clear()
    }
    process.env.DSH_HOME = HOME
    process.env.TMP = join(HOME, 'tmp')
    process.env.TEMP = process.env.TMP
    mkdirSync(process.env.TMP, { recursive: true })
    // 兜底：清掉上一次被强杀留下的凭据锁
    clearStaleLocks(HOME)

    const patch = writeProfileAndPatch(configs, maxTokens, workspacePath)
    const { loadLayeredEnv } = (await import(
      pathToFileURL(join(VENDOR, 'packages/boot/app-boot/lib/index.js')).href
    )) as { loadLayeredEnv: (n: string) => unknown }
    const { runProfile } = (await import(
      pathToFileURL(join(VENDOR, 'apps/cli/lib/profile-boot.js')).href
    )) as {
      runProfile: (o: Record<string, unknown>) => Promise<{ ctx: any; shutdown?: { dispose?: () => Promise<void> } }>
    }

    const started = Date.now()
    const { ctx, shutdown } = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'inproc',
      patchFiles: [patch],
      args: [],
    })
    const providerOf = new Map(configs.map((c) => [c.agentId, { provider: `p_${c.agentId}`, model: c.model }]))
    console.log(`[inproc] engine ready in ${Date.now() - started}ms (${configs.length} providers)`)
    installRiskyToolGuard(ctx)
    installServiceCommandGuard(ctx)
    installReadOnlyGuard(ctx)
    installPlanReviewAnswerer(ctx)
    return {
      signature: sig,
      ctx,
      agents: ctx.get('agents'),
      sessions: ctx.get('sessions'),
      providerOf,
      bootedAt: Date.now(),
      release: async () => {
        try {
          await shutdown?.dispose?.()
        } catch {
          /* ignore */
        }
        try {
          await ctx?.fiber?.dispose?.()
        } catch {
          /* ignore */
        }
      },
    }
  })()

  // ★ 用局部变量接住自己的 boot 结果：
  //   共享的 `booting` 可能被并发的另一个调用改掉，
  //   直接 `booted = await booting` 会拿到**别人的实例**（签名对不上，状态错乱）。
  const mine = booting
  try {
    booted = await mine
  } finally {
    // ★ boot 失败时也要把 booting 清掉：
    //   否则这里会留下一个 rejected promise，下一次调用 `await booting`
    //   会直接抛同样的错 —— 引擎再也起不来了（等于团队彻底停摆）。
    if (booting === mine) booting = null
  }

  // 记住每个成员的思考档位：inprocTurn 建 agent 时要按它传 reasoningEffort
  for (const c of configs) {
    thinkingOf.set(c.agentId, wireThinkingLevel(c.baseUrl, c.model, c.thinking))
  }

  // token 级增量：全局订阅一次，按 sessionId 分发
  booted!.ctx.on('agent/assistant-stream', (payload: { agent: any; frame: Record<string, any> }) => {
    const sid = String(payload?.agent?.session?.id ?? '')
    const h = streamHandlers.get(sid)
    const hr = reasoningHandlers.get(sid)
    const hl = liveWriteHandlers.get(sid)
    if (!h && !hr && !hl) return
    const frame = payload.frame
    // ★ 诊断（AT_INPROC_DEBUG=1）：把每帧的类型记下来
    //    GLM 在 inproc 下"没有产出"就是靠这个查出帧类型对不上
    if (process.env.AT_INPROC_DEBUG) {
      try {
        const dir = 'D:/AAAA------workspace/DeepSeek--space/Agent teams/Release/data'
        const line =
          `${new Date().toISOString()} frame=${String(frame?.type)} ` +
          `chunk=${String(frame?.chunk?.type)} ` +
          `keys=${frame?.chunk ? Object.keys(frame.chunk).join(',') : ''} ` +
          `textLen=${String(frame?.chunk?.text ?? '').length} sid=${sid}\n`
        require('node:fs').appendFileSync(`${dir}/inproc-debug.log`, line)
      } catch {
        /* 诊断失败不影响主流程 */
      }
    }
    if (frame?.type !== 'chunk') return
    const chunk = frame.chunk
    if (!chunk) return
    if (chunk.type === 'text-delta' && chunk.text) {
      h?.(String(chunk.text))
    } else if ((chunk.type === 'reasoning-delta' || chunk.type === 'reasoning-text-delta') && chunk.text) {
      // 思考增量：只用来刷新"有进展"，同时也回调给调用方
      hr?.(String(chunk.text))
    } else if (chunk.type === 'tool-call-delta') {
      // 工具参数增量：写文件的正文就藏在这里，逐段到达
      // 这条链路是"代码区实时显示生成过程"的数据源
      hl?.({
        kind: 'delta',
        name: String(chunk.name ?? ''),
        id: String(chunk.id ?? ''),
        index: Number(chunk.index ?? -1),
        delta: String(chunk.argumentsDelta ?? ''),
      })
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
      // 工具调用结束：把最终内容冲一次，然后清掉累积状态
      hl?.({
        kind: 'end',
        name: String(chunk.block?.name ?? ''),
        id: String(chunk.block?.id ?? ''),
        index: Number(chunk.index ?? -1),
        delta: '',
      })
    }
  })
  // 工具事件（如果 core 发出来）
  booted!.ctx.on('session/event', (session: any, event: Record<string, any>) => {
    const sid = String(session?.id ?? '')
    const t = String(event?.type ?? '')
    // token 用量：每个 step 一条 assistant/message，带 usage
    if (t === 'assistant/message') {
      const u = (event?.data?.usage ?? {}) as Record<string, number>
      const inTok = Number(u.inputTokens ?? u.input ?? 0)
      const outTok = Number(u.outputTokens ?? u.output ?? 0)
      // 思维链 token：pi-ai 的 usage 里叫 reasoning（来自
      // completion_tokens_details.reasoning_tokens）。
      // 推理模型的思考按输出计费，单列出来才知道钱花在哪。
      const reasonTok = Number(u.reasoning ?? u.reasoningTokens ?? 0)
      if (inTok || outTok) {
        usageHandlers.get(sid)?.({ input: inTok, output: outTok, reasoning: reasonTok })
      }
    }
    // 上下文压缩（DSH compaction）：与工具无关，先单独分发
    if (t.startsWith('compaction/')) {
      compactHandlers.get(sid)?.({ type: t, data: event?.data })
    }
    const h = toolHandlers.get(sid)
    if (!h) return
    if (t === 'tool/call' || t === 'tool/call/start' || t === 'tool/result' || t === 'tool/end') {
      const data = (event?.data ?? {}) as Record<string, any>
      const name = String(data.name ?? data.tool ?? data.message?.source?.kind ?? 'tool')
      const callId = String(data.callId ?? data.id ?? '')
      const isResult = t.startsWith('tool/result') || t === 'tool/end'
      const okFlag = data.ok ?? data.success ?? (data.error ? false : undefined)
      const ms = Number(data.ms ?? data.durationMs ?? 0) || undefined
      h({
        name,
        phase: isResult ? 'result' : 'call',
        // 结果事件里没有工具名，就不要把整条 message 塞进 target（否则面板满屏 JSON）
        detail: isResult ? '' : JSON.stringify(data).slice(0, 160),
        callId,
        ok: typeof okFlag === 'boolean' ? okFlag : undefined,
        ms,
      })
    }
  })
  } finally {
    // ★ 释放队列：无论成功失败都要让下一个 boot 进来，
    //   否则一次异常就会把整条 boot 队列卡死。
    unlock()
  }
}

const usageHandlers = new Map<string, (u: { input: number; output: number; reasoning?: number }) => void>()
const streamHandlers = new Map<string, (t: string) => void>()
const reasoningHandlers = new Map<string, (t: string) => void>()
/** 压缩事件（DSH compaction）通知：sessionId → 回调 */
const compactHandlers = new Map<string, (e: { type: string; data?: any }) => void>()
const toolHandlers = new Map<string, (e: { name: string; phase: 'call' | 'result'; detail: string }) => void>()
/** 工具参数增量：写文件时逐段吐出正文，用于代码区实时显示 */
const liveWriteHandlers = new Map<
  string,
  (e: {
    kind: 'delta' | 'end'
    name: string
    id: string
    index: number
    delta: string
  }) => void
>()

/** 会话级：工具调用参数的累积状态（按 index 归并多个工具调用） */
interface ToolCallAccum {
  name: string
  id: string
  /** 累积的 JSON 字符串片段 */
  args: string
  /** 已经从 args 里解出来的文件路径 */
  path: string
  /** 已经吐给上层的正文长度（避免重复推送） */
  sent: number
  /** 增量解析状态：避免每次都从头重扫 args（O(N²) → O(N)） */
  scan: ContentScanState
  /** 增量判断"是不是写文件"的结果（字段名在正文前，找到就不会变） */
  found: { path: boolean; body: boolean }
}

const toolCallAccum = new Map<string, Map<number, ToolCallAccum>>()

/**
 * 判断这是不是"会写文件"的工具调用。
 *
 * 不只看工具名：OpenAI 协议里函数名可能晚于参数到达（甚至拿不到），
 * 所以以"参数里有路径 + 有全文正文字段"为准。
 *
 * 注意：只认 `content`（write 工具的完整文件内容）和 `file_text`
 * （str_replace_editor 的 create）。`edit` 的 new_string 只是替换片段，
 * 拿它当全文显示会误导用户，所以不纳入。
 */
function isWriteCall(name: string, args: string): boolean {
  if (name && WRITE_TOOLS.has(name) && name !== 'edit') return true
  const hasPath = /"(file_path|path)"\s*:/.test(args)
  const hasBody = /"(content|file_text)"\s*:/.test(args)
  return hasPath && hasBody
}

/**
 * 增量版的"是不是写文件"判断。
 *
 * isWriteCall 每次都要在全文上跑两条正则（实测 60KB 时 0.15ms），
 * 而工具参数是几百段增量到达的 → 累计几十毫秒的纯浪费。
 *
 * 关键洞察：这两个字段名都出现在正文**之前**（JSON 的 key 在 value 前面），
 * 所以一旦找到就再也不会变 —— 用一个布尔记住就够了。
 */
function isWriteCallIncremental(
  name: string,
  args: string,
  found: { path: boolean; body: boolean },
): boolean {
  if (name && WRITE_TOOLS.has(name) && name !== 'edit') return true
  if (!found.path) found.path = /"(file_path|path)"\s*:/.test(args)
  if (!found.body) found.body = /"(content|file_text)"\s*:/.test(args)
  return found.path && found.body
}

/** 这些工具会写文件：它们的参数里带正文，值得实时显示 */
const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'write_file', 'edit_file'])

/**
 * 从"半截的 JSON"里尽力解出文件路径。
 *
 * 工具参数是逐段到达的，`{"file_path":"D:/a/B.java","content":"...` 这种时候
 * JSON 还不合法，不能直接 parse。这里用正则扫出已出现的路径字符串，
 * 容忍后面还没写完。
 */
function extractPath(args: string): string {
  const m = args.match(/"(?:file_path|path)"\s*:\s*"((?:[^"\\]|\\.)*)/)
  if (!m) return ''
  try {
    return JSON.parse(`"${m[1]}"`) as string
  } catch {
    // 反斜杠转义还没写完：退一步手工反转义
    return m[1].replace(/\\(["\\/bfnrt])/g, '$1')
  }
}

/**
 * 从"半截的 JSON"里解出正文的已到达部分。
 *
 * 关键点：正文是 JSON 字符串，中间的 `\n` 是两个字符（反斜杠+n）。
 * 所以要按 JSON 字符串的规则扫：遇到 `\` 就跳过下一个字符（可能还没到），
 * 遇到未转义的 `"` 才算字符串结束。
 */
function extractContent(args: string): string {
  // 只取全文类字段：content（write）、file_text（str_replace_editor create）。
  // new_str / new_string 是替换片段，不代表文件全文，不能拿来显示。
  let key = args.indexOf('"content"')
  if (key < 0) key = args.indexOf('"file_text"')
  if (key < 0) return ''
  const colon = args.indexOf(':', key + 8)
  if (colon < 0) return ''
  const q = args.indexOf('"', colon + 1)
  if (q < 0) return ''
  // 从开引号后开始扫
  let out = ''
  let i = q + 1
  for (; i < args.length; i++) {
    const ch = args[i]
    if (ch === '\\') {
      // 转义序列：如果下一个字符还没到，就停在这里（这一段下次再补）
      if (i + 1 >= args.length) break
      const nx = args[i + 1]
      const map: Record<string, string> = {
        n: '\n',
        t: '\t',
        r: '\r',
        b: '\b',
        f: '\f',
        '"': '"',
        '\\': '\\',
        '/': '/',
      }
      if (nx === 'u') {
        const hex = args.slice(i + 2, i + 6)
        if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) break // \uXXXX 还没写全
        out += String.fromCharCode(parseInt(hex, 16))
        i += 5
        continue
      }
      out += map[nx] ?? nx
      i += 1
      continue
    }
    if (ch === '"') break // 字符串正常结束
    out += ch
  }
  return out
}

/**
 * 增量版正文解析：只扫"上次没扫过"的那一段。
 *
 * 为什么需要：
 *   extractContent 每次都从 args 开头重扫全文。写一个 60KB 的文件时，
 *   工具参数会被切成几百个增量到达，每次都重扫一遍 → 累计 O(N²)。
 *   实测 60KB 文件累计重扫 80ms —— 白白吃掉的时间。
 *
 * 做法：记住上次扫到的位置（args 里的下标）和已解码的正文，
 * 下次只从上次的位置继续扫。
 *
 * 转义被"劈成两半"（比如这一段以 `\` 结尾）的处理方式：
 * 遇到不完整的转义序列时，**一个字符都不消费**，把位置退回转义起点，
 * 下一段带着完整数据从那里重来。这样不用维护复杂的 pending 状态机，
 * 也不会出现 off-by-one。
 */
interface ContentScanState {
  /** 已经扫过的 args 长度（下次从这儿继续） */
  scanned: number
  /** 已经解码出的正文 */
  text: string
}

/** 增量解析正文：state 就地更新，返回当前已到达的完整正文 */
function extractContentIncremental(args: string, state: ContentScanState): string {
  // 正文还没出现（字段名或开引号没到）：什么都不做，等下一段
  if (state.scanned === 0 && !args.includes('"content"') && !args.includes('"file_text"')) {
    return state.text
  }
  // 首次：定位正文起点
  if (state.scanned === 0) {
    let key = args.indexOf('"content"')
    if (key < 0) key = args.indexOf('"file_text"')
    if (key < 0) return state.text
    const colon = args.indexOf(':', key + 8)
    if (colon < 0) return state.text
    const q = args.indexOf('"', colon + 1)
    if (q < 0) return state.text
    state.scanned = q + 1
  }

  const map: Record<string, string> = {
    n: '\n',
    t: '\t',
    r: '\r',
    b: '\b',
    f: '\f',
    '"': '"',
    '\\': '\\',
    '/': '/',
  }
  let out = state.text
  let i = state.scanned
  for (; i < args.length; i++) {
    const ch = args[i]
    if (ch === '\\') {
      // 转义符：后面必须还有内容才能判断
      if (i + 1 >= args.length) break // 段尾，等下一段
      const nx = args[i + 1]
      if (nx === 'u') {
        const hex = args.slice(i + 2, i + 6)
        if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) break // \uXXXX 没写全
        out += String.fromCharCode(parseInt(hex, 16))
        i += 5
        continue
      }
      out += map[nx] ?? nx
      i += 1
      continue
    }
    if (ch === '"') break // 字符串正常结束
    out += ch
  }
  state.text = out
  state.scanned = i
  return out
}

/**
 * 每个成员的思考档位（'off' | 'low' | 'medium' | 'high' | ''）。
 * 由 ensureBooted 写 patch 时从 configs 收进来。
 */
const thinkingOf = new Map<string, string>()

/** 取该成员的思考档位；没登记就跟随 route 默认 */
function thinkingEffortOf(agentId: string): string {
  return thinkingOf.get(agentId) ?? 'low'
}

/**
 * 档位标签：拼进 sessionId，让"档位变了"等价于"换会话"。
 * agent 的 model selection 在 create 时就定死了，复用旧 agent 拿不到新档位。
 */
function effortTag(effort: string): string {
  const e = String(effort || '').trim()
  if (!e || e === 'off') return 'x-'
  return `e${e.slice(0, 3)}-`
}

/**
 * 输出预算的会话标签。
 *
 * agentOptions 在 agent 创建时定下，之后复用同一个 agent 就带着旧预算。
 * 写长文档时预算必须够（否则输出被截断 → 工具调用残缺 → 重试 → 更慢），
 * 所以预算不同就换一个 agent。
 *
 * 只换 agent，不换引擎：引擎签名（signatureOf）里不含 maxTokens，
 * 所以切预算不会触发 harness 重启。
 */
function budgetTag(maxTokens: number | undefined): string {
  const n = Number(maxTokens ?? 0)
  if (!Number.isFinite(n) || n <= 0) return 'b0-'
  return `b${n}-`
}

/**
 * ★ per-agent 挂载委派 MCP（2026-11-04）
 *
 * 每个 agent 挂**自己的** agentteams-mcp 实例，env 里带上自己的身份。
 *
 * 为什么必须 per-agent，不能全局挂一个：
 *   · 共享任务板认领（board_claim）和信箱发消息（mail_send）都要记"谁做的"。
 *     全局实例只有一个进程，env 是静态的 —— 它永远不知道"现在在跟我说话的是谁"。
 *   · 挂全局实例还会让**所有成员共用一份 serverName**，
 *     而 serverName 的唯一性检查是 scope 维度的：全局 scope 也算一层，
 *     per-agent 实例再叫同一个名字会撞车。
 *
 * 为什么能 per-agent：
 *   · harness 的每个 agent 有自己的 scope（agent-loop 里 `createScope(loopCtx, this)`），
 *     scope 分层是"近者覆盖远者" —— 子 scope 的同名工具遮蔽父 scope 的。
 *   · 所以每个 agent 看到的是**自己那一份**工具实现，不会互相冒用身份。
 *   · 这也是 harness 官方文档给的路子：
 *     "for a per-agent variant, register through that agent's `agent.ctx` instead"。
 *
 * 挂载失败**不能拖垮会话**：MCP 只是"额外能力"，挂不上就少几个工具而已，
 * 成员照样能把活干完。所以这里吞掉错误，只记一条日志。
 */
/** 最近一次 per-agent MCP 挂载的结果（给离线测试/诊断用） */
export interface McpMountInfo {
  ok: boolean
  reason: string
  tools: string[]
}
let lastMcpMount: McpMountInfo = { ok: false, reason: '还没挂过', tools: [] }

export function getLastMcpMount(): McpMountInfo {
  return lastMcpMount
}

async function mountAgentMcp(
  agentCtx: unknown,
  req: { gid?: string; agentName?: string; cwd: string },
): Promise<void> {
  try {
    const mcpScript = join(ROOT, 'backend-ts', 'mcp-delegate.mjs')
    if (!existsSync(mcpScript)) return
    // ★ 用 `ctx.plugin(McpClient, config)` 而不是直接调 McpClient.apply：
    //   前者走 cordis 的 fiber 生命周期（挂载失败/卸载都被正确管理），
    //   后者只是裸调函数，插件的 disposer 不会被注册 —— agent 销毁时
    //   MCP 子进程会漏掉，变成孤儿进程。
    const McpClient = (await import(
      pathToFileURL(join(VENDOR, 'packages/mcp/mcp-client/lib/index.js')).href
    )) as {
      Config: (c: Record<string, unknown>) => Record<string, unknown>
      apply: (ctx: unknown, config: unknown) => Promise<void>
    }
    const env: Record<string, string> = {
      AT_TS_PORT: String(process.env.AT_TS_PORT ?? '47822'),
      AT_TS_HOST: '127.0.0.1',
      AT_GID: String(req.gid ?? ''),
      AT_AGENT_NAME: String(req.agentName ?? ''),
      // 兼容老字段：MCP 侧把 PARENT 当作"发起者"，现在就是自己
      AT_PARENT_AGENT: String(req.agentName ?? ''),
    }
    const config = McpClient.Config({
      transport: 'stdio',
      // serverName 在**每个 scope 内**唯一；各 agent 各有一个 scope，同名不冲突。
      serverName: 'agentteams',
      command: process.execPath,
      args: [mcpScript],
      env,
      cwd: req.cwd,
      // 挂不上就让成员少几个工具，不能因此把整个会话搞挂
      failOnStartupError: false,
    })
    const ctx = agentCtx as { plugin?: (p: unknown, c: unknown) => PromiseLike<unknown> }
    if (typeof ctx?.plugin !== 'function') {
      console.warn('[inproc] agent scope 不支持 plugin()，跳过 per-agent MCP 挂载')
      lastMcpMount = { ok: false, reason: 'agent scope 不支持 plugin()', tools: [] }
      return
    }
    await ctx.plugin(McpClient, config)
    // ★ 挂上了不代表工具真的注册进来了。
    //   mcp-client 是**异步连接** stdio 子进程的：连不上时不抛异常
    //   （failOnStartupError: false），只是工具列表为空。
    //   所以挂载后必须**看一眼这个 scope 到底能看见哪些工具**，
    //   否则"没挂上"和"挂上了但工具没注册"在日志里长得一模一样。
    lastMcpMount = { ok: true, reason: '', tools: await listScopeTools(agentCtx) }
    if (!lastMcpMount.tools.some((n) => n.includes('agentteams'))) {
      console.warn(
        '[inproc] per-agent MCP 已挂载但没看见 agentteams 工具（子进程可能没连上）：',
        lastMcpMount.tools.slice(0, 8).join(','),
      )
    }
  } catch (e) {
    // 挂不上就少几个工具，不影响干活
    const msg = String((e as Error)?.message ?? e).slice(0, 200)
    lastMcpMount = { ok: false, reason: msg, tools: [] }
    console.warn('[inproc] per-agent MCP 挂载失败（成员将没有看板/信箱工具）：', msg)
  }
}

/**
 * 列出**当前 scope** 能看见的工具名（近者覆盖远者的结果）。
 *
 * 为什么要专门写这个：工具注册是分层的（全局一层 + 每个 agent 自己一层），
 * 读取时近者覆盖远者。不直接看一眼的话，没法区分
 * "MCP 没挂上" / "挂上了但子进程没连上" / "连上了但名字不对" 这三种情况。
 */
async function listScopeTools(agentCtx: unknown): Promise<string[]> {
  try {
    const scopeMod = (await import(
      pathToFileURL(join(VENDOR, 'packages/core/scope/lib/index.js')).href
    )) as { scopeOf?: (ctx: unknown) => unknown }
    const scope = scopeMod.scopeOf?.(agentCtx)
    const ctx = agentCtx as { get?: (key: string) => unknown }
    const tools = ctx?.get?.('tools') as
      | { view?: (scope: unknown) => { knownNames?: ReadonlySet<string> } }
      | undefined
    const names = tools?.view?.(scope)?.knownNames
    return names ? [...names] : []
  } catch {
    return []
  }
}

/**
 * 构造 agent 创建时的 setup 钩子：在这个 agent 自己的 scope 里挂 MCP。
 *
 * setup 在 agent 发布**之前**执行（agent-loop 的 initializeAgent：
 * `const setupCommit = await raceAbort(setup?.(agent.ctx, agent), ...)`），
 * 所以工具在第一轮提示组装之前就位了 —— 成员第一句话就能看到看板。
 */
function agentSetupFor(req: { gid?: string; agentName?: string; cwd: string }) {
  return async (agentCtx: unknown): Promise<void> => {
    await mountAgentMcp(agentCtx, req)
  }
}

/**
 * 只创建 agent（**不调模型**），返回 per-agent MCP 挂载结果。
 *
 * 用途：离线验证"per-agent scope 挂载"真的生效。
 *   MCP 是**异步连 stdio 子进程**的 —— 挂上不等于工具注册好了，
 *   子进程连不上时不抛异常（failOnStartupError: false），只是工具列表为空。
 *   不实际看一眼工具列表，就没法区分"没挂上"和"挂上了但没连上"。
 *
 * 这个探针不碰网关、不花钱。
 */
export async function probeAgentMcp(req: {
  agentId: string
  sessionId: string
  cwd: string
  gid?: string
  agentName?: string
}): Promise<McpMountInfo> {
  if (!booted) return { ok: false, reason: '引擎未启动', tools: [] }
  const target = booted.providerOf.get(req.agentId)
  if (!target) return { ok: false, reason: '这个成员没有可用的 provider', tools: [] }
  const sessionId = `${cwdTag(req.cwd)}${req.sessionId}`
  const setup = agentSetupFor({
    gid: req.gid,
    agentName: req.agentName ?? req.agentId,
    cwd: req.cwd,
  })
  try {
    await booted.agents.create({
      sessionId,
      meta: { cwd: req.cwd },
      agentOptions: { provider: target.provider, model: target.model },
      setup,
    })
  } catch (e) {
    // 会话已存在（进程重启后 / 重复探测同一 sessionId）：走 resume。
    //
    // ★ 这条兜底不是"为了让探针过"，而是探针要**验证**的真实场景：
    //   服务重启后，会话从磁盘恢复 —— MCP 子进程不可能跟着磁盘活下来，
    //   所以 per-agent 挂载必须在 resume 时**重新做一遍**。
    //   漏了它：这个成员从此没有看板/信箱工具，而且没有任何报错提示。
    //   与 inprocTurn 的兜底保持一致（那边也是 create 失败就 resume）。
    const msg = String((e as Error)?.message ?? e)
    if (/exist/i.test(msg)) {
      try {
        await booted.agents.resume({
          resumeSessionId: sessionId,
          agentOptions: { provider: target.provider, model: target.model },
          setup,
        })
      } catch (re) {
        return {
          ok: false,
          reason: 'resume 也失败了：' + String((re as Error)?.message ?? re).slice(0, 160),
          tools: [],
        }
      }
    } else {
      return { ok: false, reason: msg.slice(0, 200), tools: [] }
    }
  }
  return getLastMcpMount()
}

/** 驱动一轮；会话可复用（同 sessionId 连续对话保留上下文） */
export async function inprocTurn(req: TurnRequest): Promise<TurnResult> {
  if (!booted) return { ok: false, text: '', error: '引擎未启动', firstDeltaMs: null, elapsedMs: 0 }
  // 工作目录换了就换会话：会话里记着 cwd，复用会导致成员在旧目录里干活
  req = { ...req, sessionId: `${cwdTag(req.cwd)}${req.sessionId}` }
  const target = booted.providerOf.get(req.agentId)
  if (!target) return { ok: false, text: '', error: '这个成员没有可用的 provider', firstDeltaMs: null, elapsedMs: 0 }

  // 思考档位：agentOptions.reasoningEffort 是一等字段（core/agent/lib/index.js:134），
  // 会经 toSelection() 进入 model selection，最终由 adapter.ts:424 的
  // `options.reasoningEffort ?? profile.reasoning` 取用。
  // 不传的话就用 route 级默认（writeProfileAndPatch 里写的 reasoning）。
  const effort = thinkingEffortOf(req.agentId)
  // 档位变了要换会话：agent 的 model selection 是创建时定下的，
  // 复用旧 agent 会拿不到新档位。
  req = { ...req, sessionId: `${effortTag(effort)}${req.sessionId}` }
  // 预算同理：agentOptions 在 create 时定下，之后复用旧 agent
  // 就会带着旧预算（写长文档时 4096 会被截断）。
  // 注意这只换 agent，不重启引擎 —— 引擎签名里不含 maxTokens。
  req = { ...req, sessionId: `${budgetTag(req.maxTokens)}${req.sessionId}` }

  const started = Date.now()
  let text = ''
  let firstDeltaMs: number | null = null
  // ★ 计入活跃轮次：引擎要重启时（签名变化）会先等这些轮次跑完，
  //   免得正在跑的会话踩在已释放的 native 资源上把进程搞崩。
  activeTurns++
  if (req.readOnly) readOnlySessions.add(req.sessionId)
  if (req.gid) {
    planGidBySession.set(req.sessionId, req.gid)
    lastPlanGid = req.gid
  }
  streamHandlers.set(req.sessionId, (delta) => {
    if (firstDeltaMs === null) firstDeltaMs = Date.now() - started
    text += delta
    req.onDelta?.(delta)
  })
  if (req.onUsage) usageHandlers.set(req.sessionId, req.onUsage)
  if (req.onCompact) compactHandlers.set(req.sessionId, req.onCompact)
  const agentRef: { current: any } = { current: null }
  if (req.onTool) {
    let steps = 0
    toolHandlers.set(req.sessionId, (ev) => {
      if (ev.phase === 'call') {
        steps += 1
        if (req.maxSteps && steps > req.maxSteps) {
          try {
            agentRef.current?.cancel?.({ kind: 'user' })
          } catch {
            /* ignore */
          }
          return
        }
      }
      req.onTool?.(ev)
    })
  }
  if (req.onReasoning) reasoningHandlers.set(req.sessionId, req.onReasoning)
  if (req.onLiveWrite) {
    liveWriteHandlers.set(req.sessionId, (ev) => {
      let bag = toolCallAccum.get(req.sessionId)
      if (!bag) {
        bag = new Map<number, ToolCallAccum>()
        toolCallAccum.set(req.sessionId, bag)
      }
      const acc = bag.get(ev.index)

      if (ev.kind === 'end') {
        // 工具调用结束：冲一次最终内容，然后清掉累积状态
        if (acc) {
          const path = acc.path || extractPath(acc.args)
          const content = extractContent(acc.args)
          if (path && content.length > acc.sent) {
            acc.sent = content.length
            req.onLiveWrite?.({ path, content, tool: acc.name || ev.name })
          }
          bag.delete(ev.index)
        }
        return
      }

      // delta：累积参数片段
      // 工具名可能拿不到（OpenAI 协议里函数名有时晚于参数到达），
      // 所以一律累积，推送与否由参数特征决定。
      let a = bag.get(ev.index)
      if (!a) {
        a = {
          name: ev.name,
          id: ev.id,
          args: '',
          path: '',
          sent: 0,
          scan: { scanned: 0, text: '' },
          found: { path: false, body: false },
        }
        bag.set(ev.index, a)
      }
      if (ev.name) a.name = ev.name
      a.args += ev.delta
      // 明确是别的工具 → 直接跳过，不做实时显示
      if (a.name && !WRITE_TOOLS.has(a.name) && !isWriteCallIncremental(a.name, a.args, a.found)) return
      const path = extractPath(a.args)
      if (path) a.path = path
      if (!a.path) return
      // 还没出现正文字段 → 先不推（等第一个正文字节到了再开始显示）
      if (!isWriteCallIncremental(a.name, a.args, a.found)) return
      // 增量解析：只扫这一段新到的内容，不重扫全文
      const content = extractContentIncremental(a.args, a.scan)
      // 只推新增部分：上层做的是"整段替换"，这里保证内容单调增长
      if (content.length > a.sent) {
        a.sent = content.length
        req.onLiveWrite?.({ path: a.path, content, tool: a.name || ev.name })
      }
    })
  }

  try {
    const { createUserMessage } = (await import(
      pathToFileURL(join(VENDOR, 'packages/llm/llm/lib/index.js')).href
    )) as { createUserMessage: (v: unknown) => unknown }

    let agent = liveAgents.get(req.sessionId)
    if (!agent) {
      // reasoningEffort 是一等字段（core/agent/lib/index.js:134 → toSelection()），
      // 由 adapter.ts:424 的 `options.reasoningEffort ?? profile.reasoning` 取用。
      // 传上去，档位就由成员配置决定，而不是只依赖 route 的默认值。
      const effort = thinkingEffortOf(req.agentId)
      const agentOptions: Record<string, unknown> = { provider: target.provider, model: target.model }
      // 'low'/'medium'/'high' = 三档思考；空串 = 跟随模型默认（不传这个字段）。
      // 'off' 不传：这个成员的模型声明了 reasoningEfforts: false（无思考能力），
      // 传任何档位都会被 resolveCallWithInfo 判为 UNSUPPORTED_REASONING_EFFORT。
      if (effort && effort !== 'off') agentOptions.reasoningEffort = effort
      // maxTokens 同样是请求级一等字段（core/agent/src/runtime-types.ts:40
      // 的 AgentOptions.maxTokens → agent-loop/lib/index.js:988 带上每次请求）。
      //
      // 为什么要逐轮传而不是只写进 patch：
      //   patch 里的 model.maxTokens 是"这个模型的默认输出上限"，
      //   而 AgentOptions.maxTokens 会覆盖它（llm/src/index.ts:918
      //   `config.maxTokens ?? info.defaultMaxTokens`）。
      //   写长文档时 4096 根本不够 —— 一份 5.4KB 的 PROJECT_PLAN.md
      //   就吃掉 2234 tokens，再写一个文件就到顶，输出被截断 →
      //   工具调用不完整 → 判定"没有产出" → 走重试轮 → 反而更慢。
      //
      // 逐轮传还有个好处：换预算不需要重启引擎（引擎签名里不含 maxTokens）。
      const budget = Number(req.maxTokens ?? 0)
      if (budget > 0) agentOptions.maxTokens = budget
      // ★ per-agent MCP 挂载（2026-11-04）
      //
      // setup 在这个 agent **自己的 scope** 里挂 agentteams-mcp，
      // env 带上它的 AT_GID / AT_AGENT_NAME ——
      // 看板认领和信箱发消息才知道"是谁在做"。
      //
      // create 和 resume 两条路都要传：进程重启后会话还在，走的是 resume，
      // 漏了它的话这个成员就永远没有看板工具。
      const setup = agentSetupFor(req)
      try {
        const created = await booted.agents.create({
          sessionId: req.sessionId,
          meta: { cwd: req.cwd },
          agentOptions,
          setup,
        })
        agent = created.agent
      } catch (createErr) {
        // 会话已经存在（进程重启后会这样）：改成 resume，别整个失败
        const resumed = await booted.agents.resume({
          resumeSessionId: req.sessionId,
          agentOptions,
          setup,
        })
        agent = resumed.agent
        if (createErr instanceof Error && !/exist/i.test(createErr.message)) {
          console.warn('[inproc] create 失败已用 resume 兜住:', createErr.message.slice(0, 120))
        }
      }
      liveAgents.set(req.sessionId, agent)
      await agent.whenIdle()
    }

    agentRef.current = agent
    if (req.readOnly && agent) readOnlyAgents.add(agent)
    if (req.readOnly && agent?.session?.id) readOnlySessions.add(String(agent.session.id))
    if (req.planMode) {
      try {
        const pm = booted.ctx.get('planMode')
        if (pm?.set) {
          const outcome = pm.set(agent, true)
          console.log(`[inproc] plan mode for ${req.sessionId}: ${String(outcome)}`)
        }
      } catch (e) {
        console.warn(`[inproc] plan mode 开启失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
      }
    }
    agent.followup(
      createUserMessage({ content: [{ type: 'text', text: req.prompt }], source: { kind: 'user' } }),
    )

    // 等本轮结束（有总超时）
    const deadline = Date.now() + (req.timeoutMs ?? 180000)
    while (Date.now() < deadline) {
      await agent.whenIdle()
      const seqNow = Number(agent.session.seq ?? 0)
      await new Promise((r) => setTimeout(r, 30))
      if (agent.status === 'idle' && Number(agent.session.seq ?? 0) === seqNow) break
    }
    try {
      await booted.sessions?.flush?.(agent.session)
    } catch {
      /* flush 失败不影响文本 */
    }
    const ok = text.trim() !== ''
    return { ok, text: text.trim(), error: ok ? null : '模型没有产出任何内容', firstDeltaMs, elapsedMs: Date.now() - started }
  } catch (e) {
    return {
      ok: false,
      text: text.trim(),
      error: String((e as Error)?.message ?? e),
      firstDeltaMs,
      elapsedMs: Date.now() - started,
    }
  } finally {
    activeTurns--
    readOnlySessions.delete(req.sessionId)
    if (agentRef.current?.session?.id) readOnlySessions.delete(String(agentRef.current.session.id))
    planGidBySession.delete(req.sessionId)
    usageHandlers.delete(req.sessionId)
    compactHandlers.delete(req.sessionId)
    streamHandlers.delete(req.sessionId)
    reasoningHandlers.delete(req.sessionId)
    toolHandlers.delete(req.sessionId)
    liveWriteHandlers.delete(req.sessionId)
    toolCallAccum.delete(req.sessionId)
  }
}

/** 丢弃某个会话（清空聊天/轮换时用） */
export function dropSession(sessionId: string): void {
  liveAgents.delete(sessionId)
}


/** 打断某个会话正在跑的 turn（点"停止"时用） */
export function abortSession(sessionId: string): boolean {
  try {
    const agent = liveAgents.get(sessionId) ?? liveAgents.get(`ip-${sessionId}`)
    if (agent && typeof (agent as any).cancel === 'function') {
      ;(agent as any).cancel({ kind: 'user' })
      return true
    }
  } catch {
    /* 会话可能已结束 */
  }
  return false
}

export function isReady(): boolean {
  return booted !== null
}

export async function disposeInproc(): Promise<void> {
  if (booted) await booted.release()
  booted = null
  liveAgents.clear()
}
