/**
 * 协作熔断（P0-1，2026-12-22）
 *
 * 为什么需要它：多 agent 系统最贵的生产事故不是「一次做错」，而是
 * **「A 交付 → B（测试/评审）打回 → A 改了 → B 又打回 → …」的循环**。
 * 每一轮都要重新调一次模型，没有熔断就会一直烧 token 直到超时。
 *
 * 现在已经有 `maxAttempts`（单任务最多尝试 3 次）—— 它兜住了「同一个任务反复失败」。
 * 但它兜不住**「一对成员相互打回」**：测试关卡的 `testGate` 每次返工都重新调一次
 * 测试员，任务 A 跑 3 次 × 测试员跑 3 次 = 6 次模型调用；若测试员是共享的、
 * 或者多个任务被同一个测试员连环打回，总成本还会继续叠加。
 *
 * 熔断的口径（照着现实里的电路熔断器）：
 *   · 同一个 `taskId` 被**同一对成员**（owner ↔ 测试员/评审）连续打回；
 *   · 达到阈值（默认 4 次）→ 该任务**熔断**：不再重试，转 blocked，
 *     回退给负责人重规划（由调用方落事件 / 系统消息）。
 *
 * 为什么按「taskId」而不是按「成员」熔断：同一对成员可能在很多任务上协作，
 *   「打回 4 次」按任务计才不会误伤一个正常的成员；真正失控的是**某一个任务的循环**。
 *
 * 为什么是纯函数：方便单测（verify-circuit-break.mjs 直接调），不依赖 db / 模型。
 */

/** 默认阈值：同一任务被同一测试关连续打回 4 次就熔断（第 5 次不再调模型）。 */
export const CIRCUIT_BREAK_THRESHOLD = 4

export interface RejectEvent {
  taskId: string
  /** 谁打回的（测试员 / 评审员） */
  by: string
  /** 被打回的是谁（开发任务的 owner） */
  owner: string
  attempt: number
}

export interface CircuitDecision {
  /** 这次打回之后是否触发熔断 */
  break: boolean
  /** 已经累计的打回次数（含本次） */
  count: number
  /** 阈值 */
  threshold: number
  /** 熔断原因（给日志/事件/系统消息用） */
  reason: string
}

/**
 * 记录一次「打回」，并判断是否要熔断。
 *
 * 传入计数 Map（key = `taskId`），**有副作用**（会写计数）—— 这样调用方不用自己
 * 维护状态，且阈值/键都在一处。测试里传一个空 Map 就能复现。
 *
 * 计数口径：打到 taskId 上的**连续**打回。若某次任务真的过了（ok），调用方应
 * 调 `clearCircuit` 把计数清掉 —— 否则「上次失败过、这次过了」会被算进下一次。
 */
export function recordReject(
  counts: Map<string, number>,
  ev: RejectEvent,
  threshold: number = CIRCUIT_BREAK_THRESHOLD,
): CircuitDecision {
  const lim = Math.max(1, Math.round(Number(threshold) || CIRCUIT_BREAK_THRESHOLD))
  const key = String(ev.taskId || '')
  const next = (counts.get(key) ?? 0) + 1
  counts.set(key, next)
  const by = String(ev.by || '').trim() || '测试员'
  const owner = String(ev.owner || '').trim() || '成员'
  return {
    break: next >= lim,
    count: next,
    threshold: lim,
    reason: `${owner} 的任务被 ${by} 连续打回 ${next} 次（阈值 ${lim}）`,
  }
}

/** 任务真的过了 → 清掉它的打回计数，避免把上一次的账带到下一次。 */
export function clearCircuit(counts: Map<string, number>, taskId: string): void {
  counts.delete(String(taskId || ''))
}

/** 读当前累计次数（只读，不副作用）。 */
export function rejectCount(counts: Map<string, number>, taskId: string): number {
  return counts.get(String(taskId || '')) ?? 0
}

/**
 * 从环境变量读阈值（可配）。非法值回退到默认。
 * `AT_CIRCUIT_BREAK=0` 表示关闭熔断（照 `AT_DEP_INFER=0` / `AT_CLI_TEAM=1` 的惯例）。
 */
export function circuitThresholdFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AT_CIRCUIT_BREAK
  if (raw === undefined) return CIRCUIT_BREAK_THRESHOLD
  if (raw === '0') return 0 // 关闭
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return CIRCUIT_BREAK_THRESHOLD
  return Math.max(1, Math.min(16, Math.round(n)))
}

/** 熔断时要交给服务端的载荷（事件落库 + 聊天系统消息）。 */
export interface CircuitBreakInfo {
  taskId: string
  owner: string
  by: string
  count: number
  threshold: number
  reason: string
  attempt: number
}

export interface CircuitBreakSink {
  /** 落一条 run 事件（type='circuit_break'） */
  appendEvent: (taskId: string, payload: string) => void
  /** 落一条聊天系统消息（给用户看） */
  notify: (text: string) => void
}

/**
 * 造一个 `onCircuitBreak` 回调给 orchestrator（P0-1）。
 *
 * 放在这里而不是 server.ts：server.ts 有行数预算（D-1），把逻辑挪进 core 后
 * server.ts 只需一行接线 `onCircuitBreak: makeCircuitBreakHandler(sink)`。
 */
export function makeCircuitBreakHandler(sink: CircuitBreakSink) {
  return (info: CircuitBreakInfo): void => {
    try {
      sink.appendEvent(
        info.taskId,
        JSON.stringify({
          owner: info.owner,
          by: info.by,
          count: info.count,
          threshold: info.threshold,
          reason: info.reason,
          attempt: info.attempt,
        }),
      )
      sink.notify(
        `已熔断：${info.owner} 的任务被${info.by}连续打回 ${info.count} 次（阈值 ${info.threshold}），不再自动重试 —— 交回负责人重规划。`,
      )
    } catch {
      /* 熔断落库失败不挡流程 */
    }
  }
}
