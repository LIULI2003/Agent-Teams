/**
 * 自有模型网关（2026-11-22 起，替代 vendor 里 DSH 的 llm 栈）
 *
 * "让引擎变成我们自己的"第二块：OpenAI 兼容格式的 chat completion。
 *
 * 能力（只写 App 真正用的，不是照抄 DSH 的 41k 行）：
 *   · POST {baseUrl}/chat/completions，流式（SSE）与非流式
 *   · 五家网关的思考档位翻译（deepseek / GLM / Qwen / kimi / 其它）
 *     —— 翻译规则来自本仓库自己的实测（backend-ts 的 reasoningProbe），
 *     不是抄 DSH 的代码，而是用我们自己踩出来的兼容数据
 *   · system 消息策略：非 api.openai.com 一律发 role:"system"
 *     （国产网关拒绝 developer role，实测 400，见 gateway-compat-probe）
 *   · usage 提取（input/output/reasoning tokens，各家字段名不同）
 *   · 首字节超时 + 5xx/429 重试一次
 */
import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'

// ── 类型 ──────────────────────────────────────────────────────────────

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high'

export interface LlmConfig {
  baseUrl: string
  model: string
  apiKey: string
  maxTokens?: number
  thinking?: ThinkingLevel | ''
  /** 首字节超时，默认 120s */
  firstByteTimeoutMs?: number
  /** 本轮取消信号：用户停止或 DSH 看门狗超时时直接断开底层 HTTP 请求。 */
  signal?: AbortSignal
  /** 可用的工具（OpenAI tools 格式）；不传就不带 tools 字段 */
  tools?: ToolDef[]
  /** 是否强制模型选择工具：'auto' | 'none' | 'required'（部分网关不支持，默认不传） */
  toolChoice?: 'auto' | 'none' | 'required'
}

/** 一次工具调用（模型发起） */
export interface ToolCall {
  id: string
  name: string
  /** JSON 字符串（模型的原始输出，调用方自己 parse） */
  arguments: string
}

/** 工具定义（发给模型） */
export interface ToolDef {
  name: string
  description: string
  /** JSON Schema */
  parameters: Record<string, unknown>
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** assistant 发起工具调用时带这个 */
  tool_calls?: ToolCall[]
  /**
   * assistant 的思维链原文。DeepSeek thinking 模式要求：
   * 带 tool_calls 的 assistant 历史必须把上一轮的 reasoning_content 原样回传，
   * 否则第二轮直接 400（`reasoning_content ... must be passed back`）。
   * 其它网关不认这个字段，buildBody 只在 deepseek 家族才写出去。
   */
  reasoning_content?: string
  /** role=tool 时必须带，指回哪次调用 */
  tool_call_id?: string
  name?: string
}

export interface LlmUsage {
  input: number
  output: number
  reasoning: number
  /** 是否为估算（没有 usage 时按字符 /4 估） */
  estimated: boolean
}

export interface LlmResult {
  ok: boolean
  text: string
  reasoning: string
  usage: LlmUsage
  finishReason: string
  /** 模型这一轮发起的工具调用（空 = 没调工具，可以收尾） */
  toolCalls: ToolCall[]
  error?: string
  retried?: boolean
  elapsedMs: number
}

export type LlmDelta = (d: { text?: string; reasoning?: string }) => void

// ── 网关识别（本仓库自己的实测规则）───────────────────────────────────

/** 网关家族：决定思考字段的线上写法 */
export function gatewayFamily(baseUrl: string, model: string): 'deepseek' | 'zai' | 'qwen' | 'minimax' | 'openai' {
  const u = `${baseUrl} ${model}`.toLowerCase()
  if (u.includes('deepseek')) return 'deepseek'
  if (u.includes('bigmodel') || u.includes('zhipu') || u.includes('z.ai') || u.includes('glm')) return 'zai'
  if (u.includes('dashscope') || u.includes('qwen') || u.includes('aliyuncs') || u.includes('qianwen') || u.includes('tongyi')) return 'qwen'
  // MiniMax：实测 reasoning_effort 对 MiniMax-M3 无效，思考会漏进正文（<think> 标签）
  if (u.includes('minimax')) return 'minimax'
  return 'openai'
}

