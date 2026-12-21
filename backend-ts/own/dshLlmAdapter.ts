/**
 * 把 own/llm.ts 的 OpenAI 兼容网关适配成 DSH 的 {@link LlmAdapter}。
 *
 * 为什么要适配而不是直接用 llm-llm-deepseek：
 *   · 我们的成员配置是「每个成员自己的 baseUrl / apiKey / model」（存在产品库里的），
 *     DSH 官方 adapter 是全局一份 provider 配置；
 *   · 我们的网关还有五家国产网关的思考字段翻译（own/llm.ts 里实测出来的规则），
 *     换掉它等于丢能力。
 *
 * 一个 agent 一轮一个 adapter 实例、一个唯一 provider 名，轮末注销 —— 并发成员互不串配置。
 *
 * 只做文本 + 工具调用；图片/文件块先降级成占位文本（产品自有引擎也不发图）。
 */
import { LlmAdapter, LlmError, ToolCallId } from '../../engine/llm-llm/lib/index.js'
import type {
  GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk, TokenUsage,
} from '../../engine/llm-llm/lib/index.js'
import { streamChat } from './llm.ts'
import type { ChatMessage, LlmConfig } from './llm.ts'

/** 一个成员一轮的网关事实。 */
export interface OwnAdapterOptions {
  baseUrl: string
  apiKey: string
  /** 思考档位：'off' | 'low' | 'medium' | 'high' | '' */
  thinking?: string
  /** 该模型的单次输出上限（DSH 请求未带 maxTokens 时用）。 */
  maxTokens?: number
  /** 该模型真实上下文窗口，给 DSH 的压缩/计量用。 */
  contextWindow?: number
  /** 本轮的取消信号；底层 HTTP 必须跟着断开，否则取消后仍会挂着。 */
  signal?: AbortSignal
}

/** 把 DSH 内容块压成纯文本（图片/文件降级为占位符）。 */
function blocksToText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    switch (b.type) {
      case 'text':
        parts.push(String(b.text ?? ''))
        break
      case 'reasoning':
        // 历史里的思维链不回灌给网关（多数网关不接受 assistant.reasoning）
        break
      case 'image':
        parts.push('[图片]')
        break
      case 'file':
        parts.push(`[文件]`)
        break
      case 'tool-addition':
      case 'tool-removal':
        break
      default:
        break
    }
  }
  return parts.join('')
}

/** 取出 assistant 的思维链原文（DeepSeek thinking 模式要求 tool_calls 回传）。 */
function reasoningText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if ((block as Record<string, unknown>).type === 'reasoning') {
      parts.push(String((block as Record<string, unknown>).text ?? ''))
    }
  }
  return parts.join('')
}

/** DSH 请求消息 → 我们网关的 chat messages（OpenAI 格式）。 */
export function toChatMessages(messages: readonly unknown[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const raw of messages) {
    if (raw === null || typeof raw !== 'object') continue
    const m = raw as Record<string, unknown>
    const role = String(m.role ?? '')
    if (role === 'system') {
      const text = blocksToText(m.content)
      if (text) out.push({ role: 'system', content: text })
      continue
    }
    if (role === 'user') {
      out.push({ role: 'user', content: blocksToText(m.content) })
      continue
    }
    if (role === 'assistant') {
      const text = blocksToText(m.content)
      const reasoning = reasoningText(m.content)
      const toolCalls = (Array.isArray(m.content) ? m.content : [])
        .filter((b): b is Record<string, unknown> => b !== null && typeof b === 'object' && (b as Record<string, unknown>).type === 'tool-call')
        .map((b) => ({
          id: String(b.id ?? ''),
          name: String(b.name ?? ''),
          arguments: String(b.arguments ?? ''),
        }))
      out.push({
        role: 'assistant',
        content: text,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        // 历史里的 reasoning 不拼进正文，但必须单独回传：DeepSeek 在
        // thinking 模式 + tool_calls 的组合下没有它就直接 400。
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      })
      continue
    }
    if (role === 'tool') {
      out.push({
        role: 'tool',
        content: blocksToText(m.content),
        tool_call_id: String(m.toolCallId ?? ''),
      })
      continue
    }
    // developer 消息里的工具增删不是对话内容；真有文本就作为附注交给模型
    const extra = blocksToText(m.content)
    if (extra) out.push({ role: 'user', content: extra })
  }
  return out
}

