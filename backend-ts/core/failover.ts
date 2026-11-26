/**
 * 成员故障转移（2026-11-25 从 `server.ts` 的 `runMode()` 里搬出来）
 *
 * 2026-11-04 实测：kimi 的网关余额耗尽（429 + insufficient balance），
 * 负责人这一轮直接失败 → 整轮工作当场结束，用户只看到一句"模型调用失败"，
 * 团队里另外 4 个成员一个都没动。
 *
 * 这在"工作团队"里不能接受：团队的意义就是有人不行别人顶上。规则（保守）：
 *
 *   ① 只有**网关级故障**才换人（余额不足/限流/超时/5xx/鉴权）。
 *      判不出来的失败（unknown）不换 —— 那多半是模型自己没写好。
 *   ② 换人时**逐个试**，直到有一个接上。只试一个替补 = 整轮白死。
 *   ③ 替补要避开正忙的成员（同一成员并发调会把引擎会话踢掉重启）。
 *   ④ 换人这件事要**告诉用户**（调用方拿 note 去写聊天），不能悄悄换。
 *   ⑤ 全员都不行时要说清"每个人因为什么不行、接下来该怎么办"。
 *
 * 这里只管"换人"这一件事：怎么调成员由调用方通过 `invoke` 传进来，
 * 所以规划轮 / 任务图 / 收口轮可以共用同一套骨架。
 */
import {
  classifyFault,
  describeFault,
  isFailoverWorthwhile,
  rawErrorOf,
  summarizeFailures,
  type FaultRecord,
} from '../capability/fault.ts'

/** 只需要 id + name，不绑定 server.ts 的 ModeMember。 */
export interface FailoverMember {
  id: string
  name: string
}

/** 一轮调用的最小形状（和 callMember 的返回对齐）。 */
export interface FailoverResult {
  ok: boolean
  text: string
  rawError?: string
}

export interface FailoverOutcome<T> {
  res: T
  /** ok=有人接上了；not-gateway=不是网关故障（换人也没用）；exhausted=全都试过了 */
  reason: 'ok' | 'not-gateway' | 'exhausted'
  actualOwner?: string
  note: string
}

export interface FailoverState<M extends FailoverMember> {
  /** 本轮"已确认挂掉"的成员：换人时不再挑、任务图后续任务直接跳过 */
  failedMembers: Set<string>
  /** 本轮正在跑（正忙）的成员：换人时要避开 */
  busyMembers: Set<string>
  /** 故障账本：member id → 这一轮它为什么挂 */
  faultLedger: Map<string, FaultRecord>
  /** 挑替补：排除原负责人、已挂掉的、正忙的 */
  substituteCandidates: (failedId: string) => M[]
  /** 多级故障转移的公共骨架：一直换到有人接上为止 */
  failoverRun: <T extends FailoverResult>(
    first: M,
    invoke: (target: M) => Promise<T>,
    extraBusy?: Set<string>,
  ) => Promise<FailoverOutcome<T>>
}

export function createFailover<M extends FailoverMember>(members: M[]): FailoverState<M> {
  const failedMembers = new Set<string>()
  const busyMembers = new Set<string>()
  const faultLedger = new Map<string, FaultRecord>()

  const substituteCandidates = (failedId: string): M[] =>
    members.filter((m) => m.id !== failedId && !failedMembers.has(m.id) && !busyMembers.has(m.id))

  const failoverRun = async <T extends FailoverResult>(
    first: M,
    invoke: (target: M) => Promise<T>,
    extraBusy?: Set<string>,
  ): Promise<FailoverOutcome<T>> => {
    const tried = new Set<string>()
    let lastRes: T | null = null
    /** 第一个失败者的信息（用于生成"XX 不行，已改派 YY"的说明） */
    let firstFault: FaultRecord | null = null

    for (;;) {
      // ── 挑下一个要试的成员 ──
      let target: M | null = null
      if (tried.size === 0 && !failedMembers.has(first.id)) {
        target = first // 先试原负责人
      } else {
        target =
          substituteCandidates('').find(
            (x) => !tried.has(x.id) && !(extraBusy && extraBusy.has(x.name)),
          ) ?? null
      }
      if (!target) break

      tried.add(target.id)
      busyMembers.add(target.id)
      let res: T
      try {
        res = await invoke(target)
      } finally {
        busyMembers.delete(target.id)
      }

      // ── 成功 ──
      if (res.ok) {
        const note = firstFault
          ? `（${firstFault.member} 的网关这会儿不可用：${firstFault.desc}；已改派 ${target.name} 接手）`
          : ''
        if (note) console.warn(`[work-mode] ${note}`)
        return { res, reason: 'ok', actualOwner: firstFault ? target.name : undefined, note }
      }

      // ── 失败 → 判定原因（只看原始错误：humanize 之后信息已失真）──
      const raw = rawErrorOf(res)
      const kind = classifyFault(raw)
      lastRes = res
      if (!isFailoverWorthwhile(kind)) {
        // 不是网关故障（模型自己没写好 / 判不出来）→ 如实报错，不换人
        return { res, reason: 'not-gateway', actualOwner: undefined, note: '' }
      }

      // ── 记故障账 + 这个成员本轮拉黑 ──
      const fault: FaultRecord = {
        member: target.name,
        kind,
        desc: describeFault(kind, raw),
        raw: raw.slice(0, 300),
      }
      faultLedger.set(target.id, fault)
      failedMembers.add(target.id)
      if (!firstFault) firstFault = fault
      console.warn(
        `[work-mode] ${target.name} 网关故障（${kind}）：${fault.desc.slice(0, 80)}，换人顶上`,
      )
    }

    // ── 全挂了：说清楚"谁因为什么不行、接下来怎么办" ──
    const exhausted = members.every((x) => failedMembers.has(x.id))
    const summary = summarizeFailures([...faultLedger.values()], exhausted)
    console.warn(`[work-mode] 全部候选成员均不可用 → ${summary}`)
    return {
      res: (lastRes ?? first) as T,
      reason: 'exhausted',
      actualOwner: undefined,
      note: summary,
    }
  }

  return { failedMembers, busyMembers, faultLedger, substituteCandidates, failoverRun }
}
