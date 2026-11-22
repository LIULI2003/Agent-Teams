/**
 * Watchdog：巡检正在跑的成员调用，判断"有没有实质进展、是不是在无效循环"。
 *
 * 对应 DeepSeek Super-agent 的独立巡检会话思路，但这里做成进程内的轻量实现：
 *   · 每次成员调用登记一条 run（谁、哪个会话、什么时候开始、最后一次有产出是什么时候）
 *   · 有产出（首个 token / 工具调用 / 工具结果 / 文本增量）就刷新 lastProgressAt
 *   · 超过 stallMs 没有进展 → 判定卡死 → 回调调用方把它打断，由调用方决定重试或放弃
 *
 * 为什么必须有：实测 GLM 出现过 22 秒零字返回、qwen 出现过 150 秒异常值，
 * 没有巡检时只能靠用户手动点"停止"。
 */

export type RunPhase = 'starting' | 'thinking' | 'tooling' | 'streaming' | 'stalled' | 'done' | 'failed'

export interface RunState {
  gid: string
  member: string
  channel: string
  startedAt: number
  lastProgressAt: number
  phase: RunPhase
  progressEvents: number
  attempt: number
  stalled: boolean
  /** 是否已经发过"还在生成"提示（每个阈值周期只发一次） */
  warned?: boolean
}

export interface WatchEvent {
  ts: number
  gid: string
  member: string
  kind: 'start' | 'progress' | 'stall' | 'retry' | 'recover' | 'end'
  detail: string
}

const runs = new Map<string, RunState>()
const events = new Map<string, WatchEvent[]>()
const EVENT_CAP = 60

/**
 * 卡死判定阈值（毫秒）。
 * 关键区别：sdk 通道不会推送 token 进度，只有整段消息，所以"没有产出"是常态，
 * 阈值必须给足；headless 会有 thinking/工具事件，可以用更短的阈值。
 */
const STALL_BY_CHANNEL: Record<string, number> = {
  sdk: Number(process.env.AT_STALL_SDK_MS ?? process.env.AT_STALL_MS ?? 120000),
  headless: Number(process.env.AT_STALL_HEADLESS_MS ?? process.env.AT_STALL_MS ?? 90000),
  // 同进程通道：首个 text-delta 之前完全没有进度信号，推理模型可能思考 60~120s，
  // 阈值必须给足，否则会把"正在思考"误判成卡死（实测 GLM 就吃过这个亏）
  inproc: Number(process.env.AT_STALL_INPROC_MS ?? 300000),
}
let stallMs = STALL_BY_CHANNEL.headless
let checkMs = 5000
let onStall: ((gid: string, member: string, state: RunState) => void) | null = null
let timer: NodeJS.Timeout | null = null

function key(gid: string, member: string): string {
  return `${gid}::${member}`
}

function pushEvent(ev: WatchEvent): void {
  const list = events.get(ev.gid) ?? []
  list.push(ev)
  while (list.length > EVENT_CAP) list.shift()
  events.set(ev.gid, list)
}

/** 登记开始 */
export function beginRun(gid: string, member: string, channel: string, attempt = 1): RunState {
  const now = Date.now()
  const state: RunState = {
    gid,
    member,
    channel,
    startedAt: now,
    lastProgressAt: now,
    phase: 'starting',
    progressEvents: 0,
    attempt,
    stalled: false,
  }
  runs.set(key(gid, member), state)
  pushEvent({ ts: now, gid, member, kind: 'start', detail: `${channel} 第 ${attempt} 次尝试` })
  return state
}

/** 有实质产出：刷新时间戳并记录阶段 */
export function markProgress(gid: string, member: string, phase: RunPhase): void {
  const state = runs.get(key(gid, member))
  if (!state) return
  state.lastProgressAt = Date.now()
  state.phase = phase
  state.progressEvents += 1
  state.stalled = false
}

