/**
 * DSH 引擎接入层
 *
 * 目标：用我们仓库里的 engine/（231 包 / 约 21.3 万行）跑真实一轮对话，
 * 对外接口与 own/engine.ts 的 runOwnTurn 对齐，server.ts 只多一个分支。
 *
 * 核心能力（始终挂载）：cordis ctx、sessions、sessionProjections、llm、tokenMeter、
 * compaction-basic、systemPrompt、tools、native executor、subprocess、fs/shell、
 * workingDirectory、agents、jsonl persistence、文件/命令工具、agentLoop。
 *
 * 可选能力组（AT_DSH_FEATURES / boot options.features）：
 *   subagent   子 agent（spawn/fork + 控制工具）
 *   resilience 重试 / 检查点 / 结果裁剪 / 外溢 / 图片卸载
 *   tools      todo / jobs / present / str_replace_editor / apply_patch / web_fetch
 *   skill      产品技能目录（Release/data/skills）
 *   goal       DSH 目标工具（默认关，和产品目标语义重叠）
 *   schedule   DSH 定时任务（默认关，依赖 storage 栈）
 *   mcp        MCP 原生客户端（需 boot 传 mcpServers）
 *
 * 启动顺序 = 依赖顺序（cordis 的 inject 会等，await ctx.plugin() 等 fiber 装载完）。
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '../../engine/cordis/lib/index.js'
import SessionStore from '../../engine/core-session/lib/index.js'
import SessionProjectionRegistry from '../../engine/session-session-projection/lib/index.js'
import LlmRuntime from '../../engine/llm-llm/lib/index.js'
import TokenMeter from '../../engine/llm-token-meter/lib/index.js'
import BasicCompactionEngine from '../../engine/compaction-compaction-basic/lib/index.js'
import SystemPrompt from '../../engine/core-system-prompt/lib/index.js'
import ToolsService, { defineTool } from '../../engine/core-tools/lib/index.js'
import AgentRegistry from '../../engine/core-agent/lib/index.js'
import AgentLoop from '../../engine/core-agent-loop/lib/index.js'
// DSH 原生计划模式（抄的就是这一包）：plan:policy section + exit_plan_mode + plan/mode 状态。
// 以前我们自己在 setup 里塞 app:plan-policy、在工具层摘写工具；2026-11-24 起改回 DSH 的做法。
import PlanModeController from '../../engine/plan-plan-mode/lib/index.js'
import * as SessionPersistenceJsonl from '../../engine/session-session-persistence-jsonl/lib/index.js'
import * as NativeToolExecutor from '../../engine/core-tool-executor-native/lib/index.js'
import LocalSubprocessRuntime from '../../engine/subprocess-subprocess-local/lib/index.js'
import LocalFileSystem from '../../engine/fs-fs-local/lib/index.js'
import * as ShellEnv from '../../engine/shell-shell-env/lib/index.js'
import PwshLocalExecutor from '../../engine/shell-pwsh-local/lib/index.js'
import SandboxPolicyService, { setSandboxMode } from '../../engine/sandbox-sandbox-policy/lib/index.js'
import WorkingDirectoryService from '../../engine/session-working-directory/lib/index.js'
import * as AgentInstructions from '../../engine/context-agent-instructions/lib/index.js'
import * as ToolFs from '../../engine/fs-tool-fs/lib/index.js'
import * as ToolFsSearch from '../../engine/fs-tool-fs-search/lib/index.js'
import * as ToolPwsh from '../../engine/shell-tool-pwsh/lib/index.js'
// 可选能力组（AT_DSH_FEATURES 控制）：子 agent
import SubagentRuntime from '../../engine/subagent-subagent/lib/index.js'
import * as SpawnInProcessProvider from '../../engine/subagent-subagent-spawn-in-process/lib/index.js'
import * as ForkInProcessProvider from '../../engine/subagent-subagent-fork-in-process/lib/index.js'
import * as ToolSubagent from '../../engine/subagent-tool-subagent/lib/index.js'
import * as ToolSubagentControl from '../../engine/subagent-tool-subagent-control/lib/index.js'
// 可选能力组：长任务韧性
import * as LlmRetry from '../../engine/llm-llm-retry/lib/index.js'
import * as CheckpointPolicy from '../../engine/session-session-checkpoint-policy/lib/index.js'
import ToolResultPruner from '../../engine/compaction-compaction-tool-result-pruner/lib/index.js'
import * as ImageOffload from '../../engine/compaction-compaction-image-offload/lib/index.js'
import SpillLocal from '../../engine/spill-spill-local/lib/index.js'
import * as SpillPolicy from '../../engine/spill-spill-policy/lib/index.js'
// 可选能力组：扩展工具
import * as ToolTodo from '../../engine/todo-tool-todo/lib/index.js'
import JobsLocal from '../../engine/jobs-jobs-local/lib/index.js'
import * as ToolJobs from '../../engine/jobs-tool-jobs/lib/index.js'
import * as ToolPresent from '../../engine/deliverables-tool-present/lib/index.js'
import * as ToolStrReplace from '../../engine/fs-tool-str-replace-editor/lib/index.js'
import WebRuntime from '../../engine/web-web/lib/index.js'
import * as WebFetchHttp from '../../engine/web-web-fetch-http/lib/index.js'
import * as ToolWeb from '../../engine/web-tool-web/lib/index.js'
// 可选能力组：目标工具
import GoalService from '../../engine/goal-goal/lib/index.js'
import * as ToolGoal from '../../engine/goal-tool-goal/lib/index.js'
import * as GoalRoundDriver from '../../engine/goal-goal-round-driver/lib/index.js'
// 可选能力组：技能
import SkillRegistry from '../../engine/skill-skill/lib/index.js'
import * as SkillFilesystem from '../../engine/skill-skill-filesystem/lib/index.js'
import * as ToolSkill from '../../engine/skill-tool-skill/lib/index.js'
// 可选能力组：定时任务（storage → domain → schedule）
import Storage from '../../engine/storage-storage/lib/index.js'
import * as StorageJson from '../../engine/storage-storage-json/lib/index.js'
import * as StorageDomain from '../../engine/storage-storage-domain/lib/index.js'
import ScheduleService from '../../engine/schedule-schedule/lib/index.js'
import * as ToolSchedule from '../../engine/schedule-tool-schedule/lib/index.js'
// 可选能力组：MCP 原生客户端 + 资源工具（一个 server 一个实例）
import * as McpClient from '../../engine/mcp-mcp-client/lib/index.js'
import McpResourceRuntime from '../../engine/mcp-mcp-resources/lib/index.js'
// 可选能力组：workflow（需要 subagents + sandbox 栈）
import NodePtcRuntime from '../../engine/ptc-runtime-ptc-runtime-node/lib/index.js'
import PtcWorkflowEngine from '../../engine/workflow-workflow-ptc/lib/index.js'
import * as ToolWorkflow from '../../engine/workflow-tool-workflow/lib/index.js'
// 可选能力组：ask_user（产品问答桥）
import UserQuestionService from '../../engine/interaction-user-questions/lib/index.js'
import * as ToolAskUser from '../../engine/interaction-tool-ask-user/lib/index.js'
// DSH 原生审批服务（2026-11-27）：per-session ask/never + 一次性 grant + fail-closed，
// 审批记录落在 session 事件（approval/asked / approval/decided）里。
import OTelService from '../../engine/otel/lib/index.js'
import OpenTelemetrySessionBackend from '../../engine/session-session-telemetry-otel/lib/index.js'
import ApprovalService, { setApprovalPolicy as setDshApprovalPolicy } from '../../engine/interaction-user-approval/lib/index.js'
import { createUserMessage } from '../../engine/llm-llm/lib/index.js'

import { OwnGatewayAdapter } from './dshLlmAdapter.ts'
import type { ApprovalGate } from './approval.ts'
import { createRepeatGuard, repeatToolLimit } from '../capability/repeatGuard.ts'
import { toolTimeoutBudget, toolTimeoutMessage } from '../capability/toolTimeout.ts'
import { withBuildCache } from './buildCache.ts'
import { createTurnTracer } from '../capability/otelTrace.ts'
import { DSH_PLAN_MODE_POLICY } from '../core/planPolicy.ts'
import { dshSessionsRoot } from '../core/dshSessionsRoot.ts'

/**
 * 反馈会话日志的 OTLP/HTTP logs 地址：
 *   · `AT_OTEL_FEEDBACK_URL` 显式给；
 *   · 否则由 `AT_OTEL_ENDPOINT` 推导（/v1/traces → /v1/logs）；
 *   · 都没有 = 不挂 backend（默认关）。
 */
function otelFeedbackUrl(): string {
  const explicit = String(process.env.AT_OTEL_FEEDBACK_URL ?? '').trim()
  if (explicit) return explicit
  const base = String(process.env.AT_OTEL_ENDPOINT ?? '').trim().replace(/\/+$/, '')
  if (!base) return ''
  if (base.endsWith('/v1/traces')) return `${base.slice(0, -'/v1/traces'.length)}/v1/logs`
  if (base.endsWith('/v1/logs')) return base
  return `${base}/v1/logs`
}

