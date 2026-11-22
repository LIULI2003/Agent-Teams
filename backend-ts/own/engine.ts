/**
 * 自有引擎的 turn 入口（2026-11-22）
 *
 * 这是"把产品切到我们自己引擎"的接线点：
 *   server.ts 的 runTurn() 在 AT_OWN_ENGINE=1 时走这里，
 *   而不是 vendor 的 inproc（runProfile → DSH 引擎）。
 *
 * 返回结构与 runTurn 完全一致，调用方不用改：
 *   { agent, agentId, text, ok, elapsedMs, firstTextMs, channel, usage, rawError }
 *
 * 现阶段的工具集（都来自我们自己的代码，或后端已有的能力）：
 *   · read / write / edit / glob / grep   ← own/tools.ts
 *   · bash                                ← own/shell.ts
 * 还没接的：MCP 的 board/mail/delegate（团队协作工具）—— 它们要调后端内部函数，
 * 下一轮通过注入的方式补上；直聊场景不需要它们。
 */
import { runAgent, type AgentTool, type AgentRun } from './agent.ts'
import { compactHistory } from './compact.ts'
import { applyMode, withModeNote, type ToolMode } from './modes.ts'
import { withApproval, type ApprovalGate } from './approval.ts'
import { fileTools, withCwd } from './tools.ts'
import { PersistentShell } from './pshell.ts'
import type { ChatMessage, LlmConfig } from './llm.ts'

export interface OwnTurnParams {
  /** 成员信息 */
  member: {
    id: string
    name: string
    model: string
    baseUrl: string
    apiKey: string
    thinking?: string
    contextWindow?: number
  }
  /** 工作区 */
  workspace: string
  /** 本轮提示词 */
  prompt: string
  /** 输出预算 */
  maxTokens: number
  /** 步数上限（团队任务要；直聊不传） */
  maxSteps?: number
  /** 系统提示（身份卡 / 技能 / 快照都在这里拼好传进来） */
  system?: string
  /**
   * 会话历史（按时间正序，不含本轮 prompt）。
   * server.ts 从 messages 表读出来、过滤成该成员视角后传进来。
   */
  history?: ChatMessage[]
  /**
   * 额外工具（团队协作那一组：board / mail / delegate / task）。
   * 由 server.ts 通过 own/teamTools.ts 注入 —— engine 本身不依赖任何后端能力。
   */
  extraTools?: AgentTool[]
  /**
   * 工具模式：
   *   'normal'   全部工具（默认）
   *   'plan'     规划阶段 —— 只给只读工具（负责人拆任务时不能改文件）
   *   'readonly' 只读轮   —— 同上，更严格
   * 由 server.ts 的 opts.planMode / permission === 'read-only' 决定。
   */
  mode?: ToolMode
  /**
   * 审批闸门：危险操作（rm -rf / git reset --hard / DROP TABLE / 改 .env …）
   * 在**执行前**问一次。不传 = 全放行。
   * 由 server.ts 提供（接前端审批），engine 不知道"怎么问人"。
   */
  gate?: ApprovalGate
  /** 敏感级操作（改 package.json / 安装依赖）是否也要确认，默认 false */
  askSensitive?: boolean
  /** 逐请求 usage 回调（server 按这个记账，和 inproc 口径一致） */
  onUsage?: (u: { input: number; output: number; reasoning: number; estimated: boolean }) => void
  /** 流式增量回调（前端打字机） */
  onDelta?: (d: { text?: string; reasoning?: string }) => void
  /** 工具调用观测（trace） */
  onTool?: (name: string, args: string, result: string, ms: number, ok: boolean) => void
}

export interface OwnTurnResult {
  agent: string
  agentId: string
  text: string
  ok: boolean
  elapsedMs: number
  firstTextMs: number | null
  channel: string
  usage: { input: number; output: number; reasoning?: number } | null
  rawError?: string
  /** 我们自己的额外信息（调用方可选使用） */
  steps?: number
  toolTraces?: Array<{ name: string; ok: boolean; ms: number }>
}

/** 把内部的 thinking 档位归一（off/low/medium/high） */
function normThinking(v: string | undefined): 'off' | 'low' | 'medium' | 'high' | '' {
  const s = String(v ?? '').trim().toLowerCase()
  if (s === 'off' || s === 'low' || s === 'medium' || s === 'high') return s
  return ''
}

/**
 * bash 工具：走**持久 shell**（own/pshell.ts）。
 *
 * 为什么不用 own/shell.ts：那个每次都是新进程，成员必须每条命令都 cd 到项目目录，
 * `$env:X = ...` 下一条就丢，激活的虚拟环境也没了。持久 shell 把状态留在同一个
 * PowerShell 进程里（cwd / 环境变量 / 函数），这才是成员能连续干活的前提。
 *
 * 长驻服务（npm run dev / vite）仍然不该用 bash：那些用产品的 run_shell 通道
 * （沙箱外 detached + 日志落盘），否则会一直占着这条命令。
 */
