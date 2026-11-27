/**
 * 实时输出（2026-11-26，抄 DSH 的 delta 推送）
 *
 * 从 server.ts 搬出来的一小块：`/events` 的 live 流快照、后台 job 增量到工具步骤的归位、
 * 任务轮的会话档位。搬出来的原因和 D12 的取舍一致 —— server.ts 有行数预算（D-1），
 * 而这三块都是"读运行时状态 + 纯映射"，不依赖 handlers / db / 闭包。
 *
 * 为什么要有 live 流：
 *   · `thread` 是重查询（消息 / 工单 / 账本 / 审批全查一遍），只能 1.2 秒一次；
 *   · delta 每几十毫秒就有一条，存在 `r.streams` 里要等 1.2 秒才被看见 ——
 *     叠加"worker 流式被藏掉"就是用户体感里的"静默几十秒"。
 */

import { STEP_TAIL_CHARS, appendTail, bumpRuntime, rt, runtimeRev, type Step, type WorkerState } from './runtime.ts'
import { appendRunEvent, type LedgerDb } from './runledger.ts'

/** 单条流式正文 / 推理在 live 快照里的上限（字符）：界面只显示最后几段 */
export const LIVE_STREAM_CHARS = 4000
/** 规划书等内部思考在 live 快照里的上限（字符） */
export const LIVE_THINKING_CHARS = 6000
/** live 快照里步骤的条数 / 单条 tail 上限 */
export const LIVE_STEPS = 12
export const LIVE_STEP_TAIL_CHARS = 1200
/** 计划草稿预览保留的尾部字符数（完整计划在审批问题的 detail 里） */
export const LIVE_PLAN_DRAFT_CHARS = 6000

// ── 事件总线（2026-11-26：抄 DSH 的事件订阅，不再 150ms 轮询快照）──────────
//
// DSH 的客户端是"订阅事件、增量上屏"：assistant-stream 来一条就更新一次。
// 我们之前是服务端每 150ms 算一份快照、JSON 变了才推 —— 效果接近，但：
//   · 首 token 最多被拖 150ms；
//   · 空闲时也在空转算快照；
//   · 计划审批问题只能靠前端 1.2 秒轮询 questionList。
// 现在改成：各回调把**增量 patch** 丢进总线，40ms 合并一帧推给 /events，
// 前端按"合并 patch"处理；另外每 2 秒补一帧全量快照（断线/丢帧自愈）。

/** 一条增量补丁：字段出现才合并，`null` 表示清空 */
export type LivePatch = {
  streams?: Record<string, string>
  thinking?: Record<string, string>
  reasoning?: Record<string, string>
  /** 变更的步骤（前端按 callId 合并） */
  steps?: Step[]
  planDraft?: { text: string; chars: number; closed: boolean } | null
  /** 计划审批/提问：出现即弹卡，null 表示收起 */
  question?: Record<string, unknown> | null
  /** 工人卡终态（worker/closed）：任务结束 blocked/done 时推一条，卡片停止转圈 */
  workers?: Record<string, WorkerState>
}

type LiveListener = (patch: LivePatch) => void
const listeners = new Map<string, Set<LiveListener>>()
const pending = new Map<string, LivePatch>()
/** 合并窗口：40ms ≈ 25fps，够顺滑，又把一串 delta 压成一帧 */
const FLUSH_MS = 40
let flushTimer: ReturnType<typeof setTimeout> | null = null

/** 订阅某个组的实时增量；返回取消函数 */
export function subscribeLive(gid: string, fn: LiveListener): () => void {
  let set = listeners.get(gid)
  if (!set) {
    set = new Set()
    listeners.set(gid, set)
  }
  set.add(fn)
  return () => {
    const cur = listeners.get(gid)
    if (!cur) return
    cur.delete(fn)
    if (cur.size === 0) listeners.delete(gid)
  }
}

/** 合并同一窗口里的补丁：map 合并、steps 追加、标量后写覆盖 */
function mergePatch(into: LivePatch, patch: LivePatch): LivePatch {
  const out: LivePatch = { ...into }
  if (patch.streams) out.streams = { ...out.streams, ...patch.streams }
  if (patch.thinking) out.thinking = { ...out.thinking, ...patch.thinking }
  if (patch.reasoning) out.reasoning = { ...out.reasoning, ...patch.reasoning }
  if (patch.steps?.length) out.steps = [...(out.steps ?? []), ...patch.steps].slice(-48)
  if ('planDraft' in patch) out.planDraft = patch.planDraft ?? null
  if ('question' in patch) out.question = patch.question ?? null
  if (patch.workers) out.workers = { ...out.workers, ...patch.workers }
  return out
}

