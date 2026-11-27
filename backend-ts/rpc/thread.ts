/**
 * 会话视图聚合 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * `thread` 是前端最常调的一个只读接口：一次把"这一屏要显示的东西"全查出来 ——
 * 消息、成员、工单、审批、账本、拉尔夫状态、待合并、看板快照、权限与工作区。
 *
 * 它**不写库**（唯一副作用是 `expireApprovals` 把过期的审批标掉），所以能整块搬出来。
 * 依赖都是"查库 / 读运行时状态"的函数，由调用方注入。
 */
import { join } from 'node:path'
import { expireApprovals, listApprovals } from '../capability/approvals.ts'
import { findLatestRun, findUnfinishedRun } from '../core/runledger.ts'
import { latestPendingMerge } from '../capability/mergegate.ts'
import { listRalph } from '../capability/ralph.ts'
import { rt } from '../core/runtime.ts'
import { chatStepKey, loadChatSteps } from '../core/chatStepLedger.ts'
import { snapshot as watchSnapshot } from '../capability/watchdog.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface ThreadRpcDeps {
  db: Db | null
  /** 某个会话自己的库（没有则回落到主库） */
  convDb: (gid: string) => Db | null | undefined
  /** 会话当前使用的 DSH 会话 id */
  convSessionOf: (gid: string) => string
  currentGroupId: (body: Row) => string
  listTickets: (gid: string) => Array<Record<string, unknown>>
  /** 权限档位 */
  resolvedPerm: (gid: string) => string
  /** 工作区绝对路径 */
  workspaceFor: (gid: string, prefer?: string) => string
}

