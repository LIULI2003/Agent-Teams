/**
 * 静默期治理（照 CrewVela `governance.rs` 的 `evaluate_quiescence`，2026-11-27）
 *
 * 解决的问题：一轮任务都停了以后，系统只知道"跑完了"，不知道**该不该收口**。
 * CrewVela 在项目静默时做三选一：再派一次语义复核（fingerprint 去重）、
 * 升级人工、或者确认可以完成。
 *
 * 我们的翻译：
 *   · 有未回答的问题 / 待批准审批 → `waiting_for_human`（别装完成）；
 *   · 全部任务都失败/阻塞 → `waiting_for_human`（不装成功，这是硬规矩）；
 *   · 还有待复核 / 依赖阻塞 → `scheduled`（需要一次收口确认）；
 *   · 全部交付且验收过 → `scheduled` 一次"收口确认"，人确认后才算完成
 *     （CrewVela 派一个只读 Review 任务；我们把它交给待处理中心，避免再烧一次模型调用，
 *      而且测试门 + 合并门已经是确定性复核）。
 *
 * 纯函数：不碰库、不认 gid，输入只有任务状态和"还有没有人等回答/等批准"。
 * 指纹用于"同一状态只提醒一次"，去重状态由调用方持久化（settings 的 gov.ack.<gid>）。
 */
import { createHash } from 'node:crypto'

export type QuiescenceDisposition = 'scheduled' | 'waiting_for_human' | 'clear_to_complete'

export interface QuiescenceInput {
  /** 这一轮任务的终态/中间态（core/taskState.ts 的 TaskStatus 字符串） */
  taskStates: string[]
  /** 还有多少未回答的问题 */
  pendingQuestions: number
  /** 还有多少待批准的审批 */
  pendingApprovals: number
  /** 暂存区里有验证未过、等人处理的合并 */
  mergeBlocked: boolean
  /** 纯通信任务（没有交付物）不触发收口复核 */
  communicationOnly?: boolean
}

export interface QuiescenceResult {
  disposition: QuiescenceDisposition
  reason: string
  /** 同一状态只提醒一次用的指纹 */
  fingerprint: string
}

/** 终态才算"这个任务不会再自己动了"；ready/running 都不算静默 */
const TERMINAL = new Set(['done', 'in_review', 'blocked', 'failed', 'cancelled'])

/** 失败终态（不装成功） */
const FAILED = new Set(['blocked', 'failed', 'cancelled'])

/**
 * 静默指纹：任务 id 不在输入里（我们只需要状态），所以用"状态排序后拼接"。
 * 任何一个任务状态变化都会换指纹 —— 换了就该重新提醒一次。
 */
function semanticFingerprint(input: {
  taskStates: string[]
  pendingQuestions?: number
  pendingApprovals?: number
  mergeBlocked?: boolean
}): string {
  const states = [...(input.taskStates ?? [])].map((s) => String(s ?? '')).sort()
  const seed = [
    ...states,
    `q=${Number(input.pendingQuestions ?? 0)}`,
    `a=${Number(input.pendingApprovals ?? 0)}`,
    `m=${input.mergeBlocked ? 1 : 0}`,
  ].join('|')
  return `semantic:${createHash('sha1').update(seed).digest('hex').slice(0, 16)}`
}

export function evaluateQuiescence(input: QuiescenceInput): QuiescenceResult {
  const states = (input.taskStates ?? []).map((s) => String(s ?? ''))
  const fingerprint = semanticFingerprint(input)

  // ① 还有人在等回答 / 等批准：绝对不能报"可以完成"
  if (Number(input.pendingQuestions) > 0) {
    return { disposition: 'waiting_for_human', reason: 'awaiting_input', fingerprint }
  }
  if (Number(input.pendingApprovals) > 0) {
    return { disposition: 'waiting_for_human', reason: 'awaiting_approval', fingerprint }
  }
  // ② 没任务：没什么可收口的
  if (!states.length) return { disposition: 'clear_to_complete', reason: 'no_tasks', fingerprint }
  // ③ 还有任务没停（排队/在跑）：不算静默，调度器接着跑
  if (states.some((s) => !TERMINAL.has(s))) {
    return { disposition: 'scheduled', reason: 'still_running', fingerprint }
  }
  // ④ 全军覆没：不装成功，直接交给人
  if (states.every((s) => FAILED.has(s))) {
    return { disposition: 'waiting_for_human', reason: 'all_failed', fingerprint }
  }
  // ⑤ 纯通信任务不触发语义复核
  if (input.communicationOnly) {
    return { disposition: 'clear_to_complete', reason: 'communication_only', fingerprint }
  }
  // ⑥ 暂存区验证未过 / 有任务待复核：需要一次收口确认
  if (input.mergeBlocked) return { disposition: 'scheduled', reason: 'merge_blocked', fingerprint }
  if (states.some((s) => s === 'in_review' || s === 'blocked')) {
    return { disposition: 'scheduled', reason: 'needs_review', fingerprint }
  }
  // ⑦ 全部 done：正常收口也要确认一次（照 CrewVela 的"恰好一次语义复核"）
  return { disposition: 'scheduled', reason: 'normal_completion', fingerprint }
}
