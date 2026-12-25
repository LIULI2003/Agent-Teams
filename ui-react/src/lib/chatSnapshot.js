/**
 * Agent Teams → DSH ChatSnapshot 投影器（2026-11-27，L2）
 *
 * 直接照 DSH 的 ChatSnapshot 契约来（不是"自己发明一个列表"）：
 *   · ChatSnapshot = { order, nodes, locations, navigation, timeline }
 *   · 每个节点 = { key, kind, id, anchorSeq, location, visibility, data }
 *   · location = { kind:'turn'|'step', turn: TurnLocation, step?: StepLocation }
 *   · 排序 = anchorSeq（DSH 里是 Session 事件 seq；这里用时间戳 + 行号合成）
 *   · locations.getTurn(turn) / getStep(turn, step) 与 DSH 同名同语义
 *
 * 数据来源：thread.messages（带 createdAt/seq）、thread.steps（startedAt）、
 * thinking/reasoning、pending_questions、busy。
 *
 * 和 DSH 的唯一差异是**数据源没有 Session 事件流**：DSH 的 anchorSeq 来自 append-only
 * 的 session 事件序号，我们只有消息落库时间 + 工具开始时间，所以用二者合成一个
 * 单调递增的 anchorSeq；turn/step 位置也按同一套时间线切分。历史轮工具行能排对，
 * 但前提是 runtime.steps 还在内存里（进程重启后没有持久化，见文件末尾边界说明）。
 */
import { TOOL_LABEL } from './constants.js'
import { buildRound, isMultiAgentRound } from './output-model.js'

const SECOND = 1000
const STEP_ANCHOR_GAP = 10

/** 编排步的名字（派活 / 交付 / 换人）；结构化 kind 优先，老数据按名字认 */
const ORCHESTRATION_STEPS = new Set(['delegate', 'delegate_result', 'task_reassign'])

/** 编排步：派活 / 交付 / 换人 —— 都不算「成员动手」 */
function isOrchestrationStep(step) {
  const kind = String(step?.kind || '').trim()
  if (kind === 'dispatch' || kind === 'deliver' || kind === 'reassign') return true
  return ORCHESTRATION_STEPS.has(String(step?.name || ''))
}

/** agent 名归一：去掉 `::` 后面的模型后缀，忽略大小写（工单写 Qwen、步骤写 qwen） */
function agentKeyOf(value) {
  return String(value || '').split('::')[0].trim().toLowerCase()
}

/** 工具名 → 人话（比 constants 多补了 DSH 原生的 read/grep/glob/apply_patch）；
    动作词对齐 Qoder 执行块：读取文件 / 终端命令 / 搜索内容 */
const TOOL_LABELS = {
  // 先铺 constants 的兜底，再用下面这套 Qoder 口径覆盖同名项
  ...TOOL_LABEL,
  read: '读取文件',
  read_file: '读取文件',
  grep: '搜索内容',
  grep_search: '搜索内容',
  glob: '查找文件',
  glob_workspace: '查找文件',
  list_dir: '列目录',
  write: '写入文件',
  write_file: '写入文件',
  edit: '编辑文件',
  edit_file: '编辑文件',
  apply_patch: '改动',
  str_replace_editor: '改动',
  pwsh: '终端命令',
  powershell: '终端命令',
  bash: '终端命令',
  shell: '终端命令',
  terminal: '终端命令',
  exec: '终端命令',
  todo_write: '更新计划',
  web_search: '网页搜索',
  web_fetch: '访问网页',
  ask_user_question: '提问',
  task_complete: '交付结果',
}

/** 一段文本的第一行（ReasoningRow 的 settled summary） */
export function firstLine(text) {
  const value = String(text ?? '')
  const newline = value.indexOf('\n')
  return newline === -1 ? value : value.slice(0, newline)
}

/**
 * 流式思考的摘要：取"最近一个已完成段落"的第一行。
 * 照抄 DSH —— 正在生成的那一段还没写完，拿它做摘要会一直跳。
 */
export function latestCompletedParagraphFirstLine(text) {
  const value = String(text ?? '')
  let summary = ''
  let paragraphStart = 0
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g
  for (;;) {
    const next = separator.exec(value)
    const paragraphEnd = next === null ? value.length : next.index + next[0].indexOf('\n')
    const newline = value.indexOf('\n', paragraphStart)
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = value.slice(paragraphStart, newline).trim()
      if (candidate !== '') summary = candidate
    }
    if (next === null) return summary
    paragraphStart = next.index + next[0].length
  }
}

/** 毫秒 → [{text, numeric}]：数字段用等宽字体（DSH 的 durationNumber 口径） */
export function formatDurationParts(ms) {
  if (!Number.isFinite(ms)) return []
  const seconds = Math.max(1, Math.round(ms / SECOND))
  if (seconds < 60) return [{ text: String(seconds), numeric: true }, { text: ' 秒', numeric: false }]
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  const parts = [{ text: String(minutes), numeric: true }, { text: ' 分', numeric: false }]
  if (rest) parts.push({ text: String(rest), numeric: true }, { text: ' 秒', numeric: false })
  return parts
}

export function formatDurationText(ms) {
  return formatDurationParts(ms)
    .map((part) => part.text)
    .join('')
}

