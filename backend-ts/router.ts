/**
 * Router 生命周期：会话的"开始/结束"由路由判定，不由被调用方自述。
 *
 * ★ 为什么要有这个模块
 *
 * 以前的生命周期是这样定的：
 *   · 开始：调用方（orchestrator / delegateCreate）发请求 → 状态 running
 *   · 结束：**被调用的 agent 自己**去调 `task_complete` 工具 → 状态 completed
 *   · 结束（兜底）：调用方在 await 返回后，按 `res.ok` 猜一个状态
 *
 * 这有两个真实的坑（都是 2026-11-04 实测踩到的）：
 *
 *   ① **忘了调工具就被判失败**
 *      agent 明明把活干完了（文件都写出来了），只是没想起来调 `task_complete`，
 *      兜底逻辑就按 `res.ok` 判——而 `res.ok` 在很多通道里是"模型有没有回话"，
 *      不是"活干完没有"。于是活干完了，看板上却是红的。
 *
 *   ② **自述被外层覆盖**
 *      agent 调了 `task_complete(verdict: 'blocked')`（诚实的"我卡住了"），
 *      外层 await 返回后又按 `res.ok` 写了一遍状态 → 自述被冲掉。
 *
 * ★ 这里的规则
 *
 * Router 是唯一的权威：它看**会话实际发生了什么**，而不是听 agent 说什么。
 *
 *   · 会话一启动 → `running`（进行中）。不再等 agent 调什么才开始。
 *   · 正常结束（拿到最终回复、没有异常）→ `done`。
 *     ★ **最后那条回复就是报告** —— 不需要 agent 再调一次工具去汇报。
 *   · 会话异常结束（引擎报错、网关不可达、超时被中断）→ `failed`。
 *   · agent 主动说"我做不了"→ `blocked`（这是 agent 唯一能自己决定的状态，
 *     因为只有它知道自己卡在哪）。
 *
 * 换句话说：**"做完没做完"由 Router 判定，"卡住了没卡住"由 agent 自述。**
 * 两者不互相覆盖。
 *
 * 为什么这个模块是纯函数：
 *   它要能被离线单测（`.run/test-router.mjs`），不能依赖数据库或引擎。
 *   落库由 server.ts 做。
 */

/** 会话生命周期状态 */
export type RunLifecycle = 'pending' | 'running' | 'done' | 'failed' | 'blocked'

/** agent 自述的状态（只有"卡住了"是 agent 有资格自己说的） */
export type AgentVerdict = 'success' | 'needs_review' | 'blocked'

/** 判定"这次会话到底算不算数"的全部依据 */
export interface LifecycleInput {
  /** Router 发起了这次调用 */
  started: boolean
  /** 调用正常返回了（没有抛异常、没有被打断） */
  returnedNormally: boolean
  /**
   * 本次会话拿到的最终回复正文。
   *
   * ★ 它同时是**完成与否的证据**和**最终报告的内容**：
   *   · 有正文 → 这一轮真的产出了东西 → done
   *   · 空正文 → 什么都没产出 → failed（但要区分"被中断"和"模型自己没话说"）
   */
  reply?: string
  /** 原始错误文本（引擎报错 / 网关不可达 / 超时） */
  error?: string
  /** 用户主动停了 */
  stopped?: boolean
  /**
   * 产物是否真的落盘了。
   *
   * ★ 这是"活干完了"的**硬证据**，比回复正文可靠：
   *   agent 可能话没说完就断了，但文件写出来了 —— 那就是干完了。
   */
  filesDelivered?: boolean
  /** agent 主动自述的状态（来自 task_complete 之类的工具） */
  agentVerdict?: AgentVerdict
  /** agent 自述的总结正文 */
  agentSummary?: string
}

/** 判定结果 */
export interface LifecycleDecision {
  status: RunLifecycle
  /**
   * 最终报告正文。
   *
   * ★ 规则：**最后那条回复就是报告**。
   *   agent 自述的 summary 只是"补充说明"，不覆盖回复正文 ——
   *   否则 agent 随便写一句"做完了"就能把一句废话变成报告。
   */
  report: string
  /** 给用户看的一句话说明（为什么是这个状态） */
  note: string
}

/** 报告正文的上限：太长会撑爆工单/记忆池，也没人读那么长 */
const REPORT_MAX = 4000

