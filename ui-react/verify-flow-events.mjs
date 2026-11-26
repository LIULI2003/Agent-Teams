/**
 * flowEvents.js 的单测（纯函数，不需要 DOM / React）。
 *
 * 用法：node ui-react/verify-flow-events.mjs
 * 退出码：0 = 全过；1 = 失败。
 *
 * 为什么要有它：交接聚合以前散在 flow-board / run-panel 两个视图里，没有一处能单独验。
 * 收到 flowEvents.js 之后这段逻辑是纯函数，可以用固定输入钉住行为。
 */
import { buildHandoffRows, dedupeEvents, handoffPairs } from './src/flowEvents.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// ── 1) 三个来源合成一条：工单 + 派活步骤（detail 带 tk:<id>:）──────────────
const tickets = [
  {
    id: 't1',
    no: 1,
    title: '【后端】登录接口',
    created_by: '负责人',
    assignee: 'kimi',
    created_at: '2026-11-24T10:00:00Z',
    status: 'assigned',
  },
]
const steps = [
  { name: 'delegate', label: '负责人→kimi', detail: 'tk:t1:1', agent: '负责人', target: '登录接口', at: '10:00' },
]
const messages = [{ author: '负责人', text: '@kimi 这个先看一下', time: '10:01' }]
const members = [{ name: 'kimi' }, { name: '负责人' }]

const rows = buildHandoffRows({ tickets, steps, messages, members })
const merged = rows.filter((r) => r.ticket === 't1')
check('工单与派活步骤合成一条', merged.length === 1, JSON.stringify(merged))
check(
  '合并后 sources 同时有 ticket 和 delegate',
  !!merged[0] && merged[0].sources.includes('ticket') && merged[0].sources.includes('delegate'),
  JSON.stringify(merged[0]?.sources),
)
check('合并后保留工单号与接收人', merged[0]?.no === 1 && merged[0]?.to === 'kimi', JSON.stringify(merged[0]))

// ── 2) @提及 单独成一条（没有工单 id，不该被折进工单）──────────────────
const mention = rows.find((r) => r.via === 'mention')
check('@提及 单独保留', !!mention && mention.from === '负责人' && mention.to === 'kimi', JSON.stringify(mention))
check('总条数 = 工单 1 + 提及 1', rows.length === 2, `${rows.length}`)

// ── 3) 排序：合成分（派活/@提及）在前，工单按工单号倒序在后 ─────────────
check(
  '合成分在前、工单在后',
  rows[0]?.via !== 'ticket' && rows[rows.length - 1]?.ticket === 't1',
  JSON.stringify(rows.map((r) => ({ no: r.no, via: r.via }))),
)

// ── 4) 去重：同一分钟内、同来源同内容的重复行只留一条 ─────────────────
const dup = dedupeEvents([
  { from: 'A', to: 'B', text: '派活', time: '10:00' },
  { from: 'A', to: 'B', text: '派活', time: '10:00' },
])
check('同来源重复去重', dup.length === 1, JSON.stringify(dup))

// ── 5) handoffPairs：按 from→to 聚合，失败单独计数 ─────────────────────
const events = [
  { type: 'handoff', payload: JSON.stringify({ from: 'kimi', to: 'GLM', ok: true }) },
  { type: 'handoff', payload: JSON.stringify({ from: 'kimi', to: 'GLM', ok: false }) },
  { type: 'handoff', payload: JSON.stringify({ from: 'GLM', to: 'GLM' }) }, // 自己给自己，跳过
  { type: 'tool', payload: '{}' }, // 非交接事件，跳过
]
const pairs = handoffPairs(events)
check('交接按 from→to 聚合成一条', pairs.length === 1, JSON.stringify(pairs))
check('次数与失败数正确', pairs[0]?.count === 2 && pairs[0]?.fails === 1, JSON.stringify(pairs[0]))

console.log(`\n${failures === 0 ? 'flowEvents 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
