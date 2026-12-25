/**
 * AI 输出内容新方案 · 纯计算层（2026-12-08）
 *
 * 「任务与产出是主角，事件只是索引」：
 *
 *   轮次 Round（一次用户诉求）
 *   └── 任务 Task（谁在做 / 状态 / 依赖）
 *       ├── 产出 Deliverable（文件清单 · 验收结果 · 失败原因）
 *       └── 事件 Event（调派 / 换人 / 交付）← 2026-12-25 起界面不再单独画协同轨，数据仍算给实时面板与守卫
 *
 * 这个文件**没有任何 React / DOM 依赖**：只吃 `thread.steps` / `thread.tickets` /
 * `thread.members`，吐纯数据。渲染在 `components/output/RoundSheet.jsx`，样式在 `output.css`，
 * 守卫在 `verify-output-model.mjs`。
 *
 * 写死的口径（守卫逐条守）：
 *   · 多 agent 轮次 = distinct agent ≥ 2 **或** 工单 ≥ 2 **或** 出现
 *     delegate / delegate_result / task_reassign。
 *     判定**只看 agent 与工单，不看工具条数** —— 否则「一个 agent 调了 10 次工具」
 *     会被误判成多 agent。
 *   · 模型占用 = 各步骤执行区间的**并集**（不是累加），否则并行会被算成串行。
 *     空闲 = 墙钟 − 占用；峰值并发 = 区间最大重叠数。
 *   · delegate / delegate_result / task_reassign 三类步骤后端**不写 startedAt**，
 *     区间只能用 `[ts - ms, ts]` 反推；ts 只有 HH:MM:SS，跨午夜按「比现在还晚 → 昨天」进位。
 */

// 工具名 → 人话（checkpoint 那句「最后在做什么」用；与工作流程面板同一份映射，不另抄）
import { STEP_ACT, TOOL_LABEL, stepHumanLabel } from './constants.js'

const SECOND = 1000
const DAY = 24 * 60 * 60 * SECOND

/** 出现即视为多 agent 轮次的步骤名 */
const MULTI_STEP_NAMES = new Set(['delegate', 'delegate_result', 'task_reassign'])
/** 会产出文件的工具 */
const WRITE_TOOL = /write|edit|patch|replace|apply|create/
/** 能当「验收命令」的工具 */
const BASH_TOOL = /pwsh|powershell|bash|shell|exec|terminal|run|cmd/
/**
 * 验收语义：命令里必须真的在"验"东西。
 * 只认"最后一条命令类步骤"会把 `Get-ChildItem -Recurse` 也算成验收（实测踩过）。
 */