function clip(s: string, n: number): string {
  const t = String(s ?? '').trim()
  return t.length > n ? `${t.slice(0, n)}\n…（已截断）` : t
}

/**
 * ★ 核心判定
 *
 * 优先级从高到低（**先命中先返回**，这个顺序是有讲究的）：
 *
 *   1. 没启动 → pending（理论上不该走到这里）
 *   2. 用户主动停 → 被中断，不算 agent 的失败
 *   3. 会话抛错 / 引擎报错 → failed
 *   4. agent 自述 blocked → blocked（它知道自己卡在哪，比 Router 更清楚）
 *   5. 有产物落盘 → done（**活真的干完了**，哪怕话没说完）
 *   6. 正常返回且有正文 → done（正文即报告）
 *   7. 正常返回但没正文、也没产物 → failed（什么都没发生）
 *
 * ★ 第 5 条排在第 6 条前面是有意的：
 *   一个 agent 写完了 20 个文件但最后一句被截断，它**干完了**。
 *   只看"有没有正文"会把它判成失败 —— 这正是老逻辑最常犯的错。
 */
export function judgeLifecycle(input: LifecycleInput): LifecycleDecision {
  const reply = clip(input.reply ?? '', REPORT_MAX)

  if (!input.started) {
    return { status: 'pending', report: '', note: '会话尚未启动' }
  }

  // ② 用户主动停：不算 agent 的失败，是"这次没做完"
  if (input.stopped) {
    return {
      status: 'failed',
      report: reply,
      note: '会话被手动中断',
    }
  }

  // ③ 会话异常结束（引擎报错、网关不可达、异常抛出）
  if (!input.returnedNormally) {
    const err = clip(input.error ?? '', 300)
    return {
      status: 'failed',
      report: reply,
      note: err ? `会话异常结束：${err}` : '会话异常结束',
    }
  }

  // ④ agent 明确说"我做不了" —— 这是它唯一有资格自述的状态
  //
  // 注意它排在"产物落盘"之前是**有意的**：agent 说 blocked 却把文件都写了，
  // 说明它自己没意识到做完了（或者被什么打断了）。这种情况下**信 agent**，
  // 让 Router 去看一眼，比直接判 done 更安全 —— 宁可多问一次，不要放过半成品。
  if (input.agentVerdict === 'blocked') {
    return {
      status: 'blocked',
      report: reply || clip(input.agentSummary ?? '', REPORT_MAX),
      note: '执行者自述受阻，等待处理',
    }
  }

  // ⑤ 产物落盘 = 活真的干完了（比"有没有回话"可靠得多）
  if (input.filesDelivered) {
    return {
      status: 'done',
      report: reply,
      note: reply ? '已交付（最后一条回复即报告）' : '已交付（产物已落盘，回复为空）',
    }
  }

  // ⑥ 正常返回且有正文 → done，正文即报告
  if (reply) {
    return {
      status: 'done',
      report: reply,
      note: '已完成（最后一条回复即报告）',
    }
  }

  // ⑦ 什么都没发生
  return {
    status: 'failed',
    report: '',
    note: '会话正常返回但没有任何产出',
  }
}

/**
 * ★ 状态流转白名单
 *
 * 为什么需要它：状态是可以被多处写的（Router 判定、agent 自述、工单状态机），
 * 没有白名单就会出现"blocked 被外层改成 done"这类覆盖 —— 老逻辑的第二个坑。
 *
 * 允许的流转：
 *   pending → running
 *   running → done / failed / blocked
 *   blocked → running（有人接手重做）/ failed
 *   failed → running（重试）
 *   done → running（返工重做）
 *
 * ★ 特别地：
 *   · **done 不能被改成 failed**（成品不能被后来的误判推翻）
 *   · **blocked 不能被直接改成 done**（必须有人真的处理过）
 *
 * ★ 关于 blocked → done 为什么不给（2026-11-04 实测发现的坑）：
 *   以前的白名单里有 `blocked → done`，注释却写着"blocked 不能被静默改成 done"——
 *   注释和行为对不上，于是"agent 说做不了 → 外层按 res.ok 改成 done"这条路
 *   一直是通的。这恰恰是老逻辑最想堵的那个洞。
 *
 *   那"人处理完了"怎么变成 done？走 blocked → running → done ——
 *   也就是**真的重新做一遍**（或者由人显式改判），而不是把状态一抹了事。
 *   代价是慢一点，收益是不会出现"明明卡住了却显示已完成"。
 */