/** 进程级 HTTP 代理安装（只装一次；没有代理环境变量时策略为 none）。 */
let httpProxyInstalled: Promise<unknown> | null = null

async function ensureHttpProxy(): Promise<void> {
  if (httpProxyInstalled) {
    await httpProxyInstalled
    return
  }
  httpProxyInstalled = (async () => {
    const { installProxyFromEnvironment } = await import('../../engine/util-http-proxy/lib/index.js')
    // DSH 的这个 API 吃的是"启动环境"对象（`env.get(name)?.value`），不是 process.env 本体。
    const envView = {
      get: (name: string) => ({ value: String(process.env[name] ?? '') }),
    }
    return installProxyFromEnvironment(envView, (message: string) => {
      console.warn(`[http-proxy] ${String(message).slice(0, 300)}`)
    })
  })().catch((error: any) => {
    // 代理装不上不能拖垮引擎：清掉缓存，下次 boot 再试。
    httpProxyInstalled = null
    console.warn(`[http-proxy] 安装失败：${String(error?.message ?? error).slice(0, 300)}`)
  })
  await httpProxyInstalled
}

/** 默认会话落盘根：Release/data/dsh-sessions（可用环境变量覆盖，测试用临时目录）。 */
function defaultDataRoot(): string {
  // 与轨迹冷读共用同一个解析（core/dshSessionsRoot.ts），避免两处各写一份
  return dshSessionsRoot()
}

/** 一轮里成员模型的配置（和 own/engine.ts 的 member 对齐）。 */
export interface DshMember {
  id: string
  name: string
  model: string
  baseUrl: string
  apiKey: string
  thinking?: string
  contextWindow?: number
}

/** 产品侧额外工具（团队协作 / MCP）：和 own/agent.ts 的 AgentTool 同构。 */
export interface DshExtraTool {
  def: {
    name: string
    description: string
    /** OpenAI/JSON Schema 风格的参数对象（properties + required[]）。 */
    parameters?: Record<string, unknown>
  }
  run(args: Record<string, unknown>): Promise<string> | string
}

/** runDshTurn 的入参：字段名和 own/engine.ts 的 OwnTurnParams 保持一致。 */
export interface DshTurnParams {
  /** 产品侧会话键：同一会话跨轮 resume，不同会话隔离。 */
  sessionKey: string
  member: DshMember
  /**
   * 成员人格/角色提示（`agents.system_prompt`，2026-11-27）。
   * 产品里一直能编辑，但以前**从没进过提示词**；现在作为 per-agent 的 system prompt
   * section 注入（`product:member-persona`，order=1，紧跟部署 persona）。
   */
  memberPersona?: string
  workspace: string
  prompt: string
  maxTokens: number
  maxSteps?: number
  mode?: 'normal' | 'plan' | 'readonly'
  /** 产品权限：映射成 DSH 的 session 级 sandbox mode（需 boot 时挂了沙箱栈）。 */
  permission?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /**
   * 审批策略（2026-11-27，DSH `interaction-user-approval`）：
   * ask = 需要审批时问前端（默认）；never = 从不询问，需要审批的动作直接 fail-closed 拒绝；
   * allow = 自动批准（照 CrewVela 的 ApprovalPolicy::Allow），不弹卡但审计仍记。
   */
  approvalPolicy?: 'ask' | 'never' | 'allow'
  /** 角色级工具白名单：不传=按模式默认；传入后 native/scoped 工具都只保留这些。 */
  allowTools?: string[]
  /** 团队协作 / MCP 工具，注册进 agent 的 scoped 工具层。 */
  extraTools?: DshExtraTool[]
  /** 产品审批应答器：承接 DSH 原生 approval/request（如沙箱提权）。 */
  gate?: ApprovalGate
  /** 产品问答桥：模型调 ask_user_question 时把问题交给前端并等答案。 */
  askUser?: (request: {
    question: string
    detail?: string
    header?: string
    options: string[]
    multiSelect?: boolean
    /** 呈现意图（DSH 的 AskUserQuestionIntent）：plan-review 表示这是计划评审，
     * `approve` 是批准选项的 label，`detail` 是整份 Markdown 计划。
     * 产品据此把问题渲染成「Approve / Keep planning」计划卡，而不是普通问答。
     */
    intent?: { kind: string; approve?: string; reject?: string; always?: string; callId?: string }
    /** 这一轮的取消信号：用户点停止时 abort，产品桥要停等并撤掉问题。 */
    signal?: AbortSignal
  }) => Promise<string>
  /**
   * 工具开始执行（参数已收全）。
   *
   * 和 `onTool`（结果到达才触发）分开：产品要在这两个时机做不同的事 ——
   * 开始时登记 steps / 计步 / 让界面显示「正在调用」，结果时收尾并落 run_events。
   */
  onToolCall?: (call: { name: string; args: string; callId: string }) => void
  /**
   * 写文件工具的**参数增量**：正文还在生成时就推给界面（代码区实时刷新）。
   *
   * 来源是 assistant-stream 的 `tool-call-delta`（参数是一段段吐出来的）。
   * 只有路径已收全、正文还半截时才推；路径半截会 mkdir 出垃圾目录。
   */
  onLiveWrite?: (ev: { path: string; content: string; tool: string }) => void
  onDelta?: (d: { text?: string; reasoning?: string }) => void
  onUsage?: (u: { input: number; output: number; reasoning: number; estimated: boolean }) => void
  onTool?: (name: string, args: string, result: string, ms: number, ok: boolean, callId?: string) => void
  /**
   * 后台 job 的增量输出（2026-11-26）。
   *
   * 来源是 DSH `jobs` 服务的 output 事件：pwsh 用 `run_in_background`（或超时自动转后台）
   * 起的命令会持续往 output ring 里写；这里按 callId 把增量交给产品，
   * 界面就能在命令跑着的时候看到最后几行日志，而不是只有一个转圈的「运行命令」。
   *
   * 同一个 callId 会回调多次：`text` 是**增量**，产品自己追加。
   * job 结束时再来一次 `done: true`，`ok` 是终态。
   */
  onToolUpdate?: (u: { callId: string; text: string; jobId: string; done?: boolean; ok?: boolean }) => void
}

/** 一轮的结果：和 own/engine.ts 的返回值同构。 */
export interface DshTurnResult {
  ok: boolean
  text: string
  usage: { input: number; output: number; reasoning: number; estimated: boolean }
  rawError?: string
  timedOut?: boolean
  timeoutReason?: 'first-event' | 'no-visible-output' | 'idle'
  steps: number
  elapsedMs: number
  firstTextMs: number | null
}

/** 启动后的运行时：ctx 给 server.ts 用（事件订阅/会话查询），dispose 给测试与热重启用。 */
export interface DshRuntime {
  ctx: any
  dataRoot: string
  /** 本次 boot 启用的能力组。 */
  features: string[]
  dispose: () => Promise<void>
}

let booting: Promise<DshRuntime> | null = null

/** 每个产品成员一个常驻 provider：子 agent/异步续跑在轮末之后仍能解析到同一个 adapter。 */
interface ProviderSlot {
  provider: string
  adapter: OwnGatewayAdapter
  release: () => void
}

const providerSlots = new Map<string, ProviderSlot>()
/** 正在跑的 DSH 回合：产品 sessionKey → 中止函数。 */
const activeTurnCancels = new Map<string, (reason?: 'user' | 'plan-approved' | 'timeout') => void>()
/**
 * 正在跑的 DSH 回合：产品 sessionKey → 这一轮的 agent。
 *
 * 插话（steer）要靠它：只有拿到 agent 才能把用户临时想到的点子插进当前回合的
 * 下一个步骤边界（agent.steer）。回合结束就删，生命周期跟 activeTurnCancels 一致。
 */
const activeTurnAgents = new Map<string, any>()

/** 成员 → 稳定 provider 名（同一成员跨轮、跨子 agent 复用）。 */
function providerNameOf(member: DshMember): string {
  const key = String(member.id || member.name || 'member')
  return `at-${createHash('sha1').update(key).digest('hex').slice(0, 16)}`
}

/** 取或创建成员 provider，并把本轮模型配置刷进 adapter。 */
function ensureProvider(
  ctx: any,
  member: DshMember,
  maxTokens: number,
  signal?: AbortSignal,
): ProviderSlot {
  const provider = providerNameOf(member)
  const nextOptions = {
    baseUrl: member.baseUrl,
    apiKey: member.apiKey,
    thinking: member.thinking,
    maxTokens,
    contextWindow: member.contextWindow,
    signal,
  }
  const existing = providerSlots.get(provider)
  if (existing) {
    existing.adapter.update(nextOptions)
    return existing
  }
  const adapter = new OwnGatewayAdapter(nextOptions)
  const release = ctx.llm.registerAdapter([provider], adapter)
  const slot: ProviderSlot = { provider, adapter, release }
  providerSlots.set(provider, slot)
  return slot
}