const VERIFY_CMD = /(^|[\s/\\"'=])(test|tests|spec|verify|check|lint|typecheck|tsc|build|pytest|jest|vitest|mvn|gradle)(\s|$)/i
/** 主动中止 / 被打断的痕迹 */
const ABORT_HINT = /终止|中断|取消|abort|cancel/i

/** 任务状态 → 界面文案 */
const STATE_LABEL = {
  running: '进行中',
  done: '有产物',
  pending: '待验收',
  failed: '未完成',
  blocked: '被阻塞',
  reassigned: '已换人',
  empty: '未完成',
}

/**
 * 任务状态 → 单字符符号（2026-12-21 V3；2026-12-25 任务单）
 *
 * 状态词在 components/output/RoundSheet.jsx（已交回 / 未验收 / 验收未过…），这里只管符号：
 *   · 已交回和未验收都是 ✓（交回来了，只是还没人验收）
 *   · 失败用 ✕、等别人用 –，和「进行中 ▸」一眼能分开
 * 不用彩色药丸 —— 用户明确反感「AI 感」的胶囊；符号 + 词就够。
 */
export const STATE_SYMBOL = {
  running: '▸',
  done: '✓',
  pending: '✓',
  failed: '✕',
  blocked: '–',
  reassigned: '↻',
  empty: '·',
}

/** 轮次状态 → 界面文案 */
const ROUND_LABEL = {
  running: '进行中',
  closed: '已收口',
  failed: '有失败',
}

/** 工单里的 deliverable / touchPaths 可能是数组，也可能是 JSON 字符串 */
export function arrOf(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/** `tk:<工单id>:<工单号>` → { id, no }；不是这个格式返回 null */
export function parseTicketRef(detail) {
  const matched = /^tk:([^:]*):(\d+)$/.exec(String(detail ?? '').trim())
  if (!matched) return null
  return { id: matched[1], no: Number(matched[2]) || 0 }
}

/** 步骤的语义分类：结构化 kind 优先，老数据按 name 推 */
function stepKindOf(step) {
  const declared = String(step?.kind || '').trim()
  if (declared === 'dispatch' || declared === 'deliver' || declared === 'reassign' || declared === 'tool') {
    return declared
  }
  const name = String(step?.name || '')
  if (name === 'delegate') return 'dispatch'
  if (name === 'delegate_result') return 'deliver'
  if (name === 'task_reassign') return 'reassign'
  return 'tool'
}

/** 承接人：结构化 model 优先，否则从 label 字符串里解析（老数据只有字符串） */
function counterpartyOf(step) {
  const model = String(step?.model || '').trim()
  if (model) return model
  const label = String(step?.label || '')
  const matched = /(?:调派|换人)\s*→\s*(.+)$|交付\s*←\s*(.+)$/.exec(label)
  if (!matched) return ''
  return String(matched[1] || matched[2] || '').trim()
}

/** 换人步骤 → { taskId, from, to }；不是换人返回 null */
function reassignOf(step) {
  if (stepKindOf(step) !== 'reassign') return null
  const raw = String(step?.target || '').trim()
  const matched = /^(\S+)\s+(.+?)\s*→\s*(.+)$/.exec(raw)
  return {
    taskId: String(step?.taskId || '').trim() || (matched ? matched[1] : ''),
    from: String(step?.from || '').trim() || (matched ? String(matched[2]).trim() : ''),
    to: counterpartyOf(step) || (matched ? String(matched[3]).trim() : ''),
  }
}

/** "HH:MM(:SS)" / ISO / 数字 → epoch ms；解析不出返回 null */
function clockAt(value, now) {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)
  if (raw.includes('T')) {
    const parsed = Date.parse(raw)
    return Number.isNaN(parsed) ? null : parsed
  }
  const matched = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw)
  if (!matched) return null
  const seconds = Number(matched[1]) * 3600 + Number(matched[2]) * 60 + Number(matched[3] ?? 0)
  const base = new Date(now)
  const dayStart = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, 0, 0, 0).getTime()
  let at = dayStart + seconds * SECOND
  // ts 只有时分秒：比"现在"还晚的钟点只可能是昨天
  if (at > now + 60 * SECOND) at -= DAY
  return at
}

/**
 * 一条步骤占用的时间区间。
 * 有 startedAt 就用它；没有（delegate / delegate_result / task_reassign）就用 `[ts - ms, ts]` 反推。
 * 运行中的步骤右端拉到 now。
 */
export function stepInterval(step, now = Date.now()) {
  const ms = Math.max(0, Number(step?.ms || 0) || 0)
  const running = step?.ok === null || step?.ok === undefined
  const startedAt = Number(step?.startedAt || 0) || 0
  let start
  let end
  if (startedAt > 0) {
    start = startedAt
    end = running ? Math.max(startedAt + ms, now) : startedAt + ms
  } else {
    const at = clockAt(step?.ts, now)
    if (at === null) return null
    start = at - ms
    end = running ? Math.max(at, now) : at
  }
  if (end < start) end = start
  return { start, end, running }
}

/** 归一化步骤也算一种区间来源（buildRound 内部用） */
function spanOf(step, now) {
  if (Number.isFinite(step?.start) && Number.isFinite(step?.end)) {
    return { start: step.start, end: step.end, running: Boolean(step.running) }
  }
  return stepInterval(step, now)
}

/**
 * 三段条：墙钟 / 模型占用 / 空闲 + 峰值并发。
 *
 * 模型占用是**并集**：5 个 agent 各跑 60s 完全重叠 → 占用 60s、峰值 5，
 * 而不是 300s（累加会把并行误判成串行）。
 */
