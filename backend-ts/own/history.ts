/**
 * 会话历史 → 模型消息（2026-11-22）
 *
 * 自有引擎（own/engine.ts）每轮都要带上下文，否则模型"失忆"：
 * 直聊时它不记得上一句，团队任务里也不记得自己刚做过什么。
 *
 * 数据来源：本 App 自己的 `messages` 表（不是 DSH 的 jsonl）。
 *   · role=1 → 用户发的（所有人对群说的）
 *   · role=2 → 成员发的（author 是成员名）
 *
 * 两个关键取舍（都是对齐 DSH 的实际行为）：
 *   ① **只保留「用户说的 + 自己说的」**。
 *      DSH 的 session 里，成员看到的是它自己那轮收到的上下文，
 *      不包括别的成员的独白 —— 否则上下文会被别人的话淹没。
 *   ② **从最近往前攒，超预算就丢最老的**。
 *      模型对最近的对话最敏感；丢最新的是最坏的选择。
 */
import type { ChatMessage } from './llm.ts'

/** messages 表读出来的行（server.ts 的 readHistory 形状） */
export interface HistoryRow {
  role: number
  author: string
  text: string
}

export interface HistoryOptions {
  /** 当前成员名（用于识别"自己说的"） */
  selfName: string
  /** 字符预算（约等于 4 字符 = 1 token；默认 24k 字符 ≈ 6k token） */
  maxChars?: number
  /** 最多取多少条 */
  maxMessages?: number
}

/**
 * 把 messages 表的行转成 ChatMessage[]。
 * 返回**时间正序**（老的在前），因为模型读上下文是按顺序理解的。
 */
export function toChatMessages(rows: HistoryRow[], opts: HistoryOptions): ChatMessage[] {
  const self = String(opts.selfName ?? '').trim()
  const maxChars = Math.max(2000, Number(opts.maxChars ?? 24_000))
  const maxMessages = Math.max(2, Number(opts.maxMessages ?? 40))

  // ① 先挑出属于这个成员视角的消息
  const picked: ChatMessage[] = []
  for (const r of rows) {
    const text = String(r.text ?? '').trim()
    if (!text) continue
    const author = String(r.author ?? '').trim()
    if (Number(r.role) === 1) {
      picked.push({ role: 'user', content: text })
    } else if (Number(r.role) === 2 && self && author === self) {
      picked.push({ role: 'assistant', content: text })
    }
    // 其它成员的发言不进上下文（见文件头注释 ①）
  }

  // ② 从最新的往前攒，超预算就停（丢掉最老的）
  const kept: ChatMessage[] = []
  let used = 0
  for (let i = picked.length - 1; i >= 0; i--) {
    const m = picked[i]
    const cost = m.content.length + 8
    if (kept.length >= maxMessages) break
    if (used + cost > maxChars && kept.length > 0) break
    kept.push(m)
    used += cost
  }
  kept.reverse()
  return kept
}

/**
 * 把当前这一轮的 prompt 追加进去（调用方通常会把它单独作为最后一条 user 消息传）。
 * 这里只做去重：如果最后一条 user 消息和 prompt 完全相同，就不重复追加。
 */
export function appendPrompt(history: ChatMessage[], prompt: string): ChatMessage[] {
  const p = String(prompt ?? '')
  const last = history[history.length - 1]
  if (last && last.role === 'user' && last.content.trim() === p.trim()) return history
  return [...history, { role: 'user', content: p }]
}
