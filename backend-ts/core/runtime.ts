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
  /**
   * 步骤的语义分类（2026-12-08）：dispatch 调派 / deliver 交付 / reassign 换人 / tool 工具。
   * 老数据没有这个字段，前端按 name 推（delegate / delegate_result / task_reassign）。
   */
  kind?: 'dispatch' | 'deliver' | 'reassign' | 'tool'
  /** target 被截到 80 字给单行显示；这里放不截断的原文（产出卡默认展开要看全） */
  fullTarget?: string
  /** 承接人（调派/交付/换人的另一方）：以前只藏在 label 字符串里 */
  model?: string
  /** 换人时被换掉的那一位 */
  from?: string
  /** 任务坐标：工单行 id（换人步骤给的是计划任务号 t1/t2，前端按 taskKey 对齐） */
  taskId?: string
  /** 工单号 */
  ticketNo?: number
  /** 引擎的 tool callId：把后台 job 的增量输出归位到这一条 */
  callId?: string
  /** 开始时间（毫秒）：界面据此显示实时耗时 */
  startedAt?: number
  /** 后台 job id（pwsh run_in_background 返回的 id） */
  jobId?: string
  /**
   * 后台 job 的输出尾部（只保留最后若干字符）。
   *
   * DSH 的 jobs 有 output ring，`job_output` 就是读它；这里把 ring 的增量
   * 接到工具步骤上，界面就能在 Maven 跑的三分钟里一直看到日志，
   * 而不是只有一个"运行命令"的转圈。
   */
  tail?: string
}

/** 单条步骤保留的输出尾部上限（字符）：界面只展示最后几行，存多了白占内存 */
export const STEP_TAIL_CHARS = 4000

/** 把一段增量追加到尾部，只保留最后 max 个字符（纯函数，测试直接调） */
export function appendTail(prev: string, add: string, max = STEP_TAIL_CHARS): string {
  const next = String(prev ?? '') + String(add ?? '')
  if (!next) return ''
  return next.length > max ? next.slice(-max) : next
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
  /**
   * 工人卡终态（成员名 → 终态）。任务结束 blocked/done 时写入；
   * 同一成员下一次 beginRun 时清掉（否则卡片永远停在"已阻塞"）。
   */
  workers: Map<string, WorkerState>
}

/** 一个（团队|会话|成员）在引擎里的会话 */
export interface SessState {
  id: string
  turns: number
}

/**
 * 工人卡终态（2026-11-27）
 *
 * `worker/closed` 事件的内容：任务结束（blocked / done）后，
 * 界面上的成员执行卡要停止转圈、显示终态，并清掉"正在调用工具"。
 * 只放**终态**，运行中的状态仍由 watchdog 的 activity 负责。
 */
export interface WorkerState {
  agent: string
  taskId: string
  status: 'done' | 'blocked'
  reason: string
  at: number
}

// ── 状态本体 ────────────────────────────────────────────────────
const runtime = new Map<string, Runtime>()
export const ACTIVE_RUNS = new Map<string, Set<() => void>>()
export const LAST_STOP = new Map<string, number>()
export const RUN_PAUSE = new Set<string>()
export const SESSIONS = new Map<string, SessState>()
/** 这条（团队|会话|成员）在本次进程里是否已经喂过历史（决定要不要补灌） */
export const ENGINE_SEEN = new Set<string>()

/**
 * 打断重定向请求（2026-12-24）：用户点了「打断重定向」时记在这里。
 *
 * 为什么需要它：「打断」= 杀掉成员当前那一轮进程，可杀掉之后**这一轮就结束了** ——
 * 必须有人负责"带着这句话重跑"。调用方（callMember 的 CLI / DSH 分支）在这一轮
 * 收尾时取走它，取走即消费（不重复重跑，也不会无限循环）。
 *
 * key = 该成员这一轮的引擎会话键（dshSessionKey）：同一组里不同成员不会串。
 */
const REDIRECTS = new Map<string, { gid: string; member: string; text: string; at: number }>()

/** 记一条重定向请求（插话内容 + 收件人）。 */
export function requestRedirect(gid: string, sessionKey: string, member: string, text: string): void {
  const key = String(sessionKey ?? '')
  if (!key) return
  REDIRECTS.set(key, { gid: String(gid ?? ''), member: String(member ?? ''), text: String(text ?? ''), at: Date.now() })
}

/** 取走一条重定向请求：取走即消费，调用方据此重跑一次。 */
export function takeRedirect(sessionKey: string): { gid: string; member: string; text: string; at: number } | null {
  const key = String(sessionKey ?? '')
  const value = REDIRECTS.get(key)
  if (!value) return null
  REDIRECTS.delete(key)
  return value
}
/**
 * 运行时版本号（每个组一个）：任何会改变界面内容的动作（delta / 工具 / 后台输出）
 * 都 +1。`/events` 的 live 流靠它做"有变化才推"，不用等 1.2 秒的整份 thread 轮询。
 */
const RUNTIME_REV = new Map<string, number>()

/** 标记这个组的运行时内容变了（前端下一次 live 推送会带上新内容） */
export function bumpRuntime(gid: string): void {
  RUNTIME_REV.set(gid, (RUNTIME_REV.get(gid) ?? 0) + 1)
}

/** 这个组当前的运行时版本号 */
export function runtimeRev(gid: string): number {
  return RUNTIME_REV.get(gid) ?? 0
}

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
      workers: new Map(),
    }
    runtime.set(gid, r)
  }
  return r
}

/** 切换/新建会话时清空只属于上一会话的瞬时视图状态 */
export function resetRuntimeForSession(gid: string): void {
  const r = rt(gid)
  r.busy = false
  r.streams.clear()
  r.thinking.clear()
  r.thinkingAt.clear()
  r.reasoning.clear()
  r.reasoningAt.clear()
  r.steps = []
  r.liveWrite = null
  r.livePaths = []
  r.workers.clear()
  bumpRuntime(gid)
}

/** 这个组最近一次停止请求是否发生在 sinceMs 之后（编排循环用它判断"该退了"） */
export function stopRequestedSince(gid: string, sinceMs: number): boolean {
  const t = LAST_STOP.get(gid) || 0
  return t > 0 && t >= sinceMs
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

/**
 * 团队被解绑/删除时彻底丢弃它的进程内状态。
 *
 * 只清数据库不够：busy、流式正文、工具步骤、巡检会话和引擎会话仍在内存里，
 * 团队重新绑回同一 gid 后会立刻恢复成“正在调用工具”的旧状态。
 */
export function purgeRuntimeForTeam(gid: string): number {
  if (!gid) return 0
  const killed = killActiveRuns(gid)
  // 保留一个新的停止时间戳，让旧轮次的异步循环尽快退出；
  // 之后的团队重新绑定会以新的 roundStartedAt 开始，不受它影响。
  LAST_STOP.set(gid, Date.now())
  RUN_PAUSE.delete(gid)
  runtime.delete(gid)
  for (const key of [...SESSIONS.keys()]) {
    if (key.startsWith(`${gid}::`)) SESSIONS.delete(key)
  }
  for (const key of [...ENGINE_SEEN]) {
    if (key.startsWith(`${gid}|`)) ENGINE_SEEN.delete(key)
  }
  for (const [key, value] of [...REDIRECTS]) {
    if (value.gid === gid) REDIRECTS.delete(key)
  }
  bumpRuntime(gid)
  return killed
}