const ALLOWED: Record<RunLifecycle, RunLifecycle[]> = {
  pending: ['running', 'failed'],
  running: ['done', 'failed', 'blocked'],
  blocked: ['running', 'failed'],
  failed: ['running', 'blocked'],
  done: ['running'],
}

/** 这次流转允不允许 */
export function lifecycleTransitionOk(from: RunLifecycle, to: RunLifecycle): boolean {
  if (from === to) return true
  return (ALLOWED[from] ?? []).includes(to)
}

/**
 * delegations 表的 status 取值 → 生命周期状态。
 *
 * 为什么要放在这里而不是留在 server.ts：
 *   这是**白名单能不能正确生效**的前提，藏在 server.ts 里既看不见也测不到。
 *   放进来就能离线单测（见 .run/test-router.mjs）。
 *
 * ★ 2026-11-04 修掉的坑：
 *   原来的默认分支返回 'failed'。于是任何未列出的状态（比如 'pending'）
 *   都会被当成"已经失败了"，再校验 failed → failed 不在白名单里 →
 *   **合法的失败判定被误拒**，状态卡在原地不动。
 *
 *   现在未知状态一律当 'running'（进行中）：
 *   宁可放过一次流转，也不误拒；真要收紧，应该在写入侧用确切的状态名。
 */
export function delegationStatusToLifecycle(status: string): RunLifecycle {
  if (status === 'completed') return 'done'
  if (status === 'running') return 'running'
  if (status === 'blocked') return 'blocked'
  if (status === 'failed') return 'failed'
  if (status === 'pending') return 'pending'
  // canceled：用户显式取消 → 这次没跑成，语义上等同 failed。
  //   （canceled → done 因此会被白名单挡住：人说了"别做了"，不能再标完成）
  if (status === 'canceled') return 'failed'
  return 'running'
}

/**
 * ★ 合并：Router 判定 vs agent 自述
 *
 * 规则：**Router 的判定是基底，agent 的自述只能"往更保守的方向修正"**。
 *
 *   · Router 说 done，agent 说 success → done（一致）
 *   · Router 说 done，agent 没说 → done（**忘了调工具不算失败** ← 核心修复）
 *   · Router 说 done，agent 说 needs_review → 仍然 done，但报告里带上 agent 的补充
 *   · Router 说 failed，agent 说 success → **仍然 failed**（不自证成功）
 *   · Router 说 failed，agent 说 blocked → blocked（更保守的方向，允许）
 *
 * 这样就同时修掉了两个坑：
 *   ① 忘了调工具 → 不会被判失败（Router 判 done 就是 done）
 *   ② 自述被外层覆盖 → 但**反过来的自证成功**也覆盖不了 Router 的判定
 */
export function mergeVerdict(
  router: LifecycleDecision,
  agentVerdict?: AgentVerdict,
  agentSummary?: string,
): LifecycleDecision {
  if (!agentVerdict) return router

  // agent 说成功，但 Router 判失败 → 不采信（它没资格自证成功）
  if (agentVerdict === 'success') {
    if (router.status === 'failed') {
      return {
        ...router,
        note: `${router.note}（执行者自述成功，但按实际产出判定为失败）`,
      }
    }
    return router
  }

  // agent 说 needs_review：状态不变，报告里补一句它的说明
  if (agentVerdict === 'needs_review') {
    const extra = clip(agentSummary ?? '', 600)
    return {
      ...router,
      report: extra ? `${router.report}\n\n【执行者补充】${extra}`.trim() : router.report,
      note: `${router.note}；执行者标记需要复核`,
    }
  }

  // agent 说 blocked：只有在 Router 没判 done 时才生效
  // （Router 判 done 说明产物齐了 —— 但按上面第 ④ 条的思路，
  //   Router 判 done 时 agent 说 blocked，我们仍然尊重它，让人工看一眼）
  if (agentVerdict === 'blocked') {
    if (router.status === 'done') {
      return {
        ...router,
        status: 'blocked',
        note: '执行者自述受阻（产物已落盘，但按自述转人工复核）',
        report: clip(agentSummary ?? '', REPORT_MAX) || router.report,
      }
    }
    return {
      ...router,
      status: 'blocked',
      note: '执行者自述受阻',
      report: clip(agentSummary ?? '', REPORT_MAX) || router.report,
    }
  }

  return router
}