/** "12:34" / "12:34:56" / ISO → 当天秒数；解析不出返回 null */
export function clockSeconds(value) {
  const raw = String(value ?? '')
  if (!raw) return null
  const hhmm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw)
  if (hhmm) {
    return Number(hhmm[1]) * 3600 + Number(hhmm[2]) * 60 + Number(hhmm[3] ?? 0)
  }
  return null
}

/** 任意时间输入 → epoch ms（ISO / "HH:MM(:SS)" / 数字）；失败返回 null */
function epochOf(value, now) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)
  if (raw.includes('T')) {
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? null : ms
  }
  const seconds = clockSeconds(raw)
  if (seconds === null) return null
  const dt = new Date(now)
  const base = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0, 0)
  return base.getTime() + seconds * SECOND
}

export function toolStateOf(step) {
  if (!step) return 'ok'
  if (step.ok === null || step.ok === undefined) return 'running'
  return step.ok ? 'ok' : 'error'
}

export function toolVariantOf(name) {
  const tool = String(name ?? '').toLowerCase()
  if (/web|fetch|http|url/.test(tool)) return 'web'
  if (/grep|search|find/.test(tool)) return 'search'
  if (/read|browse|list|glob/.test(tool)) return 'read'
  if (/write|edit|patch|replace/.test(tool)) return 'write'
  if (/pwsh|powershell|bash|shell|exec|terminal|run/.test(tool)) return 'bash'
  if (/todo|plan|task/.test(tool)) return 'plan'
  return 'others'
}

export function toolTargetOf(step) {
  const raw = String(step?.target || step?.args || '').trim()
  if (!raw) return ''
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw)
      const picked =
        obj.path ||
        obj.file ||
        obj.file_path ||
        obj.command ||
        obj.cmd ||
        obj.query ||
        obj.pattern ||
        obj.url ||
        obj.skill ||
        ''
      if (picked) return String(picked)
      if (Array.isArray(obj.todos)) return `${obj.todos.length} 条待办`
      return ''
    } catch {
      return ''
    }
  }
  return raw
}

function stepPayload(step, index) {
  const state = toolStateOf(step)
  return {
    agent: String(step?.agent || ''),
    name: String(step?.name || ''),
    label: String(step?.label || TOOL_LABELS[step?.name] || String(step?.name || '工具')),
    target: toolTargetOf(step),
    args: String(step?.args || ''),
    tail: String(step?.tail || ''),
    detail: String(step?.detail || ''),
    state,
    ok: step?.ok ?? null,
    ms: Number(step?.ms || 0) || 0,
    startedAt: Number(step?.startedAt || 0) || 0,
    ts: String(step?.ts || ''),
    variant: toolVariantOf(step?.name),
    sourceIndex: index,
  }
}

/** 组头要显示的成员名单：成员名只出现一次（模型徽标只在组头挂一次，行内不再重复） */
function agentsOf(children) {
  const out = []
  for (const node of children || []) {
    const agent = String(node?.agent || '').split('::')[0]
    if (agent && !out.includes(agent)) out.push(agent)
  }
  return out
}

/** 组头右侧的计时起点：组内最早开始的那一步 */
function startAtOf(children) {
  let start = 0
  for (const node of children || []) {
    const at = Number(node?.startedAt || node?.at || 0)
    if (at > 0 && (start === 0 || at < start)) start = at
  }
  return start
}

/** DSH 节点：data 承载业务字段，同时把字段摊平方便本仓库的行组件直接读 */
function makeNode(meta, payload) {
  return {
    key: meta.key,
    kind: meta.kind,
    id: meta.key,
    target: 'chat',
    anchorSeq: meta.anchorSeq,
    location: meta.location,
    visibility: 'visible',
    data: payload,
    ...payload,
  }
}

function turnLocation(turn, now, status) {
  return {
    kind: 'turn',
    turn: turn.index,
    start: turn.startAt === null ? undefined : { seq: turn.startSeq, time: turn.startAt },
    end: status === 'closed' ? { seq: turn.endSeq, time: turn.endAt ?? now } : undefined,
    status,
    steps: [],
  }
}

function stepLocation(turnLoc, index, startAt, startSeq, status = 'open') {
  return {
    kind: 'step',
    turn: turnLoc.turn,
    step: index,
    start: startAt === null ? undefined : { seq: startSeq, time: startAt },
    end: status === 'closed' ? { seq: startSeq, time: startAt } : undefined,
    status,
  }
}

/**
 * 把 Agent Teams 的 thread 投影成 DSH ChatSnapshot。
 *
 * @param {object} thread `/thread` RPC 的快照
 * @param {object} [options]
 * @param {number} [options.now] 当前时间（测试注入；默认 Date.now）
 * @param {Array} [options.questions] `pending_questions` 行（pending + answered）
 * @param {Array} [options.liveStreams] 正在流式输出的聊天成员 [{name,text}]
 * @param {string} [options.filterAuthor] 单聊时只保留这个成员（用户消息始终保留）
 * @returns {object} ChatSnapshot（含本仓库渲染器需要的 entries/nodes 兼容字段）
 */
