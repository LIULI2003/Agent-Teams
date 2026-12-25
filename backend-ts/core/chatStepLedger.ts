/**
 * 聊天工具步骤账本（2026-11-27，照 DSH 的 append-only session 事件）
 *
 * 背景：`runtime.steps` 是进程内内存，重启后历史工具行就没了；DSH 的 ChatView 之所以
 * 重启后还能看到历史工具，是因为 Session 日志把 `tool/call`、`tool/result` 追加落盘。
 * 这里用已有的 `run_events`（本来就是 append-only 事件表）补同样的事：
 *
 *   · 工具开始 → `chat-tool/start` 一行
 *   · 工具结束 → `chat-tool/end` 一行（带 ok / ms / tail）
 *   · 读取时按 key 折叠成一条 Step，和 live runtime 合并去重
 *
 * 不新增表：`run_events` 已经有 id/gid/type/payload/created_at，语义就是事件流；
 * run_id 用 `chat:<gid>` 占位，和真正的 work run 用 run_id 查询的地方互不干扰。
 */

/** 一条工具步骤在账本里的稳定 key（callId 优先；没有 callId 用 agent+name+startedAt+target） */
export function chatStepKey(step: {
  callId?: string
  agent?: string
  name?: string
  startedAt?: number
  ts?: string
  target?: string
}): string {
  if (step?.callId) return `call:${step.callId}`
  return `sig:${step?.agent ?? ''}|${step?.name ?? ''}|${step?.startedAt ?? step?.ts ?? ''}|${step?.target ?? ''}`
}

type LedgerDb = {
  prepare: (sql: string) => {
    run: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
  }
}

const MAX_TARGET = 160
const MAX_TAIL = 1000
const MAX_DETAIL = 300

function payloadOf(step: Record<string, unknown>, withTail: boolean): string {
  return JSON.stringify({
    agent: String(step.agent ?? ''),
    name: String(step.name ?? ''),
    label: String(step.label ?? ''),
    target: String(step.target ?? '').slice(0, MAX_TARGET),
    ok: step.ok ?? null,
    ms: Number(step.ms ?? 0) || 0,
    ts: String(step.ts ?? ''),
    startedAt: Number(step.startedAt ?? 0) || 0,
    callId: String(step.callId ?? ''),
    sessionId: String(step.sessionId ?? ''),
    detail: String(step.detail ?? '').slice(0, MAX_DETAIL),
    tail: withTail ? String(step.tail ?? '').slice(-MAX_TAIL) : '',
  })
}

function append(db: LedgerDb, gid: string, type: string, step: Record<string, unknown>, withTail: boolean): void {
  db.prepare(
    'INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
  ).run(`chat:${gid}`, gid, type, '', payloadOf(step, withTail), new Date().toISOString())
}

/**
 * 总体 ReAct 的步（派活 / 交回 / 换人）也落同一本账本。
 *
 * 以前这三步只进进程内 runtime.steps —— 进程一重启就丢，
 * 于是聊天里的轮次块只剩工具步，交回（成员原话）那条读不到，
 * 行上那句只能退回 per-CLI 的「改了哪个文件」。
 * 总体循环的记录是产品的一等信息，不该跟着内存一起没。
 *
 * payload 与工具步分开：这里要保 kind / fullTarget / taskId / ticketNo
 * —— 派活与交回就是靠它们挂回任务的（工具步用不到）。
 */
