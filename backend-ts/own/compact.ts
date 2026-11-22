/**
 * 上下文压缩（2026-11-22）
 *
 * 为什么需要：`own/history.ts` 超出预算时会**丢掉最老的历史**，模型就真的失忆了
 * （"我们刚才说要改哪个文件来着？"）。压缩是替代丢弃的正确做法：
 * 把老对话摘要成一段话，保留最近几轮原文。
 *
 * 设计取舍：
 *   ① **摘要失败就不压缩**。宁可让调用方裁剪，也不能因为摘要请求失败
 *      而整轮报错或静默丢历史。
 *   ② **摘要要保留"决策与未完成事项"**，而不是流水账。
 *      模型真正需要的是：任务目标是什么、已经定了哪些方案、哪些没做完、
 *      碰过哪些关键文件。所以提示词只问这四类。
 *   ③ 摘要塞进 `system` 而不是伪装成 user/assistant：
 *      它是元信息，不该被模型当成"用户说过的话"。
 *   ④ 压缩后的历史带 `[历史摘要]` 前缀，模型能看出这是压缩过的，
 *      需要细节时会重新去读文件而不是编造。
 */
import { streamChat, type ChatMessage, type LlmConfig } from './llm.ts'

export interface CompactOptions {
  /** 用哪套配置做摘要（通常和主对话同模型，但把 maxTokens 压低） */
  cfg: LlmConfig
  /** 完整历史（时间正序） */
  messages: ChatMessage[]
  /** 触发阈值：总字符数超过它就压缩 */
  threshold?: number
  /** 压缩后保留最近多少条原文 */
  keepRecent?: number
  /** 摘要请求的输出上限 */
  summaryMaxTokens?: number
}

export interface CompactResult {
  /** 压缩后的消息（可能等于入参） */
  messages: ChatMessage[]
  /** 是否真的压了 */
  compacted: boolean
  /** 摘要文本（压过才有） */
  summary?: string
  /** 压缩前 / 后字符数，方便打日志 */
  beforeChars: number
  afterChars: number
  /** 失败原因（压了但失败时） */
  error?: string
  elapsedMs: number
}

const DEFAULT_THRESHOLD = 24_000
const DEFAULT_KEEP_RECENT = 6

/** 估算一批消息的字符数 */
export function charsOf(messages: ChatMessage[]): number {
  let n = 0
  for (const m of messages) n += String(m.content ?? '').length + 8
  return n
}

/** 摘要提示：只问四类信息（见文件头 ②） */
export function buildSummaryPrompt(older: ChatMessage[]): string {
  const lines: string[] = [
    '下面是一段较早的对话记录。请把它压缩成一段简洁的摘要，只保留四类信息：',
    '1) 任务目标是什么（要做什么、验收标准）',
    '2) 已经做出的决定/方案（选了什么、放弃了什么、为什么）',
    '3) 还没做完的事项（待办、卡点）',
    '4) 碰过的关键文件路径与它们的作用',
    '',
    '要求：用中文写；不超过 400 字；不要复述对话语气，不要写"用户说/我说"，直接陈述事实。',
    '',
    '—— 对话记录开始 ——',
  ]
  for (const m of older) {
    const who = m.role === 'user' ? '用户' : m.role === 'assistant' ? '助手' : m.role
    const text = String(m.content ?? '').trim()
    if (!text) continue
    lines.push(`[${who}] ${text}`)
  }
  lines.push('—— 对话记录结束 ——')
  lines.push('', '现在输出摘要：')
  return lines.join('\n')
}

/**
 * 压缩历史。总字符没超阈值就直接返回原数组（零成本）。
 */
export async function compactHistory(opts: CompactOptions): Promise<CompactResult> {
  const startedAt = Date.now()
  const threshold = Math.max(4000, Number(opts.threshold ?? DEFAULT_THRESHOLD))
  const keepRecent = Math.max(2, Number(opts.keepRecent ?? DEFAULT_KEEP_RECENT))
  const beforeChars = charsOf(opts.messages)

  if (beforeChars <= threshold) {
    return { messages: opts.messages, compacted: false, beforeChars, afterChars: beforeChars, elapsedMs: Date.now() - startedAt }
  }

  // 切分：老的（压） + 近的（留原文）
  const cut = Math.max(0, opts.messages.length - keepRecent)
  const older = opts.messages.slice(0, cut)
  const recent = opts.messages.slice(cut)
  if (!older.length) {
    return { messages: opts.messages, compacted: false, beforeChars, afterChars: beforeChars, elapsedMs: Date.now() - startedAt }
  }

  let summary = ''
  let error: string | undefined
  try {
    const res = await streamChat(
      // 摘要预算必须给足：思考模型（deepseek-v4 / GLM）会把 600 token 全花在思考上，
      // 正文 0 字，看起来就像"压缩失败"（实测踩过这个坑）。
      { ...opts.cfg, maxTokens: Math.max(1024, Number(opts.summaryMaxTokens ?? 2000)), thinking: 'off' },
      [{ role: 'user', content: buildSummaryPrompt(older) }],
    )
    if (res.ok && res.text.trim()) summary = res.text.trim()
    else error = res.error || '摘要为空'
  } catch (e) {
    error = String((e as Error)?.message ?? e).slice(0, 300)
  }

  // 摘要失败：原样返回，让调用方按自己的策略裁剪（见文件头 ①）
  if (!summary) {
    return { messages: opts.messages, compacted: false, beforeChars, afterChars: beforeChars, error, elapsedMs: Date.now() - startedAt }
  }

  const out: ChatMessage[] = [
    {
      role: 'system',
      content: `[历史摘要] 以下是较早对话的压缩摘要（原始 ${older.length} 条已省略）：\n${summary}`,
    },
    ...recent,
  ]
  const afterChars = charsOf(out)
  return { messages: out, compacted: true, summary, beforeChars, afterChars, elapsedMs: Date.now() - startedAt }
}