export function createThreadRpc(deps: ThreadRpcDeps) {
  const { db, convDb, convSessionOf, currentGroupId, listTickets, resolvedPerm, workspaceFor } = deps

  return {
    thread: (body) => {
      if (!db) throw new Error('数据库不可用')
      const gid = currentGroupId(body)
      const group = db
        .prepare('SELECT id,name,workspace_path,kind,mode FROM groups WHERE id=?1')
        .get(gid) as { id: string; name?: string; workspace_path?: string; kind?: string; mode?: string } | undefined
  
      // 已解绑的"团队"（work 组但没绑工作区）不展示聊天记录，避免解绑后还看到旧对话；
      // 看板数据（工单 / 账本 / 步骤）同理 —— 工作区都删了，右栏还挂着旧看板
      // 就是"删了还在"。这里统一返回空，并给前端一个 unbound 标记去处理面板。
      const unboundWork = String(group?.kind ?? '') === 'work' && !String(group?.workspace_path ?? '').trim()
      const workspace = unboundWork ? '' : workspaceFor(gid, group?.workspace_path)
  
      const memberRows = db
        .prepare(
          `SELECT a.id AS id, a.name AS name, COALESCE(a.avatar_color,'') AS color,
                  COALESCE(a.avatar,'') AS avatar, COALESCE(ga.role,'') AS role
           FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
           WHERE ga.group_id=?1 ORDER BY a.name`,
        )
        .all(gid) as Array<{ id: string; name: string; color: string; avatar: string; role: string }>
  
      const msgSrc = unboundWork ? null : (convDb(gid) ?? db)
      const msgSid = msgSrc ? convSessionOf(gid) : ''
      const msgRows = (msgSrc ?? db)
        .prepare(
          `SELECT rowid AS seq, id, group_id, agent_id, agent_name, role, content, created_at
           FROM messages WHERE group_id=?1 AND (?2='' OR COALESCE(session_id,'')=?2) ORDER BY rowid`,
        )
        .all(gid, msgSid) as Array<Record<string, unknown>>
  
      const colorOf = new Map(memberRows.map((m) => [m.name, m.color || '#000000']))
      const messages = msgRows.map((m) => {
        const role = Number(m.role) === 1 ? 'user' : 'ai'
        const author = role === 'user' ? '你' : String(m.agent_name ?? 'AI')
        const text = String(m.content ?? '')
        const created = String(m.created_at ?? '')
        // created_at 是 UTC ISO，Rust 里用本地时区显示 HH:MM
        const dt = created ? new Date(created) : null
        const time =
          dt && !Number.isNaN(dt.getTime())
            ? `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
            : created.length >= 16
              ? created.slice(11, 16)
              : ''
        return {
          id: m.id,
          // ★ 2026-11-27：DSH 的 ChatSnapshot 用 `anchorSeq`（会话事件序号）+ `location`
          //   （turn/step）排序；我们之前只给 HH:MM，历史轮"工具行 vs 正文"只能粗排。
          //   createdAt 是带毫秒的 UTC ISO，seq 是会话库里的 rowid —— 前端据此合成
          //   与 DSH 同构的 anchorSeq / step 位置。
          seq: Number(m.seq) || 0,
          createdAt: created,
          role,
          author,
          initial: author.slice(0, 1).toUpperCase(),
          color: role === 'user' ? '#6E8BFF' : (colorOf.get(author) ?? '#000000'),
          text,
          time,
        }
      })
  
      const r = rt(gid)
      // 每个成员只带尾部 4000 字：界面只显示最后几段（聊天气泡 2000 / 执行卡 1200），
      // 全文留在后端，别让 1.2 秒一次的快照把几万字反复搬一遍。
      const liveStreams: Record<string, string> = {}
      if (!unboundWork) {
        for (const [k, v] of r.streams) liveStreams[k] = v.length > 4000 ? v.slice(-4000) : v
      }
      // 聊天页签一律只读（2026-11-25 产品决策）：UI 上显示「只读」，
      // 不再展示一个改了也不生效的 workspace-write 权限档。
      // 工作区（kind=work）才按会话设置。
      const perms = String(group?.kind ?? '') === 'work' ? resolvedPerm(gid) : 'read-only'
      return {
        gid,
        group: group?.name ?? '',
        // 解绑后不再指向一个"看起来像工作区"的沙盒目录
        workDir: workspace,
        unbound: unboundWork,
        permission: perms,
        sandbox: perms !== 'danger-full-access',
        members: memberRows.map((m) => ({ name: m.name, color: m.color || '#000000', avatar: m.avatar, role: m.role || '' })),
        messages,
        // 工作区没了，看板/账本/步骤都不该再显示上一批活
        tickets: unboundWork ? [] : listTickets(gid),
        ledger: unboundWork ? null : findLatestRun(db as never, gid),
        // 步骤最多回 300 条（界面/流程图要历史）；只有**最近 12 条**带后台 job 的输出尾部，
        // 更早的把 tail 清空 —— 一次 Maven 构建的日志有几万字，1.2 秒推一次会先撑爆传输。
        // ★ 2026-11-27：runtime.steps 是进程内内存，重启后历史工具行会消失；
        //   这里和 append-only 的工具账本（run_events 的 chat-tool/*）合并：
        //   live 优先、按 callId/开始时间去重，空闲时把只有 start 没有 end 的标成中断。
        steps: unboundWork ? [] : (() => {
          let persisted: Array<Record<string, unknown>> = []
          if (db) {
            try {
              persisted = loadChatSteps(db as never, gid, 300, msgSid)
            } catch {
              /* 没有 run_events 表/老库：忽略账本，退回纯 runtime */
            }
          }
          const live = r.steps as unknown as Array<Record<string, unknown>>
          const liveKeys = new Set(live.map((step) => chatStepKey(step as never)))
          const merged = [
            ...persisted.filter((step) => !liveKeys.has(chatStepKey(step as never))),
            ...live,
          ]
          // 账本里只有 start 没有 end、且不在当前 live 列表里 → 进程重启/取消，标中断。
          // 不看 busy：重新开一轮时，上一轮遗留的 start 也不该假装还在跑。
          for (const step of merged) {
            if (step.ok === null && !liveKeys.has(chatStepKey(step as never))) {
              step.ok = false
              step.detail =
                String(step.detail || '') || '中断：没有收到工具结果（进程重启/取消）'
            }
          }
          merged.sort((left, right) => Number(left.startedAt || 0) - Number(right.startedAt || 0))
          const all = merged.slice(-300)
          const keepTailFrom = Math.max(0, all.length - 12)
          return all.map((s, i) => {
            if (!s.tail) return s
            if (i < keepTailFrom) return { ...s, tail: '' }
            return String(s.tail).length > 2000 ? { ...s, tail: String(s.tail).slice(-2000) } : s
          })
        })(),
        stream: unboundWork ? '' : Object.values(liveStreams).join(''),
        // 每个成员的尾部正文（界面只显示最后几段，全文留在后端）
        streams: liveStreams,
        // 计划草稿（plan mode 正在写的计划）：刷新页面/审批卡出现前也能看到
        planDraft: unboundWork ? null : r.planDraft
          ? { text: r.planDraft.text, chars: r.planDraft.chars, closed: r.planDraft.closed }
          : null,
        // ★ 2026-11-26：待审批的计划问题也进快照 —— 刷新页面/断线重连后
        //   第一帧 thread 就能把审批卡放回来，不用等 5 秒兜底轮询。
        pendingPlanQuestion: (() => {
          if (unboundWork) return null
          try {
            return (
              (db
                .prepare(
                  "SELECT * FROM pending_questions WHERE gid=?1 AND kind='plan-review' AND status='pending' ORDER BY created_at DESC LIMIT 1",
                )
                .get(gid) as Record<string, unknown> | undefined) ?? null
            )
          } catch {
            return null
          }
        })(),
        // 内部轮次的思考文本（规划书等）：界面放在"思考框"里，思考完就消失
        reasoning: (() => {
          const now = Date.now()
          const out: Record<string, string> = {}
          for (const [k, v] of r.reasoning) {
            if (!v) continue
            const at = r.reasoningAt.get(k) ?? 0
            if (r.busy || now - at < 6000) out[k] = v
            else r.reasoning.delete(k)
          }
          return out
        })(),
        thinking: (() => {
          const now = Date.now()
          const out: Record<string, string> = {}
          for (const [k, v] of r.thinking) {
            if (!v) continue
            const at = r.thinkingAt.get(k) ?? 0
            // 忙的时候一直显示；空闲后最多再留 6 秒，然后自动消失
            if (r.busy || now - at < 6000) out[k] = v
            else r.thinking.delete(k)
          }
          return out
        })(),
        busy: unboundWork ? false : r.busy,
        liveWrite: unboundWork ? '' : r.liveWrite,
        // 成员正在 task worktree 里写：文件树看不到它，给 UI 一个明确状态
        isolatedWrite: (() => {
          if (unboundWork || !r.liveWrite || !workspace) return null
          const p = String((r.liveWrite as Record<string, unknown>).path ?? '')
          if (!p) return null
          const main = String(workspace).replace(/[\\/]+$/, '').toLowerCase()
          if (p.toLowerCase() === main || p.toLowerCase().startsWith(main + '\\') || p.toLowerCase().startsWith(main + '/')) {
            return null
          }
          return {
            path: p,
            root: String((r.liveWrite as Record<string, unknown>).root ?? ''),
            chars: Number((r.liveWrite as Record<string, unknown>).chars ?? 0) || 0,
            tool: String((r.liveWrite as Record<string, unknown>).tool ?? ''),
            truncated: Boolean((r.liveWrite as Record<string, unknown>).truncated),
          }
        })(),
        // 本轮写出的文件路径：文件树靠它增量插入（一个个长出来，而不是全量刷新）
        livePaths: unboundWork ? [] : r.livePaths,
        // 工人卡终态（worker/closed）：任务结束 blocked 后刷新页面仍显示 blocked，
        // 不会退回到"正在调用工具"的假运行态
        workers: unboundWork ? {} : Object.fromEntries(r.workers),
        // 活动流：谁正在思考、已经等了多久（界面顶部的「正在思考」条就吃这个）
        activity: (() => {
          // 这一轮没在跑就别报"正在…"：否则按钮已变回箭头，巡检条还挂着"正在输出"
          if (!r.busy || unboundWork) return []
          // ★ 等计划审批不是"卡住"（2026-11-26）：exit_plan_mode 会阻塞等用户点批准，
          //   巡检看到的只是"工具调用没有进展"，以前会误报"卡住"甚至打断。
          //   这里优先把状态说清楚，前端就不会显示成"正在调用工具"。
          try {
            const planQ = db
              .prepare(
                "SELECT asked_by FROM pending_questions WHERE gid=?1 AND kind='plan-review' AND status='pending' ORDER BY created_at DESC LIMIT 1",
              )
              .get(gid) as { asked_by?: string } | undefined
            if (planQ) {
              const who = String(planQ.asked_by ?? '负责人')
              return [{ agent: who, kind: 'think', text: `${who} 正在等待你批准计划…`, ts: '' }]
            }
          } catch {
            /* 老库没有 pending_questions：按普通巡检走 */
          }
          const snap = watchSnapshot(gid)
          const now = Date.now()
          const p2 = (n: number) => String(n).padStart(2, '0')
          return snap.runs.map((r) => {
            const d = new Date(r.startedAt)
            const waited = Math.round((now - r.startedAt) / 1000)
            const idle = Math.round((now - r.lastProgressAt) / 1000)
            // 找到这个成员最后一条还没返回的工具；长命令（mvn/npm 等）卡住时，
            // 状态要告诉用户"在等 mvn"，而不是只说"卡住"。
            const lastStep = [...rt(gid).steps]
              .reverse()
              .find((s) => String(s.agent ?? '') === r.member && s.ok === null)
            const runningCmd =
              lastStep && /^(pwsh|bash|terminal|exec)$/i.test(String(lastStep.name ?? ''))
                ? String(lastStep.target ?? '')
                : ''
            const cmdLabel =
              /\b(mvn|gradle|npm|pnpm|yarn|dotnet|pip|pytest|go|cargo)\b/i.exec(runningCmd)?.[1] ?? ''
            const phase =
              r.phase === 'tooling'
                ? cmdLabel
                  ? `正在运行 ${cmdLabel}`
                  : '正在调用工具'
                : r.phase === 'streaming'
                  ? '正在输出'
                  : r.phase === 'stalled'
                    ? cmdLabel
                      ? `正在等待 ${cmdLabel} 返回`
                      : '正在等待响应'
                    : '正在思考'
            // "X 无新内容"要表达的是"多久没产出东西了"。
            // lastProgressAt 会被 reasoning 增量持续刷新（思考本身也算进展），
            // 所以持续思考时 idle 恒为 0 —— 就会出现
            // "正在思考…（261s，0s 无新内容）"这种自相矛盾的显示。
            // 这里改成：有进展就说"持续产出中"，没进展才报 idle 秒数。
            const idleText = idle <= 1 ? '持续产出中' : `${idle}s 无新内容`
            return {
              agent: r.member,
              kind: r.phase === 'stalled' ? 'warn' : 'think',
              text: `${r.member} ${phase}…（${waited}s，${idleText}）`,
              ts: `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`,
            }
          })
        })(),
        bus: { dead: [], queues: {}, stats: { dead: 0, delivered: 0, sent: 0 } },
        // 巡检看板数据（在跑的成员 / 卡死阈值 / 最近事件）
        watchdog: watchSnapshot(gid),
        // ★ 未完成的运行：前端据此显示「继续未完成」入口
        //
        // 以前没有任何地方告诉前端"上一轮还有活没干完"，
        // 用户只能靠回忆重发一遍同样的需求 → 重复规划 + 重复烧钱。
        pendingRun: (() => {
          if (!db || unboundWork) return null
          try {
            const st = findUnfinishedRun(db as never, gid)
            if (!st) return null
            const done = st.tasks.filter((t) => t.done).length
            return {
              runId: st.runId,
              done,
              total: st.tasks.length,
              pending: st.tasks.length - done,
              tasks: st.tasks
                .filter((t) => !t.done)
                .slice(0, 8)
                .map((t) => ({ id: t.id, who: t.who, task: t.task.slice(0, 80) })),
            }
          } catch {
            return null
          }
        })(),
        // 待合并的轻量摘要：入口按钮/输入框下面要能提示，不塞完整 diff/report
        pendingMerge: (() => {
          if (unboundWork) return null
          try {
            const pm = latestPendingMerge(db as never, gid)
            return pm
              ? {
                  id: pm.id,
                  status: pm.status,
                  summary: pm.summary,
                  note: pm.note,
                  createdAt: pm.createdAt,
                }
              : null
          } catch {
            return null
          }
        })(),
        // 待处理审批：计划/合并/blocked 的统一入口（业务动作仍走各自流程）
        approvals: (() => {
          if (!db || unboundWork) return []
          try {
            expireApprovals(db as never, gid)
            return listApprovals(db as never, gid, 'pending', 20)
          } catch {
            return []
          }
        })(),
        // 当前 Ralph 运行（单目标、每轮全新 worker）
        ralph: (() => {
          if (unboundWork) return null
          try {
            return listRalph(db as never, gid)[0] ?? null
          } catch {
            return null
          }
        })(),
      }
    },
  }
}
