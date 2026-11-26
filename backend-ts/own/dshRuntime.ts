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
import { createUserMessage } from '../../engine/llm-llm/lib/index.js'

import { OwnGatewayAdapter } from './dshLlmAdapter.ts'
import { assessRisk } from './approval.ts'
import type { ApprovalGate } from './approval.ts'
import { DSH_PLAN_MODE_POLICY } from '../core/planPolicy.ts'

/** 默认会话落盘根：Release/data/dsh-sessions（可用环境变量覆盖，测试用临时目录）。 */
function defaultDataRoot(): string {
  // 测试/对跑用临时目录，避免污染产品会话库
  const override = String(process.env.AT_DSH_SESSIONS ?? '').trim()
  if (override) return override
  const root = String(process.env.AT_ROOT ?? process.cwd())
  return join(root, 'Release', 'data', 'dsh-sessions')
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
  workspace: string
  prompt: string
  maxTokens: number
  maxSteps?: number
  mode?: 'normal' | 'plan' | 'readonly'
  /** 产品权限：映射成 DSH 的 session 级 sandbox mode（需 boot 时挂了沙箱栈）。 */
  permission?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** 角色级工具白名单：不传=按模式默认；传入后 native/scoped 工具都只保留这些。 */
  allowTools?: string[]
  /** 团队协作 / MCP 工具，注册进 agent 的 scoped 工具层。 */
  extraTools?: DshExtraTool[]
  /** 产品审批闸门：危险工具执行前问一次（和 own 引擎同一套判定）。 */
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
  onTool?: (name: string, args: string, result: string, ms: number, ok: boolean) => void
}

