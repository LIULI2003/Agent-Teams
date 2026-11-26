/**
 * 任务图与工单操作 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 *   taskSetDeps / taskDepsUndo  手工改任务依赖（前端"任务图"页连线的撤销/重做）
 *   ticketAssign / ticketSave   工单改派与保存（用户可见的活）
 *   verifyRun                   对一个工作区跑一次验收命令
 *   resumeVerify                续跑验收（收口/合并前的最后一道门）
 *
 * 这一面全是"人在界面上动手"的入口：改依赖、改派、跑验收。不调模型，依赖都是数据与
 * 几个纯函数工具，所以整块搬出来并补了单测。
 */
type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface TasksRpcDeps {
  db: Db | null
  currentGroupId: (body: Row) => string
  /** 补 tickets 的 task graph 列（幂等） */
  ensureTicketGraphColumns: () => void
  /** 更新一张工单（core/board.ts） */
  ticketUpdate: (...args: unknown[]) => unknown
  /** 列出工单 */
  listTickets: (gid: string) => Array<Record<string, unknown>>
  /** 记一条"改派"交接事件 */
  recordAssignHandoff: (...args: unknown[]) => unknown
  /** 落一条助手消息 */
  insertMessage: (...args: unknown[]) => unknown
  /** 合并确认时登记的审批 */
  registerMergeApproval: (...args: unknown[]) => void
  /** 这个会话配置的验收命令 */
  verifyCmdOf: (gid: string) => string | undefined
  workspaceFor: (gid: string, prefer?: string) => string
  workspacePath: (gid: string) => string
  runTrace: (msg: string) => void
}

