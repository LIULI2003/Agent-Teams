/**
 * 上下文管理：Inline & Spill + 链式召回（对应 Super-agent 的上下文缓存思路）
 *
 * 问题：长会话每轮把全部历史拼进 prompt，窗口会被吃满，token 也浪费。
 *
 * 做法：
 *   · Inline：最近 N 条消息（且有字数上限）原样进上下文
 *   · Spill：更早的消息追加写进 data/spill/<gid>.md，只留"文件路径 + 条数 + 首尾消息 id"
 *   · 链式召回：prédécesseur 指针 —— spill 块里带上一段 spill 的路径与 id 范围，
 *     模型需要时可以用 read_file 顺着链一路往回读
 *
 * 另外：2026-11-11 起不再用"轮数到期换会话 + 回忆摘要"这套。
 *   上下文长度交给引擎自己的 compaction（DSH 的 compaction-basic：
 *   阈值 min(80%·W, W−O−64k)，保留最近 16% 尾部原文、更旧的段摘要成一条消息）；
 *   AT 只在用户手动「新会话」时换 sessionId（server.ts 的 newSession RPC）。
 *   buildRecap() 保留但已不再被调用，仅用于需要"把最近几条压成一段"的其他地方。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const SPILL_DIR = join(ROOT, 'Release/data/spill')

/** 一段对话消息（最小字段集） */
export interface ChatMessage {
  id: string
  role: number
  author: string
  text: string
  createdAt: string
}

export interface ContextOptions {
  /** 内联最近多少条消息 */
  inlineCount?: number
  /** 内联总字数上限 */
  inlineChars?: number
}

export interface BuiltContext {
  /** 直接放进 prompt 的正文（含 spill 指针） */
  text: string
  /** 本次转存了多少条 */
  spilled: number
  /** spill 文件路径（没有转存则为空） */
  spillPath: string
  /** 内联了多少条 */
  inlined: number
}

function spillPathFor(gid: string): string {
  return join(SPILL_DIR, `${gid}.md`)
}

function ensureSpillDir(): void {
  try {
    mkdirSync(SPILL_DIR, { recursive: true })
  } catch {
    /* 目录建不出来就不转存 */
  }
}

/** 已有 spill 文件里的块数（用于链式召回的编号） */
function spillBlockCount(path: string): number {
  try {
    if (!existsSync(path)) return 0
    return readFileSync(path, 'utf8').split('\n## 块 ').length - 1
  } catch {
    return 0
  }
}

/**
 * 构建上下文：内联最近若干条 + 把更早的转存。
 * 注意：同一批历史消息只会转存一次（按 id 去重），避免每轮重复写同一个文件。
 *
 * ★ userText 传 undefined 时**只产出历史部分**（不拼「【当前消息】」），
 *   给主路径当兜底用：harness 会话刚建好时模型看不到之前的对话，
 *   这时把组内最近的历史塞回去，它才有"接着干"的上下文。
 */
export function buildContext(
  gid: string,
  history: ChatMessage[],
  userText: string | undefined,
  opts: ContextOptions = {},
): BuiltContext {
  const inlineCount = opts.inlineCount ?? 6
  const inlineChars = opts.inlineChars ?? 2000

  // 从最新往回取，直到条数或字数超限
  const picked: ChatMessage[] = []
  let chars = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (picked.length >= inlineCount) break
    const cost = m.text.length + 16
    if (chars + cost > inlineChars && picked.length > 0) break
    chars += cost
    picked.push(m)
  }
  picked.reverse()

  const older = history.slice(0, Math.max(0, history.length - picked.length))
  let spillPath = ''
  let spilled = 0

  if (older.length > 0) {
    ensureSpillDir()
    const path = spillPathFor(gid)
    // 已转存过哪些消息（用 id 标记行判断，避免重复）
    let already = new Set<string>()
    try {
      if (existsSync(path)) {
        const raw = readFileSync(path, 'utf8')
        already = new Set(Array.from(raw.matchAll(/^- \[(.*?)\] /gm), (m) => m[1]))
      }
    } catch {
      already = new Set()
    }
    const fresh = older.filter((m) => !already.has(m.id))
    if (fresh.length > 0) {
      const blockNo = spillBlockCount(path) + 1
      const lines: string[] = []
      lines.push('')
      lines.push(`## 块 ${blockNo}｜${new Date().toISOString()}`)
      lines.push(`- id 范围：${fresh[0].id} … ${fresh[fresh.length - 1].id}（${fresh.length} 条）`)
      lines.push(`- 上一块：${blockNo > 1 ? `${path} 的 ## 块 ${blockNo - 1}` : '（无，这是最早的一段）'}`)
      for (const m of fresh) {
        const who = m.role === 1 ? '用户' : m.author || 'AI'
        lines.push(`- [${m.id}] ${who}（${m.createdAt}）：${m.text.replace(/\s+/g, ' ').slice(0, 400)}`)
      }
      try {
        if (blockNo === 1) writeFileSync(path, `# 更早的对话（${gid}）\n`, 'utf8')
        appendFileSync(path, lines.join('\n') + '\n', 'utf8')
        spilled = fresh.length
      } catch {
        spilled = 0
      }
    }
    if (spilled > 0 || fresh.length === 0) {
      spillPath = path
      spilled = spilled || fresh.length
    }
  }

  const parts: string[] = []
  if (spillPath) {
    parts.push(
      `【更早的对话已转存】${spilled} 条 → ${spillPath}\n` +
        `（需要回溯时用 read_file 读这个文件；文件内按「## 块 N」分块，每块都写明上一块位置，可链式往回读。）`,
    )
  }
  if (picked.length > 0) {
    parts.push('【最近对话】')
    for (const m of picked) {
      const who = m.role === 1 ? '用户' : m.author || 'AI'
      parts.push(`${who}：${m.text.slice(0, 800)}`)
    }
  }
  if (userText !== undefined) {
    parts.push('【当前消息】')
    parts.push(userText)
  }

  return { text: parts.join('\n'), spilled, spillPath, inlined: picked.length }
}

/** 为"轮换后的新会话"生成回忆摘要 */
export function buildRecap(gid: string, history: ChatMessage[], opts: ContextOptions = {}): string {
  const ctx = buildContext(gid, history, '（这是一次会话轮换：请基于上面的历史继续，不要复述）', opts)
  return ctx.text
}