function flushLive(): void {
  flushTimer = null
  if (!pending.size) return
  const frames = [...pending]
  pending.clear()
  for (const [gid, patch] of frames) {
    const set = listeners.get(gid)
    if (!set?.size) continue
    for (const fn of [...set]) {
      try {
        fn(patch)
      } catch {
        /* 单个订阅出错不影响其它 */
      }
    }
  }
}

/** 推送一条增量补丁（同一组 40ms 内合并） */
export function publishLive(gid: string, patch: LivePatch): void {
  const cur = pending.get(gid)
  pending.set(gid, cur ? mergePatch(cur, patch) : patch)
  if (flushTimer) return
  flushTimer = setTimeout(flushLive, FLUSH_MS)
  // 测试/退出时不要因为这条定时器把进程挂住
  ;(flushTimer as { unref?: () => void }).unref?.()
}

/** 推一段文本增量（流式正文 / 推理 / 内部思考），按类型截尾 */
export function publishText(
  gid: string,
  kind: 'streams' | 'thinking' | 'reasoning',
  tag: string,
  text: string,
): void {
  const max = kind === 'thinking' ? LIVE_THINKING_CHARS : LIVE_STREAM_CHARS
  const capped = text.length > max ? text.slice(-max) : text
  publishLive(gid, { [kind]: { [tag]: capped } })
}

/** 计划草稿增量（`exit_plan_mode` 的参数还在生成）：存尾部并推送 */
export function publishPlanDraft(gid: string, text: string, closed: boolean): void {
  const r = rt(gid)
  if (!text.trim()) {
    r.planDraft = null
    publishLive(gid, { planDraft: null })
    return
  }
  const capped = text.length > LIVE_PLAN_DRAFT_CHARS ? text.slice(-LIVE_PLAN_DRAFT_CHARS) : text
  r.planDraft = { text: capped, chars: text.length, closed, at: Date.now() }
  publishLive(gid, { planDraft: { text: capped, chars: text.length, closed } })
}

/** 计划审批/提问出现或收起：推给 /events，前端立刻弹卡（不再等 1.2s 轮询） */
export function publishQuestion(gid: string, question: Record<string, unknown> | null): void {
  if (!question) {
    const r = rt(gid)
    r.planDraft = null
    publishLive(gid, { question: null, planDraft: null })
    return
  }
  publishLive(gid, { question })
}

/** 工人卡终态上限：只留最近 20 个，避免长进程越攒越多 */
const WORKER_STATE_CAP = 20
/**
 * 推一条 `worker/closed`（任务结束）：
 *   · 成员执行卡停止转圈、显示 `blocked` / 完成；
 *   · 界面据此清掉"正在调用工具"（任务都结束了，不该还挂着运行态）；
 *   · 下一次同一成员的 beginRun 会清掉这条终态，不会永远停在 blocked。
 *
 * 为什么要显式推：`endRun` 只清 watchdog 的"在跑"列表，前端把最近一次正文
 * 留在执行卡里；任务 end blocked 时工单还是 assigned，卡片会一直被当成"接活中"。
 */
function publishWorkerClosed(
  gid: string,
  info: { agent: string; taskId: string; status: 'done' | 'blocked'; reason?: string },
): WorkerState {
  const agent = String(info.agent ?? '')
  const state: WorkerState = {
    agent,
    taskId: String(info.taskId ?? ''),
    status: info.status === 'blocked' ? 'blocked' : 'done',
    reason: String(info.reason ?? '').slice(0, 300),
    at: Date.now(),
  }
  const r = rt(gid)
  if (agent) r.workers.set(agent, state)
  while (r.workers.size > WORKER_STATE_CAP) {
    const oldest = r.workers.keys().next().value
    if (oldest === undefined) break
    r.workers.delete(oldest)
  }
  if (agent) publishLive(gid, { workers: { [agent]: state } })
  bumpRuntime(gid)
  return state
}

/**
 * 任务结束时收尾工人卡 + 落一条 `worker/closed` 事件（2026-11-27）。
 *
 * 搬这里是为了 server.ts 的行数预算（D-1）；它只依赖 db/runId/gid，
 * 和"任务结论"是解耦的 —— 结论怎么判在 orchestrator。
 */
export function closeWorkerTask(
  deps: { db: LedgerDb | null; runId: string; gid: string },
  o: { id: string; owner: string; actualOwner?: string; blocked: boolean; text?: string },
): void {
  const agent = String(o.actualOwner || o.owner || '')
  const status = o.blocked ? 'blocked' : 'done'
  publishWorkerClosed(deps.gid, {
    agent,
    taskId: String(o.id ?? ''),
    status,
    reason: o.blocked ? String(o.text ?? '无产出').slice(-200) : '任务结束',
  })
  try {
    if (deps.db) {
      appendRunEvent(
        deps.db,
        deps.runId,
        deps.gid,
        'worker/closed',
        String(o.id ?? ''),
        JSON.stringify({ agent, status }),
      )
    }
  } catch {
    /* 事件落库失败不影响任务结论 */
  }
}