/** 我们的思考档位与 DSH reasoningEffort 的公共交集。 */
function normalizeThinking(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high') return raw
  return ''
}

/** 把我们网关的错误文本映射成 DSH 可重试的稳定错误码。 */
function classifyFailure(message: string): string {
  if (/HTTP\s*429|rate.?limit|too many requests/i.test(message)) return 'RATE_LIMIT'
  if (/HTTP\s*5\d\d|server error|bad gateway|unavailable/i.test(message)) return 'SERVER'
  if (/timeout|timed out|ETIMEDOUT|first-byte/i.test(message)) return 'TIMEOUT'
  if (/ECONN|ENOTFOUND|EAI_AGAIN|socket|network|fetch failed/i.test(message)) return 'TRANSPORT'
  if (/empty|没有内容|空响应/i.test(message)) return 'EMPTY_RESPONSE'
  return 'PROVIDER_ERROR'
}

/** 一轮对话的 DSH 模型适配器。 */
/** 把网关回调式增量桥接成 AsyncIterable：DSH 的 stream() 是 async generator。 */
class DeltaQueue {
  private items: Array<{ text?: string; reasoning?: string }> = []
  private waiters: Array<(value: { text?: string; reasoning?: string } | null) => void> = []
  private closed = false

  push(value: { text?: string; reasoning?: string }): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter) waiter(value)
    else this.items.push(value)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length) this.waiters.shift()?.(null)
  }

  next(): Promise<{ text?: string; reasoning?: string } | null> {
    if (this.items.length) return Promise.resolve(this.items.shift() ?? null)
    if (this.closed) return Promise.resolve(null)
    return new Promise((resolve) => this.waiters.push(resolve))
  }
}

export class OwnGatewayAdapter extends LlmAdapter {
  options: OwnAdapterOptions

  constructor(options: OwnAdapterOptions) {
    super()
    this.options = options
  }