/** 可选能力组：subagent、resilience、tools、skill、askuser；goal/schedule/workflow 默认不开。 */
const DEFAULT_FEATURES = 'subagent,resilience,tools,skill,askuser'

/** 启动选项。 */
export interface DshRuntimeOptions {
  /** 会话落盘根目录，默认 Release/data/dsh-sessions。 */
  dataRoot?: string
  /** read-only / workspace-write / danger-full-access；缺省用 local provider（不沙箱）。 */
  sandboxMode?: string
  /** 可选能力组；默认读 AT_DSH_FEATURES，缺省 subagent,resilience,tools,skill。 */
  features?: string[]
  /** MCP 原生客户端配置（每个 server 一项，格式见 engine/mcp-mcp-client 的 Config）。 */
  mcpServers?: Array<Record<string, unknown>>
  /** compaction-basic 配置覆盖（thresholdRatio/headroomTokens/retainRatio…）。 */
  compaction?: Record<string, unknown>
}

/**
 * 幂等启动：并发调用共享同一个 boot Promise；启动失败后允许下次重试。
 * @param options - 数据目录、沙箱模式、可选能力组、MCP 服务器。
 */
export function bootDshRuntime(options?: DshRuntimeOptions): Promise<DshRuntime> {
  if (!booting) {
    booting = doBoot(options).catch((error) => {
      booting = null
      throw error
    })
  }
  return booting
}

/**
 * 丢掉当前运行时，下一次 boot 用新选项（2026-11-27，MCP 配置热更新用）。
 *
 * 后果：正在跑的 turn 会失去 ctx 而失败 —— 调用方必须保证没有在途轮次
 * （server 在每次起轮前检查配置签名，变了才重置；运行中不重置）。
 */
export async function resetDshRuntime(): Promise<void> {
  const pending = booting
  booting = null
  activeTurnCancels.clear()
  if (!pending) return
  try {
    const runtime = await pending
    await runtime.dispose()
  } catch {
    /* 释放失败不改变"已重置"的事实 */
  }
}

/**
 * 用户点「停止」时中止指定产品会话的 DSH 回合。
 *
 * 必须直接调用 core-agent 的 `cancel({kind:'user'})`：只把数据库问题行标成
 * cancelled 不会打断正在等待计划审批或长期工具调用的 agent loop。
 */
export function cancelDshTurn(sessionKey: string): boolean {
  const key = String(sessionKey ?? '')
  const cancel = activeTurnCancels.get(key)
  if (!cancel) return false
  try {
    cancel('user')
    return true
  } catch {
    return false
  }
}

/**
 * 插话：把用户临时想到的点子插进**正在跑的**这一轮。
 *
 * 引擎语义：agent.steer(message) → 进 next-step 队列 → 当前回合的**下一个步骤边界**
 * 就被消费，成员在那一步看到这条新指令并调整方向（不是打断重来，是接着当前回合改）。
 * 回合已经结束（activeTurnAgents 里没有这一轮）就返回 false，调用方要另想办法
 * （CLI 成员走收件箱，见 core/mailbox.ts 的 appendSteer）。
 */
export function steerDshTurn(sessionKey: string, text: string): boolean {
  const key = String(sessionKey ?? '')
  const body = String(text ?? '').trim()
  const agent = activeTurnAgents.get(key)
  if (!agent || !body) return false
  try {
    agent.steer(
      createUserMessage({
        content: [{ type: 'text', text: body }],
        source: { kind: 'user' },
      }),
    )
    return true
  } catch {
    return false
  }
}

/** 计划卡点「Approve」后，规划回合应立即结束，交给产品调度器建图/拉人。 */
export function approvedPlanNeedsTurnStop(intent: unknown, answer: unknown): boolean {
  const value = intent as { kind?: unknown; approve?: unknown } | null | undefined
  if (String(value?.kind ?? '') !== 'plan-review') return false
  return String(answer ?? '').trim() === String(value?.approve ?? 'Approve')
}

/** 逐级挂载并等待每个插件装载完成；失败时带上阶段名。 */
async function mount(ctx: Context, label: string, plugin: any, config?: unknown): Promise<void> {
  try {
    const fiber = config === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, config)
    await fiber
  } catch (error: any) {
    throw new Error(`[dshRuntime] 挂载 ${label} 失败：${error?.message ?? String(error)}`, { cause: error })
  }
}

