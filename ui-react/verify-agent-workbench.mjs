/**
 * 多 agent 协同工作台校验（2026-12-08；同日按「浅色大屏」重排后更新）
 *
 * 守四件事：
 *   ① 纯计算（任务分桶 / 成员行 / 概览 / 状态判定 / 成员指标 / 队列 / 日志 / 图表 / 连线与时间线几何）
 *   ② 五块视图都在（顶部摘要 · Agent 列表 · 协同图 · 任务详情/Agent 信息 · 日志/队列/图表），且只读
 *   ③ 接线：main.jsx 引了 workbench.css、flow-board.jsx 真的渲染了工作台
 *   ④ 样式：需求指定的底色 / 连线灰 / 四个状态色 / 四个呼吸周期，且不做深色主题
 *
 * 用法：cd ui-react && node verify-agent-workbench.mjs
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AGENT_STATES,
  LOAD_LIMIT,
  RECENT_MS,
  TASK_BUCKETS,
  agentState,
  bucketBars,
  bucketCards,
  fmtTokens,
  kindBars,
  logRows,
  memberMetrics,
  memberRows,
  netPaths,
  overviewStats,
  queueCards,
  runSummary,
  timelineLayout,
  tokenBars,
} from './src/lib/workbench.js'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

/* ── ① 纯计算 ─────────────────────────────────────────────────────────── */

check('五个任务状态桶', TASK_BUCKETS.map((b) => b.k).join(',') === 'wait,run,pending,done,bad')
check('四个呼吸状态', Object.keys(AGENT_STATES).join(',') === 'idle,work,comm,alert')
check('呼吸周期 3s / 2s / 1s / 0.6s', ['3s', '2s', '1s', '0.6s'].every((p, i) => Object.values(AGENT_STATES)[i].period === p))

// 分桶判据通过 bucketCards 验（bucketOfCard 是内部函数，不对外导出）
const only = (card) => bucketCards(new Map([['X', [card]]]))
check('已接取落 wait', only({ cls: 'wait', text: '已接取' }).wait.length === 1)
check('进行中 / 测试中落 run', only({ cls: 'run', text: '进行中' }).run.length === 1 && only({ cls: 'run', text: '测试中' }).run.length === 1)
check('待验收 / 待回归落 pending', only({ cls: 'done', text: '待验收' }).pending.length === 1 && only({ cls: 'done', text: '待回归' }).pending.length === 1)
check('已完成落 done', only({ cls: 'done', text: '已完成' }).done.length === 1)
check('已作废落 bad', only({ cls: 'bad', text: '已作废' }).bad.length === 1)

const cardsByName = new Map([
  ['GLM', [
    { key: 'a', title: '后端骨架', rounds: 2, cls: 'run', text: '进行中', rep: { no: 3, id: 't3' } },
    { key: 'b', title: '登录鉴权', rounds: 1, cls: 'wait', text: '已接取', rep: { no: 1, id: 't1' } },
  ]],
  ['MiniMax', [
    { key: 'c', title: '看板页面', rounds: 1, cls: 'done', text: '待验收', rep: { no: 2, id: 't2' } },
    { key: 'd', title: '旧页面', rounds: 1, cls: 'done', text: '已完成', rep: { no: 4, id: 't4' } },
  ]],
  ['deepseek', []],
])
const buckets = bucketCards(cardsByName)
check('桶里按工单号排序', buckets.run[0].rep.no === 3 && buckets.wait[0].rep.no === 1)
check('每张卡带上负责人', buckets.pending[0].owner === 'MiniMax' && buckets.run[0].owner === 'GLM')
check('五个桶都算对了', buckets.wait.length === 1 && buckets.run.length === 1 && buckets.pending.length === 1 && buckets.done.length === 1 && buckets.bad.length === 0)