/** 一轮的结果：和 own/engine.ts 的返回值同构。 */
export interface DshTurnResult {
  ok: boolean
  text: string
  usage: { input: number; output: number; reasoning: number; estimated: boolean }
  rawError?: string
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
): ProviderSlot {
  const provider = providerNameOf(member)
  const nextOptions = {
    baseUrl: member.baseUrl,
    apiKey: member.apiKey,
    thinking: member.thinking,
    maxTokens,
    contextWindow: member.contextWindow,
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
 * @param options - 数据目录、沙箱模式、可选能力组。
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
    await mount(ctx, 'shell', PwshSandboxExecutor, {})
  } else {
    await mount(ctx, 'fs', LocalFileSystem, {})
    await mount(ctx, 'shellEnv', ShellEnv, {})
    await mount(ctx, 'shell', PwshLocalExecutor, {})
  }
  await mount(ctx, 'workingDirectory', WorkingDirectoryService, {})
  await mount(ctx, 'agents', AgentRegistry)
  // 计划模式：和 DSH 一样是一个插件，不是产品自研的“规划轮”。
  // section 是部署方给的计划规则；只有会话进入 plan mode 时才会出现在 system prompt 里。
  await mount(ctx, 'planMode', PlanModeController, { section: DSH_PLAN_MODE_POLICY })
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
  if (feature('mcp')) {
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

  const { provider } = ensureProvider(ctx, params.member, params.maxTokens)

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
  /** 工具调用开始时间：callId → { name, args, at } */
  const pendingCalls = new Map<string, { name: string; args: string; at: number }>()
  /** 参数增量按 index 累积：index → { name, args }（tool-call-delta 用 index 归位）。 */
  const liveArgs = new Map<string, { name: string; args: string }>()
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

  const onSessionEvent = (session: any, event: any): void => {
    if (!trackSession(session)) return
    const type = String(event?.type ?? '')
    if (type === 'tool/call') {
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
        params.onTool?.(call.name, call.args, resultText, Date.now() - call.at, ok)
      } catch {
        /* 观测回调不影响主流程 */
      }
    }
  }

  const onAssistantStream = (payload: any): void => {
    const agentId = String(payload?.agent?.id ?? '')
    const isParent = agentId === sessionId
    const isChild = !isParent && trackSession(payload?.agent?.session)
    if (!isParent && !isChild) return
    const frame: any = payload?.frame
    if (!frame) return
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

  // 产品审批闸门：按 lineage 过滤，父 agent 和它本轮派出的子 agent 都走同一道闸。
  // 不能用 agentCtx 局部注册：子 agent 有自己的 scope，会绕过审批。
  if (params.gate) {
    const gate = params.gate
    offs.push(ctx.on('tools/pre-execute', async (exec: any, next: () => Promise<any>) => {
      if (!trackSession(exec?.agent?.session)) return next()
      const args = (exec?.arguments ?? {}) as Record<string, unknown>
      const verdict = assessRisk(String(exec?.name ?? ''), args, { root: params.workspace })
      if (verdict.level === 'safe') return next()
      let allowed = false
      try {
        allowed = await gate.ask({
          tool: String(exec?.name ?? ''),
          args,
          verdict,
          agent: params.member.name,
        })
      } catch {
        allowed = false
      }
      return allowed
        ? next()
        : { kind: 'deny', reason: `用户未批准（${verdict.reason || verdict.level}）` }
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
        const text = String(await askUser({
          question: String(question.question ?? ''),
          ...(question.detail === undefined ? {} : { detail: String(question.detail) }),
          ...(question.header === undefined ? {} : { header: String(question.header) }),
          options,
          ...(question.multiSelect === true ? { multiSelect: true } : {}),
          // 计划评审（exit_plan_mode）带着 intent 过来：交给产品渲染成计划卡。
          ...(question.intent === undefined ? {} : { intent: question.intent }),
          ...(request?.signal === undefined ? {} : { signal: request.signal }),
        }))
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
  try {
    // 工具约束：plan 是唯一例外（DSH plan mode 不摘工具）；readonly 仍摘到只读集。
    const readonly = params.mode === 'readonly' || params.mode === 'plan'
    const setup = (agentCtx: any) => {
      const allow = params.allowTools ? new Set(params.allowTools) : null
      // tools.restrict 只认 native/global 工具；board_*/task_* 是 scoped extraTools，
      // 不能出现在 allow 里，否则会抛 unknown global tool。
      const NATIVE = new Set([
        'read', 'write', 'edit', 'apply_patch', 'str_replace_editor',
        'glob', 'grep', 'pwsh', 'todo_write', 'present', 'web_fetch', 'ask_user_question',
      ])
      const nativeAllow = allow ? [...allow].filter((n) => NATIVE.has(n)) : []
      // 2026-11-24：抄 DSH —— **plan mode 不摘工具**。
      // 安全由 sandbox（plan 一律 read-only）+ 审批闸门负责；plan:policy 只负责“先设计后执行”。
      // 工具的“有没有”不再用来表达模式，否则模型没法读代码、只能靠猜（我们之前 0 工具的问题）。
      if (params.mode === 'plan') {
        /* 全部工具保留，不 restrict */
      } else if (allow) {
        agentCtx.tools.restrict({ allow: nativeAllow })
      } else if (readonly) {
        // 只读 = 不能改文件；但读 / 抓网页 / 问用户 / 记事这些**无副作用**工具仍要保留。
        // 2026-11-25 聊天页签改只读后发现：只留 read/glob/grep 会把 ask_user_question
        // 一起摘掉 —— 纯聊天里模型不能向用户提问，是明显回归（e2e 的 ask 场景抓到的）。
        agentCtx.tools.restrict({
          allow: ['read', 'glob', 'grep', 'web_fetch', 'todo_write', 'present', 'ask_user_question'],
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

    // 权限 → 会话级 sandbox mode。read-only/plan 一律按 read-only 执行。
    // 没挂沙箱栈（测试/不支持平台）时不写事件，行为回退到 local provider。
    if (ctx.get('sandboxPolicy')) {
      const effective = readonly ? 'read-only' : (params.permission ?? 'workspace-write')
      setSandboxMode(handle.agent.session, effective)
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
        rawError: String(error?.message ?? error),
        steps,
        elapsedMs: Date.now() - startedAt,
        firstTextMs,
      }
    }

    return {
      ok: lastAgentError === '',
      text,
      usage: { input, output, reasoning: reasoningTokens, estimated: false },
      ...(lastAgentError ? { rawError: lastAgentError } : {}),
      steps,
      elapsedMs: Date.now() - startedAt,
      firstTextMs,
    }
  } catch (error: any) {
    return {
      ok: false,
      text,
      usage: { input, output, reasoning: reasoningTokens, estimated: false },
      rawError: String(error?.message ?? error),
      steps,
      elapsedMs: Date.now() - startedAt,
      firstTextMs,
    }
  } finally {
    // 本轮结束若还留在 plan mode：直接落一条 plan/mode(false)。
    // 不走 controller.set()：那条路径会 inject“用户切回默认模式”的提示，可能唤醒下一轮；
    // 这里只是把会话状态收干净（plan 轮用独立 session，本来也不会污染执行轮）。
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
