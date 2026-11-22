/**
 * 自有 agent 循环（2026-11-22）
 *
 * 这是"让引擎变成我们自己的"最核心的一块：**模型 + 工具 + 循环**。
 *
 * 为什么自己写而不是抄 DSH 的 session/agent（本轮先查了）：
 *   · DSH 的 session 包 5 万行里，6,600 行只是历史格式迁移（v0→v1→v2→v3→v4），
 *     另有投影/缓存/遥测/标题/统计/配额；真正的核心是 jsonl 持久化那 6,600 行。
 *   · 而本 App 的对话历史**存在自己的 SQLite messages 表**里（39 张表之一），
 *     根本不用 DSH 的 jsonl、也不需要它的格式迁移。
 *   · 我们要的只是「拿历史 → 发给模型 → 看到 tool_calls → 执行 → 回填 → 再问」。
 * → 这一层几百行就够，抄 5 万行是纯负担。
 *
 * 行为语义对齐 DSH 的 agent loop（读它的 tool-bash-persistent / agent 源码确认）：
 *   · 模型不再发 tool_calls 就算收尾（自然停止，不靠轮数猜）
 *   · 步数上限只是"无人值守时的安全带"，防止工具循环烧 token
 *   · 工具结果无论成败都要回填成 role:"tool" 消息，模型才知道发生了什么
 */
import { streamChat, type ChatMessage, type LlmConfig, type LlmDelta, type LlmUsage, type ToolCall, type ToolDef } from './llm.ts'

// ── 类型 ──────────────────────────────────────────────────────────────

/** 一个可被模型调用的工具 */
export interface AgentTool {
  /** 给模型看的定义 */
  def: ToolDef
  /**
   * 执行。返回字符串会作为 role:"tool" 的内容回填给模型。
   * 抛异常 = 失败，异常信息也会回填（让模型知道错在哪，而不是静默）。
   */
  run: (args: Record<string, unknown>) => Promise<string>
}

export interface AgentOptions {
  cfg: LlmConfig
  tools: AgentTool[]
  /** 初始历史（调用方从自己的库/内存里取） */
  messages: ChatMessage[]
  /** 步数上限：一次工具往返算一步；0/undefined = 不限（对齐 DSH 原生行为） */
  maxSteps?: number
  /** 每次模型吐出增量文本/思考时回调（前端打字机用） */
  onDelta?: LlmDelta
  /** 每次工具调用前后回调（用来写 trace / 前端显示） */
  onToolStart?: (call: ToolCall) => void
  onToolEnd?: (call: ToolCall, result: string, ms: number) => void
  /**
   * 每轮 LLM 请求的真实 usage 回调（一次工具循环里有几次请求就回调几次）。
   *
   * 为什么要这个：`AgentRun.usage` 是**整个 runTurn 的累计**，
   * 而 server 侧是按「每次上游请求」记账的（inproc 的 onUsage 就是每请求一次）。
   * 不细分的话，own engine 的 token 账目会跟 inproc 对不上，
   * 看上去像"自有引擎更费 token"，其实是统计口径不同。
   */
  onUsage?: (u: LlmUsage) => void
}

export interface AgentToolTrace {
  name: string
  args: string
  result: string
  ms: number
  ok: boolean
}

export interface AgentRun {
  ok: boolean
  /** 最终的助手正文 */
  text: string
  /** 跑完后的完整历史（含 assistant.tool_calls / tool 结果），调用方保存它 */
  messages: ChatMessage[]
  /** 工具往返次数 */
  steps: number
  traces: AgentToolTrace[]
  usage: LlmUsage
  /** finishReason 或错误原因 */
  reason: string
  error?: string
  elapsedMs: number
}

const EMPTY_USAGE: LlmUsage = { input: 0, output: 0, reasoning: 0, estimated: true }

function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    estimated: a.estimated && b.estimated,
  }
}

/** 宽松解析工具参数（模型偶尔给空串或非 JSON） */
function parseArgs(raw: string): Record<string, unknown> {
  const s = String(raw ?? '').trim()
  if (!s) return {}
  try {
    const v = JSON.parse(s) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v }
  } catch {
    return { _raw: s }
  }
}

