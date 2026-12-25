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

import { bumpRuntime, rt } from '../core/runtime.ts'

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
  /**
   * 这一轮用的会话键（DSH sessionKey）。
   *
   * 插话要靠它找到"正在跑的那个 agent"：同一个成员可能同时有多个会话，
   * 光有成员名不知道该往哪个会话里插。
   */
  sessionKey?: string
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
 *
 * 2026-11-25：这里原本是"按通道给不同阈值"的三档表（sdk 120s / headless 90s / inproc 300s）。
 * 通道合并成 DSH 之后那三档**全部失效** —— 调用方 `beginRun(..., 'dsh')` 传的通道名已经不在表里，
 * 于是每次判定都落到兜底值（恰好是 headless 的 90s）。也就是说阈值是"碰巧"生效的，
 * 而且 DSH 实际拿到的是旧 headless 的值，比旧 sdk 的 120s 更激进。
 *
 * 现在只留一个阈值：`AT_STALL_MS`（默认 120s，沿用旧 sdk 的保守值）。
 */
const DEFAULT_STALL_MS = 120000
let stallMs = Number(process.env.AT_STALL_MS ?? DEFAULT_STALL_MS) || DEFAULT_STALL_MS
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
export function beginRun(
  gid: string,
  member: string,
  channel: string,
  attempt = 1,
  sessionKey = '',
): RunState {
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
    ...(sessionKey ? { sessionKey } : {}),
  }
  runs.set(key(gid, member), state)
  // 新一次调用开始：清掉上一单留下的 worker/closed 终态，否则执行卡永远停在 blocked
  try {
    rt(gid).workers.delete(member)
  } catch {
    /* 运行时还没建：无所谓 */
  }
  bumpRuntime(gid)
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
  // 阶段/活跃时间变了：live 流要立刻推一次（否则界面只能等整份 thread 的 1.2 秒轮询）
  bumpRuntime(gid)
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
  bumpRuntime(gid)
}

/** 记录一次"重试"事件（调用方在重试前调用） */
export function markRetry(gid: string, member: string, reason: string): void {
  pushEvent({ ts: Date.now(), gid, member, kind: 'retry', detail: reason })
}

/** 当前某个会话的在跑列表（给 UI 看） */
export function snapshot(gid: string): { runs: RunState[]; events: WatchEvent[]; stallMs: number } {
  const now = Date.now()
  const list = [...runs.values()]
    .filter((r) => r.gid === gid)
    .map((r) => ({ ...r, lastProgressAt: r.lastProgressAt, ageMs: now - r.startedAt }))
  return {
    runs: list,
    events: [...(events.get(gid) ?? [])].slice(-30),
    stallMs,
  }
}

/** 手动清空某个会话的事件（UI 上的"清空日志"） */
export function clearEvents(gid: string): void {
  events.delete(gid)
}

/** 会话切换时清掉旧会话仍在界面上的巡检 run */
export function clearRuns(gid: string): void {
  for (const [k, state] of runs) {
    if (state.gid === gid) runs.delete(k)
  }
  bumpRuntime(gid)
}

/** 启动巡检循环；stallHandler 收到卡死的 run，应当把它打断 */
export function startWatchdog(options: {
  stallMs?: number
  checkMs?: number
  onStall: (gid: string, member: string, state: RunState) => void
  /**
   * 额外的"dispatch 心跳"探测（R3/R7）：返回心跳停了的 dispatch。
   * run_dispatches 是 dispatch 存活的事实源；这里只补事件，不打断进程
   * （重启后 memory run 已经没了，打不到人）。
   */
  dispatchProbe?: (now: number) => Array<{
    gid: string
    id: string
    runId: string
    taskId: string
    member: string
    idleMs: number
  }>
  onDispatchStall?: (info: { gid: string; id: string; runId: string; taskId: string; member: string; idleMs: number }) => void
}): void {
  if (options.stallMs) stallMs = options.stallMs
  if (options.checkMs) checkMs = options.checkMs
  onStall = options.onStall
  const dispatchWarned = new Set<string>()
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    const now = Date.now()
    // ── memory run：成员调用有没有实质进展 ──
    for (const [k, state] of runs) {
      const idle = now - state.lastProgressAt
      // 只有一条通道，不再按 state.channel 查表
      const limit = stallMs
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
    // ── dispatch 心跳：run_dispatches 里 started 但心跳停了 ──
    try {
      const probes = options.dispatchProbe?.(now) ?? []
      for (const p of probes) {
        const key = `${p.runId}:${p.id}`
        if (dispatchWarned.has(key)) continue
        dispatchWarned.add(key)
        pushEvent({
          ts: now,
          gid: p.gid,
          member: p.member,
          kind: 'stall',
          detail: `dispatch ${p.taskId} 心跳停了 ${Math.round(p.idleMs / 1000)} 秒（${p.id}）`,
        })
        try {
          options.onDispatchStall?.(p)
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* 探测失败不能打断巡检 */
    }
  }, checkMs)
  if (timer.unref) timer.unref()
}

/** 停掉巡检循环（进程退出 / 测试收尾用；停掉后 startWatchdog 可再启动） */
export function stopWatchdog(): void {
  if (timer) clearInterval(timer)
  timer = null
}