async function doBoot(options?: DshRuntimeOptions): Promise<DshRuntime> {
  const dataRoot = options?.dataRoot ?? defaultDataRoot()
  const projectRoot = String(process.env.AT_ROOT ?? process.cwd())
  // 出站 HTTP 代理（2026-11-27，抄 DSH 的 util-http-proxy）：读 HTTP(S)_PROXY / NO_PROXY，
  // 装成 undici 的全局 dispatcher —— web_fetch / MCP streamable-http 等走 fetch 的路径生效。
  // 进程级只装一次；没有代理环境变量时 policy=none，行为不变。
  await ensureHttpProxy()
  // 阶段 2 的验收点：启动即建目录（JSONL 后端本身是首次写入才落盘）
  mkdirSync(dataRoot, { recursive: true })
  const ctx: any = new Context()
  const featureSet = new Set(
    (options?.features ?? String(process.env.AT_DSH_FEATURES ?? DEFAULT_FEATURES).split(','))
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
  const feature = (name: string): boolean => featureSet.has(name) || featureSet.has('all')
  // 进程级沙箱：read-only / workspace-write / danger-full-access。
  // 未指定时保持 local provider（和产品 own 引擎一致的非沙箱行为）。
  const sandboxMode = String(options?.sandboxMode ?? process.env.AT_DSH_SANDBOX ?? '').trim()
  const useSandbox = sandboxMode === 'read-only' || sandboxMode === 'workspace-write' || sandboxMode === 'danger-full-access'

  await mount(ctx, 'sessions', SessionStore)
  await mount(ctx, 'sessionProjections', SessionProjectionRegistry)
  await mount(ctx, 'llm', LlmRuntime)
  // 上下文计量 + 自动压缩：长会话不压会撞窗口（阈值默认按模型 contextWindow 的 80%）
  await mount(ctx, 'tokenMeter', TokenMeter, {})
  await mount(ctx, 'compaction', BasicCompactionEngine, options?.compaction ?? {})
  // 产品自己的提示词已经由 server.ts 拼好，这里不要再叠 harness 身份/运行上下文
  await mount(ctx, 'systemPrompt', SystemPrompt, {
    // 和 DSH 默认一致：带 Harness identity + 运行时上下文；团队业务上下文仍由 AGENTS.md 提供
    includeHarnessIdentity: true,
    includeRuntimeContext: true,
    personaPrefix: '你是一个 AI 助手，用中文回答，简洁直接；不确定就直说，不要编造。',
  })
  await mount(ctx, 'tools', ToolsService, {})
  await mount(ctx, 'toolExecutor', NativeToolExecutor)
  await mount(ctx, 'subprocess', LocalSubprocessRuntime)
  if (useSandbox) {
    // 沙箱栈按需加载：sandbox-local 在部分平台依赖原生 runner，不能拖累普通路径
    const [
      { default: SandboxedFileSystem },
      { default: LocalSandboxProvider },
      { default: PwshSandboxExecutor },
    ] = await Promise.all([
      import('../../engine/fs-fs-sandbox/lib/index.js'),
      import('../../engine/sandbox-sandbox-local/lib/index.js'),
      import('../../engine/shell-pwsh-sandbox/lib/index.js'),
    ])
    await mount(ctx, 'sandboxPolicy', SandboxPolicyService, { mode: sandboxMode, workspaceRoot: process.cwd() })
    await mount(ctx, 'sandbox', LocalSandboxProvider, {})
    await mount(ctx, 'fs', SandboxedFileSystem, {})
    await mount(ctx, 'shellEnv', ShellEnv, {})
    await mount(ctx, 'shell', withBuildCache(PwshSandboxExecutor), {})
  } else {
    await mount(ctx, 'fs', LocalFileSystem, {})
    await mount(ctx, 'shellEnv', ShellEnv, {})
    await mount(ctx, 'shell', withBuildCache(PwshLocalExecutor), {})
  }
  // 文件观察策略（2026-11-27，抄 DSH 的 fs-fs-observation-policy）：
  //   · edit / delete 必须先读过（否则 FS_NOT_OBSERVED）；
  //   · write 写已观测过的文件时带版本 CAS（别人改过就 FS_STALE_VERSION，不让过期内容覆盖）；
  //   · write 没观测过的文件 = 新建（createIfAbsent）。
  // 团队里多个成员改同一个仓库，这一层是"读到旧内容后一写就把别人的改动抹掉"的唯一防线。
  // 代价：覆盖已存在的文件前必须 read（工具会返回明确的重试提示）；
  // 可用 AT_DSH_OBSERVATION=0 关掉（例如对整仓库做批量覆盖的迁移）。
  if (String(process.env.AT_DSH_OBSERVATION ?? '1').trim() !== '0') {
    await mountGroup(ctx, 'fs-observation-policy', async () => {
      const FsObservationPolicy = await import('../../engine/fs-fs-observation-policy/lib/index.js')
      await mount(ctx, 'fs-observation-policy', FsObservationPolicy)
    })
  }
  await mount(ctx, 'workingDirectory', WorkingDirectoryService, {})
  await mount(ctx, 'agents', AgentRegistry)
  // 计划模式：和 DSH 一样是一个插件，不是产品自研的“规划轮”。
  // section 是部署方给的计划规则；只有会话进入 plan mode 时才会出现在 system prompt 里。
  await mount(ctx, 'planMode', PlanModeController, { section: DSH_PLAN_MODE_POLICY })
  // 审批服务：service 名 `approval`，提供 request()/decide()/effectivePolicy()。
  // 默认 policy=ask；每个会话可以用 setApprovalPolicy 覆盖成 never（无人值守）。
  await mount(ctx, 'approval', ApprovalService, {})
  // OTel 服务 + 反馈会话日志上报（2026-11-27，抄 DSH 的 `otel` / `session-telemetry-otel`）。
  // `otel` 只提供通道、不建连接；只有配了反馈地址才挂 backend（默认关）。
  await mount(ctx, 'otel', OTelService, {})
  const feedbackUrl = otelFeedbackUrl()
  if (feedbackUrl) {
    await mount(ctx, 'sessionTelemetry', OpenTelemetrySessionBackend, {
      mode: 'FEEDBACK_ONLY',
      exporter: { url: feedbackUrl },
      processor: { scheduledDelayMillis: 500, maxExportBatchSize: 64, maxQueueSize: 512 },
      shutdownTimeoutMillis: 3000,
    })
  }
  // 工作区 AGENTS.md 基线：和 DSH base bundle 一样由 agent-instructions 注入一次。
  // 默认上限 8KB（约 4k token），避免用户项目里超大 AGENTS.md 每轮都拖满上下文；
  // 需要完整规则时用 AT_AGENTS_MAX_BYTES 调大。
  await mount(ctx, 'agent-instructions', AgentInstructions, {
    maxBytes: Math.max(0, Number(process.env.AT_AGENTS_MAX_BYTES ?? 8192) || 8192),
  })
  await mount(ctx, 'sessionPersistence', SessionPersistenceJsonl, { root: dataRoot })
  await mount(ctx, 'tool-fs', ToolFs, { applyPatch: feature('tools') })
  await mount(ctx, 'tool-fs-search', ToolFsSearch, { sampleOverCapGlobResults: false })
  await mount(ctx, 'tool-pwsh', ToolPwsh, {})
  await mount(ctx, 'agentLoop', AgentLoop, { agents: [] })

  // ── 可选能力组（源码在 engine/，默认按组挂载；失败只告警不拖垮核心）──────────
  if (feature('resilience')) {
    await mountGroup(ctx, 'resilience', async () => {
      await mount(ctx, 'llm-retry', LlmRetry, {})
      await mount(ctx, 'session-checkpoint-policy', CheckpointPolicy)
      await mount(ctx, 'tool-result-pruner', ToolResultPruner, {})
      await mount(ctx, 'spill-local', SpillLocal, { root: join(dataRoot, 'spill') })
      await mount(ctx, 'spill-policy', SpillPolicy, { maxInlineTokens: 12_500 })
      await mount(ctx, 'image-offload', ImageOffload)
    })
  }
  if (feature('subagent')) {
    await mountGroup(ctx, 'subagent', async () => {
      await mount(ctx, 'subagents', SubagentRuntime, {})
      await mount(ctx, 'subagent-spawn', SpawnInProcessProvider, { providerName: 'spawn' })
      await mount(ctx, 'subagent-fork', ForkInProcessProvider, { providerName: 'fork' })
      // spawn：全新上下文；fork：继承已完成轮次
      await mount(ctx, 'tool-subagent', ToolSubagent, { provider: 'spawn', toolName: 'subagent', maxDepth: 1 })
      await mount(ctx, 'tool-subagent-fork', ToolSubagent, { provider: 'fork', toolName: 'subagent_fork', maxDepth: 1 })
      await mount(ctx, 'tool-subagent-control', ToolSubagentControl)
    })
  }
  if (feature('tools')) {
    await mountGroup(ctx, 'tools', async () => {
      await mount(ctx, 'tool-todo', ToolTodo, { allowParallelInProgress: true })
      await mount(ctx, 'jobs-local', JobsLocal, {})
      await mount(ctx, 'tool-jobs', ToolJobs, {})
      await mount(ctx, 'tool-present', ToolPresent, {})
      await mount(ctx, 'tool-str-replace-editor', ToolStrReplace, {})
      // 网络取页：不依赖 key 的 http fetch；搜索需要 DeepSeek key，这里不开
      await mount(ctx, 'web-runtime', WebRuntime, { fetchProvider: 'http', searchProvider: '' })
      await mount(ctx, 'web-fetch-http', WebFetchHttp, {})
      await mount(ctx, 'tool-web', ToolWeb, { fetch: true, search: false })
    })
  }
  if (feature('goal')) {
    await mountGroup(ctx, 'goal', async () => {
      await mount(ctx, 'goals', GoalService, {})
      await mount(ctx, 'tool-goal', ToolGoal, {})
      await mount(ctx, 'goal-round-driver', GoalRoundDriver)
    })
  }
  if (feature('skill')) {
    await mountGroup(ctx, 'skill', async () => {
      await mount(ctx, 'skills', SkillRegistry, {})
      await mount(ctx, 'skill-filesystem', SkillFilesystem, {
        includeDefaultRoots: false,
        customSkillDirs: [join(projectRoot, 'Release', 'data', 'skills')],
        watch: false,
      })
      await mount(ctx, 'tool-skill', ToolSkill, {})
    })
  }
  if (feature('schedule')) {
    await mountGroup(ctx, 'schedule', async () => {
      await mount(ctx, 'storage', Storage, {})
      await mount(ctx, 'storage-json', StorageJson, { root: join(dataRoot, 'storage') })
      await mount(ctx, 'storage-domain', StorageDomain, { backend: 'json' })
      await mount(ctx, 'schedule', ScheduleService, {})
      await mount(ctx, 'tool-schedule', ToolSchedule)
    })
  }
  if (feature('mcp') || (options?.mcpServers ?? []).length > 0) {
    // 先挂资源服务：mcp-client 的 server-context 会 inject mcpResources 来发布资源工具
    await mountGroup(ctx, 'mcp-resources', async () => {
      await mount(ctx, 'mcp-resources', McpResourceRuntime)
    })
    for (const [index, server] of (options?.mcpServers ?? []).entries()) {
      const name = String((server as any).serverName ?? (server as any).name ?? `mcp-${index}`)
      await mountGroup(ctx, `mcp:${name}`, async () => {
        await mount(ctx, `mcp:${name}`, McpClient, server)
      })
    }
  }
  if (feature('workflow')) {
    await mountGroup(ctx, 'workflow', async () => {
      await mount(ctx, 'ptc-runtime', NodePtcRuntime, {
        launch: {
          kind: 'node-script',
          executable: process.execPath,
          bootstrapPath: join(projectRoot, 'engine', 'ptc-runtime-ptc-runtime-node', 'lib', 'process-entry.js'),
        },
      })
      await mount(ctx, 'workflow-engine', PtcWorkflowEngine, {})
      await mount(ctx, 'tool-workflow', ToolWorkflow, {})
    })
  }
  if (feature('askuser')) {
    await mountGroup(ctx, 'askuser', async () => {
      await mount(ctx, 'userQuestions', UserQuestionService, {})
      await mount(ctx, 'tool-ask-user', ToolAskUser, {})
    })
  }

  return {
    ctx,
    dataRoot,
    features: [...featureSet],
    dispose: async () => {
      // 每成员 provider 是跨轮常驻的（子 agent 可能在轮末之后还要用），统一在运行时销毁
      for (const slot of providerSlots.values()) {
        try {
          slot.release()
        } catch {
          /* ignore */
        }
      }
      providerSlots.clear()
      booting = null
      await ctx.fiber.dispose()
    },
  }
}

/** 可选能力组：一个组失败只告警，核心会话仍可用。 */
async function mountGroup(ctx: Context, label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (error: any) {
    const message = `[dshRuntime] 可选能力组 ${label} 未启用：${error?.message ?? String(error)}`
    ctx.logger.warn(message)
    console.warn(message)
  }
}

/** 产品会话键 → 稳定的 DSH 会话 id（持久化按 id 分目录，必须是安全字符串）。 */
export function dshSessionIdOf(sessionKey: string): string {
  const hash = createHash('sha1').update(String(sessionKey)).digest('hex').slice(0, 24)
  return `at-${hash}`
}

/** 只保留 DSH schema DSL 认识的注解。 */
const SCHEMA_ANNOTATIONS = ['description', 'title', 'default', 'examples', 'enum', 'const'] as const

function pickAnnotations(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of SCHEMA_ANNOTATIONS) {
    if (node[key] !== undefined) out[key] = node[key]
  }
  return out
}