export function concurrencyStrip(steps, now = Date.now()) {
  const list = Array.isArray(steps) ? steps : []
  const spans = []
  for (const step of list) {
    const span = spanOf(step, now)
    // 零长度区间（delegate 这类 ms=0 的记账步骤）不占模型时间，也不参与并发
    if (!span || span.end <= span.start) continue
    spans.push(span)
  }
  if (!spans.length) return { wallMs: 0, busyMs: 0, idleMs: 0, peak: 0, spans: [] }

  const start = Math.min(...spans.map((span) => span.start))
  const end = Math.max(...spans.map((span) => span.end))

  const sorted = spans.slice().sort((a, b) => a.start - b.start || a.end - b.end)
  let busyMs = 0
  let curStart = sorted[0].start
  let curEnd = sorted[0].end
  for (const span of sorted.slice(1)) {
    if (span.start <= curEnd) {
      if (span.end > curEnd) curEnd = span.end
      continue
    }
    busyMs += curEnd - curStart
    curStart = span.start
    curEnd = span.end
  }
  busyMs += curEnd - curStart

  // 峰值并发：扫描线。同一瞬间先出后进，首尾相接的两个区间不算重叠。
  const events = []
  for (const span of spans) {
    events.push([span.start, 1])
    events.push([span.end, -1])
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let depth = 0
  let peak = 0
  for (const [, delta] of events) {
    depth += delta
    if (depth > peak) peak = depth
  }

  const wallMs = Math.max(0, end - start)
  return { wallMs, busyMs, idleMs: Math.max(0, wallMs - busyMs), peak, spans }
}

/**
 * 这一轮是不是「多 agent 轮次」。
 * 满足任一即启用新方案：distinct agent ≥ 2 / 工单 ≥ 2 / 出现协同步骤。
 */
export function isMultiAgentRound({ steps, tickets } = {}) {
  const list = Array.isArray(steps) ? steps.filter(Boolean) : []
  for (const step of list) {
    if (MULTI_STEP_NAMES.has(String(step?.name || ''))) return true
  }
  const names = new Set()
  for (const step of list) {
    const agent = String(step?.agent || '').trim()
    if (agent) names.add(agent)
    const to = counterpartyOf(step)
    if (to) names.add(to)
  }
  if (names.size >= 2) return true
  const rows = Array.isArray(tickets) ? tickets.filter(Boolean) : []
  return rows.length >= 2
}

/** JSON 字符串值里那几个转义（路径里最多见 \\ 和 \"） */
function unescapeJsonish(text) {
  return String(text).replace(/\\(["\\/bfnrt])/g, '$1')
}

/**
 * 从 target / args 里挑出真正有用的那个字段（路径 / 命令 / 查询）。
 *
 * 后端把工具参数截断到 160 字，CLI 步骤的 target 常常是**半截 JSON**（实测 write_file / edit 都断在中间），
 * 严格解析一定失败。所以给两档：
 *   · 默认（宽松）：解析不了就按已知字段名正则捞一个出来 —— checkpoint 摘要要的就是那个路径；
 *   · strict（严格）：解析不出就当没有 —— 产物清单宁可少列一个，也不要把半截 JSON 当成路径写进去。
 */
function pickTarget(raw, { strict = false } = {}) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (!text.startsWith('{')) return text
  try {
    const obj = JSON.parse(text)
    const picked =
      obj.path || obj.file || obj.file_path || obj.command || obj.cmd || obj.query || obj.pattern || obj.url || ''
    return picked ? String(picked) : ''
  } catch {
    if (strict) return ''
    const hit = /"(path|file|file_path|command|cmd|query|pattern|url)"\s*:\s*"([^"]{1,400})"/.exec(text)
    return hit ? unescapeJsonish(hit[2]) : ''
  }
}

/**
 * 思考步：CLI 成员的 `cli:<模型>:thinking`（还有裸的 `thinking`）。
 * 它不是「做了什么」，checkpoint 摘要要跳过它，才落得到真正动过的那个文件上。
 */
const THINKING_STEP = /(^|:)thinking$/i
function isThinkingStep(row) {
  return THINKING_STEP.test(String(row?.name || ''))
}

/**
 * 账本 output 的第一行是**合成摘要**（"✅ 标题｜产物 N 个：…"），第二行起才是成员自己的话。
 * 行上那句只取成员原话 —— 标题已经在行首了，重复一遍没意义。
 */
function memberLine(output) {
  const lines = String(output || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const own = lines.find((line) => !line.includes('｜产物'))
  const picked = own || lines[0] || ''
  return picked.length > 120 ? `${picked.slice(0, 120)}…` : picked
}

/** Observation 预览：工具结果的第一行（失败时最有用 —— 往往就是错误信息） */
function observationOf(row) {
  const text = String(row?.tail || '').trim()
  if (!text) return ''
  const first = text.split('\n').map((line) => line.trim()).find(Boolean) || ''
  return first.length > 120 ? `${first.slice(0, 120)}…` : first
}

/**
 * 工具步的人话动作。
 * 顺序：STEP_ACT（写文件 / 读文件…）→ TOOL_LABEL → CLI 那套「剥前缀 + 查表」。
 * 只认表里自己有的键：工具名撞上 Object 原型成员（constructor / toString…）时不能把函数当动作渲染。
 */
function humanActionOf(row) {
  const name = String(row?.name || '')
  if (Object.prototype.hasOwnProperty.call(STEP_ACT, name)) return STEP_ACT[name]
  if (Object.prototype.hasOwnProperty.call(TOOL_LABEL, name)) return TOOL_LABEL[name]
  // CLI 步骤的 name 是 `cli:<模型>:<工具>`，末段才是工具名（edit → 改文件）
  const tool = name.split(':').pop()
  if (Object.prototype.hasOwnProperty.call(STEP_ACT, tool)) return STEP_ACT[tool]
  const human = stepHumanLabel(row?.label, name)
  if (human) return human
  return name || '动作'
}

/** 行数增减（后端目前不写，字段在就显示，不在就不显示） */
function lineDelta(step) {
  const diff = step?.diff
  if (!diff || typeof diff !== 'object') return { added: null, removed: null }
  const added = Number(diff.added ?? diff.insertions)
  const removed = Number(diff.removed ?? diff.deletions)
  return {
    added: Number.isFinite(added) ? added : null,
    removed: Number.isFinite(removed) ? removed : null,
  }
}

/** 一条步骤写出的文件（只认写类工具）—— 团队实时面板的「成员产物」也用它 */
export function filesOfStep(step) {
  const name = String(step?.name || '').toLowerCase()
  if (!WRITE_TOOL.test(name)) return []
  // 严格版：target 是半截 JSON 时宁可不算 —— 清单里塞一条猜出来的路径比少列一条更糟
  const path = pickTarget(step?.target || step?.args, { strict: true })
  if (!path) return []
  return [{ path, ...lineDelta(step) }]
}

/** 原始 step → 归一化行（后续所有计算都吃这个形状） */
function normalizeStep(step, index, now) {
  const kind = stepKindOf(step)
  const span = stepInterval(step, now)
  const reassign = reassignOf(step)
  const ref = parseTicketRef(step?.detail)
  const running = step?.ok === null || step?.ok === undefined
  const name = String(step?.name || '')
  return {
    index,
    kind,
    name,
    label: String(step?.label || ''),
    agent: String(step?.agent || '').trim(),
    to: counterpartyOf(step),
    from: reassign ? reassign.from : String(step?.agent || '').trim(),
    taskId: String(step?.taskId || ref?.id || reassign?.taskId || ''),
    ticketNo: Number(step?.ticketNo ?? ref?.no ?? 0) || 0,
    title: String(step?.fullTarget || step?.target || ''),
    target: String(step?.target || ''),
    command: kind === 'tool' && BASH_TOOL.test(name.toLowerCase()) ? pickTarget(step?.target || step?.args) : '',
    args: String(step?.args || ''),
    tail: String(step?.tail || ''),
    detail: String(step?.detail || ''),
    ok: running ? null : Boolean(step?.ok),
    running,
    ms: Math.max(0, Number(step?.ms || 0) || 0),
    at: span?.start ?? clockAt(step?.ts, now) ?? now,
    start: span?.start ?? null,
    end: span?.end ?? null,
    files: filesOfStep(step),
  }
}

/**
 * 一个任务桶的负责人。
 * 换人步骤排在最前：工单 assignee 可能还没同步过来，但"谁在干"以最后一次换人为准。
 */
function ownerOfRows(rows, ticket) {
  const reassign = [...rows].reverse().find((row) => row.kind === 'reassign')
  if (reassign?.to) return reassign.to
  const fromTicket = String(ticket?.assignee || '').trim()
  if (fromTicket) return fromTicket
  const deliver = rows.find((row) => row.kind === 'deliver')
  if (deliver?.to) return deliver.to
  const dispatch = rows.find((row) => row.kind === 'dispatch')
  if (dispatch?.to) return dispatch.to
  return rows.find((row) => row.kind === 'tool')?.agent || ''
}

/** 一个任务桶 → 一张产出卡模型 */
function summarizeTask(bucket, memberByName, now, ledgerTask) {
  const rows = bucket.rows.slice().sort((a, b) => a.at - b.at || a.index - b.index)
  const ticket = bucket.ticket || null

  const who = ownerOfRows(rows, ticket)
  const member = memberByName.get(who) || null

  const dispatches = rows.filter((row) => row.kind === 'dispatch')
  const delivers = rows.filter((row) => row.kind === 'deliver')
  const reassigns = rows.filter((row) => row.kind === 'reassign')
  const deliver = delivers.length ? delivers[delivers.length - 1] : null

  // 产物清单：写类工具 + 工单声明的交付物 / 触碰路径
  const files = []
  const seen = new Set()
  const pushFile = (path, added = null, removed = null) => {
    const value = String(path || '').trim()
    if (!value || seen.has(value)) return
    seen.add(value)
    files.push({ path: value, added, removed })
  }
  for (const row of rows) {
    for (const file of row.files) pushFile(file.path, file.added, file.removed)
  }
  for (const path of arrOf(ticket?.deliverable)) pushFile(path)
  for (const path of arrOf(ticket?.touchPaths)) pushFile(path)

  // 验收：任务里最后一条**真有验收语义**的命令（没有就是"未验收"，不硬凑）
  const bashRows = rows.filter((row) => row.kind === 'tool' && row.command && VERIFY_CMD.test(row.command))
  const verifyRow = bashRows.length ? bashRows[bashRows.length - 1] : null
  const verify = verifyRow
    ? {
        command: verifyRow.command,
        ok: verifyRow.ok,
        // 失败时整段给，不截断（截断规则只在 UI 折叠区里生效）
        output: verifyRow.tail || verifyRow.detail || '',
      }
    : null

  const running = rows.some((row) => row.running)
  const aborted = rows.some((row) => ABORT_HINT.test(row.detail))
  const settled = Boolean(deliver && deliver.ok === true)
  const strip = concurrencyStrip(rows, now)

  // checkpoint（V3）：这个任务「交回了什么 / 最后在做什么」——
  // 交回优先（那才是 agent 的"回答"，以前被 EventRail 直接丢掉），没交回就看最后一个**动手**的工具步。
  // 思考步不算「做了什么」：它只是过程里的一句自言自语，跳过它才能落到真正改过的那个文件上。
  const lastTool = rows.filter((row) => row.kind === 'tool' && !isThinkingStep(row)).pop() || null
  // 交回有两个来源：DSH 的 delegate_result（编排者转述），以及**账本里成员自己的收口**
  // （ledger.output —— CLI 成员的原话不进聊天消息，只落在这本账上；与 agent-workbench 同一个口径）。
  const ledgerOutput = String(ledgerTask?.output || '').trim()
  const handed = deliver
    ? { detail: String(deliver.target || '').trim(), full: String(deliver.title || '') }
    : ledgerOutput
      ? { detail: memberLine(ledgerOutput), full: ledgerOutput }
      : null
  const last = handed
    ? { kind: 'deliver', action: '交回', detail: handed.detail, full: handed.full }
    : lastTool
      ? {
          kind: 'tool',
          action: humanActionOf(lastTool),
          detail: pickTarget(lastTool.target || ''),
          full: '',
          ok: lastTool.ok,
          // Observation：这一步工具看到了什么（CLI 的 tool_result 现在会落进 step.tail）
          observe: observationOf(lastTool),
          observeFull: String(lastTool.tail || '').slice(-1000),
        }
      : null

  let state
  if (running) state = 'running'
  else if (reassigns.length && !settled) state = 'reassigned'
  else if (deliver && deliver.ok === false) state = 'failed'
  else if (verify && verify.ok === false) state = 'failed'
  else if (settled) state = verify && verify.ok === true ? 'done' : 'pending'
  else if (files.length) state = 'pending'
  else state = 'empty'

  let reason = ''
  if (state === 'reassigned') reason = `连续失败 ${reassigns.length} 次`
  else if (state === 'failed') {
    if (verify && verify.ok === false) reason = `验收未通过：${verify.command}`
    else if (deliver && deliver.ok === false) reason = '交付失败'
    else reason = '执行失败'
  } else if (state === 'empty') reason = aborted ? '主动中止' : '没有产出任何文件'
  else if (aborted && state !== 'done') reason = '主动中止'

  return {
    key: bucket.key,
    id: bucket.key.startsWith('t:') ? bucket.key.slice(2) : who,
    taskKey: String(ticket?.taskKey || ''),
    ticketNo: Number(ticket?.no ?? rows.find((row) => row.ticketNo)?.ticketNo ?? 0) || 0,
    // 标题只有两个可信来源：工单标题 / 派活原文。
    // 交付回执是一大段正文，不能当标题；两者都没有 = 这个桶根本不是一个"任务"（见 buildRound）。
    title: String(ticket?.title || '').trim() || String(dispatches[0]?.title || '').trim(),
    who,
    role: String(member?.role || ''),
    avatar: String(member?.avatar || ''),
    color: String(member?.color || ''),
    state,
    stateLabel: STATE_LABEL[state] || state,
    settled,
    files,
    verify,
    reason,
    last,
    attempts: reassigns.length + 1,
    deps: arrOf(ticket?.deps).map(String),
    blockedBy: [],
    blockers: [],
    ms: strip.busyMs,
    wallMs: strip.wallMs,
    at: rows.length ? rows[0].at : now,
    stepCount: rows.length,
    raw: rows.map((row) => row.index),
  }
}

/** 挡路的那个任务怎么称呼：优先「#工单号 标题」，都没有就退回原始依赖键 */
const BLOCKER_TITLE_LIMIT = 14

function blockerLabel(other, dep) {
  if (!other) return String(dep)
  const no = Number(other.ticketNo || 0)
  const raw = String(other.title || '').trim()
  // 任务标题动辄几十个字，整句塞进"被 X 阻塞"会把原因撑成四五行
  const title = raw.length > BLOCKER_TITLE_LIMIT ? `${raw.slice(0, BLOCKER_TITLE_LIMIT)}…` : raw
  if (no && title) return `#${no} ${title}`
  return title || String(dep)
}

/** 依赖没交出活 → 标成"被阻塞"，并写清被谁挡住 */
function applyBlocks(tasks) {
  const byTaskKey = new Map()
  const byId = new Map()
  for (const task of tasks) {
    byId.set(task.id, task)
    if (task.taskKey) byTaskKey.set(task.taskKey, task)
  }
  for (const task of tasks) {
    const blockedBy = []
    const blockers = []
    for (const dep of task.deps) {
      const other = byTaskKey.get(dep) || byId.get(dep)
      // 依赖不在这一轮里 → 不凭空判阻塞
      if (!other) continue
      if (other.settled) continue
      blockedBy.push(dep)
      blockers.push({
        key: String(dep),
        id: other.id,
        no: Number(other.ticketNo || 0),
        title: String(other.title || ''),
        label: blockerLabel(other, dep),
      })
    }
    task.blockedBy = blockedBy
    task.blockers = blockers
    if (blockedBy.length && task.state !== 'running') {
      task.state = 'blocked'
      task.stateLabel = STATE_LABEL.blocked
      task.reason = `被 ${blockers.map((blocker) => blocker.label).join('、')} 阻塞`
    }
  }
}

/**
 * 单张产出卡。
 * @param {object} step 一条交付步骤（或任意步骤）
 * @param {object} [options] `{ steps, ticket, members, blockedBy, now }`
 */
export function buildDeliverable(step, options = {}) {
  const now = Number(options.now) || Date.now()
  const memberByName = new Map()
  for (const member of Array.isArray(options.members) ? options.members : []) {
    if (member?.name) memberByName.set(String(member.name), member)
  }
  const rows = [step, ...(Array.isArray(options.steps) ? options.steps : [])]
    .filter(Boolean)
    .map((item, index) => normalizeStep(item, index, now))
  const task = summarizeTask({ key: 'single', rows, ticket: options.ticket || null }, memberByName, now)
  const blockedBy = Array.isArray(options.blockedBy) ? options.blockedBy.map(String) : []
  task.blockedBy = blockedBy
  task.blockers = blockedBy.map((dep) => ({ key: dep, id: '', no: 0, title: '', label: dep }))
  if (blockedBy.length && task.state !== 'running') {
    task.state = 'blocked'
    task.stateLabel = STATE_LABEL.blocked
    task.reason = `被 ${blockedBy.join('、')} 阻塞`
  }
  return task
}

/**
 * 一轮 → `{ goal, status, statusLabel, agents, tasks, events, totals }`
 *
 * 归组规则：
 *   1. 带工单坐标的步骤（`tk:<id>:<no>` 或结构化 taskId）按工单归到一个任务；
 *   2. 没有坐标的工具步骤先按执行它的 agent 归桶；
 *   3. 这个 agent 在本轮**只**负责一个工单任务 → 并进去；否则各自成任务
 *      （不猜：宁可多一张卡，也不要把两个任务的产物混在一起）。
 */
export function buildRound({ steps, tickets, members, ledger, now, goal = '' } = {}) {
  const at = Number(now) || Date.now()
  const rows = (Array.isArray(steps) ? steps : [])
    .filter(Boolean)
    .map((step, index) => normalizeStep(step, index, at))
  const ticketRows = (Array.isArray(tickets) ? tickets : []).filter(Boolean)
  const memberByName = new Map()
  for (const member of Array.isArray(members) ? members : []) {
    if (member?.name) memberByName.set(String(member.name), member)
  }

  // 换人步骤带的是**计划任务号**（t1/t2），派活/交付带的是**工单行 id**：统一成工单行 id
  const idByTaskKey = new Map()
  for (const ticket of ticketRows) {
    const taskKey = String(ticket?.taskKey || '').trim()
    if (taskKey) idByTaskKey.set(taskKey, String(ticket?.id || ''))
  }
  const resolveTicketId = (raw) => {
    const id = String(raw || '').trim()
    if (!id) return ''
    return idByTaskKey.get(id) || id
  }

  // 账本（run ledger）：每个任务一条记录，带 ticketId 和成员的收口原文。
  // 成员的原话不进聊天消息（只落在这本账上），所以这里是「交回」的唯一可靠来源。
  const ledgerByTicket = new Map()
  for (const item of Array.isArray(ledger?.tasks) ? ledger.tasks : []) {
    const id = String(item?.ticketId || '').trim()
    if (id) ledgerByTicket.set(id, item)
  }

  const buckets = new Map()
  const bucketFor = (key) => {
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { key, rows: [], ticket: null }
      buckets.set(key, bucket)
    }
    return bucket
  }
  for (const row of rows) {
    row.taskId = resolveTicketId(row.taskId)
    const owner = row.kind === 'tool' ? row.agent : row.to || row.agent
    const key = row.taskId ? `t:${row.taskId}` : `a:${owner || '未知'}`
    bucketFor(key).rows.push(row)
  }
  // 工单本身也算一个任务（哪怕一个步骤都没落）
  for (const ticket of ticketRows) {
    bucketFor(`t:${String(ticket?.id || '')}`).ticket = ticket
  }

  // 无坐标的工具桶 → 唯一归属的工单任务
  const bucketsByOwner = new Map()
  for (const bucket of buckets.values()) {
    if (!bucket.key.startsWith('t:')) continue
    const owner = ownerOfRows(bucket.rows, bucket.ticket)
    if (!owner) continue
    if (!bucketsByOwner.has(owner)) bucketsByOwner.set(owner, [])
    bucketsByOwner.get(owner).push(bucket)
  }
  for (const bucket of [...buckets.values()]) {
    if (bucket.key.startsWith('t:')) continue
    const targets = bucketsByOwner.get(bucket.key.slice(2)) || []
    if (targets.length !== 1) continue
    targets[0].rows.push(...bucket.rows)
    buckets.delete(bucket.key)
  }

  const allTasks = [...buckets.values()].map((bucket) =>
    summarizeTask(bucket, memberByName, at, ledgerByTicket.get(String(bucket.ticket?.id || ''))),
  )
  allTasks.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))
  applyBlocks(allTasks)
  // 没有标题的桶不是一个"任务"：它只是"某个 agent 在这一轮里调了些工具"。
  // 硬造一张「（无标题任务）」的卡会把一屏日志挂在错误的位置上（实测踩过），
  // 所以直接不画 —— 全部都没有标题时调用方会退回原 DSH 行。
  const tasks = allTasks.filter((task) => task.title)

  // 事件轨：调派 / 交付 / 换人 降级成脚注
  const events = []
  for (const row of rows) {
    if (row.kind === 'dispatch') {
      events.push({
        key: `ev:${row.index}`,
        kind: 'dispatch',
        at: row.at,
        from: row.agent,
        to: row.to,
        taskId: row.taskId,
        text: row.title,
        attempt: 1,
      })
    } else if (row.kind === 'deliver') {
      events.push({
        key: `ev:${row.index}`,
        kind: 'deliver',
        at: row.at,
        from: row.to,
        to: row.agent,
        taskId: row.taskId,
        ok: row.ok,
        text: row.title,
        attempt: 1,
      })
    } else if (row.kind === 'reassign') {
      events.push({
        key: `ev:${row.index}`,
        kind: 'reassign',
        at: row.at,
        from: row.from,
        to: row.to,
        taskId: row.taskId,
        text: '',
        attempt: 1,
      })
    }
  }
  // 换人事件补上"第几次尝试"
  const attemptsByTask = new Map(allTasks.map((task) => [task.id, task.attempts]))
  const visibleIds = new Set(tasks.map((task) => task.id))
  for (const event of events) {
    if (event.kind === 'reassign') event.attempt = attemptsByTask.get(event.taskId) ?? 2
  }
  // 事件只跟着画出来的任务走：没有标题的桶不画卡，它的脚注也不该留在这里
  const rail = events.filter((event) => !event.taskId || visibleIds.has(event.taskId))
  rail.sort((a, b) => a.at - b.at)

  const agents = []
  const seen = new Set()
  for (const task of tasks) {
    if (!task.who || seen.has(task.who)) continue
    seen.add(task.who)
    const member = memberByName.get(task.who) || null
    const mine = tasks.filter((item) => item.who === task.who)
    agents.push({
      name: task.who,
      role: String(member?.role || ''),
      avatar: String(member?.avatar || ''),
      color: String(member?.color || ''),
      tasks: mine.length,
      state: mine.some((item) => item.state === 'running')
        ? 'running'
        : mine.some((item) => ['failed', 'blocked', 'reassigned', 'empty'].includes(item.state))
          ? 'failed'
          : 'done',
    })
  }

  const strip = concurrencyStrip(rows, at)
  const running = tasks.some((task) => task.state === 'running')
  const failed = tasks.filter((task) =>
    ['failed', 'blocked', 'reassigned', 'empty'].includes(task.state),
  ).length
  const status = running ? 'running' : failed ? 'failed' : 'closed'

  return {
    goal: String(goal || ''),
    status,
    statusLabel: ROUND_LABEL[status] || status,
    agents,
    tasks,
    events: rail,
    totals: {
      agents: agents.length,
      tasks: tasks.length,
      done: tasks.filter((task) => task.state === 'done').length,
      pending: tasks.filter((task) => task.state === 'pending').length,
      failed,
      running: tasks.filter((task) => task.state === 'running').length,
      wallMs: strip.wallMs,
      busyMs: strip.busyMs,
      idleMs: strip.idleMs,
      peak: strip.peak,
    },
  }
}