function makeBashTool(workspace: string): AgentTool {
  const shell = new PersistentShell(workspace)
  return {
    def: {
      name: 'bash',
      description:
        '在当前项目目录执行一条命令，返回退出码和输出。' +
        '要起长驻服务（npm run dev / vite 等）不要用它 —— 那些用产品的 run_shell 通道。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的命令' },
          timeout_ms: { type: 'number', description: '超时毫秒，默认 120000' },
        },
        required: ['command'],
      },
    },
    run: async (args) => {
      const command = String(args.command ?? '')
      if (!command.trim()) return 'command 不能为空'
      const timeoutMs = Number(args.timeout_ms ?? 120_000)
      // ★ 2026-11-22：走**持久 shell**（同一个 PowerShell 进程）。
      //   这样 cwd / 环境变量 / 函数定义跨调用保留 —— 成员不必每条命令都 cd。
      //   命令挂住（等输入/死循环）时持久 shell 会杀掉自己并重建，不影响后续。
      const r = await shell.exec(command, timeoutMs)
      // 注意：不要在这里读 shell 的 cwd —— PersistentShell 不维护这个状态，
      // 硬拼 cwd 会调用到不存在的方法（2026-11-22 对比回归里就是这么炸的：
      // "shell.cwdOf is not a function"，模型只好放弃执行验证）。
      const head =
        `exit=${r.exitCode ?? 'null'}` +
        `${r.timedOut ? '（超时，shell 已重置）' : ''}` +
        `  耗时=${r.elapsedMs}ms`
      return `${head}\n${r.output}`.slice(0, 30_000)
    },
  }
}

/** 拼出我们自己的 LlmConfig */
function makeCfg(p: OwnTurnParams): LlmConfig {
  return {
    baseUrl: p.member.baseUrl,
    model: p.member.model,
    apiKey: p.member.apiKey,
    thinking: normThinking(p.member.thinking),
    maxTokens: Number(p.maxTokens) > 0 ? Number(p.maxTokens) : 0,
    firstByteTimeoutMs: 180_000,
  }
}

/**
 * 跑一轮（自有引擎）。
 *
 * 注意：不负责会话持久化 —— 本 App 的对话历史在 messages 表里，
 * 由调用方（server.ts）读写；这里只接收拼好的 messages。
 */
export async function runOwnTurn(p: OwnTurnParams): Promise<OwnTurnResult> {
  const startedAt = Date.now()
  const cfg = makeCfg(p)
  const mode: ToolMode = p.mode ?? 'normal'
  const rawTools: AgentTool[] = [
    ...withCwd(fileTools, p.workspace),
    makeBashTool(p.workspace),
    // 团队协作工具由调用方注入（own/teamTools.ts），engine 本身不依赖后端
    ...(p.extraTools ?? []),
  ]
  // ★ 模式约束靠**摘掉工具**实现，不靠提示词（提示词对模型只是建议）。
  //   plan / readonly 下 write/edit/bash 这些根本不出现在工具列表里，
  //   模型就算想改也没有可调的东西。
  // ★ 审批：模式过滤之后再套闸门 —— 危险操作在执行前问一次（不传 gate = 全放行）。
  const tools = withApproval(applyMode(rawTools, mode), p.gate, {
    askSensitive: p.askSensitive === true,
    agent: p.member.name,
  })

  const messages: ChatMessage[] = []
  const sys = withModeNote(p.system, mode)
  if (sys.trim()) messages.push({ role: 'system', content: sys })
  // 会话历史（调用方给的，已按该成员视角过滤）
  // ★ 超出预算时先压缩：把老对话摘要成一段话，保留最近几轮原文。
  //   不压缩的话 own/history.ts 会把最老的历史直接丢掉，模型就真失忆了。
  let hist = p.history ?? []
  if (hist.length) {
    const c = await compactHistory({ cfg, messages: hist, threshold: 24_000, keepRecent: 6, summaryMaxTokens: 2000 })
    if (c.compacted) {
      hist = c.messages
      p.onTool?.('compact', `${c.beforeChars}→${c.afterChars}`, String(c.summary ?? '').slice(0, 200), c.elapsedMs, true)
    } else if (c.error) {
      // 摘要失败不阻断：退回原始历史，让调用方按自己的策略裁剪
      p.onTool?.('compact-fail', c.error, '', c.elapsedMs, false)
    }
  }
  if (hist.length) messages.push(...hist)
  messages.push({ role: 'user', content: p.prompt })

  let firstTextMs: number | null = null
  let textSoFar = ''

  let run: AgentRun
  try {
    run = await runAgent({
      cfg,
      tools,
      messages,
      maxSteps: Number(p.maxSteps ?? 0),
      onDelta: (d) => {
        if (d.text) {
          textSoFar += d.text
          if (firstTextMs === null) firstTextMs = Date.now() - startedAt
        }
        p.onDelta?.(d)
      },
      onToolStart: (call) => {
        p.onTool?.('start', call.arguments, '', 0, true)
      },
      onToolEnd: (call, result, ms) => {
        p.onTool?.(call.name, call.arguments, result, ms, !/^工具执行失败/.test(result))
      },
      // 逐请求上报 usage：server 的记账是每次上游请求一条，
      // 不透传的话 own engine 的 token 账目会跟 inproc 对不上。
      onUsage: (u) => {
        p.onUsage?.(u)
      },
    })
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    return {
      agent: p.member.name,
      agentId: p.member.id,
      text: textSoFar,
      ok: false,
      elapsedMs: Date.now() - startedAt,
      firstTextMs,
      channel: 'own',
      usage: null,
      rawError: msg.slice(0, 800),
    }
  }

  return {
    agent: p.member.name,
    agentId: p.member.id,
    text: run.text || textSoFar,
    ok: run.ok,
    elapsedMs: Date.now() - startedAt,
    firstTextMs,
    channel: 'own',
    usage: run.usage.input || run.usage.output ? { input: run.usage.input, output: run.usage.output, reasoning: run.usage.reasoning } : null,
    rawError: run.error,
    steps: run.steps,
    toolTraces: run.traces.map((t) => ({ name: t.name, ok: t.ok, ms: t.ms })),
  }
}

/** 我们自己的引擎是否启用（server.ts 用它决定走哪条通道） */
export function ownEngineEnabled(): boolean {
  return String(process.env.AT_OWN_ENGINE ?? '') === '1'
}