export function createTasksRpc(deps: TasksRpcDeps) {
  const {
    db,
    currentGroupId,
    ensureTicketGraphColumns,
    ticketUpdate,
    listTickets,
    recordAssignHandoff,
    insertMessage,
    registerMergeApproval,
    verifyCmdOf,
    workspaceFor,
    workspacePath,
    runTrace,
  } = deps

  return {
    taskSetDeps: (body) => {
      const gid = currentGroupId(body)
      if (!db) throw new Error('数据库不可用')
      const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
      const taskKey = String(body.taskKey ?? body.taskId ?? '')
      const deps = Array.isArray(body.deps) ? body.deps.map(String).filter(Boolean) : []
      if (!runId || !taskKey) throw new Error('缺少 runId/taskKey')
      const st = loadRun(db as never, runId)
      if (!st || st.gid !== gid) throw new Error('找不到这一轮')
      const ids = new Set(st.tasks.map((t) => t.id))
      if (!ids.has(taskKey)) throw new Error(`任务 ${taskKey} 不在这一轮`)
      for (const d of deps) {
        if (d === taskKey) throw new Error('任务不能依赖自己')
        if (!ids.has(d)) throw new Error(`依赖任务 ${d} 不在这一轮`)
      }
      // 环检测：从 taskKey 出发沿拟议依赖 DFS，看是否回到自己
      const graph = new Map(st.tasks.map((t) => [t.id, [...t.deps]]))
      graph.set(taskKey, deps)
      const seen = new Set()
      const visit = (id: string): boolean => {
        if (id === taskKey && seen.size > 0) return true
        if (seen.has(id)) return false
        seen.add(id)
        for (const d of graph.get(id) ?? []) if (visit(d)) return true
        return false
      }
      if (visit(taskKey)) throw new Error('依赖会形成环')
      const row = st.tasks.find((t) => t.id === taskKey)
      const before = Array.isArray(row?.deps) ? [...row.deps] : []
      db.prepare('UPDATE work_run_items SET deps=?1 WHERE run_id=?2 AND task_id=?3').run(
        JSON.stringify(deps),
        runId,
        taskKey,
      )
      try {
        ensureTicketGraphColumns()
        db.prepare('UPDATE tickets SET deps=?1 WHERE gid=?2 AND task_key=?3').run(
          JSON.stringify(deps),
          gid,
          taskKey,
        )
      } catch {
        /* 老库没有 deps 列也不影响当前账本 */
      }
      appendRunEvent(db as never, runId, gid, 'task_deps', taskKey, JSON.stringify({ taskKey, from: before, to: deps }))
      return { ok: true, runId, taskKey, deps }
    },

    taskDepsUndo: (body) => {
      const gid = currentGroupId(body)
      if (!db) throw new Error('数据库不可用')
      const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
      const taskKey = String(body.taskKey ?? '')
      if (!runId) throw new Error('缺少 runId')
      const rows = db
        .prepare(
          "SELECT id,task_id,payload FROM run_events WHERE run_id=?1 AND gid=?2 AND type='task_deps' ORDER BY id DESC LIMIT 20",
        )
        .all(runId, gid) as Array<{ id?: number; task_id?: string; payload?: string }>
      let picked: { taskId: string; from: string[] } | null = null
      for (const r of rows) {
        if (taskKey && String(r.task_id ?? '') !== taskKey) continue
        try {
          const p = JSON.parse(String(r.payload ?? '')) as Record<string, unknown>
          if (Array.isArray(p.from)) {
            picked = { taskId: String(r.task_id ?? p.taskKey ?? ''), from: p.from.map(String) }
            break
          }
        } catch {
          /* 旧格式事件没有 from，跳过 */
        }
      }
      if (!picked) throw new Error('没有可撤销的依赖修改')
      db.prepare('UPDATE work_run_items SET deps=?1 WHERE run_id=?2 AND task_id=?3').run(
        JSON.stringify(picked.from),
        runId,
        picked.taskId,
      )
      try {
        ensureTicketGraphColumns()
        db.prepare('UPDATE tickets SET deps=?1 WHERE gid=?2 AND task_key=?3').run(
          JSON.stringify(picked.from),
          gid,
          picked.taskId,
        )
      } catch {
        /* ignore */
      }
      appendRunEvent(db as never, runId, gid, 'task_deps_undo', picked.taskId, JSON.stringify(picked.from))
      return { ok: true, runId, taskKey: picked.taskId, deps: picked.from }
    },

    ticketAssign: (body) => {
      if (!db) throw new Error('数据库不可用')
      const id = String(body.ticketId ?? '')
      const who = String(body.assignee ?? '')
      const side = String(body.side ?? '')
      const patch: Record<string, unknown> = { assignee: who }
      if (side !== '') patch.side = side
      const row = db
        .prepare('SELECT status,assignee,no,title,created_by FROM tickets WHERE id=?1')
        .get(id) as
        | { status?: string; assignee?: string; no?: number; title?: string; created_by?: string }
        | undefined
      if (!row) throw new Error('找不到这张工单')
      const from = String(row.status ?? '')
      if (from === 'new' || from === 'reproduced') patch.status = 'assigned'
      const v = ticketUpdate(db, id, patch, who === '' ? '界面' : who)
      const gid = currentGroupId(body)
      // 人工指派同样是"把活派给另一个 AI"：记一次交接
      const wasAssignee = String(row.assignee ?? '').trim()
      if (who && (wasAssignee !== who || patch.status === 'assigned')) {
        recordAssignHandoff(
          gid,
          id,
          String(row.created_by ?? '').trim(),
          who,
          `#${row.no ?? 0} ${row.title ?? ''}`.trim(),
          Number(row.no ?? 0),
        )
      }
      return { ok: true, result: v, items: listTickets(gid) }
    },

    ticketSave: (body) => {
      if (!db) throw new Error('数据库不可用')
      const id = String(body.ticketId ?? '')
      const patch = (body.patch ?? body.fields ?? body) as Record<string, unknown>
      const before = db
        .prepare('SELECT assignee,no,title,created_by FROM tickets WHERE id=?1')
        .get(id) as
        | { assignee?: string; no?: number; title?: string; created_by?: string }
        | undefined
      const result = ticketUpdate(db, id, patch, String(body.by ?? '界面'))
      const gid = currentGroupId(body)
      // 改了接手人 = 又派了一次活，同样记一次交接
      const now = db.prepare('SELECT assignee FROM tickets WHERE id=?1').get(id) as
        | { assignee?: string }
        | undefined
      const to = String(now?.assignee ?? '').trim()
      if (to && to !== String(before?.assignee ?? '').trim()) {
        recordAssignHandoff(
          gid,
          id,
          String(before?.created_by ?? '').trim(),
          to,
          `#${before?.no ?? 0} ${before?.title ?? ''}`.trim(),
          Number(before?.no ?? 0),
        )
      }
      return { ok: true, result, items: listTickets(gid) }
    },

    resumeVerify: async (body) => {
      const gid = currentGroupId(body)
      if (!db) throw new Error('数据库不可用')
      const st = findLatestRun(db as never, gid)
      if (!st || !st.tasks.length) throw new Error('没有可恢复的轮次')
      if (!st.tasks.every((t) => t.done)) throw new Error('还有任务没完成，请点「继续」而不是重跑验证')
      const groupWs = db
        .prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1')
        .get(gid) as { ws?: string } | undefined
      const workspace = workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
      const safe = String(st.runId).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)
      const stageDir = join(stageRootFor(workspace), `round-${safe}`)
      if (!existsSync(stageDir)) throw new Error(`暂存区已经不在了，无法只重跑验证：${stageDir}`)
      const stage = prepareRoundStage(workspace, st.runId, { reuse: true })
      const gate = await verifyWorkspace(stage.dir, {
        explicit: verifyCmdOf(gid),
        timeoutMs: Number(process.env.AT_ROUND_VERIFY_TIMEOUT_MS ?? 15 * 60 * 1000),
      })
      const note = formatVerifyReport(gate)
      saveCheckpoint(db as never, {
        runId: st.runId,
        phase: 'verify',
        status: gate.skipped ? 'skipped' : gate.ok ? 'passed' : 'failed',
        verifyReport: note.slice(-4000),
      })
      setRunPhase(db as never, st.runId, 'merge')
      appendRunEvent(db as never, st.runId, gid, 'verify_resume', '', gate.ok ? 'passed' : 'failed')
      if (!gate.ok) {
        throw new Error(`验证仍未通过：${gate.reason}`)
      }
      const diff = diffRound(stage)
      const pending = savePendingMerge(db as never, {
        gid,
        runId: st.runId,
        summary: diff.summary,
        diff,
        baseline: stage.baseline,
        stageDir: stage.dir,
        workspace,
        report: gate,
      })
      registerMergeApproval(gid, pending)
      insertMessage(gid, 2, null, '系统', `重跑验证通过，改动已挂起等待合并：\n${diff.summary}`)
      return { ok: true, gate, pendingMerge: pending }
    },

    verifyRun: async (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      const explicitPath = String(body.path ?? '')
      const ws = explicitPath || workspaceFor(gid, String(body.workspace ?? ''))
      if (!ws || !existsSync(ws)) throw new Error('工作区不存在')
      const explicitCmd = String(body.verifyCmd ?? body.explicit ?? '').trim() || verifyCmdOf(gid)
      const timeoutMs = Number(body.timeoutMs ?? 0) || 10 * 60 * 1000
      // 允许调用方传一个"只看前 N 条"的限制？不需要：detect 内部已经封顶 8 条。
      const report = await verifyWorkspace(ws, { explicit: explicitCmd, timeoutMs })
      runTrace(
        `verifyRun ${gid} ${report.ok ? 'ok' : report.skipped ? 'skip' : 'fail'} ` +
          report.commands.map((x) => `${x.cmd}:${x.code}`).join(', '),
      )
      return {
        ok: report.ok,
        skipped: report.skipped,
        unknown: report.unknown,
        reason: report.reason,
        elapsedMs: report.elapsedMs,
        summary: formatVerifyReport(report),
        commands: report.commands.map((c) => ({
          cmd: c.cmd,
          cwd: c.cwd,
          label: c.label,
          code: c.code,
          ok: c.ok,
          tail: c.tail,
          missing: c.missing,
          environmental: c.environmental,
          timedOut: c.timedOut,
        })),
      }
    },
  }
}
