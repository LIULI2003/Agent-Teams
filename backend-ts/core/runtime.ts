/**
 * 运行时状态（2026-11-22 从 server.ts 抽出的第一块）
 *
 * 这里集中放"进程内、随时会变、不落库"的状态：
 *   · runtime    每个组的流式输出 / 思考 / 推理 / 步骤缓冲（rt(gid) 返回它）
 *   · ACTIVE_RUNS 正在进行中的引擎调用，值是"中止函数"集合
 *   · LAST_STOP  最近一次"停止"的时间戳（编排循环靠它判断要不要退出）
 *   · RUN_PAUSE  用户点了暂停的组
 *   · SESSIONS   每个（团队|会话|成员）在引擎里的会话 id + 轮次
 *   · ENGINE_SEEN 本次进程里是否已经给这个组合灌过历史
 *
 * 为什么要独立成文件：这些状态原本散在 server.ts 的十几个位置，
 * rpc/*.ts 想用就得把几十个注入项传进去。集中到一个模块后，
 * 任何地方 `import { SESSIONS } from '../core/runtime.ts'` 就行。
 *
 * 注意：**这是进程内状态，重启即清空**。需要跨重启保留的东西（epoch/会话指针）
 * 都在 settings / conv_sessions 表里，不在这里。
 */

/** 一条流式步骤（工具调用） */
export type Step = {
  agent: string
  name: string
  label: string
  target: string
  args: string
  ok: boolean | null
  ms: number
  ts: string
  detail?: string
}

/** 一个组的运行时缓冲 */
export type Runtime = {
  busy: boolean
  streams: Map<string, string>
  /** 内部轮次（规划/重试）的正文：只给"思考框"看，不进聊天 */
  thinking: Map<string, string>
  /** 每个思考框最后一次更新的时间戳 */
  thinkingAt: Map<string, number>
  /** 推理模型的原生思考原文（reasoning-delta 流），展示用 */
  reasoning: Map<string, string>
  reasoningAt: Map<string, number>
  steps: Step[]
  liveWrite: Record<string, unknown> | null
  /** 本轮写出/正在写的文件路径（相对工作区）：文件树靠它做增量插入 */
  livePaths: string[]
}

/** 一个（团队|会话|成员）在引擎里的会话 */
export interface SessState {
  id: string
  turns: number
}

// ── 状态本体 ────────────────────────────────────────────────────
const runtime = new Map<string, Runtime>()
export const ACTIVE_RUNS = new Map<string, Set<() => void>>()
export const LAST_STOP = new Map<string, number>()
export const RUN_PAUSE = new Set<string>()
export const SESSIONS = new Map<string, SessState>()
/** 这条（团队|会话|成员）在本次进程里是否已经喂过历史（决定要不要补灌） */
export const ENGINE_SEEN = new Set<string>()

/** 取（必要时创建）一个组的运行时缓冲 */
export function rt(gid: string): Runtime {
  let r = runtime.get(gid)
  if (!r) {
    r = {
      busy: false,
      streams: new Map(),
      thinking: new Map(),
      thinkingAt: new Map(),
      reasoning: new Map(),
      reasoningAt: new Map(),
      steps: [],
      liveWrite: null,
      livePaths: [],
    }
    runtime.set(gid, r)
  }
  return r
}

/** 这个组最近一次停止请求是否发生在 sinceMs 之后（编排循环用它判断"该退了"） */
export function stopRequestedSince(gid: string, sinceMs: number): boolean {
  const t = LAST_STOP.get(gid) || 0
  return t > 0 && t >= sinceMs
}

/** 登记一个可中止的引擎调用，返回注销函数 */
export function trackActiveRun(gid: string, abort: () => void): () => void {
  let set = ACTIVE_RUNS.get(gid)
  if (!set) {
    set = new Set()
    ACTIVE_RUNS.set(gid, set)
  }
  set.add(abort)
  return () => {
    const s = ACTIVE_RUNS.get(gid)
    if (!s) return
    s.delete(abort)
    if (!s.size) ACTIVE_RUNS.delete(gid)
  }
}

/** 中止一个组所有在跑的引擎调用 */
export function killActiveRuns(gid: string): number {
  const set = ACTIVE_RUNS.get(gid)
  if (!set) return 0
  let n = 0
  for (const fn of [...set]) {
    try {
      fn()
      n++
    } catch {
      /* 某个调用已经结束，忽略 */
    }
  }
  ACTIVE_RUNS.delete(gid)
  return n
}
