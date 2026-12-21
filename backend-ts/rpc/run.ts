/**
 * 运行域 RPC（从 server.ts 拆出，2026-11-22）
 *
 * 覆盖：决策闸门（gate*）、账本查询（runCheckpoints / runEvents / runReport）、
 * 暂停（runPause）、停止（stop）、强制复位（resetRun）。
 *
 * 运行时状态（ACTIVE_RUNS / SESSIONS / LAST_STOP / rt）统一来自 core/runtime.ts，
 * 不再走依赖注入 —— 这些状态本来就是进程内共享的，谁都能直接读写。
 *
 * 还留在 server.ts 的：runStatus（依赖 fileRun 的 runPids/runLogs）、
 * runRetry / runMode（编排主循环，几千行，搬它等于重写调度器）。
 */
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { appendRunEvent, listCheckpoints, listRunEvents, loadRun } from '../core/runledger.ts'
import { ACTIVE_RUNS, LAST_STOP, SESSIONS, killActiveRuns, rt } from '../core/runtime.ts'
import { listApprovals, rejectPendingApprovals } from '../capability/approvals.ts'
import { buildWorkBrief, formatWorkBrief } from '../core/workBrief.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown
    run: (...args: unknown[]) => unknown
  }
}

export type RunRpcDeps = {
  currentGroupId: (body: Row) => string
  getDb: () => Db | null
  findLatestRun: (db: Db, gid: string) => { runId?: string } | undefined
  /** 这个组的工作区绝对路径（写报告用） */
  workspaceFor: (gid: string, prefer?: string) => string
  /** 标记"用户请求暂停"（原 RUN_PAUSE.add(gid)） */
  pauseRun: (gid: string) => void
  // ── 停止 / 复位需要（编排层还留在 server.ts） ────────────────
  /** 把还开着的账本 run 收尾（标记为已停止） */
  settleOpenRuns: (gid: string, reason?: string) => void
  /** 丢弃 DSH 运行时：兜底打断阻塞工具/计划审批 */
  hardResetDshRuntime?: () => Promise<void>
  runTrace: (msg: string) => void
}