function capMap(map: Map<string, string>, max: number): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of map) out[k] = v.length > max ? v.slice(-max) : v
  return out
}

/** live 流的一份全量快照：首帧 / 断线重连 / 每 2 秒自愈用 */
export function liveSnapshot(gid: string): {
  /** true = 全量快照，前端整体替换；增量补丁没有这个字段 */
  full: true
  rev: number
  busy: boolean
  streams: Record<string, string>
  thinking: Record<string, string>
  reasoning: Record<string, string>
  steps: Step[]
  planDraft: { text: string; chars: number; closed: boolean } | null
  /** 工人卡终态（断线重连/刷新后仍能显示 blocked） */
  workers: Record<string, WorkerState>
} {
  const r = rt(gid)
  const draft = r.planDraft
  return {
    full: true,
    rev: runtimeRev(gid),
    busy: Boolean(r.busy),
    streams: capMap(r.streams, LIVE_STREAM_CHARS),
    thinking: capMap(r.thinking, LIVE_THINKING_CHARS),
    reasoning: capMap(r.reasoning, LIVE_STREAM_CHARS),
    steps: r.steps
      .slice(-LIVE_STEPS)
      .map((s) => (s.tail && s.tail.length > LIVE_STEP_TAIL_CHARS ? { ...s, tail: s.tail.slice(-LIVE_STEP_TAIL_CHARS) } : s)),
    planDraft: draft ? { text: draft.text, chars: draft.chars, closed: draft.closed } : null,
    workers: Object.fromEntries(r.workers),
  }
}

/**
 * `steps` 流（800ms）的快照：最近 60 条、tail 只留最后 800 字。
 *
 * 60 条 × 完整 tail（4000 字）每 800ms 推一次会有几百 KB，没必要：
 * 执行卡只看最后两行，历史步骤只看名字和耗时。
 */
export function stepsSnapshot(gid: string): { busy: boolean; steps: Step[] } {
  const r = rt(gid)
  return {
    busy: Boolean(r.busy),
    steps: r.steps
      .slice(-60)
      .map((s) => (s.tail && s.tail.length > 800 ? { ...s, tail: s.tail.slice(-800) } : s)),
  }
}

/** 一条后台 job 的增量（来自 own/dshRuntime 的 onToolUpdate） */
export type ToolUpdate = {
  callId: string
  text: string
  jobId: string
  /** job 结束的终态回调 */
  done?: boolean
  ok?: boolean
}

/**
 * 把后台 job 的增量归位到那条工具步骤（按 callId）。
 *
 * 返回命中的步骤（没命中返回 null）：命不中（比如调用已经被清理）就静默丢弃，
 * 不要凭空造一条步骤；调用方拿返回的步骤直接 publishLive 给前端。
 * 状态语义：job 还没结束 → `ok=null`（界面保持"运行中"，哪怕启动命令早就返回了 jobId）；
 * 结束事件 → 按终态收尾。
 */
export function applyToolUpdate(gid: string, u: ToolUpdate): Step | null {
  const r = rt(gid)
  const hit = u.callId
    ? [...r.steps].reverse().find((x) => x.callId && x.callId === u.callId)
    : undefined
  if (!hit) return null
  if (u.jobId && !hit.jobId) hit.jobId = u.jobId
  if (u.text) hit.tail = appendTail(hit.tail ?? '', u.text, STEP_TAIL_CHARS)
  if (u.done) hit.ok = u.ok !== false
  else if (hit.jobId) hit.ok = null
  bumpRuntime(gid)
  return hit
}

/**
 * 任务轮用哪条引擎会话（抄 DSH：会话连续用，任务边界靠消息分隔）
 *
 * 以前每个工单都是 `task-<id>` 一个全新 DSH session —— 系统提示 / AGENTS.md /
 * 项目上下文都要重新喂，KV cache 全冷，首 token 自然慢；而 DSH 自己的用法是
 * 同一个 agent 会话连续干，任务边界只是一条新消息。
 *
 * 档位（AT_TASK_SESSION，默认 member）：
 *   · member：每个成员一个项目会话，跨任务复用（默认，最省冷启动）
 *   · run：每轮工作一个会话（任务间隔离，轮间冷启动）
 *   · task：每个工单一个全新会话（旧行为，排查上下文串味时用）
 */
export function taskSessionTag(taskId: string, runId: string): string | undefined {
  const mode = String(process.env.AT_TASK_SESSION ?? 'member').trim().toLowerCase()
  if (mode === 'task') return taskId ? `task-${taskId}` : undefined
  if (mode === 'run') return runId ? `run-${runId}` : undefined
  return undefined
}