  /** 成员配置变化时原地更新（常驻 provider 跨轮复用，单次赋值保证读到完整对象）。 */
  update(options: OwnAdapterOptions): void {
    this.options = options
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'AgentTeams 自有网关' }
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    // DSH 的 token 计量/自动压缩要求 adapter 必须报告 contextWindow；
    // 产品成员没配时按 128k 兜底，否则 resume 时会报 "no context capacity"。
    const window = this.options.contextWindow && this.options.contextWindow > 0 ? this.options.contextWindow : 131_072
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: window },
      ...(this.options.maxTokens ? { defaultMaxTokens: this.options.maxTokens } : {}),
    })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const cfg: LlmConfig = {
      baseUrl: this.options.baseUrl,
      apiKey: this.options.apiKey,
      model: options.model,
      thinking: normalizeThinking(options.reasoningEffort ?? this.options.thinking) as never,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      firstByteTimeoutMs: Math.max(
        1_000,
        Number(process.env.AT_LLM_FIRST_BYTE_TIMEOUT_MS ?? 90_000) || 90_000,
      ),
      ...(options.maxTokens ?? this.options.maxTokens
        ? { maxTokens: options.maxTokens ?? this.options.maxTokens }
        : {}),
      ...(options.tools?.length
        ? {
            tools: options.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            })),
          }
        : {}),
    }
    const chat = toChatMessages(options.messages)
    const queue = new DeltaQueue()
    let final: Awaited<ReturnType<typeof streamChat>> | null = null
    let failure: unknown = null
    const task = streamChat(cfg, chat, (delta) => {
      if (delta.reasoning) queue.push({ reasoning: delta.reasoning })
      if (delta.text) queue.push({ text: delta.text })
    })
      .then((result) => {
        final = result
      })
      .catch((error) => {
        failure = error
      })
      .finally(() => queue.close())

    let index = 0
    let reasoningIndex = -1
    let textIndex = -1
    let reasoningOpen = false
    let textOpen = false
    let reasoningText = ''
    let textText = ''

    // 关键：边收边 yield，DSH 的聊天/规划才会实时上屏。
    for (;;) {
      const delta = await queue.next()
      if (!delta) break
      if (delta.reasoning && !textOpen) {
        if (!reasoningOpen) {
          reasoningIndex = index++
          reasoningOpen = true
          yield { type: 'block-start', index: reasoningIndex, blockType: 'reasoning' }
        }
        reasoningText += delta.reasoning
        yield { type: 'reasoning-delta', index: reasoningIndex, text: delta.reasoning }
      }
      if (delta.text) {
        if (reasoningOpen) {
          yield {
            type: 'block-end',
            index: reasoningIndex,
            block: { type: 'reasoning', text: reasoningText },
          }
          reasoningOpen = false
        }
        if (!textOpen) {
          textIndex = index++
          textOpen = true
          yield { type: 'block-start', index: textIndex, blockType: 'text' }
        }
        textText += delta.text
        yield { type: 'text-delta', index: textIndex, text: delta.text }
      }
    }
    await task
    if (failure) throw failure
    const result = final
    if (!result) throw new LlmError('AgentTeams 网关没有返回结果', 'unknown')
    if (!result.ok) {
      const message = result.error || '未知错误'
      throw new LlmError(
        `AgentTeams 网关调用失败：${message}`,
        classifyFailure(message),
      )
    }

    // 非流式响应（或网关不吐增量）时，用最终结果补一次完整块。
    if (!reasoningOpen && reasoningIndex < 0 && result.reasoning) {
      reasoningIndex = index++
      yield { type: 'block-start', index: reasoningIndex, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: reasoningIndex, text: result.reasoning }
      yield {
        type: 'block-end',
        index: reasoningIndex,
        block: { type: 'reasoning', text: result.reasoning },
      }
    } else if (reasoningOpen) {
      yield {
        type: 'block-end',
        index: reasoningIndex,
        block: { type: 'reasoning', text: reasoningText || result.reasoning },
      }
    }
    if (!textOpen && textIndex < 0 && result.text) {
      textIndex = index++
      yield { type: 'block-start', index: textIndex, blockType: 'text' }
      yield { type: 'text-delta', index: textIndex, text: result.text }
      yield { type: 'block-end', index: textIndex, block: { type: 'text', text: result.text } }
    } else if (textOpen) {
      yield {
        type: 'block-end',
        index: textIndex,
        block: { type: 'text', text: textText || result.text },
      }
    }
    for (const call of result.toolCalls) {
      const i = index++
      const id = ToolCallId(call.id || `call-${Date.now()}-${i}`)
      const block = { type: 'tool-call' as const, id, name: call.name, arguments: call.arguments }
      yield { type: 'block-start', index: i, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: i, id, name: call.name, argumentsDelta: call.arguments }
      yield { type: 'block-end', index: i, block }
    }
    const usage: TokenUsage = {
      inputTokens: Math.max(0, Number(result.usage.input) || 0),
      outputTokens: Math.max(0, Number(result.usage.output) || 0),
      totalTokens: Math.max(0, Number(result.usage.input) || 0) + Math.max(0, Number(result.usage.output) || 0),
      ...result.usage.reasoning ? { reasoningTokens: result.usage.reasoning } : {},
    }
    yield { type: 'usage', usage }
    yield {
      type: 'finish',
      reason: result.toolCalls.length
        ? { kind: 'tool-calls' }
        : result.finishReason === 'length'
          ? { kind: 'max-tokens' }
          : { kind: 'stop' },
    }
  }
}