/** GLM-5.3：思考强制开启，且只认 low/high/max；max 会吃光输出额度（实测），所以 high 封顶 */
function isGlm53(baseUrl: string, model: string): boolean {
  return /glm-?5\.3/i.test(model) || /glm-?5\.3/i.test(baseUrl)
}

/** 把内部档位翻译成线上取值（规则照抄本仓库 wireThinkingLevel 的实测结论） */
function wireLevel(baseUrl: string, model: string, thinking: ThinkingLevel | ''): string | null {
  const raw = String(thinking ?? 'low').trim() as ThinkingLevel
  const glm = isGlm53(baseUrl, model)
  if (raw === 'off') return glm ? 'low' : null // GLM 关不掉，退最轻；其它网关不发思考字段
  const lvl = (['low', 'medium', 'high'] as const).includes(raw as never) ? raw : 'low'
  if (!glm) return lvl
  return ({ low: 'low', medium: 'high', high: 'high' } as Record<string, string>)[lvl] ?? 'low'
}

// ── 请求体构造（核心：五家的思考字段写法）─────────────────────────────

export function buildBody(cfg: LlmConfig, messages: ChatMessage[], stream: boolean): Record<string, unknown> {
  const fam = gatewayFamily(cfg.baseUrl, cfg.model)
  const lvl = wireLevel(cfg.baseUrl, cfg.model, cfg.thinking ?? '')

  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: messages.map((m) => {
      const out: Record<string, unknown> = { role: m.role, content: m.content }
      // ★ 回传 assistant 的工具调用时必须是 OpenAI 的嵌套格式：
      //   { id, type:'function', function:{ name, arguments } }
      //   直接把内部扁平结构 { id, name, arguments } 发出去会被网关拒：
      //   HTTP 422 "messages[1]: missing field `type`"（deepseek 实测）
      if (m.tool_calls?.length) {
        out.tool_calls = m.tool_calls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments },
        }))
      }
      if (m.tool_call_id) out.tool_call_id = m.tool_call_id
      if (m.name) out.name = m.name
      // DeepSeek thinking 模式：assistant 的 tool_calls 必须连同 reasoning_content 回传。
      // 只对 deepseek 家族发，避免其它网关因为多一个字段而 400。
      if (fam === 'deepseek' && m.role === 'assistant' && m.reasoning_content) {
        out.reasoning_content = m.reasoning_content
      }
      return out
    }),
    stream,
  }
  if (cfg.maxTokens && cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens

  // 工具（agent 循环的前提：模型要知道有哪些工具可调）
  if (cfg.tools?.length) {
    body.tools = cfg.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
    // 部分国产网关不认 tool_choice，只在显式要求时才发
    if (cfg.toolChoice && cfg.toolChoice !== 'auto') body.tool_choice = cfg.toolChoice
  }

  // 思考字段（各家写法不同，全部来自实测）
  if (lvl) {
    switch (fam) {
      case 'deepseek':
        body.reasoning_effort = lvl
        break
      case 'zai': {
        // GLM：thinking.enabled + reasoning_effort 一起发（缺了 effort 就是默认 max）
        body.thinking = { type: 'enabled', clear_thinking: false }
        body.reasoning_effort = lvl
        break
      }
      case 'qwen':
        // 百炼：开思考发 reasoning_effort；关思考发 enable_thinking:false
        if (cfg.thinking === 'off') body.enable_thinking = false
        else body.reasoning_effort = lvl
        break
      case 'minimax':
        // MiniMax：off 时发 thinking disabled；其它档位发 reasoning_effort
        // （MiniMax-M3 实测 reasoning_effort 无效时思考会漏进正文，
        //   所以正文侧还加了剥 <think> 标签的兜底，见 streamChat）
        if (cfg.thinking === 'off') body.thinking = { type: 'disabled' }
        else body.reasoning_effort = lvl
        break
      default:
        // moonshot(kimi) / 其它：标准 reasoning_effort
        body.reasoning_effort = lvl
        break
    }
  } else if (fam === 'qwen' && cfg.thinking === 'off') {
    body.enable_thinking = false
  } else if (fam === 'minimax' && cfg.thinking === 'off') {
    body.thinking = { type: 'disabled' }
  }

  return body
}

// ── HTTP ───────────────────────────────────────────────────────────────

interface RawResponse {
  status: number
  text: string
}