/** 结束（正常或失败） */
export function endRun(gid: string, member: string, ok: boolean): void {
  const k = key(gid, member)
  const state = runs.get(k)
  if (!state) return
  pushEvent({
    ts: Date.now(),
    gid,
    member,
    kind: 'end',
    detail: ok ? `完成，耗时 ${Date.now() - state.startedAt}ms` : `失败，耗时 ${Date.now() - state.startedAt}ms`,
  })
  runs.delete(k)
}

/** 取走一次"卡死"标记（调用方据此决定是否重试） */
export function consumeStall(gid: string, member: string): boolean {
  const state = runs.get(key(gid, member))
  if (!state) return false
  if (!state.stalled) return false
  state.stalled = false
  state.lastProgressAt = Date.now()
  return true
}

/** 记录一次"重试"事件（调用方在重试前调用） */
export function markRetry(gid: string, member: string, reason: string): void {
  pushEvent({ ts: Date.now(), gid, member, kind: 'retry', detail: reason })
}

/** 记录一次"恢复"事件（重试后正常产出） */
export function markRecover(gid: string, member: string): void {
  pushEvent({ ts: Date.now(), gid, member, kind: 'recover', detail: '重试后恢复产出' })
}

/** 当前某个会话的在跑列表（给 UI 看） */
export function snapshot(
  gid: string,
): { runs: RunState[]; events: WatchEvent[]; stallMs: number; stallMsByChannel: Record<string, number> } {
  const now = Date.now()
  const list = [...runs.values()]
    .filter((r) => r.gid === gid)
    .map((r) => ({ ...r, lastProgressAt: r.lastProgressAt, ageMs: now - r.startedAt }))
  return {
    runs: list,
    events: [...(events.get(gid) ?? [])].slice(-30),
    stallMs: STALL_BY_CHANNEL.headless,
    stallMsByChannel: { ...STALL_BY_CHANNEL },
  }
}

/** 全局快照（所有会话） */
export function snapshotAll(): { runs: RunState[]; stallMs: number; checkMs: number } {
  return { runs: [...runs.values()], stallMs, checkMs }
}

/** 手动清空某个会话的事件（UI 上的"清空日志"） */
export function clearEvents(gid: string): void {
  events.delete(gid)
}

/** 启动巡检循环；stallHandler 收到卡死的 run，应当把它打断 */
export function startWatchdog(options: {
  stallMs?: number
  checkMs?: number
  onStall: (gid: string, member: string, state: RunState) => void
}): void {
  if (options.stallMs) stallMs = options.stallMs
  if (options.checkMs) checkMs = options.checkMs
  onStall = options.onStall
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    const now = Date.now()
    for (const [k, state] of runs) {
      const idle = now - state.lastProgressAt
      const limit = STALL_BY_CHANNEL[state.channel] ?? stallMs
      // 到 60% 还没产出：只提示"还在生成"，不打断（避免把慢模型误判为卡死）
      if (!state.warned && idle >= limit * 0.6 && idle < limit) {
        state.warned = true
        pushEvent({
          ts: now,
          gid: state.gid,
          member: state.member,
          kind: 'progress',
          detail: `还在生成（已 ${Math.round(idle / 1000)} 秒，判定阈值 ${Math.round(limit / 1000)} 秒）`,
        })
      }
      if (idle < limit) continue
      if (state.stalled) continue
      state.stalled = true
      state.phase = 'stalled'
      pushEvent({
        ts: now,
        gid: state.gid,
        member: state.member,
        kind: 'stall',
        detail: `${Math.round(idle / 1000)} 秒没有实质进展（${state.progressEvents} 次产出）`,
      })
      try {
        onStall?.(state.gid, state.member, state)
      } catch {
        /* 巡检回调异常不能打断巡检本身 */
      }
      void k
    }
  }, checkMs)
  if (timer.unref) timer.unref()
}

/** 停掉巡检（进程退出用） */
export function stopWatchdog(): void {
  if (timer) clearInterval(timer)
  timer = null
}