export function createRunRpc(deps: RunRpcDeps) {
  const needDb = (): Db => {
    const db = deps.getDb()
    if (!db) throw new Error('数据库不可用')
    return db
  }

  return {
    // ── 运行账本的查询与导出 ─────────────────────────────────────
    /** 本轮检查点（每次 verify / merge 的阶段快照） */
    runCheckpoints: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const db = deps.getDb()
      if (!db) return { gid, runId: '', items: [] }
      const runId = String(body.runId ?? deps.findLatestRun(db, gid)?.runId ?? '')
      return { gid, runId, items: runId ? listCheckpoints(db as never, runId) : [] }
    },

    /** 运行事件流（时间线） */
    runEvents: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const db = deps.getDb()
      if (!db) return { gid, runId: '', items: [] }
      const runId = String(body.runId ?? deps.findLatestRun(db, gid)?.runId ?? '')
      return {
        gid,
        runId,
        items: runId ? listRunEvents(db as never, runId, Number(body.limit ?? 500)) : [],
      }
    },

    /**
     * 最近几轮的项目级任务时间线。
     *
     * 与 runEvents 的区别：runEvents 是单轮的低层事实流；workBrief 跨轮，
     * 面向“之前做了什么、为什么卡住、当前该继续哪一轮”的稳定问答。
     */
    workBrief: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const db = deps.getDb()
      if (!db) return { gid, text: '', brief: null }
      const brief = buildWorkBrief(db as never, gid, {
        currentRunId: String(body.runId ?? deps.findLatestRun(db, gid)?.runId ?? ''),
        maxRuns: Number(body.maxRuns ?? 8),
        maxTasksPerRun: Number(body.maxTasksPerRun ?? 20),
        maxOutputChars: Number(body.maxOutputChars ?? 420),
        maxIssues: Number(body.maxIssues ?? 12),
        maxFeedback: Number(body.maxFeedback ?? 12),
      })
      return {
        gid,
        currentRunId: brief.currentRunId,
        text: formatWorkBrief(brief, Number(body.maxChars ?? 12_000)),
        brief,
      }
    },

    /** 用户请求暂停：打标记，编排循环下一次检查时退出 */
    runPause: (body: Row) => {
      const gid = deps.currentGroupId(body)
      deps.pauseRun(gid)
      const db = deps.getDb()
      appendRunEvent(
        db as never,
        String(body.runId ?? (db ? deps.findLatestRun(db, gid)?.runId : '') ?? ''),
        gid,
        'run_pause_requested',
        '',
        'user',
      )
      return { ok: true, gid }
    },

    /** 导出这一轮的 Markdown 报告（也落盘到 <ws>/.agentteams/<runId>/REPORT.md） */
    runReport: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const db = deps.getDb()
      if (!db) return { gid, runId: '', markdown: '' }
      const runId = String(body.runId ?? deps.findLatestRun(db, gid)?.runId ?? '')
      if (!runId) return { gid, runId, markdown: '' }
      const st = loadRun(db as never, runId)
      if (!st) return { gid, runId, markdown: '' }
      const cps = listCheckpoints(db as never, runId)
      const events = listRunEvents(db as never, runId, 300)
      const lines: string[] = []
      lines.push(`# Run ${runId}`, '')
      lines.push(`- 会话: ${gid}`)
      lines.push(`- 状态: ${st.status} / ${st.phase}`)
      lines.push(`- 请求: ${st.request}`, '')
      lines.push('## 任务', '', '| id | 负责人 | 任务 | 状态 | 产物 | 输出 |', '|---|---|---|---|---|---|')
      for (const t of st.tasks) {
        const out = String((t as { output?: string }).output ?? '')
          .replace(/\|/g, '\\|')
          .replace(/\s+/g, ' ')
          .slice(0, 120)
        lines.push(
          `| ${t.id} | ${t.who} | ${String(t.task).replace(/\|/g, '\\|')} | ${t.done ? '完成' : '待执行'} | ${(t.deliverable || []).join('、')} | ${out} |`,
        )
      }
      lines.push('', '## 检查点', '')
      for (const c of cps) {
        lines.push(`### ${c.phase}${c.taskId ? ` / ${c.taskId}` : ''}`, '')
        lines.push(`- 状态: ${c.status}`)
        if (c.verifyReport) lines.push('', '```text', c.verifyReport.slice(0, 3000), '```')
        if (Array.isArray(c.changes) && c.changes.length) {
          lines.push('', '改动：')
          for (const ch of c.changes as Array<Record<string, unknown>>) {
            lines.push(`- ${String(ch.status)} ${String(ch.file)} (+${ch.added} / -${ch.removed})`)
          }
        }
      }
      lines.push('', '## 事件', '')
      for (const e of events) lines.push(`- ${e.createdAt} ${e.type} ${e.taskId} ${e.payload}`.slice(0, 400))
      lines.push('', '## 审批', '')
      for (const a of listApprovals(db as never, gid, undefined, 50)) {
        if (!String(a.refId).includes(runId) && !String(a.payload).includes(runId)) continue
        lines.push(`- ${a.kind} / ${a.status} / ${a.title} / ${a.decidedAt || a.createdAt}`)
      }
      const markdown = lines.join('\n').slice(0, 120000)
      let saved = ''
      try {
        const groupWs = db.prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1').get(gid) as
          | { ws?: string }
          | undefined
        const workspace = deps.workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
        const safe = runId.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64)
        const dir = join(workspace, '.agentteams', safe)
        mkdirSync(dir, { recursive: true })
        const p = join(dir, 'REPORT.md')
        writeFileSync(p, `${markdown}\n`, 'utf8')
        saved = p
      } catch {
        /* 报告写盘失败不影响接口返回 */
      }
      return { gid, runId, markdown, saved }
    },

    /**
     * 停止：语义是"所有任务全部停下" —— 除了当前组，还要覆盖其它仍在跑的组。
     *
     * 两层停止：
     *   ① cancel（示意）—— 通知引擎别继续了，但正在跑的工具循环不一定立刻停
     *   ② 600ms 后硬停 —— 仍然活着的引擎会话直接丢弃（下次调用重建，慢几秒但真停）
     *
     * 返回结构必须与 Rust 一致（不要多塞诊断字段，否则 parity 会飘）。
     */
    stop: async (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) return { ok: false, note: '当前没有在跑的引擎进程' }
      const gids = new Set<string>([gid, ...ACTIVE_RUNS.keys()])
      for (const key of SESSIONS.keys()) gids.add(String(key).split('::')[0])
      const db = deps.getDb()
      for (const g of gids) {
        LAST_STOP.set(g, Date.now())
        // 2026-11-24：引擎只剩 DSH 一条。killActiveRuns 会调 callMember 注册的 kill，
        // 也就是 dshRuntime.cancelDshTurn —— 不再需要按会话逐个 inprocAbort / dropSession。
        killActiveRuns(g)
        // 停止后不要再弹"批准高危操作"/计划卡：把 pending 的破坏性审批拒掉，
        // 未回答的计划/提问标成 cancelled（2026-11-26）
        try {
          rejectPendingApprovals(db as never, g, 'stop', 'destructive')
        } catch {
          /* 审批表不存在时忽略 */
        }
        try {
          db?.prepare("UPDATE pending_questions SET status='cancelled' WHERE gid=?1 AND status='pending'").run(g)
        } catch {
          /* pending_questions 不存在时忽略 */
        }
        const rr = rt(g)
        rr.busy = false
        deps.settleOpenRuns(g, '已停止')
        rr.streams.clear()
      }
      // 计划审批/长工具可能不响应单次 cancel；丢弃共享运行时作为硬停止兜底。
      try {
        await deps.hardResetDshRuntime?.()
      } catch {
        /* 运行时可能尚未启动 */
      }
      return {
        ok: true,
        cancelled: true,
        note: `已停止：覆盖 ${gids.size} 个组，后台生成和阻塞工具已强制中断`,
      }
    },

    /** 强制复位：把界面从"还在跑"里拉回来（后端状态 + 账本一起收） */
    resetRun: (body: Row) => {
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      const r = rt(gid)
      r.busy = false
      r.streams.clear()
      r.steps = []
      try {
        deps.settleOpenRuns(gid, '强制复位')
      } catch {
        /* 账本可能本来就没有开着的 run */
      }
      deps.runTrace(`reset-run ${gid}`)
      return { ok: true }
    },
  }
}
