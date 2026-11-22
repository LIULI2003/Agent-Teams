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
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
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
      if (m.tool_call_id) out.tool_call_id = m.tool_call_id
      if (m.name) out.name = m.name
      return out
    }),
    stream,
  }
  if (cfg.maxTokens && cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens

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

function rawPost(url: string, headers: Record<string, string>, body: string, timeoutMs: number): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = u.protocol === 'https:' ? httpsRequest : httpRequest
    const r = req(
      u,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let acc = ''
        res.on('data', (b) => (acc += b.toString('utf8')))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: acc }))
      },
    )
    r.on('error', (e) => reject(e))
    r.setTimeout(timeoutMs, () => r.destroy(new Error('first-byte timeout')))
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

    const url = chatUrl(cfg.baseUrl)
    const body = JSON.stringify(buildBody(cfg, messages, true))

    const res = await rawPost(url, { authorization: `Bearer ${cfg.apiKey}` }, body, firstByteTimeoutMs)
    if (res.status !== 200) {
      return {
        ok: false,
        text: '',
        reasoning: '',
        usage: { ...usage, estimated: true },
        finishReason: '',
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
      } catch {
        return { ok: false, text: '', reasoning: '', usage, finishReason: '', error: '响应不是合法 JSON', elapsedMs: Date.now() - startedAt }
      }
      return { ok: true, text, reasoning, usage, finishReason, elapsedMs: Date.now() - startedAt }
    }

    // SSE 流式
    for (const line of res.text.split(/\r?\n/)) {
      const ev = parseSseLine(line)
      if (!ev) continue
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
      if (choices[0]?.finish_reason) finishReason = String(choices[0].finish_reason)
      if (ev.usage) usage = extractUsage(ev)
    }
    // MiniMax 兜底：思考漏进正文时剥掉 <think>...</think>（gateway 侧不一定管用）
    const cleaned = stripThink(text)
    if (cleaned !== text && !reasoning) reasoning = '（思考内容混入正文，已剥离）'
    text = cleaned
    if (!usage.estimated || usage.input === 0) {
      usage = { ...usage, estimated: usage.input === 0 }
    }
    return { ok: true, text, reasoning, usage, finishReason, elapsedMs: Date.now() - startedAt }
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
