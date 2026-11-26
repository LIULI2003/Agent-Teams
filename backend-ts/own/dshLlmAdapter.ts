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

/** DSH 请求消息 → 我们网关的 chat messages（OpenAI 格式）。 */
function toChatMessages(messages: readonly unknown[]): ChatMessage[] {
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
    const result = await streamChat(cfg, toChatMessages(options.messages))
    if (!result.ok) {
      const failure = result.error || '未知错误'
      throw new LlmError(
        `AgentTeams 网关调用失败：${failure}`,
        classifyFailure(failure),
      )
    }
    let index = 0
    if (result.reasoning) {
      const i = index++
      yield { type: 'block-start', index: i, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: i, text: result.reasoning }
      yield { type: 'block-end', index: i, block: { type: 'reasoning', text: result.reasoning } }
    }
    if (result.text) {
      const i = index++
      yield { type: 'block-start', index: i, blockType: 'text' }
      yield { type: 'text-delta', index: i, text: result.text }
      yield { type: 'block-end', index: i, block: { type: 'text', text: result.text } }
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