const members = [
  { name: 'deepseek', role: '负责人', avatar: '' },
  { name: 'GLM', role: '全栈', avatar: '' },
  { name: 'MiniMax', role: '测试', avatar: '' },
]
const base = {
  lanes: ['deepseek', 'GLM', 'MiniMax'],
  cardsByName,
  members,
  steps: [{ agent: 'GLM', name: 'write', target: 'server.ts' }],
  liveStreams: [{ nm: 'GLM', txt: '正在写 server.ts\n第二行' }],
  activity: [{ agent: 'GLM', text: 'GLM 正在写文件' }],
  busy: true,
  workerTerminal: { MiniMax: { status: 'blocked', reason: '测试没过' } },
}
const people = memberRows(base)
const glm = people.find((p) => p.name === 'GLM')
const ds = people.find((p) => p.name === 'deepseek')
const mm = people.find((p) => p.name === 'MiniMax')
check('巡检 activity 决定谁在输出', Boolean(glm.live) && !ds.live && !mm.live)
check('正在输出的排最前', people[0].name === 'GLM')
check('实时正文取最后一行', glm.line === '第二行', glm.line)
check('件活与派工次数分开算', glm.cards.length === 2 && glm.rounds === 3)
check('没有活的成员是空闲', ds.stateText === '空闲' && ds.cards.length === 0)
check('上次阻塞写进第二行', mm.line.startsWith('上次执行已阻塞') && mm.line.includes('测试没过'), mm.line)
check('角色带出来', ds.role === '负责人')

const idle = memberRows({ ...base, busy: false })
check('busy=false 不再假装在输出', !idle.some((p) => p.live))
check('没有实时正文时退回最近动作', idle.find((p) => p.name === 'GLM').line.startsWith('最近'), idle.find((p) => p.name === 'GLM').line)

const stale = memberRows({ ...base, busy: false, activity: [], liveStreams: [] })
check('工单停在进行中但没在跑 → 未收口', stale.find((p) => p.name === 'GLM').stateText === '1 未收口')

const stat = overviewStats({ lanes: base.lanes, buckets, rows: [{ key: 1 }, { key: 2 }], busy: true, activity: base.activity })
check('概览：成员 / 正在输出 / 交互数', stat.members === 3 && stat.live === 1 && stat.interactions === 2)
check('概览：各状态件数', stat.wait === 1 && stat.run === 1 && stat.pending === 1 && stat.done === 1 && stat.bad === 0)

/* 状态判定：呼吸灯显示什么 */
const now = 1_000_000
const plain = { name: 'GLM', cards: [], live: false, blocked: false }
const sent = [{ from: 'GLM', to: 'MiniMax', ts: now - 1000 }]
const got = [{ from: 'MiniMax', to: 'GLM', ts: now - 1000 }]
check('没有交互 → 空闲待命', agentState(plain, { rows: [], now }).key === 'idle')
check('刚发出消息 → 通信态', agentState(plain, { rows: sent, now }).key === 'comm')
check('发送方优先于正在输出', agentState({ ...plain, live: true }, { rows: sent, now }).key === 'comm')
check('正在输出 → 推理工作', agentState({ ...plain, live: true }, { rows: [], now }).key === 'work')
check('刚收到但没开工 → 通信态', agentState(plain, { rows: got, now }).key === 'comm')
check('接收后开工 → 推理工作', agentState({ ...plain, live: true }, { rows: got, now }).key === 'work')
check('超出窗口的交互不算刚发生', agentState(plain, { rows: [{ from: 'GLM', to: 'X', ts: now - RECENT_MS - 1 }], now }).key === 'idle')
check('没有时间戳的老交互不参与判定', agentState(plain, { rows: [{ from: 'GLM', to: 'X', ts: 0 }], now }).key === 'idle')
check('执行阻塞 → 告警', agentState({ ...plain, blocked: true }, { rows: [], now }).key === 'alert')
const pile = Array.from({ length: LOAD_LIMIT }, () => ({ cls: 'run', text: '进行中' }))
check('未收口堆到阈值 → 高负载', agentState({ ...plain, cards: pile }, { rows: [], now }).key === 'alert')
check('差一件不算高负载', agentState({ ...plain, cards: pile.slice(1) }, { rows: [], now }).key === 'idle')