// ── 主循环 ─────────────────────────────────────────────────────────────

/**
 * 跑一次 agent 循环。
 *
 * 语义：
 *   1. 把历史发给模型（带 tools）
 *   2. 模型回话 + 可能带 tool_calls
 *   3. 没有 tool_calls → 这就是最终答案，结束
 *   4. 有 → 逐个执行、把结果作为 role:"tool" 回填、回到第 1 步
 *   5. 步数超限 → 强制中断并返回明确错误（不是静默截断）
 *
 * 不修改传入的 messages 数组（拷贝一份再跑），调用方拿返回的 messages 自己保存。
 */
export async function runAgent(opts: AgentOptions): Promise<AgentRun> {
  const startedAt = Date.now()
  const history: ChatMessage[] = opts.messages.map((m) => ({ ...m }))
  const traces: AgentToolTrace[] = []
  const maxSteps = Math.max(0, Number(opts.maxSteps ?? 0))
  let usage = EMPTY_USAGE
  let steps = 0
  let lastText = ''
  let reason = ''

  const toolDefs = opts.tools.map((t) => t.def)
  const toolMap = new Map(opts.tools.map((t) => [t.def.name, t]))

  while (true) {
    const res = await streamChat(
      toolDefs.length ? { ...opts.cfg, tools: toolDefs } : opts.cfg,
      history,
      opts.onDelta,
    )
    usage = addUsage(usage, res.usage)
    // 每请求上报一次（server 的记账是逐请求的，见 AgentOptions.onUsage 的注释）
    try {
      opts.onUsage?.(res.usage)
    } catch {
      /* 回调失败不影响主流程 */
    }

    if (!res.ok) {
      return {
        ok: false,
        text: lastText,
        messages: history,
        steps,
        traces,
        usage,
        reason: 'llm-error',
        error: res.error ?? '模型请求失败',
        elapsedMs: Date.now() - startedAt,
      }
    }

    lastText = res.text || lastText
    reason = res.finishReason || reason

    // 没有工具调用 = 这一轮就是答案，自然收尾
    if (!res.toolCalls.length) {
      if (res.text) history.push({ role: 'assistant', content: res.text })
      return {
        ok: true,
        text: res.text,
        messages: history,
        steps,
        traces,
        usage,
        reason: reason || 'stop',
        elapsedMs: Date.now() - startedAt,
      }
    }

    // 有工具调用：先把 assistant 这一轮（含 tool_calls）记进历史
    history.push({ role: 'assistant', content: res.text, tool_calls: res.toolCalls })

    for (const call of res.toolCalls) {
      // 步数闸门：一次工具调用 = 一步
      if (maxSteps > 0 && steps >= maxSteps) {
        return {
          ok: false,
          text: lastText,
          messages: history,
          steps,
          traces,
          usage,
          reason: 'step-limit',
          error: `步数超限：本轮已调用 ${steps} 次工具仍未收尾（已中断，避免继续烧 token）`,
          elapsedMs: Date.now() - startedAt,
        }
      }
      steps += 1

      const tool = toolMap.get(call.name)
      const t0 = Date.now()
      let result = ''
      let toolOk = true
      if (!tool) {
        toolOk = false
        result = `工具不存在：${call.name}。可用工具：${[...toolMap.keys()].join(', ') || '（无）'}`
      } else {
        opts.onToolStart?.(call)
        try {
          result = await tool.run(parseArgs(call.arguments))
        } catch (e) {
          toolOk = false
          result = `工具执行失败：${String((e as Error)?.message ?? e).slice(0, 1000)}`
        }
      }
      const ms = Date.now() - t0
      const trace: AgentToolTrace = { name: call.name, args: call.arguments, result: result.slice(0, 4000), ms, ok: toolOk }
      traces.push(trace)
      opts.onToolEnd?.(call, result, ms)

      // 无论成败都回填：模型才能根据错误调整，而不是以为工具没被调用
      history.push({ role: 'tool', tool_call_id: call.id, content: result.slice(0, 8000) })
    }
  }
}