export function chatSnapshotFromThread(thread, options = {}) {
  const now = Number(options.now) || Date.now()
  const filterAuthor = String(options.filterAuthor || '')
  const allMessages = Array.isArray(thread?.messages) ? thread.messages : []
  const messages = filterAuthor
    ? allMessages.filter((m) => m.role === 'user' || m.author === filterAuthor)
    : allMessages

  // 消息时间：createdAt（带毫秒 ISO）优先，老数据退回 HH:MM
  const messageTimes = messages.map((message, index) => {
    const at = epochOf(message?.createdAt, now) ?? epochOf(message?.time, now)
    return { message, index, at: at ?? now + index, seq: Number(message?.seq) || index + 1 }
  })
  messageTimes.sort((a, b) => a.at - b.at || a.seq - b.seq)

  // ── 1) 按用户消息切 Turn（和 DSH 的 turn/start 边界一致）──
  const turns = []
  let current = null
  for (const entry of messageTimes) {
    const message = entry.message
    if (message.role === 'user' || !current) {
      current = {
        index: turns.length,
        user: message.role === 'user' ? message : null,
        assistants: [],
        startAt: entry.at,
        startSeq: entry.seq,
        endAt: null,
        endSeq: entry.seq,
        events: [],
        nodes: [],
        loose: [],
        questions: [],
      }
      turns.push(current)
      if (message.role !== 'user') current.assistants.push({ message, at: entry.at, seq: entry.seq })
      continue
    }
    current.assistants.push({ message, at: entry.at, seq: entry.seq })
    current.endAt = entry.at
    current.endSeq = entry.seq
  }

  // ── 2) 工具步骤 / 问题 / 思考按同一时间线归位 ──
  const steps = Array.isArray(thread?.steps) ? thread.steps : []
  // 同一道题可能同时出现在 pending / answered 两份列表里，或者被重新问了一遍（换了 id、题面一样）。
  // 不去重就会在时间线上叠出两行一模一样的「提问 1/2 已回答」；同 key 只留最新的一条，
  // 这样重新问的那次（可能还没回答）不会被旧记录顶掉。
  const questionByKey = new Map()
  const pushQuestionRow = (row) => {
    if (!row) return
    const text = String(row.question || row.detail || '').trim()
    const key = String(row.id || '') ? `id:${row.id}` : `text:${text}`
    if (!text && !row.id) return
    questionByKey.set(key, row)
  }
  for (const row of Array.isArray(options.questions) ? options.questions : []) pushQuestionRow(row)
  pushQuestionRow(thread?.pendingPlanQuestion)
  const questionRows = [...questionByKey.values()]

  const findTurnAt = (at) => {
    if (!turns.length) return null
    let hit = turns[0]
    for (const turn of turns) {
      if (turn.startAt !== null && turn.startAt <= at) hit = turn
    }
    return hit
  }

  steps.forEach((step, index) => {
    const at = Number(step?.startedAt || 0) || epochOf(step?.ts, now) || now
    const turn = findTurnAt(at)
    if (turn) turn.loose.push({ type: 'step', step, at, index })
  })
  // 工单按创建时间归到轮次：多 agent 轮次要按"这一轮有几张工单"判定
  const ticketRows = Array.isArray(thread?.tickets) ? thread.tickets.filter(Boolean) : []
  const ticketsByTurn = new Map()
  for (const ticket of ticketRows) {
    const at = epochOf(ticket?.createdAt, now) ?? epochOf(ticket?.updatedAt, now) ?? now
    const turn = findTurnAt(at)
    if (!turn) continue
    if (!ticketsByTurn.has(turn.index)) ticketsByTurn.set(turn.index, [])
    ticketsByTurn.get(turn.index).push(ticket)
  }
  for (const question of questionRows) {
    const at = epochOf(question?.created_at, now) ?? now
    const turn = findTurnAt(at)
    if (turn) turn.questions.push({ question, at })
  }

  const reasoning = Object.entries(thread?.reasoning || {}).filter(([, text]) => String(text || '').trim())
  const thinking = Object.entries(thread?.thinking || {}).filter(([, text]) => String(text || '').trim())
  // thinking / reasoning 是同一段思考的两个出口（有的后端只填一个，有的两个都填）。
  // 同一个成员只留一条：一条包含另一条时留长的，内容互不相干才两条都留 ——
  // 否则时间线上会出现两条一模一样的「思考」。
  const reasoningRows = []
  const reasoningSlot = new Map()
  for (const [name, text] of [...thinking, ...reasoning]) {
    const agent = String(name || '').split('::')[0]
    const value = String(text || '')
    const slot = reasoningSlot.get(agent)
    if (slot === undefined) {
      reasoningSlot.set(agent, reasoningRows.length)
      reasoningRows.push({ agent: name, text: value })
      continue
    }
    const prev = reasoningRows[slot]
    if (prev.text.includes(value) || value.includes(prev.text)) {
      if (value.length > prev.text.length) reasoningRows[slot] = { agent: name, text: value }
    } else {
      reasoningRows.push({ agent: name, text: value })
    }
  }
  if (reasoningRows.length && !turns.length) {
    turns.push({
      index: 0,
      user: null,
      assistants: [],
      startAt: null,
      startSeq: 0,
      endAt: null,
      endSeq: 0,
      events: [],
      nodes: [],
      loose: [],
      questions: [],
    })
  }
  if (turns.length) {
    const last = turns[turns.length - 1]
    for (const row of reasoningRows) {
      last.loose.push({ type: 'reasoning', source: 'merged', agent: row.agent, text: row.text, at: now, index: 0 })
    }
  }

  const busy = Boolean(thread?.busy)
  // 正在运行的最后一轮还没有真正结束；已结算的最后一轮必须保留回复时间，
  // 否则“运行”这类没有工具步骤、只有一问一答的轮次算不出耗时。
  if (turns.length && busy) turns[turns.length - 1].endAt = null

  // ── 3) 按 anchorSeq 排序的 Turn 内事件 → DSH 节点 ──
  const nodes = {}
  const order = []
  const turnKeys = new Map()
  const stepKeys = new Map()
  const navItems = []
  let anchor = 0

  turns.forEach((turn, turnIndex) => {
    const isLast = turnIndex === turns.length - 1
    const status = isLast && busy ? 'open' : 'closed'
    const turnLoc = turnLocation(turn, now, status)
    turn.location = turnLoc
    turnKeys.set(turn.index, [])

    const events = []
    if (turn.user) {
      events.push({
        type: 'user',
        at: turn.startAt ?? now,
        seq: turn.startSeq,
        rank: 0,
        message: turn.user,
      })
    }
    for (const item of turn.assistants) {
      events.push({ type: 'assistant', at: item.at, seq: item.seq, rank: 2, message: item.message })
    }
    for (const [li, item] of turn.loose.entries()) {
      events.push({
        type: item.type,
        at: item.at,
        // 每个 loose 事件给唯一 seq：否则 thinking / reasoning 都从 1 开始，
        // 思考行的稳定 key 会撞在一起，其中一个被覆盖（2026-12-06）。
        seq: li + 1,
        rank: item.type === 'step' ? 1 : 3,
        ...item,
      })
    }
    for (const item of turn.questions) {
      events.push({ type: 'question', at: item.at, seq: 0, rank: 3, question: item.question })
    }
    events.sort((a, b) => a.at - b.at || a.rank - b.rank || a.seq - b.seq)
    // 用户消息一定是 Turn 的第一行（时钟偏差也不让它跑到工具后面）
    const userIndex = events.findIndex((event) => event.type === 'user')
    if (userIndex > 0) events.unshift(...events.splice(userIndex, 1))

    let currentStep = 0
    const stepLocs = new Map()
    turn.steps = stepLocs
    const ensureStep = (stepIndex, at, seq) => {
      if (!stepLocs.has(stepIndex)) {
        const loc = stepLocation(turnLoc, stepIndex, at ?? null, seq ?? 0, status === 'closed' ? 'closed' : 'open')
        stepLocs.set(stepIndex, loc)
        turnLoc.steps.push(loc)
      }
      return stepLocs.get(stepIndex)
    }
    const pushNode = (node) => {
      turn.nodes.push(node)
      nodes[node.key] = node
      turnKeys.get(turn.index).push(node.key)
      const loc = node.location
      if (loc?.kind === 'step') {
        const key = `${turn.index}:${loc.step.step}`
        if (!stepKeys.has(key)) stepKeys.set(key, [])
        stepKeys.get(key).push(node.key)
      }
    }
    const nextAnchor = () => {
      anchor += STEP_ANCHOR_GAP
      return anchor
    }

    // 同一 Turn 里的问题合成一行（DSH AskQuestionCard 的摘要口径）
    const pushQuestions = (rows, at) => {
      const step = ensureStep(currentStep, at, 0)
      const items = rows.map((q) => ({
        id: String(q.id || ''),
        question: String(q.question || q.detail || ''),
        answer: String(q.answer || ''),
        status: String(q.status || 'pending'),
        askedBy: String(q.asked_by || ''),
      }))
      const answered = items.filter((item) => item.status === 'answered').length
      pushNode(
        makeNode(
          {
            key: `question:${turn.index}`,
            kind: 'question',
            anchorSeq: nextAnchor(),
            location: { kind: 'step', turn: turnLoc, step },
          },
          {
            title: '提问',
            asked: items.length,
            answered,
            total: items.length,
            pending: items.length - answered > 0,
            items,
            at,
          },
        ),
      )
    }

    let questionsHandled = false
    for (const event of events) {
      if (event.type === 'user') {
        pushNode(
          makeNode(
            {
              key: `user:${turn.index}`,
              kind: 'user',
              anchorSeq: nextAnchor(),
              location: { kind: 'turn', turn: turnLoc },
            },
            {
              message: event.message,
              author: event.message.author,
              text: String(event.message.text || ''),
              time: String(event.message.time || ''),
              at: event.at,
              seq: event.seq,
            },
          ),
        )
        continue
      }

      if (event.type === 'assistant') {
        const step = ensureStep(currentStep, event.at, event.seq)
        pushNode(
          makeNode(
            {
              key: `assistant:${turn.index}:${currentStep}:${event.seq}`,
              kind: 'assistant-step',
              anchorSeq: nextAnchor(),
              location: { kind: 'step', turn: turnLoc, step },
            },
            {
              message: event.message,
              author: event.message.author,
              text: String(event.message.text || ''),
              time: String(event.message.time || ''),
              streaming: false,
              at: event.at,
              seq: event.seq,
            },
          ),
        )
        // 一条 assistant 消息结束当前模型步；后续工具属于下一步
        currentStep += 1
        continue
      }

      if (event.type === 'step') {
        const payload = stepPayload(event.step, event.index)
        const step = ensureStep(currentStep, event.at, event.seq)
        pushNode(
          makeNode(
            {
              key: `tool:${turn.index}:${event.index}`,
              kind: 'tool-call',
              anchorSeq: nextAnchor(),
              location: { kind: 'step', turn: turnLoc, step },
            },
            { ...payload, at: event.at },
          ),
        )
        continue
      }

      if (event.type === 'question') {
        if (questionsHandled) continue
        questionsHandled = true
        const rows = turn.questions.map((item) => item.question)
        pushQuestions(rows, turn.questions[0]?.at ?? event.at)
        continue
      }

      if (event.type === 'reasoning') {
        const step = ensureStep(currentStep, event.at, event.seq)
        // 稳定 key：优先事件 seq；thinking 聚合出来的行没有 seq，用「成员@时间」。
        // 绝不能带 text 长度 —— 流式增长会让 key 一直变、整行重挂载，看起来一直闪。
        const rkey =
          event.seq != null
            ? `s${event.seq}`
            : event.source
              ? `${event.source}:${event.agent || 'a'}`
              : event.index != null
                ? `i${event.index}`
                : `${event.agent || 'a'}@${event.at || ''}`
        pushNode(
          makeNode(
            {
              key: `reason:${turn.index}:${rkey}`,
              kind: 'reasoning',
              anchorSeq: nextAnchor(),
              location: { kind: 'step', turn: turnLoc, step },
            },
            {
              agent: String(event.agent || '').split('::')[0],
              text: String(event.text || ''),
              running: status === 'open',
              at: event.at,
            },
          ),
        )
      }
    }
    // 有工具但没有任何 assistant 的 Turn：补一个 step 0 的时间边界
    if (!stepLocs.size) ensureStep(0, turn.startAt, turn.startSeq)

    // ── 4) 顶层节点：单 agent 走 DSH 的折叠；多 agent 走「任务单」──
    const userNode = turn.nodes.find((node) => node.kind === 'user')
    const assistants = turn.nodes.filter((node) => node.kind === 'assistant-step' && !node.streaming)
    const finalAssistant = assistants.length ? assistants[assistants.length - 1] : null
    const content = turn.nodes.filter((node) => node !== userNode)
    const finalIndex = finalAssistant ? content.indexOf(finalAssistant) : -1
    // DSH 的 turn-process 只折「答案之前」的过程行；答案之后的节点必须保留在原位
    const beforeAnswer = finalIndex >= 0 ? content.slice(0, finalIndex) : content.slice()
    const afterAnswer = finalIndex >= 0 ? content.slice(finalIndex + 1) : []
    turn.finalAssistant = finalAssistant
    turn.processChildren = []

    // 多 agent 轮次：这一轮的流水收敛成一张任务单，原始流水留作次级入口。
    // 一个任务都归不出来（没有工单、也没有派活记录）就不画：宁可退回原 DSH 行，
    // 也不要把一屏日志挂到「（无标题任务）」上。
    const turnSteps = turn.loose.filter((item) => item.type === 'step' && item.step).map((item) => item.step)
    const turnTickets = ticketsByTurn.get(turn.index) || []
    const round = isMultiAgentRound({ steps: turnSteps, tickets: turnTickets })
      ? buildRound({
          steps: turnSteps,
          tickets: turnTickets,
          members: thread?.members,
          // 账本：成员自己的收口原文只落在这里（聊天消息里没有成员的话）
          ledger: thread?.ledger,
          now,
          goal: String(userNode?.text || ''),
        })
      : null
    const hasSheet = Boolean(round && round.tasks.length)

    if (hasSheet) {
      // 计划消息 = 第一条出现在「成员动手之前」的助手正文（负责人「拆成 N 个工单」那段）。
      // 不能按「第一条工具步之前」判：实测（2026-12-25，团队 552）负责人自己的
      // exit_plan_mode / read_file 和派活都排在第一句话之前，会把开场白错当成过程备注。
      // 「动手」只认成员的编排之外工具步：归到任务里的（task.raw），或执行者就是任务负责人。
      const owners = new Set(round.tasks.map((task) => agentKeyOf(task.who)).filter(Boolean))
      const taskRows = new Set()
      for (const task of round.tasks) for (const index of task.raw || []) taskRows.add(index)
      // task.raw 是 turnSteps 的下标，工具节点的 key 用的是 steps 全局下标，这里对回去
      const toolNodeByStep = new Map()
      let stepCursor = 0
      for (const item of turn.loose) {
        if (item.type !== 'step' || !item.step) continue
        const node = nodes[`tool:${turn.index}:${item.index}`]
        if (node) toolNodeByStep.set(stepCursor, node)
        stepCursor += 1
      }
      const firstWork = turnSteps.reduce((found, step, index) => {
        if (found) return found
        if (isOrchestrationStep(step)) return found
        if (!taskRows.has(index) && !owners.has(agentKeyOf(step?.agent))) return found
        return toolNodeByStep.get(index) || found
      }, null)
      // 整轮还没有成员动手（刚派完活 / 进程重启后步骤不落库）→ 退回第一条助手正文；
      // 一条都没有就紧跟用户消息（任务单直接跟在用户消息下面）
      const planNode = firstWork
        ? assistants.find((node) => node.anchorSeq < firstWork.anchorSeq) || null
        : assistants[0] || null
      // 结论 = 已收口轮次的最后一条助手正文；它同时也是计划时（整轮只有一条）不再重复画一遍
      const conclusion = status === 'closed' && finalAssistant !== planNode ? finalAssistant : null
      // 负责人过程备注：进任务单（运行中给最新一条，收口后收在开关里），不再单独占一行
      const remarks = assistants.filter((node) => node !== planNode && node !== conclusion)
      // 原始流水：工具步 + 思考行整轮收成一个默认收起的入口，什么都不丢
      const rawChildren = content.filter((node) => node.kind === 'tool-call' || node.kind === 'reasoning')
      // 其它节点（提问等）不藏：提问要用户回答
      const others = content.filter(
        (node) => node.kind !== 'assistant-step' && node.kind !== 'tool-call' && node.kind !== 'reasoning',
      )

      const roundNode = makeNode(
        {
          key: `round:${turn.index}`,
          kind: 'round',
          anchorSeq: (planNode?.anchorSeq ?? userNode?.anchorSeq ?? 0) + 1,
          location: { kind: 'turn', turn: turnLoc },
        },
        {
          turn: turn.index,
          round,
          // task.raw 是这张表的下标：任务行展开时要按它取回原始步骤
          steps: turnSteps,
          remarks: remarks.map((node) => ({ key: node.key, author: node.author, text: node.text })),
          live: status === 'open',
        },
      )
      nodes[roundNode.key] = roundNode
      turn.roundNode = roundNode
      turnKeys.get(turn.index)?.push(roundNode.key)

      let rawNode = null
      if (rawChildren.length) {
        rawNode = makeNode(
          {
            key: `process:${turn.index}`,
            kind: 'turn-process',
            anchorSeq: roundNode.anchorSeq + 1,
            location: { kind: 'turn', turn: turnLoc },
          },
          {
            children: rawChildren.map((node) => node.key),
            messageCount: 0,
            toolCallCount: rawChildren.filter((node) => node.kind === 'tool-call').length,
            reasoningCount: rawChildren.filter((node) => node.kind === 'reasoning').length,
            agents: agentsOf(rawChildren),
            subagentCount: 0,
            foldable: true,
            hasContent: true,
            open: false,
            status: 'closed',
            // 不标 live：运行中也不自动展开 —— 任务单已经是「此刻」了
            label: `原始流水 · ${rawChildren.length} 条`,
            durationMs: null,
            turn: turn.index,
            controlAnchorSeq: roundNode.anchorSeq + 1,
            processStartSeq: rawChildren[0].anchorSeq,
            answerAnchorSeq: conclusion?.anchorSeq ?? null,
            answerStep: conclusion?.location?.step?.step ?? null,
            inlineReasoning: rawChildren.some((node) => node.kind === 'reasoning'),
          },
        )
        nodes[rawNode.key] = rawNode
        turnKeys.get(turn.index)?.push(rawNode.key)
      }
      turn.processNode = rawNode
      turn.processChildren = rawChildren

      const othersBefore = conclusion ? others.filter((node) => node.anchorSeq < conclusion.anchorSeq) : others
      const othersAfter = conclusion ? others.filter((node) => node.anchorSeq >= conclusion.anchorSeq) : []
      // 一轮一块：用户消息 → 计划 → 任务单 → 原始流水（收起）→ 结论
      turn.topNodes = [userNode, planNode, roundNode, rawNode, ...othersBefore, conclusion, ...othersAfter].filter(Boolean)
    } else if (status === 'closed' && finalAssistant && beforeAnswer.length > 0) {
      turn.processChildren = beforeAnswer
      const firstChild = turn.processChildren[0]
      const processNode = makeNode(
        {
          key: `process:${turn.index}`,
          kind: 'turn-process',
          anchorSeq: (firstChild?.anchorSeq ?? finalAssistant.anchorSeq) - 5,
          location: { kind: 'turn', turn: turnLoc },
        },
        {
          children: turn.processChildren.map((node) => node.key),
          messageCount: turn.processChildren.filter((node) => node.kind === 'assistant-step').length,
          toolCallCount: turn.processChildren.filter((node) => node.kind === 'tool-call').length,
          reasoningCount: turn.processChildren.filter((node) => node.kind === 'reasoning').length,
          agents: agentsOf(turn.processChildren),
          subagentCount: 0,
          foldable: true,
          hasContent: true,
          open: false,
          status: 'closed',
          durationMs: turnDuration(turn, now),
          turn: turn.index,
          controlAnchorSeq: (firstChild?.anchorSeq ?? finalAssistant.anchorSeq) - 5,
          processStartSeq: firstChild?.anchorSeq ?? finalAssistant.anchorSeq,
          answerAnchorSeq: finalAssistant.anchorSeq,
          answerStep: finalAssistant.location?.step?.step ?? null,
          inlineReasoning: turn.processChildren.some((node) => node.kind === 'reasoning'),
        },
      )
      nodes[processNode.key] = processNode
      turn.processNode = processNode
      turnKeys.get(turn.index)?.push(processNode.key)
      turn.topNodes = [userNode, processNode, finalAssistant, ...afterAnswer].filter(Boolean)
    } else if (status === 'open') {
      // 照 DSH Desktop 默认的 standard 模式：运行中的「工具/思考」按连续的 step 收成
      // 一个可展开的 step group，默认收起；连 1 步也收，组头写当前活动 + 步数。
      // assistant 正文不并进组里（它是对用户说的话，不是过程），仍单独显示。
      const top = []
      let buffer = []
      let groupIndex = 0
      turn.processNodes = []
      const flush = () => {
        if (!buffer.length) return
        const children = buffer.slice()
        buffer = []
        const firstChild = children[0]
        const hasReasoning = children.some((node) => node.kind === 'reasoning')
        // 组头只说"这一整块在跑"（Qoder 的执行块口径），步数/状态交给下面每一行
        const label = '正在执行中'
        const processNode = makeNode(
          {
            key: `process:${turn.index}:${groupIndex++}`,
            kind: 'turn-process',
            anchorSeq: firstChild.anchorSeq - 5,
            location: { kind: 'turn', turn: turnLoc },
          },
          {
            children: children.map((node) => node.key),
            messageCount: 0,
            toolCallCount: children.filter((node) => node.kind === 'tool-call').length,
            reasoningCount: children.filter((node) => node.kind === 'reasoning').length,
            agents: agentsOf(children),
            startAt: startAtOf(children),
            subagentCount: 0,
            foldable: true,
            hasContent: true,
            open: false,
            status: 'closed',
            live: true,
            label,
            durationMs: null,
            turn: turn.index,
            controlAnchorSeq: firstChild.anchorSeq - 5,
            processStartSeq: firstChild.anchorSeq,
            answerAnchorSeq: null,
            answerStep: null,
            inlineReasoning: hasReasoning,
          },
        )
        nodes[processNode.key] = processNode
        turn.processNodes.push(processNode)
        turn.processNode = processNode
        turnKeys.get(turn.index)?.push(processNode.key)
        top.push(processNode)
      }
      for (const node of content) {
        if (node.kind === 'tool-call' || node.kind === 'reasoning') {
          buffer.push(node)
        } else {
          flush()
          top.push(node)
        }
      }
      flush()
      turn.topNodes = [userNode, ...top].filter(Boolean)
    } else {
      turn.processNode = null
      turn.topNodes = [userNode, ...content].filter(Boolean)
    }

    // 以前这里给最后一轮挂一条"本轮交互 + 时长"的收尾行。
    // 2026-12-22 去掉：结尾该给的是结论，不是耗时 —— 轮次最后一条就是
    // 负责人收口时写的结论正文（后端那条 ⏱ 耗时消息也一并删了）。
    for (const node of turn.topNodes) {
      if (!order.includes(node.key)) order.push(node.key)
    }

    // navigation：DSH 的 Turn 导航项
    if (userNode) {
      navItems.push({
        turn: turn.index,
        anchorKey: userNode.key,
        prompt: String(userNode.text || '').slice(0, 120),
        response: String(finalAssistant?.text || '').slice(0, 120),
      })
    }
  })

  // ── 5) 计划草稿 / 流式消息 / 运行中（都在时间线尾部）──
  const lastTurn = turns[turns.length - 1] || null
  const lastTurnLoc = lastTurn?.location ?? { kind: 'turn', turn: 0, status: busy ? 'open' : 'closed', steps: [] }
  const lastStep = lastTurn?.steps?.size
    ? [...lastTurn.steps.values()][lastTurn.steps.size - 1]
    : stepLocation(lastTurnLoc, 0, lastTurn?.startAt ?? null, lastTurn?.startSeq ?? 0)

  const pushTail = (node) => {
    nodes[node.key] = node
    order.push(node.key)
    if (lastTurn) {
      lastTurn.topNodes.push(node)
      turnKeys.get(lastTurn.index)?.push(node.key)
      const loc = node.location
      if (loc?.kind === 'step') {
        const key = `${lastTurn.index}:${loc.step.step}`
        if (!stepKeys.has(key)) stepKeys.set(key, [])
        stepKeys.get(key).push(node.key)
      }
    }
  }

  // 最后一轮有任务单：成员实时正文写进任务行，底部不再另起「成员执行卡 / 正在调用工具」
  const sheetAtTail = Boolean(lastTurn?.roundNode)
  const sheetOwners = new Set(
    (lastTurn?.roundNode?.round?.tasks || []).map((task) => String(task.who || '')).filter(Boolean),
  )

  const live = Array.isArray(options.liveStreams) ? options.liveStreams : []
  for (const item of live) {
    const text = String(item?.text || '')
    if (!text.trim()) continue
    // 任务单里的成员：正文已经写在任务行上，尾部再起一个气泡就是同一件事说两遍
    if (sheetAtTail && sheetOwners.has(String(item.name || ''))) continue
    pushTail(
      makeNode(
        {
          key: `assistant:live:${item.name}`,
          kind: 'assistant-step',
          anchorSeq: (anchor += STEP_ANCHOR_GAP),
          location: { kind: 'step', turn: lastTurnLoc, step: lastStep },
        },
        {
          message: null,
          author: String(item.name || ''),
          text,
          time: '',
          streaming: true,
          at: now,
        },
      ),
    )
  }

  let runningStartTime = null
  let runningAgents = []
  if (busy) {
    const runningSteps = steps.filter((step) => step.ok === null)
    const starts = [...runningSteps, ...steps]
      .map((step) => Number(step.startedAt || 0))
      .filter((n) => n > 0)
    if (runningSteps[0]?.startedAt) runningStartTime = Number(runningSteps[0].startedAt)
    else if (starts.length) runningStartTime = Math.min(...starts)
    else if (lastTurn?.startAt) runningStartTime = Math.min(lastTurn.startAt, now)
    else runningStartTime = now
    // 新会话/新消息之前的旧工具步骤不能把计时起点拉回上一轮
    if (lastTurn?.startAt) {
      runningStartTime = Math.min(now, Math.max(Number(lastTurn.startAt), Number(runningStartTime)))
    }

    runningAgents = (Array.isArray(thread?.activity) ? thread.activity : [])
      .map((a) => String(a.agent || ''))
      .filter(Boolean)
    // Qoder 的执行块模板：组头写「正在执行中 · 计时」，底部再挂一行「思考中… / 正在调用工具…」——
    // 一个说的是整块日志，一个说的是此刻在干什么，不算重复。
    const label = runningSteps.length
      ? '正在调用工具…'
      : '思考中…'
    const runningStep = lastStep
    // 任务单已经在说「谁在跑」了，底部那行不再重复
    if (!sheetAtTail) pushTail(
      makeNode(
        {
          key: 'running',
          kind: 'running',
          anchorSeq: (anchor += STEP_ANCHOR_GAP),
          location: { kind: 'step', turn: lastTurnLoc, step: runningStep },
        },
        {
          startTime: runningStartTime,
          label,
          agents: [...new Set(runningAgents)],
          activity: Array.isArray(thread?.activity) ? thread.activity : [],
        },
      ),
    )
  }

  // ── 6) 快照（DSH 同名结构 + 本仓库渲染器兼容字段）──
  const locationTurn = new Map()
  const locationStep = new Map()
  for (const turn of turns) {
    const keys = (turnKeys.get(turn.index) || [])
      .slice()
      .sort((left, right) => (nodes[left]?.anchorSeq ?? 0) - (nodes[right]?.anchorSeq ?? 0))
    locationTurn.set(turn.index, keys)
  }
  for (const [key, keys] of stepKeys) {
    const [turnIndex, stepIndex] = key.split(':').map(Number)
    if (!locationStep.has(turnIndex)) locationStep.set(turnIndex, new Map())
    locationStep.get(turnIndex).set(stepIndex, keys)
  }

  const turn = lastTurn
    ? {
        turn: lastTurn.index,
        id: `turn:${lastTurn.index}`,
        status: lastTurn.location.status,
        start: lastTurn.startAt === null ? undefined : { seq: lastTurn.startSeq, time: lastTurn.startAt },
        end: lastTurn.location.end,
        steps: lastTurn.location.steps,
      }
    : null

  const lastProcess = lastTurn?.processNode || null
  const turnProcess = {
    turn: lastTurn?.index ?? -1,
    foldable: true,
    open: lastTurn?.location?.status === 'open',
    hasContent: Boolean(lastProcess),
    messageCount: lastProcess?.messageCount ?? 0,
    toolCallCount: lastProcess?.toolCallCount ?? 0,
    subagentCount: 0,
    controlAnchorSeq: lastProcess?.controlAnchorSeq ?? null,
    processStartSeq: lastProcess?.processStartSeq ?? null,
    answerAnchorSeq: lastProcess?.answerAnchorSeq ?? lastTurn?.finalAssistant?.anchorSeq ?? null,
    answerStep: lastProcess?.answerStep ?? null,
    inlineReasoning: Boolean(lastProcess?.inlineReasoning),
  }

  return {
    thread,
    // DSH ChatSnapshot 的形状
    order,
    nodes,
    locations: {
      getTurn: (turnIndex) => locationTurn.get(Number(turnIndex)) || [],
      getStep: (turnIndex, stepIndex) =>
        locationStep.get(Number(turnIndex))?.get(Number(stepIndex)) || [],
    },
    navigation: {
      items: () => navItems.slice(),
    },
    timeline: {
      turns: turns.map((item) => ({
        turn: item.index,
        status: item.location.status,
        start: item.location.start,
        end: item.location.end,
        steps: item.location.steps,
      })),
    },
    // 本仓库渲染器兼容字段
    entries: order.map((key) => ({ kind: 'node', key })),
    turns,
    turn,
    turnProcess,
    running: busy,
    runningStartTime,
    runningAgents,
    counts: {
      messages: messages.length,
      steps: steps.length,
      reasoning: reasoningRows.length,
      questions: questionRows.length,
    },
  }
}

function turnDuration(turn, now) {
  const starts = (turn.loose || [])
    .filter((item) => item.type === 'step')
    .map((item) => Number(item.step?.startedAt || 0))
    .filter((n) => n > 0)
  const turnStart = Number(turn.startAt || 0) || null
  const start = starts.length ? Math.min(...starts) : turnStart
  if (!start) return null
  const end =
    Number(turn.endAt || 0) ||
    (turn.location?.status === 'open' ? now : starts.length ? Math.max(...starts) : null)
  if (!end || end < start) return null
  return Math.max(SECOND, end - start)
}