export function recordChatLoopStep(
  db: LedgerDb,
  gid: string,
  step: Record<string, unknown>,
  sessionId = '',
): void {
  if (!db || !gid) return
  try {
    const payload: Record<string, unknown> = {
      agent: String(step.agent ?? ''),
      name: String(step.name ?? ''),
      label: String(step.label ?? ''),
      kind: String(step.kind ?? ''),
      target: String(step.target ?? ''),
      fullTarget: String(step.fullTarget ?? ''),
      taskId: String(step.taskId ?? ''),
      ticketNo: Number(step.ticketNo ?? 0) || 0,
      model: String(step.model ?? ''),
      ok: step.ok ?? null,
      ms: Number(step.ms ?? 0) || 0,
      ts: String(step.ts ?? ''),
      callId: String(step.callId ?? ''),
      sessionId,
      detail: String(step.detail ?? ''),
    }
    // startedAt 缺省就不写：chatStepKey 靠它和 ts 定位一条步，写成 0 会和 live 步对不上
    if (step.startedAt) payload.startedAt = Number(step.startedAt)
    db.prepare(
      'INSERT INTO run_events (run_id,gid,type,task_id,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
    ).run(
      `chat:${gid}`,
      gid,
      'chat-loop/step',
      String(step.taskId ?? ''),
      JSON.stringify(payload),
      new Date().toISOString(),
    )
  } catch {
    /* 账本写不上不影响主流程 */
  }
}

/** 工具调用开始：写一行 append-only 事件 */
export function recordChatStepStart(
  db: LedgerDb,
  gid: string,
  step: Record<string, unknown>,
  sessionId = '',
): void {
  if (!gid) return
  append(db, gid, 'chat-tool/start', { ...step, sessionId }, false)
}

/** 工具调用结束：再写一行（ok / ms / tail 以这一行为准） */
export function recordChatStepEnd(
  db: LedgerDb,
  gid: string,
  step: Record<string, unknown>,
  sessionId = '',
): void {
  if (!gid) return
  append(db, gid, 'chat-tool/end', { ...step, sessionId }, true)
}

/**
 * 读回一个会话的工具步骤（已按 key 折叠、按开始时间排序）。
 * 没收到 end 的 start 会保留 `ok:null`，由调用方决定怎么显示（thread 在空闲时会标红）。
 */
export function loadChatSteps(
  db: LedgerDb,
  gid: string,
  limit = 300,
  sessionId = '',
): Array<Record<string, unknown>> {
  if (!gid) return []
  const rows = db
    .prepare(
      `SELECT type,payload FROM run_events
       WHERE gid=?1 AND type IN ('chat-tool/start','chat-tool/end','chat-loop/step')
       ORDER BY id DESC LIMIT ?2`,
    )
    .all(gid, Math.max(1, Math.min(2000, Number(limit) || 300))) as Array<{
    type?: string
    payload?: string
  }>
  const byKey = new Map<string, Record<string, unknown>>()
  for (const row of rows.reverse()) {
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(String(row.payload ?? '{}')) as Record<string, unknown>
    } catch {
      continue
    }
    // 同一个 gid 下可能换了会话（"新会话"）：只取当前 session 的事件；
    // 老数据没有 sessionId 时不过滤，避免升级后历史工具凭空消失。
    const sid = String(payload.sessionId ?? '')
    if (sessionId && sid && sid !== sessionId) continue
    const key = chatStepKey(payload)
    const existing = byKey.get(key)
    if (row.type === 'chat-loop/step') {
      // 总体 ReAct 的步：一整条就是完整的（没有 start/end 两半），直接收
      if (!existing) {
        byKey.set(key, {
          ...payload,
          ok: payload.ok ?? null,
          ms: Number(payload.ms ?? 0) || 0,
          tail: '',
        })
      }
      continue
    }
    if (row.type === 'chat-tool/start') {
      if (!existing) {
        byKey.set(key, {
          ...payload,
          callId: String(payload.callId ?? ''),
          ok: null,
          ms: 0,
          tail: '',
          detail: String(payload.detail ?? ''),
        })
      }
      continue
    }
    // end：覆盖 ok/ms/tail；没有 start 行（老数据/崩溃）也补一条
    byKey.set(key, {
      ...(existing ?? {}),
      ...payload,
      callId: String(payload.callId ?? ''),
      ok: Boolean(payload.ok),
      ms: Number(payload.ms ?? 0) || 0,
      tail: String(payload.tail ?? ''),
    })
  }
  return [...byKey.values()].sort(
    (left, right) => (Number(left.startedAt ?? 0) || 0) - (Number(right.startedAt ?? 0) || 0),
  )
}