function rawPost(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal,
  onLine?: (line: string) => void,
): Promise<RawResponse> {
  if (signal?.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason : new Error('request aborted')
    return Promise.reject(reason)
  }
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = u.protocol === 'https:' ? httpsRequest : httpRequest
    let settled = false
    let lineBuf = ''
    const flushLines = (final = false) => {
      let index = -1
      while ((index = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, index).replace(/\r$/, '')
        lineBuf = lineBuf.slice(index + 1)
        onLine?.(line)
      }
      if (final && lineBuf) {
        onLine?.(lineBuf.replace(/\r$/, ''))
        lineBuf = ''
      }
    }
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    const onAbort = () => {
      const reason = signal?.reason instanceof Error ? signal.reason : new Error('request aborted')
      r.destroy(reason)
    }
    const r = req(
      u,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let acc = ''
        res.on('data', (b) => {
          const chunk = b.toString('utf8')
          acc += chunk
          if (onLine) {
            lineBuf += chunk
            flushLines(false)
          }
        })
        res.on('end', () => {
          if (onLine) flushLines(true)
          finish(() => resolve({ status: res.statusCode ?? 0, text: acc }))
        })
      },
    )
    r.on('error', (e) => finish(() => reject(e)))
    r.setTimeout(timeoutMs, () => r.destroy(new Error('first-byte timeout')))
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    r.write(body)
    r.end()
  })
}

/** 拼出这家网关的 chat/completions 地址（baseUrl 原样拼 /chat/completions，对齐 OpenAI SDK 行为） */
export function chatUrl(baseUrl: string): string {
  const b = String(baseUrl).replace(/\/+$/, '')
  return `${b}/chat/completions`
}

// ── SSE 解析 ───────────────────────────────────────────────────────────

export function parseSseLine(line: string): Record<string, unknown> | null {
  const s = line.trim()
  if (!s.startsWith('data:')) return null
  const payload = s.slice(5).trim()
  if (!payload || payload === '[DONE]') return null
  try {
    return JSON.parse(payload) as Record<string, unknown>
  } catch {
    return null
  }
}

/** 剥掉正文里的 <think>...</think>（MiniMax 等网关会把思考漏进 content 的兜底） */
export function stripThink(text: string): string {
  let out = String(text ?? '')
  // 完整标签对（跨行）
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, '')
  // 半截标签（只开了没关）
  out = out.replace(/<think>[\s\S]*$/gi, '')
  out = out.replace(/^[\s\S]*?<\/think>/gi, '')
  return out
}

// ── 主入口 ─────────────────────────────────────────────────────────────