/** JSON Schema 值节点 → DSH 的 ValueSchemaSpec（递归）。 */
function toValueSpec(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object') return { type: 'json' }
  const n = node as Record<string, unknown>
  if (Array.isArray(n.oneOf)) {
    return { oneOf: n.oneOf.map(toValueSpec), ...pickAnnotations(n) }
  }
  const type = String(n.type ?? 'json')
  if (type === 'array') {
    return {
      type: 'array',
      ...(n.items ? { items: toValueSpec(n.items) } : {}),
      ...pickAnnotations(n),
    }
  }
  if (type === 'object') {
    return {
      type: 'object',
      additionalProperties: n.additionalProperties === true,
      ...(n.properties ? { properties: toParameterSpec(n) } : {}),
      ...pickAnnotations(n),
    }
  }
  if (type === 'string' || type === 'number' || type === 'integer' || type === 'boolean' || type === 'null') {
    return { type, ...pickAnnotations(n) }
  }
  return { type: 'json', ...pickAnnotations(n) }
}

/** `{type:'object',properties,required[]}` → DSH 的 per-property ParameterSchemaSpec。 */
function toParameterSpec(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return {}
  const s = schema as Record<string, unknown>
  const required = new Set(Array.isArray(s.required) ? s.required.map(String) : [])
  const properties = (s.properties ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(properties)) {
    out[key] = {
      ...toValueSpec(value),
      ...(required.has(key) ? { required: true } : {}),
    }
  }
  return out
}

/** 产品额外工具 → DSH ToolDefinition（输出统一是 string，渲染成文本块）。 */
function toDshTool(tool: DshExtraTool) {
  return defineTool({
    name: tool.def.name,
    description: tool.def.description,
    parameters: toParameterSpec(tool.def.parameters) as never,
    output: {
      schema: { type: 'string' } as never,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value ?? '') }] as never,
    },
    execute: async (args: unknown) => String(await tool.run((args ?? {}) as Record<string, unknown>)),
  })
}

/** 会话是否已经落过盘（决定 create 还是 resume）。 */
async function sessionExists(ctx: any, sessionId: string): Promise<boolean> {
  try {
    const persistence = ctx.get('sessionPersistence')
    if (!persistence) return false
    return (await persistence.stat(sessionId)) !== undefined
  } catch {
    return false
  }
}

/** 写文件类工具：只有它们的参数里有整段正文，值得边生成边预览。 */
const LIVE_WRITE_TOOLS = new Set(['write', 'str_replace_editor'])

/**
 * 从**可能还没收完**的 JSON 里取一个字符串字段。
 *
 * `tool-call-delta` 吐的是参数增量：正文写到一半时 JSON 是断的（没有收尾引号）。
 * 想做到「文件还在生成，代码区就跟着长」，只能自己从半截 JSON 里抠。
 *
 * `closed` 表示这个字段的收尾引号已经到齐 —— 路径必须等 closed，
 * 否则会拿着半截路径（`src/fo`）去 mkdir，工作区里留下一堆垃圾目录。
 */
function partialStringField(
  json: string,
  field: string,
): { value: string; closed: boolean } | null {
  const key = `"${field}"`
  const k = json.indexOf(key)
  if (k < 0) return null
  let i = json.indexOf(':', k + key.length)
  if (i < 0) return null
  i += 1
  while (i < json.length && /\s/.test(json[i])) i += 1
  if (json[i] !== '"') return null
  i += 1
  let out = ''
  while (i < json.length) {
    const c = json[i]
    if (c === '\\') {
      const n = json[i + 1]
      if (n === undefined) return { value: out, closed: false }
      if (n === 'u') {
        const hex = json.slice(i + 2, i + 6)
        if (hex.length < 4 || /[^0-9a-fA-F]/.test(hex)) return { value: out, closed: false }
        out += String.fromCharCode(parseInt(hex, 16))
        i += 6
        continue
      }
      const map: Record<string, string> = {
        '"': '"',
        '\\': '\\',
        '/': '/',
        n: '\n',
        r: '\r',
        t: '\t',
        b: '\b',
        f: '\f',
      }
      out += map[n] ?? n
      i += 2
      continue
    }
    if (c === '"') return { value: out, closed: true }
    out += c
    i += 1
  }
  return { value: out, closed: false }
}

/**
 * 跑一轮：创建/恢复 agent → followup 一条用户消息 → 等 idle → 收文本/用量/工具轨迹。
 *
 * 并发安全：每轮注册独立 provider（唯一名），轮末注销；成员之间不会串 baseUrl/apiKey。
 */