/* 成员指标：任务数 / 成功率 / Token / 最近活动 */
const usage = { today: { total: 300 }, agents: [{ name: 'GLM', tokens: 300, share: 100 }] }
const met = memberMetrics(
  {
    name: 'GLM',
    live: false,
    cards: [
      { cls: 'done', text: '已完成' },
      { cls: 'done', text: '已完成' },
      { cls: 'bad', text: '已作废' },
      { cls: 'run', text: '进行中' },
    ],
  },
  { rows: [{ from: 'GLM', to: 'X', ts: 5, time: '10:00' }, { from: 'X', to: 'GLM', ts: 9, time: '10:05' }], usage },
)
check('任务数 / 成功率（完成 ÷ 完成+作废）', met.tasks === 4 && met.successRate === 67, `tasks ${met.tasks} rate ${met.successRate}`)
check('没有样本时成功率是 null，不冒充 0%', memberMetrics({ name: 'X', cards: [{ cls: 'run', text: '进行中' }] }, { rows: [], usage }).successRate === null)
check('Token 按成员名对齐', met.tokens === 300)
check('最近活动时间取最大时间戳', met.lastTs === 9 && met.lastLabel === '10:05')
check('没有交互时最近活动是 —', memberMetrics({ name: 'X', cards: [] }, { rows: [], usage }).lastLabel === '—')
check('正在输出时最近活动写「刚刚」', memberMetrics({ name: 'X', cards: [], live: true }, { rows: [], usage }).lastLabel === '刚刚')
check('Token 单位', fmtTokens(950) === '950' && fmtTokens(1500) === '1.5K' && fmtTokens(2_000_000) === '2.00M')

const sum = runSummary({
  lanes: ['A', 'B'],
  buckets,
  rows: [{ key: 1 }],
  usage,
  states: [{ key: 'idle' }, { key: 'alert' }],
})
check('运行摘要：成员 / 任务 / Token / 告警', sum.members === 2 && sum.tasks === 4 && sum.tokens === 300 && sum.alerts === 1 && sum.interactions === 1)

/* 队列 / 日志 / 图表 */
const queue = queueCards(buckets)
check('队列按桶顺序摊平', queue.length === 4 && queue[0].bucket === 'wait' && queue[3].bucket === 'done')
check('队列项带上状态文案和负责人', queue[0].bucketLabel === '待接取' && queue[0].owner === 'GLM')

const logs = logRows([{ key: 'r1', from: 'A', to: 'B', kind: 'dispatch', time: '10:00', ts: 5, cls: 'wait', state: '已接取', title: 't' }])
check('日志五列齐全', logs[0].time === '10:00' && logs[0].from === 'A' && logs[0].to === 'B' && logs[0].type === '派活' && logs[0].state === '已接取')
check('日志条数受限', logRows(new Array(200).fill({ key: 'x' }), 80).length === 80)

const bb = bucketBars(buckets)
check('任务状态分布', bb.length === 5 && bb.find((b) => b.k === 'run').n === 1 && bb.find((b) => b.k === 'run').pct === 25)
const kb = kindBars([{ kind: 'dispatch' }, { kind: 'dispatch' }, { kind: 'handoff' }])
check('交互类型分布按次数排', kb[0].k === 'dispatch' && kb[0].n === 2 && kb[0].label === '派活')
const tb = tokenBars(usage, ['GLM', 'MiniMax'])
check('Token 条按最大值归一', tb[0].name === 'GLM' && tb[0].pct === 100 && tb[1].tokens === 0 && tb[1].pct === 0)

/* 连线几何 */
const edges = [
  { key: 'e1', from: 'GLM', to: 'MiniMax', n: 2, bad: 0, kinds: { handoff: 2 } },
  { key: 'e2', from: 'MiniMax', to: 'GLM', n: 1, bad: 1, kinds: { review: 1 } },
]
const pos = new Map([['GLM', { x: 20, y: 50 }], ['MiniMax', { x: 80, y: 50 }]])
const paths = netPaths(edges, pos)
check('每条连线都有路径', paths.length === 2 && paths.every((p) => p.path.startsWith('M')))
check('连线类型取出现最多的那种', paths[0].kind === 'handoff' && paths[1].kind === 'review')
check('双向来往的线不重合', paths[0].path !== paths[1].path)
const startOf = (d) => {
  const m = /^M(-?[\d.]+),(-?[\d.]+)/.exec(d)
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null
}
const s0 = startOf(paths[0].path)
check('连线起点不压在节点圆心上', Boolean(s0) && Math.hypot(s0.x - 20, s0.y - 50) > 1, JSON.stringify(s0))

const pxPos = new Map([['GLM', { x: 200, y: 150 }], ['MiniMax', { x: 600, y: 300 }]])
const px = netPaths(edges, pxPos, { w: 800, h: 400, insetPx: 40 })
const s1 = startOf(px[0].path)
const cut = Math.hypot(s1.x - 200, s1.y - 150)
check('像素空间按节点半径留空', Math.abs(cut - 40) < 0.5, `缩进 ${cut.toFixed(2)}px`)