export async function streamChat(
  cfg: LlmConfig,
  messages: ChatMessage[],
  onDelta?: LlmDelta,
): Promise<LlmResult> {
  const startedAt = Date.now()
  const firstByteTimeoutMs = Number(cfg.firstByteTimeoutMs ?? 120_000)

  const runOnce = async (): Promise<LlmResult> => {
    let text = ''
    let reasoning = ''
    let finishReason = ''
    let usage: LlmUsage = { input: 0, output: 0, reasoning: 0, estimated: true }
    /** 流式 tool_calls 增量：按 index 合并（OpenAI 流式协议就是这么切的） */
    const toolAcc = new Map<number, { id: string; name: string; args: string }>()

    const url = chatUrl(cfg.baseUrl)
    const body = JSON.stringify(buildBody(cfg, messages, true))

    // SSE 边到边解析：每读到一行就更新累积值并回调 onDelta，
    // 上层（DSH LlmAdapter）才能把 token 真正流给界面，而不是等整包响应结束。
    const handleSseLine = (line: string) => {
      const ev = parseSseLine(line)
      if (!ev) return
      const choices = (ev.choices ?? []) as Array<Record<string, unknown>>
      const delta = (choices[0]?.delta ?? {}) as Record<string, unknown>
      const dt = String(delta.content ?? '')
      const dr = String(delta.reasoning_content ?? delta.reasoning ?? '')
      if (dt) {
        text += dt
        onDelta?.({ text: dt })
      }
      if (dr) {
        reasoning += dr
        onDelta?.({ reasoning: dr })
      }
      // 流式工具调用：按 index 增量拼接（id/name 只在第一块出现，arguments 分多块）
      const dCalls = (delta.tool_calls ?? []) as Array<Record<string, unknown>>
      for (const c of dCalls) {
        const idx = Number(c.index ?? 0)
        const fn = (c.function ?? {}) as Record<string, unknown>
        const cur = toolAcc.get(idx) ?? { id: '', name: '', args: '' }
        if (c.id) cur.id = String(c.id)
        if (fn.name) cur.name = String(fn.name)
        if (typeof fn.arguments === 'string') cur.args += fn.arguments
        toolAcc.set(idx, cur)
      }
      if (choices[0]?.finish_reason) finishReason = String(choices[0].finish_reason)
      if (ev.usage) usage = extractUsage(ev)
    }

    const res = await rawPost(
      url,
      { authorization: `Bearer ${cfg.apiKey}` },
      body,
      firstByteTimeoutMs,
      cfg.signal,
      handleSseLine,
    )
    if (res.status !== 200) {
      return {
        ok: false,
        text: '',
        reasoning: '',
        usage: { ...usage, estimated: true },
        finishReason: '',
        toolCalls: [],
        error: `HTTP ${res.status}: ${res.text.slice(0, 300)}`,
        elapsedMs: Date.now() - startedAt,
      }
    }

    // 非流式返回（有些网关对 stream:true 不理会，直接给完整 JSON）
    if (!res.text.trimStart().startsWith('data:')) {
      try {
        const j = JSON.parse(res.text) as Record<string, unknown>
        const choices = (j.choices ?? []) as Array<Record<string, unknown>>
        const msg = (choices[0]?.message ?? {}) as Record<string, unknown>
        text = String(msg.content ?? '')
        reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '')
        finishReason = String(choices[0]?.finish_reason ?? '')
        usage = extractUsage(j)
        const calls = (msg.tool_calls ?? []) as Array<Record<string, unknown>>
        const toolCalls: ToolCall[] = calls.map((c) => {
          const fn = (c.function ?? {}) as Record<string, unknown>
          return {
            id: String(c.id ?? ''),
            name: String(fn.name ?? ''),
            arguments: String(fn.arguments ?? ''),
          }
        })
        return { ok: true, text, reasoning, usage, finishReason, toolCalls, elapsedMs: Date.now() - startedAt }
      } catch {
        return {
          ok: false,
          text: '',
          reasoning: '',
          usage,
          finishReason: '',
          toolCalls: [],
          error: '响应不是合法 JSON',
          elapsedMs: Date.now() - startedAt,
        }
      }
    }

    // SSE 已在 rawPost 的 onLine 里边收边解析，这里只做收尾。
    // MiniMax 兜底：思考漏进正文时剥掉 <think>...</think>（gateway 侧不一定管用）
    const cleaned = stripThink(text)
    if (cleaned !== text && !reasoning) reasoning = '（思考内容混入正文，已剥离）'
    text = cleaned
    if (!usage.estimated || usage.input === 0) {
      usage = { ...usage, estimated: usage.input === 0 }
    }
    // 收拢流式工具调用（按 index 排序，保证顺序稳定）
    const toolCalls: ToolCall[] = [...toolAcc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({ id: v.id || `call_${Math.random().toString(36).slice(2, 10)}`, name: v.name, arguments: v.args }))
      .filter((c) => c.name)
    return { ok: true, text, reasoning, usage, finishReason, toolCalls, elapsedMs: Date.now() - startedAt }
  }

  let first = await runOnce()
  if (!first.ok && /HTTP 5\d\d|HTTP 429/.test(first.error ?? '')) {
    first = { ...(await runOnce()), retried: true }
  }
  return first
}

/** 各家 usage 字段差异（reasoning 计数在 completion_tokens_details 或 details） */
function extractUsage(ev: Record<string, unknown>): LlmUsage {
  const u = (ev.usage ?? {}) as Record<string, unknown>
  const input = Number(u.prompt_tokens ?? u.input_tokens ?? 0)
  const output = Number(u.completion_tokens ?? u.output_tokens ?? 0)
  const details = (u.completion_tokens_details ?? u.details ?? {}) as Record<string, unknown>
  const reasoning = Number(details.reasoning_tokens ?? 0)
  return { input, output, reasoning, estimated: input === 0 && output === 0 }
}