export async function runDshTurn(params: DshTurnParams): Promise<DshTurnResult> {
  const runtime = await bootDshRuntime()
  const ctx: any = runtime.ctx
  const startedAt = Date.now()
  const turnAbort = new AbortController()
  const firstEventTimeoutMs = Math.max(
    1_000,
    Number(process.env.AT_DSH_FIRST_EVENT_MS ?? 180_000) || 180_000,
  )
  const firstVisibleOutputMs = Math.max(
    firstEventTimeoutMs,
    Number(process.env.AT_DSH_FIRST_OUTPUT_MS ?? 180_000) || 180_000,
  )
  const idleTimeoutMs = Math.max(
    1_000,
    Number(process.env.AT_DSH_IDLE_MS ?? 180_000) || 180_000,
  )

  const { provider } = ensureProvider(ctx, params.member, params.maxTokens, turnAbort.signal)

  const sessionId = dshSessionIdOf(params.sessionKey)
  const agentOptions = {
    provider,
    model: params.member.model,
    maxTokens: params.maxTokens,
  }

  let text = ''
  let reasoning = ''
  let input = 0
  let output = 0
  let reasoningTokens = 0
  let steps = 0
  let firstTextMs: number | null = null
  let lastAgentError = ''
  let cancelledByUser = false
  let timeoutReason: DshTurnResult['timeoutReason'] | undefined
  let lastActivityAt = startedAt
  let sawModelActivity = false
  let waitingForUser = 0
  const markActivity = () => {
    sawModelActivity = true
    lastActivityAt = Date.now()
  }
  /** 工具调用开始时间：callId → { name, args, at } */
  const pendingCalls = new Map<string, { name: string; args: string; at: number }>()
  /** 参数增量按 index 累积：index → { name, args }（tool-call-delta 用 index 归位）。 */
  const liveArgs = new Map<string, { name: string; args: string }>()
  /**
   * 本轮起的后台 job：jobId → { callId, owner, cursor }。
   *
   * cursor 是这个 job 的 output ring 读取游标（字节偏移）——照着 DSH 的语义：
   * 事件只通知"ring 变长了"，具体内容用 readAt 从自己的游标读，服务端从不推 payload。
   */
  const jobCalls = new Map<string, { callId: string; owner: string; cursor: number }>()
  const offs: Array<() => void> = []
  /** 本轮的子孙会话（子 agent）：它们的 usage/工具事件也算进这一轮。 */
  const descendants = new Set<string>()

  /** 识别并登记本轮的子/孙会话，返回是否属于本轮的 lineage。 */
  const trackSession = (session: any): boolean => {
    const id = String(session?.id ?? '')
    if (!id) return false
    if (id === sessionId) return true
    if (descendants.has(id)) return true
    const parent = String(session?.header?.parentSession ?? '')
    if (parent === sessionId || descendants.has(parent)) {
      descendants.add(id)
      return true
    }
    return false
  }

  // 最小 OTLP 追踪（2026-11-27）：没有 AT_OTEL_ENDPOINT 时是空操作。
  // turn/end 时异步 POST，不阻塞这一轮；失败只告警。
  const tracer = createTurnTracer({
    sessionKey: params.sessionKey,
    workspace: params.workspace,
    memberName: params.member.name,
    model: params.member.model,
  })

  const onSessionEvent = (session: any, event: any): void => {
    if (!trackSession(session)) return
    tracer.addEvent(event)
    const type = String(event?.type ?? '')
    if (type === 'tool/call') {
      markActivity()
      const data: any = event.data ?? event
      const callId = String(data.callId ?? '')
      steps += 1
      pendingCalls.set(callId, {
        name: String(data.name ?? ''),
        args: String(data.arguments ?? ''),
        at: Date.now(),
      })
      try {
        params.onToolCall?.({
          name: String(data.name ?? ''),
          args: String(data.arguments ?? ''),
          callId,
        })
      } catch {
        /* 观测回调不影响主流程 */
      }
      if (params.maxSteps && steps > params.maxSteps) {
        try {
          const agent = ctx.agents.get(sessionId)
          agent?.cancel({ kind: 'user' })
        } catch {
          /* 终止失败不影响结果回收 */
        }
      }
    } else if (type === 'tool/result') {
      markActivity()
      const data: any = event.data ?? event
      const message: any = data.message ?? {}
      const callId = String(message.toolCallId ?? data.callId ?? '')
      const call = pendingCalls.get(callId)
      if (!call) return
      pendingCalls.delete(callId)
      const resultText = (Array.isArray(message.content) ? message.content : [])
        .filter((b: any) => b?.type === 'text')
        .map((b: any) => String(b.text ?? ''))
        .join('')
      const ok = message.isError !== true
      try {
        params.onTool?.(call.name, call.args, resultText, Date.now() - call.at, ok, callId)
      } catch {
        /* 观测回调不影响主流程 */
      }
    } else if (type === 'job/registered') {
      markActivity()
      // 后台 job 与 tool call 的对应关系只在 session 事件里（JobView 不带 toolCall）。
      // jobs 服务的 registered 事件拿不到 callId，所以这里登记，output 事件按 jobId 找回来。
      const data: any = event.data ?? event
      const jobId = String(data.jobId ?? '')
      const callId = String(data.toolCall?.callId ?? '')
      const owner = String(data.owner ?? '')
      if (!jobId || !callId) return
      if (!pendingCalls.has(callId) && owner !== sessionId) return
      jobCalls.set(jobId, { callId, owner, cursor: 0 })
    }
  }

  const onAssistantStream = (payload: any): void => {
    const agentId = String(payload?.agent?.id ?? '')
    const isParent = agentId === sessionId
    const isChild = !isParent && trackSession(payload?.agent?.session)
    if (!isParent && !isChild) return
    const frame: any = payload?.frame
    if (!frame) return
    markActivity()
    if (frame.type === 'chunk') {
      const chunk: any = frame.chunk
      if (chunk?.type === 'text-delta') {
        // 子 agent 的正文不混进成员最终回复；只有父 agent（含它消费子结果的续轮）上屏
        if (!isParent) return
        const piece = String(chunk.text ?? '')
        if (!piece) return
        text += piece
        if (firstTextMs === null) firstTextMs = Date.now() - startedAt
        try {
          params.onDelta?.({ text: piece })
        } catch {
          /* ignore */
        }
      } else if (chunk?.type === 'reasoning-delta') {
        if (!isParent) return
        const piece = String(chunk.text ?? '')
        if (!piece) return
        reasoning += piece
        try {
          params.onDelta?.({ reasoning: piece })
        } catch {
          /* ignore */
        }
      } else if (chunk?.type === 'tool-call-delta') {
        if (!isParent) return
        const key = String(chunk.index ?? chunk.id ?? '0')
        const cur = liveArgs.get(key) ?? { name: '', args: '' }
        if (typeof chunk.name === 'string' && chunk.name) cur.name = chunk.name
        cur.args += String(chunk.argumentsDelta ?? '')
        liveArgs.set(key, cur)
        if (!cur.name || !LIVE_WRITE_TOOLS.has(cur.name) || !params.onLiveWrite) return
        const pathField =
          partialStringField(cur.args, 'path') ?? partialStringField(cur.args, 'file_path')
        const content =
          partialStringField(cur.args, 'content') ?? partialStringField(cur.args, 'file_text')
        if (!pathField?.closed || !pathField.value.trim() || !content) return
        try {
          params.onLiveWrite({ path: pathField.value, content: content.value, tool: cur.name })
        } catch {
          /* 预览失败不影响主流程 */
        }
      } else if (chunk?.type === 'usage') {
        const usage = chunk.usage ?? {}
        input += Math.max(0, Number(usage.inputTokens) || 0)
        output += Math.max(0, Number(usage.outputTokens) || 0)
        reasoningTokens += Math.max(0, Number(usage.reasoningTokens) || 0)
      }
    }
  }

  // 全局监听（cordis 的 session/event 带 session 参数，自己按 id 过滤）
  offs.push(ctx.on('session/event', onSessionEvent))
  offs.push(ctx.on('agent/assistant-stream', onAssistantStream))
  offs.push(ctx.on('agent/error', (payload: any) => {
    if (!trackSession(payload?.agent?.session)) return
    lastAgentError = String(payload?.error?.message ?? payload?.error ?? 'agent error')
  }))

  /**
   * 后台 job 的增量输出 → 产品步骤（2026-11-26）
   *
   * DSH 的 jobs 服务在每次 ring 追加时发一条 `output` 事件（只带 id + total），
   * 消费者按自己的游标 `readAt` 取增量。这里按 callId 归位到本轮的工具步骤：
   * pwsh 用 run_in_background（或前台超时自动转后台）起的命令，
   * 界面就能在它跑完之前看到日志，而不是一直停在「运行命令」。
   */
  const jobsService = ctx.get('jobs')
  if (jobsService?.events?.subscribe && params.onToolUpdate) {
    try {
      // 过滤器用 'all' 而不是 'scope'：实测（2026-11-26）在根 ctx 上订阅 'scope' 收不到
      // 任何事件（root 本身不持有 agent owner）。安全性不靠过滤器 —— 下面按
      // callId / owner 双重校验，只处理本轮自己的 job。
      const offJobs = jobsService.events.subscribe({ owners: 'all' }, (event: any) => {
        if (!event || typeof event !== 'object') return
        const type = String(event.type ?? '')
        // registered 不在这里处理：JobView 不带 toolCall，拿不到 callId。
        // 对应关系由上面的 session 事件 `job/registered` 登记。
        if (type !== 'output' && type !== 'settled') return
        if (type === 'output') {
          const jobId = String(event.id ?? '')
          const rec = jobCalls.get(jobId)
          if (!rec) return
          try {
            const read = jobsService.readAt(jobId, rec.cursor, rec.owner || undefined)
            const text = (read?.chunks ?? []).map((c: any) => String(c.text ?? '')).join('')
            const next = Number(read?.next)
            if (Number.isFinite(next) && next >= rec.cursor) rec.cursor = next
            if (!text) return
            params.onToolUpdate?.({ callId: rec.callId, text, jobId })
          } catch {
            /* 读不到（job 已被回收/越权）不影响主流程 */
          }
          return
        }
        if (type === 'settled') {
          const job = event.job ?? {}
          const jobId = String(job.id ?? '')
          const rec = jobCalls.get(jobId)
          if (!rec) return
          // 先把尾部的最后一段读干净，再报终态
          let rest = ''
          try {
            const read = jobsService.readAt(jobId, rec.cursor, rec.owner || undefined)
            rest = (read?.chunks ?? []).map((c: any) => String(c.text ?? '')).join('')
          } catch {
            /* ignore */
          }
          const ok = String(job.status ?? '') === 'completed'
          params.onToolUpdate?.({ callId: rec.callId, text: rest, jobId, done: true, ok })
          jobCalls.delete(jobId)
        }
      })
      offs.push(offJobs)
    } catch {
      /* 没挂 jobs（精简部署）就退化成"只能等工具结果"，不影响主流程 */
    }
  }

  // 重复工具调用守卫（2026-11-27）：engine 这一版没有 `repeat-tool-reminder` 包，
  // 但"同一工具+同一参数反复调"是成员打转/烧钱的常见方式。前 N 次放行，第 N+1 次
  // 在 pre-execute 直接 deny（把原因写进工具结果教它换方法）；job_output/job_list 豁免。
  const repeatLimit = repeatToolLimit()
  if (repeatLimit > 0) {
    const repeatGuard = createRepeatGuard(repeatLimit)
    offs.push(ctx.on('tools/pre-execute', async (exec: any, next: () => Promise<any>) => {
      if (!trackSession(exec?.agent?.session)) return next()
      const verdict = repeatGuard.check(String(exec?.name ?? ''), exec?.arguments ?? {})
      if (!verdict.repeat) return next()
      return { kind: 'deny', reason: verdict.reason }
    }))
  }

  // 工具调用超时（2026-11-27）：engine 没有 `tool-call-timeout-policy` 包，这里用
  // `tools/execute` 包装实现最小版——预算内没结束就 abort 工具信号并抛结构化超时错误。
  // 会等人/等子 agent/轮询后台 job 的工具豁免（见 capability/toolTimeout.ts）。
  offs.push(ctx.on('tools/execute', async (exec: any, next: () => Promise<any>) => {
    if (!trackSession(exec?.agent?.session)) return next()
    const toolName = String(exec?.name ?? '')
    let declared = Number(exec?.timeoutMs) || 0
    if (!declared) {
      try {
        declared = Number(ctx.tools.get(toolName, exec?.agent)?.timeoutMs) || 0
      } catch {
        declared = 0
      }
    }
    const decision = toolTimeoutBudget(toolName, declared)
    if (!decision.budgetMs) return next()
    const parent = exec.signal
    const controller = new AbortController()
    const onAbort = () => controller.abort(parent?.reason)
    if (parent?.aborted) controller.abort(parent.reason)
    else parent?.addEventListener?.('abort', onAbort, { once: true })
    const previousSignal = exec.signal
    exec.signal = controller.signal
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(toolTimeoutMessage(toolName, decision.budgetMs)))
    }, decision.budgetMs)
    const body = Promise.resolve().then(() => next())
    // 超时后工具可能还在跑：把它的 reject 吃掉，避免 unhandled rejection
    body.catch(() => {
      /* ignore */
    })
    try {
      return await Promise.race([
        body,
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => {
              if (timedOut) reject(new Error(toolTimeoutMessage(toolName, decision.budgetMs)))
            },
            { once: true },
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
      parent?.removeEventListener?.('abort', onAbort)
      exec.signal = previousSignal
    }
  }))

  // DSH 原生审批的产品应答器：按 lineage 过滤，父 agent 和它本轮派出的子 agent
  // 都走同一个产品队列。
  //
  // 审批是否发生完全由 DSH 决定，例如工具申请 sandbox_permissions 提权。
  // 产品不再根据命令文本、文件内容或工作区路径自行判断危险动作。
  // per-session policy ask/never、一次性 grant 和 approval/asked → decided
  // 审计都由 interaction-user-approval 负责；这里只负责把请求交给产品 UI。
  if (params.gate) {
    const gate = params.gate

    // DSH 的 answerer：把"要不要批准"透传给产品前端（Web UI 弹卡 / approvals 表排队）。
    offs.push(ctx.on('approval/request', async (req: any, next: () => Promise<any>) => {
      // 并发回合各有自己的 answerer；不是本回合 lineage 的请求交给下一个，
      // 不能直接返回 unavailable 抢答。
      if (!trackSession(req?.agent?.session)) return next()
      // allow：直接放行，但仍然经过 DSH 的 approval/asked → decided 审计。
      if (params.approvalPolicy === 'allow') return 'allowed-once'
      try {
        const allowed = await gate.ask({
          tool: String(req?.toolName ?? ''),
          reason: String(req?.reason ?? 'DSH 原生审批请求'),
          agent: params.member.name,
        })
        return allowed ? 'allowed-once' : 'rejected'
      } catch {
        // 产品 UI 不可用时 fail-closed；不把异常抛给 DSH 的审批服务。
        return 'unavailable'
      }
    }))
  }

  // 产品问答桥：ask_user_question → 产品前端问题面板，答案回来后作为工具结果。
  if (params.askUser) {
    const askUser = params.askUser
    offs.push(ctx.on('user-questions/request', async (request: any, next: () => Promise<any>) => {
      const agent = request?.agent
      if (!trackSession(agent?.session)) return next()
      const questions = Array.isArray(request?.questions) ? request.questions : []
      if (questions.length === 0) return next()
      const answers: Array<{ id: string; selected: string[]; custom?: string }> = []
      for (const question of questions) {
        const options = (Array.isArray(question.options) ? question.options : [])
          .map((option: any) => String(option?.label ?? option))
        waitingForUser += 1
        let text = ''
        try {
          text = String(await askUser({
            question: String(question.question ?? ''),
            ...(question.detail === undefined ? {} : { detail: String(question.detail) }),
            ...(question.header === undefined ? {} : { header: String(question.header) }),
            options,
            ...(question.multiSelect === true ? { multiSelect: true } : {}),
            // 计划评审（exit_plan_mode）带着 intent 过来：交给产品渲染成计划卡。
            ...(question.intent === undefined ? {} : { intent: question.intent }),
            ...(request?.signal === undefined ? {} : { signal: request.signal }),
          }))
        } finally {
          waitingForUser = Math.max(0, waitingForUser - 1)
          markActivity()
        }
        if (approvedPlanNeedsTurnStop(question.intent, text)) {
          activeTurnCancels.get(params.sessionKey)?.('plan-approved')
        }
        const selected = options.includes(text) ? [text] : []
        answers.push({
          id: String(question.id ?? ''),
          selected,
          ...(selected.length > 0 ? {} : { custom: text }),
        })
      }
      return { answers }
    }))
  }

  let handle: any
  let activeCancel: ((reason?: 'user' | 'plan-approved' | 'timeout') => void) | null = null
  let watchdogTimer: ReturnType<typeof setInterval> | null = null
  try {
    // 工具约束：plan 是唯一例外（DSH plan mode 不摘工具）；readonly 仍摘到只读集。
    const readonly = params.mode === 'readonly' || params.mode === 'plan'
    const setup = (agentCtx: any) => {
      // 成员人格（agents.system_prompt）：作为 per-agent 的 system prompt section 注入。
      // 以前这个字段只在成员编辑框里躺着，模型从来收不到 —— 这是注册中心对照表里
      // "persona 可编辑" 的真实缺口（2026-11-27）。
      const persona = String(params.memberPersona ?? '').trim()
      if (persona) {
        try {
          agentCtx.systemPrompt?.section({
            name: 'product:member-persona',
            order: 1,
            text: persona.slice(0, 8000),
            interpolate: false,
          })
        } catch {
          /* 提示词分节失败不该拖垮这一轮：退回无人格运行 */
        }
      }
      const allow = params.allowTools ? new Set(params.allowTools) : null
      // tools.restrict 只认 native/global 工具；board_*/task_* 是 scoped extraTools，
      // 不能出现在 allow 里，否则会抛 unknown global tool。
      const NATIVE = new Set([
        'read', 'write', 'edit', 'apply_patch', 'str_replace_editor',
        'glob', 'grep', 'pwsh', 'todo_write', 'present', 'web_fetch', 'ask_user_question',
        // 后台 job 的读取/终止：pwsh 的 run_in_background 产物靠它们收
        // （以前漏了这三个 → 白名单一 restrict，成员起了 job 也读不到输出）
        'job_output', 'job_list', 'job_kill',
      ])
      const nativeAllow = allow ? [...allow].filter((n) => NATIVE.has(n)) : []
      // MCP 工具（2026-11-27）：用户显式配置的外部工具，由 boot 时挂的 mcp-client
      // 注册成**全局**工具，名字以 `mcp__<server>__` 开头，不走 extraTools。
      // 以前它们和团队工具一起走 extraTools + 角色白名单，结果被 MEMBER_TOOLS 过滤掉，
      // 成员任务轮根本拿不到 MCP 工具 —— 这里按前缀单独放行。
      //
      // 还要按"实际已挂载的全局工具"过滤 allow/deny 名单：features 关掉某组能力时，
      // 名单里的 todo_write / web_fetch 等并不存在，直接传给 restrict 会抛
      // "unknown global tool"（实测把只读轮整轮打挂）。
      let globalNames: string[] = []
      try {
        globalNames = agentCtx.tools.definitions().map((definition: any) => String(definition?.name ?? ''))
      } catch {
        globalNames = []
      }
      const mounted = new Set(globalNames)
      const mcpNames = globalNames.filter((name) => name.startsWith('mcp__'))
      const allowKnown = nativeAllow.filter((name) => mounted.has(name))
      // 2026-11-24：抄 DSH —— **plan mode 不摘工具**。
      // 安全由 sandbox（plan 一律 read-only）+ 审批闸门负责；plan:policy 只负责“先设计后执行”。
      // 工具的“有没有”不再用来表达模式，否则模型没法读代码、只能靠猜（我们之前 0 工具的问题）。
      if (params.mode === 'plan') {
        // 规划阶段只留只读探索：不再把 skill / pwsh / 写文件 / todo / job 等
        // 重工具塞给模型。实测模型会先加载三个技能，再花 8000 字思考角色语义，
        // 计划还没写就烧掉两分钟。exit_plan_mode 不在 deny 里，提交计划不受影响。
        const planDeny = [
          'skill', 'pwsh', 'write', 'edit', 'apply_patch', 'str_replace_editor',
          'web_fetch', 'ask_user_question', 'todo_write', 'present',
          'job_output', 'job_list', 'job_kill',
          // MCP 资源读取工具不走 `mcp__` 前缀（是平台内置的全局工具），
          // 只按 mcpNames 过滤会漏掉它们 —— 计划轮同样不该碰外部系统。
          'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
        ].filter((name) => mounted.has(name))
        // MCP 工具不受沙箱约束（可能写外部系统）：和产品旧行为一致，计划轮不暴露。
        const deny = [...planDeny, ...mcpNames]
        if (deny.length) agentCtx.tools.restrict({ deny })
      } else if (allow) {
        // 成员任务白名单 + 用户显式配置的 MCP 工具
        agentCtx.tools.restrict({ allow: [...allowKnown, ...mcpNames] })
      } else if (readonly) {
        // 只读 = 不能改文件；但读 / 抓网页 / 问用户 / 记事这些**无副作用**工具仍要保留。
        // 2026-11-25 聊天页签改只读后发现：只留 read/glob/grep 会把 ask_user_question
        // 一起摘掉 —— 纯聊天里模型不能向用户提问，是明显回归（e2e 的 ask 场景抓到的）。
        // 这里的 allow 不含 mcp__ → MCP 工具自动被遮住（外部副作用不进只读轮）。
        agentCtx.tools.restrict({
          allow: ['read', 'glob', 'grep', 'web_fetch', 'job_output', 'job_list', 'todo_write', 'present', 'ask_user_question'].filter(
            (name) => mounted.has(name),
          ),
        })
      }
      // 团队协作 / MCP 工具：注册进这个 agent 的 scope，dispose 时自动摘除。
      // 规划/只读轮不注册：board_publish / delegate 这些有外部副作用，
      // 规划期只读探索用不到（native 工具已经全部保留）。
      if (!readonly) {
        for (const tool of params.extraTools ?? []) {
          if (allow && !allow.has(String(tool.def.name))) continue
          agentCtx.tools.register(toDshTool(tool))
        }
      }
      // 产品审批闸门在下面按「本轮 lineage」统一注册（子 agent 也要过同一道闸）
    }
    const exists = await sessionExists(ctx, sessionId)
    if (exists) {
      handle = await ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions,
        setup,
      })
      // 每轮 provider 名不同：恢复后必须把本轮 provider 记进会话，否则会拿旧 provider 名
      handle.agent.model.select({
        provider,
        model: params.member.model,
      })
    } else {
      handle = await ctx.agents.create({
        sessionId,
        meta: { cwd: params.workspace },
        agentOptions,
        setup,
      })
    }
    const cancelThisTurn = (reason: 'user' | 'plan-approved' | 'timeout' = 'user') => {
      if (reason === 'user') cancelledByUser = true
      if (!turnAbort.signal.aborted) {
        turnAbort.abort(
          new Error(
            reason === 'timeout'
              ? `timeout: dsh ${timeoutReason ?? 'canceled'}`
              : reason === 'plan-approved'
                ? 'plan-approved'
                : '用户已停止本轮',
          ),
        )
      }
      try {
        handle.agent.cancel({ kind: 'user' })
      } catch {
        /* 已经结束的回合无需再取消 */
      }
    }
    activeCancel = cancelThisTurn
    activeTurnCancels.set(params.sessionKey, cancelThisTurn)
    activeTurnAgents.set(params.sessionKey, handle.agent)

    // 模型网关可能建立连接后永远不吐任何数据。以前 only 用户点停止能退出，
    // 实测会出现 20+ 分钟“正在处理”。这里同时约束首事件、首个可见产出和流式静默；
    // 等用户回答或工具正在执行时暂停，避免把正常等待误杀。
    watchdogTimer = setInterval(() => {
      if (timeoutReason || waitingForUser > 0 || pendingCalls.size > 0) return
      const now = Date.now()
      if (!sawModelActivity && now - startedAt >= firstEventTimeoutMs) {
        timeoutReason = 'first-event'
      } else if (!text.trim() && steps === 0 && now - startedAt >= firstVisibleOutputMs) {
        timeoutReason = 'no-visible-output'
      } else if (sawModelActivity && now - lastActivityAt >= idleTimeoutMs) {
        timeoutReason = 'idle'
      }
      if (!timeoutReason) return
      lastAgentError =
        `timeout: dsh ${timeoutReason} ` +
        `(first-event=${firstEventTimeoutMs}ms, first-output=${firstVisibleOutputMs}ms, idle=${idleTimeoutMs}ms)`
      cancelThisTurn('timeout')
    }, 1000)
    if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref()

    // 权限 → 会话级 sandbox mode。read-only/plan 一律按 read-only 执行。
    // 没挂沙箱栈（测试/不支持平台）时不写事件，行为回退到 local provider。
    if (ctx.get('sandboxPolicy')) {
      const effective = readonly ? 'read-only' : (params.permission ?? 'workspace-write')
      setSandboxMode(handle.agent.session, effective)
    }

    // 审批策略 → DSH session 级 policy（2026-11-27）。
    // 只在和当前生效值不同时写事件，避免每轮都追加一条 approval/policy。
    // `allow`（自动批准）是产品层语义：DSH 只认 ask/never，所以对 DSH 映射成 ask，
    // 由下面的 answerer 直接返回 allowed-once（审计仍记 approval/asked + decided）。
    if (params.approvalPolicy) {
      const dshPolicy = params.approvalPolicy === 'never' ? 'never' : 'ask'
      try {
        const approval = ctx.get('approval')
        if (approval && approval.effectivePolicy(handle.agent.session) !== dshPolicy) {
          setDshApprovalPolicy(handle.agent.session, dshPolicy)
        }
      } catch (error: any) {
        console.warn(`[dshRuntime] 设置审批策略失败：${String(error?.message ?? error).slice(0, 160)}`)
      }
    }

    // 计划模式：进入 DSH 原生 plan mode（落一条 plan/mode 事件）。
    // section / exit_plan_mode / Approve·Keep planning 审批都由 plan-plan-mode 插件负责；
    // 这里只负责“这一轮在 plan mode 里跑”，不摘工具、不设固定步数。
    let planModeService: any
    if (params.mode === 'plan') {
      planModeService = ctx.get('planMode')
      if (!planModeService?.set) throw new Error('planMode 插件未挂载：无法进入计划模式')
      const outcome = planModeService.set(handle.agent, true)
      if (outcome !== 'committed' && outcome !== 'noop') {
        ctx.logger?.warn?.(`dshRuntime: plan mode entry returned ${outcome}`)
      }
    }

    const run = (async () => {
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: params.prompt }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()
      // 子 agent：工具调用会结束父 turn，子结果随后以新 turn 送回父 agent。
      // 产品调用方要的是"这一轮干完再返回"，所以这里等子孙结算并把结果续轮跑完。
      const subagents = ctx.get('subagents')
      if (subagents) {
        for (let round = 0; round < 50; round += 1) {
          const observed = await subagents.waitForChildren(handle.agent)
          await handle.agent.whenIdle()
          if (!observed) break
        }
      }
    })()

    try {
      await run
    } catch (error: any) {
      return {
        ok: false,
        text,
        usage: { input, output, reasoning: reasoningTokens, estimated: false },
        rawError: timeoutReason ? lastAgentError : String(error?.message ?? error),
        ...(timeoutReason ? { timedOut: true, timeoutReason } : {}),
        steps,
        elapsedMs: Date.now() - startedAt,
        firstTextMs,
      }
    }

    return {
      ok: lastAgentError === '' && !cancelledByUser && !timeoutReason,
      text,
      usage: { input, output, reasoning: reasoningTokens, estimated: false },
      ...(timeoutReason
        ? { rawError: lastAgentError, timedOut: true, timeoutReason }
        : cancelledByUser
        ? { rawError: '用户已停止本轮' }
        : lastAgentError
          ? { rawError: lastAgentError }
          : {}),
      steps,
      elapsedMs: Date.now() - startedAt,
      firstTextMs,
    }
  } catch (error: any) {
    return {
      ok: false,
      text,
      usage: { input, output, reasoning: reasoningTokens, estimated: false },
      rawError: timeoutReason ? lastAgentError : String(error?.message ?? error),
      ...(timeoutReason ? { timedOut: true, timeoutReason } : {}),
      steps,
      elapsedMs: Date.now() - startedAt,
      firstTextMs,
    }
  } finally {
    if (watchdogTimer) clearInterval(watchdogTimer)
    if (activeCancel && activeTurnCancels.get(params.sessionKey) === activeCancel) {
      activeTurnCancels.delete(params.sessionKey)
    }
    if (activeTurnAgents.get(params.sessionKey) === handle?.agent) {
      activeTurnAgents.delete(params.sessionKey)
    }
    // 本轮结束若还留在 plan mode：直接落一条 plan/mode(false)。
    // 不走 controller.set()：那条路径会 inject“用户切回默认模式”的提示，可能唤醒下一轮；
    // 这里只是把会话状态收干净。注意 2026-11-26 起计划轮**复用主会话**，
    // 所以必须收干净：否则下一轮任务会在 plan mode 里跑（沙箱只读、写不了文件）。
    if (handle && params.mode === 'plan') {
      try {
        const state = ctx.get('planMode')?.get?.(handle.agent)
        if (state?.active) handle.agent.session.append('plan/mode', { active: false })
      } catch (error: any) {
        console.warn(`[dshRuntime] plan mode 收尾失败：${String(error?.message ?? error).slice(0, 160)}`)
      }
    }
    for (const off of offs) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    if (handle) {
      try {
        await handle.dispose()
      } catch {
        /* 释放失败不改变本轮结果 */
      }
    }
  }
}
