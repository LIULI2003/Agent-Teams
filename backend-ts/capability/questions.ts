/**
 * 等 pending_questions 的回答（2026-11-26 从 server.ts 的 askUserThroughProduct 搬出）
 *
 * 为什么单独成文件：
 *   · server.ts 有行数预算（见 docs/DEBT.md D-1），这段占 60 行；
 *   · 它是纯"读一张表 + 按答案回调"的逻辑，不依赖 handlers / runMode 闭包，
 *     搬出来才能单测（verify-question-wait.mjs）。
 *
 * 语义和以前完全一致：
 *   · 300ms 轮询一次；回答到了 → 返回答案（计划评审先回调 onPlanReview）；
 *   · 用户取消（signal aborted）→ 标 cancelled、通知前端收卡、抛错；
 *   · 超时 → 标 timeout、通知前端收卡、抛错；
 *   · onPlanReview 抛错 = Keep planning 的系统校验反馈：写回 answer、返回反馈文本。
 */

/** 计划评审的结论（DSH plan mode 的 exit_plan_mode → Approve / Keep planning）。 */
export type PlanReviewOutcome = {
  /** 用户看到的整份 Markdown 计划。 */
  plan: string
  /** pending_questions 行 id（UI 消账用）。 */
  questionId: string
  /** 用户原始答案（可能是 Approve / Keep planning / 自定义反馈）。 */
  answer: string
  /** 是否点了批准。 */
  approved: boolean
  /** 批准选项的 label（DSH 传 'Approve'；不要按位置猜）。 */
  approveLabel: string
  /** 这张单属于哪一轮 run；用来拦跨 run 复用 */
  runId?: string
  /** 出计划时的工作区快照；文件变了就作废 */
  workspaceHash?: string
}

/** 只需要 prepare().get()/run()：真实库和测试假库都能喂进来。 */
export type QuestionDb = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    run: (...args: unknown[]) => unknown
  }
}

export interface WaitAnswerOptions {
  db: QuestionDb
  id: string
  isPlanReview: boolean
  /** plan review 的批准按钮 label（DSH 传 'Approve'） */
  approveLabel: string
  /** plan review 的整份 Markdown 计划 */
  detail: string
  timeoutMs: number
  signal?: AbortSignal
  /** 问题收起时通知（推 question:null），前端不用等轮询 */
  onClosed?: () => void
  onPlanReview?: (review: PlanReviewOutcome) => void
  /** 当前 run id；答案行的 run_id 不匹配就是旧卡 */
  expectedRunId?: string
  /** 当前 workspace 快照；不一致就显式作废 */
  expectedWorkspaceHash?: string
  /** 轮询间隔（默认 300ms；测试可以调小） */
  pollMs?: number
}

/** 等一个问题的回答；返回用户答案（计划评审在返回前已回调 onPlanReview）。 */
export async function waitQuestionAnswer(opts: WaitAnswerOptions): Promise<string> {
  const { db, id, isPlanReview, approveLabel, detail, timeoutMs, signal, onClosed, onPlanReview } = opts
  const pollMs = Math.max(1, Number(opts.pollMs) || 300)
  const deadline = Date.now() + Math.max(1, timeoutMs)
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      try {
        db.prepare("UPDATE pending_questions SET status='cancelled' WHERE id=?1 AND status='pending'").run(id)
      } catch {
        /* ignore */
      }
      onClosed?.()
      throw new Error(isPlanReview ? '计划审批已取消' : '等待回答已取消')
    }
    try {
      const row = db
        .prepare('SELECT status, answer, run_id, workspace_hash FROM pending_questions WHERE id=?1')
        .get(id) as { status?: string; answer?: string; run_id?: string; workspace_hash?: string } | undefined
      if (row?.status === 'cancelled') {
        onClosed?.()
        const err = new Error(isPlanReview ? '计划审批已被新请求取消' : '问题已被取消') as Error & { __atCancelled?: boolean }
        err.__atCancelled = true
        throw err
      }
      if (row?.status === 'answered') {
        const answer = String(row.answer ?? '')
        const staleRun = Boolean(opts.expectedRunId && (row.run_id || '') !== opts.expectedRunId)
        const staleHash = Boolean(
          opts.expectedWorkspaceHash &&
            (row.workspace_hash || '') !== opts.expectedWorkspaceHash,
        )
        if (staleRun || staleHash) {
          try {
            db.prepare("UPDATE pending_questions SET status='cancelled' WHERE id=?1").run(id)
          } catch {
            /* ignore */
          }
          onClosed?.()
          const err = new Error(
            isPlanReview
              ? `计划已过期（${staleRun ? 'run 已切换' : '工作区文件已变更'}），请重新规划`
              : '问题已过期',
          ) as Error & { __atStale?: boolean }
          err.__atStale = true
          throw err
        }
        if (isPlanReview) {
          try {
            onPlanReview?.({
              plan: detail,
              questionId: id,
              answer,
              approved: answer.trim() === approveLabel,
              approveLabel,
              runId: row.run_id || opts.expectedRunId || '',
              workspaceHash: row.workspace_hash || opts.expectedWorkspaceHash || '',
            })
          } catch (e) {
            // 系统校验不通过（Keep planning）：把反馈写回 answer，让下一轮模型看到
            const feedback = String((e as Error)?.message ?? e)
            try {
              db.prepare(
                "UPDATE pending_questions SET answer=?1, answered_by='系统校验' WHERE id=?2",
              ).run(feedback.replace(/^Keep planning\s*/i, '').trim(), id)
            } catch {
              /* ignore */
            }
            onClosed?.()
            return feedback
          }
        }
        // 回答到了：先让所有前端把卡收掉（不用等下一次轮询）
        onClosed?.()
        return answer
      }
    } catch (e) {
      if ((e as Error & { __atCancelled?: boolean; __atStale?: boolean })?.__atCancelled) throw e
      if ((e as Error & { __atCancelled?: boolean; __atStale?: boolean })?.__atStale) throw e
      /* 查询失败继续等 */
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  // 超时：把行标成 timeout，UI 的轮询就不会一直挂着一张点不动的卡。
  try {
    db.prepare("UPDATE pending_questions SET status='timeout' WHERE id=?1 AND status='pending'").run(id)
  } catch {
    /* ignore */
  }
  onClosed?.()
  throw new Error(isPlanReview ? '等待计划审批超时' : '等待用户回答超时')
}