const rows = [
  { key: 'r1', from: 'deepseek', to: 'GLM', kind: 'dispatch', ts: 1000, time: '10:00', seq: 0 },
  { key: 'r2', from: 'GLM', to: 'MiniMax', kind: 'handoff', ts: 2000, time: '10:01', seq: 1 },
  { key: 'r3', from: 'MiniMax', to: 'deepseek', kind: 'review', ts: 3000, time: '10:02', seq: 2 },
]
const tl = timelineLayout(rows, ['deepseek', 'GLM', 'MiniMax'], 44)
check('泳道高度 = 成员数 × 行高', tl.height === 132)
check('时间线按时间从左到右', tl.items[0].x < tl.items[1].x && tl.items[1].x < tl.items[2].x)
check('横坐标落在 4%–96% 之间', tl.items.every((it) => it.x >= 4 && it.x <= 96))
check('起点落发出方泳道、终点落接收方泳道', tl.items[1].y1 === 44 + 22 && tl.items[1].y2 === 88 + 22)
check('有真实时间就按时间铺', tl.real === true && tl.ticks.length === 3)

const noTs = rows.map((r) => ({ ...r, ts: 0 }))
const tl2 = timelineLayout(noTs, ['deepseek', 'GLM', 'MiniMax'], 44)
check('没有时间戳就按先后等距铺', tl2.real === false && tl2.items[0].x < tl2.items[2].x)

/* ── ② 视图与只读 ─────────────────────────────────────────────────────── */

const src = join(import.meta.dirname, 'src')
const comp = readFileSync(join(src, 'components/agent-workbench.jsx'), 'utf8')
const board = readFileSync(join(src, 'components/flow-board.jsx'), 'utf8')
const main = readFileSync(join(src, 'main.jsx'), 'utf8')
const css = readFileSync(join(src, 'workbench.css'), 'utf8')

check(
  '五块视图都在',
  ['Agent 列表', '协同图', '任务详情', 'Agent 信息', '日志流', '任务队列', '统计图表'].every((t) => comp.includes(t)),
)
check('协同图有网络与接力两种', comp.includes('NetGraph') && comp.includes('RelayTimeline'))
check('任务队列用五个桶做筛选', comp.includes('TASK_BUCKETS.map'))
check('工作台是全屏弹层（portal 到 body）', comp.includes('createPortal') && comp.includes('document.body'))
check('Esc 能关掉', comp.includes('"Escape"'))

const asks = [...comp.matchAll(/ask\(\s*"([^"]+)"/g)].map((m) => m[1]).sort()
check('只用三个只读 RPC', asks.join(',') === 'mailboxList,runEvents,usageStats', asks.join(','))

/* ── ③ 接线 ───────────────────────────────────────────────────────────── */

check('main.jsx 引了 workbench.css', main.includes('import "./workbench.css"'))
check('flow-board 引了工作台组件', board.includes('import { AgentWorkbench } from "./agent-workbench.jsx"'))
check('flow-board 真的渲染了工作台', board.includes('<AgentWorkbench') && board.includes('setBenchOpen(true)'))
check('工作台不写任何状态（只读）', !/ticketStatus|ticketAssign|mergeApply|worktreeMerge/.test(comp))

/* ── ④ 样式 ───────────────────────────────────────────────────────────── */

const lower = css.toLowerCase()
check('底色 #F7F9FC、连线 #D1D5DB', /--aw-bg:\s*#f7f9fc/.test(lower) && /--aw-edge:\s*#d1d5db/.test(lower))
check('四个状态色都在', ['#247aff', '#38ff73', '#ffd036', '#ff3e47'].every((c) => lower.includes(c)))
check(
  '四个呼吸周期都在',
  ['aw-breathe 3s', 'aw-breathe 2s', 'aw-breathe 1s', 'aw-flash 0.6s'].every((s) => lower.includes(s)),
)
check('只有浅色一套令牌（需求不做深色）', !css.includes('data-ds-dark-theme'))

const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '')
let importantTotal = 0
let importantAvatar = 0
for (const m of cssNoComment.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const n = (m[2].match(/!important/g) || []).length
  importantTotal += n
  if (/\.avatar\b/.test(m[1])) importantAvatar += n
}
check('样式里的 !important 只用来压全局 .avatar', importantTotal > 0 && importantTotal === importantAvatar, `avatar ${importantAvatar} / 共 ${importantTotal}`)

console.log(`\n${failures === 0 ? '协同工作台校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
