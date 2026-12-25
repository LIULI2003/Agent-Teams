/**
 * 成员交互视图校验（2026-12-07）
 *
 * 守三件事：
 *   ① 交互数据的纯计算（合并三个来源 / 聚合连线 / 筛选 / 泳道顺序）
 *   ② 三种呈现方式都在（网络图 / 接力时间线 / 气泡流）
 *   ③ 旧样式类名（fb-* / mb-* / mrg-*）已经不在 JSX 里，样式只剩 flow-board.css 一套
 */
import {
  KIND_LABEL,
  buildInteractionEdges,
  cleanResult,
  filterInteractionRows,
  leadMemberName,
  mergeInteractionRows,
  orderNames,
  rowsFromEvents,
  rowsFromFlows,
  rowsFromMailbox,
} from './src/lib/teamInteractions.js'
import { readFileSync } from 'node:fs'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const flows = [
  { key: 't1', no: 1, from: '负责人', to: 'GLM', title: '后端骨架', cls: 'run', text: '已接取', time: '10:01', via: 'ticket', rep: { id: 't1', created_at: '2026-12-07T10:01:00Z' } },
  { key: 't2', no: 2, from: '负责人', to: 'Qwen', title: '前端页面', cls: 'done', text: '已完成', time: '10:05', via: 'ticket', rep: { id: 't2', created_at: '2026-12-07T10:05:00Z' } },
  { key: 'm1', no: 0, from: 'GLM', to: 'Qwen', title: '@Qwen 接手', cls: 'run', text: '提及', time: '10:07', via: 'mention', rep: null },
]
const events = [
  { id: 'e1', type: 'handoff', createdAt: '2026-12-07T10:09:00Z', payload: JSON.stringify({ from: 'GLM', to: 'Qwen', ok: true, label: '接口写好了' }) },
  { id: 'e2', type: 'tool', createdAt: '2026-12-07T10:10:00Z', payload: '{}' },
  { id: 'e3', type: 'handoff', createdAt: '2026-12-07T10:11:00Z', payload: JSON.stringify({ from: 'Qwen', to: 'deepseek', ok: false, label: '测试没过' }) },
]
const mailbox = {
  ok: true,
  inbox: [
    { member: 'deepseek', messages: [{ ts: '2026-12-07T10:12:00Z', from: 'Qwen', to: 'deepseek', taskId: 't2', type: 'handoff', body: '请复测' }] },
    { member: 'GLM', messages: [{ ts: '2026-12-07T10:13:00Z', from: 'GLM', to: 'GLM', taskId: 't1', type: 'note', body: '自言自语' }] },
  ],
}

const rows = mergeInteractionRows({ flows, events, mailbox })

check('工单派活进入交互行', rows.some((r) => r.from === '负责人' && r.to === 'GLM' && r.kind === 'dispatch'))
check('@提及标成 mention', rows.some((r) => r.kind === 'mention' && r.to === 'Qwen'))
check('run_events 里的真实交接进入交互行', rows.some((r) => r.from === 'GLM' && r.to === 'Qwen' && r.kind === 'handoff'))
check('失败的交接标成 bad', rows.some((r) => r.cls === 'bad' && r.to === 'deepseek'))
check('文件邮箱的成员留言进入交互行', rows.some((r) => r.via === 'mail' && r.title === '请复测'))
check('自己给自己发的不算交互', !rows.some((r) => r.from === 'GLM' && r.to === 'GLM'))
check('交互行按时间倒序', rows[0].ts >= rows[rows.length - 1].ts)
check('每条交互都有唯一键', new Set(rows.map((r) => r.key)).size === rows.length)

const edges = buildInteractionEdges(rows)
const pair = edges.find((e) => e.from === 'GLM' && e.to === 'Qwen')
check('同一对成员聚合成一条连线', Boolean(pair) && pair.n === 2, JSON.stringify(pair))
check('连线统计各类型次数', pair?.kinds?.mention === 1 && pair?.kinds?.handoff === 1)
check('连线按次数倒序', edges[0].n >= edges[edges.length - 1].n)
check('连线不含自环', !edges.some((e) => e.from === e.to))

check('按 pair 筛选只看这一对', filterInteractionRows(rows, { pair: { from: 'GLM', to: 'Qwen' } }).length === 2)
check('按成员筛选包含收发两侧', filterInteractionRows(rows, { focusName: 'Qwen' }).every((r) => r.from === 'Qwen' || r.to === 'Qwen'))
check('无筛选时返回全部', filterInteractionRows(rows, {}).length === rows.length)

check('泳道顺序：负责人在最前', orderNames(['负责人', 'Qwen'], [{ name: 'GLM' }])[0] === '负责人')
check('泳道顺序：没有"负责人"占位时不硬塞', !orderNames(['Qwen'], [{ name: 'GLM' }]).includes('负责人'))
check('泳道顺序：成员按成员表', orderNames(['Qwen'], [{ name: 'GLM' }, { name: 'Qwen' }]).indexOf('GLM') < orderNames(['Qwen'], [{ name: 'GLM' }, { name: 'Qwen' }]).indexOf('Qwen'))
check('结果文本去掉符号前缀', cleanResult('✅ 已完成：x') === '已完成：x')
check('类型文案齐全', KIND_LABEL.dispatch === '派活' && KIND_LABEL.handoff === '交接' && KIND_LABEL.review === '返工')

check('三个来源都能单独取行', rowsFromFlows(flows).length === 3 && rowsFromEvents(events).length === 2 && rowsFromMailbox(mailbox).length === 1)

// 负责人映射：工单没写 created_by 时，"负责人"其实是团队里那位负责人
const members = [{ name: 'GLM', role: '全栈' }, { name: 'deepseek', role: '负责人' }]
check('找出团队负责人', leadMemberName(members) === 'deepseek', leadMemberName(members))
check('没有负责人角色时返回空', leadMemberName([{ name: 'GLM', role: '全栈' }]) === '')
const leadRows = mergeInteractionRows({ flows, events, mailbox, lead: leadMemberName(members) })
check('"负责人"映射到真实成员', leadRows.some((r) => r.from === 'deepseek') && !leadRows.some((r) => r.from === '负责人'))
check('映射后交互行数量不变', leadRows.length === rows.length)

// ── 组件与样式 ─────────────────────────────────────────────────────────
const comp = readFileSync(new URL('./src/components/team-interactions.jsx', import.meta.url), 'utf8')
const member = readFileSync(new URL('./src/components/member-board.jsx', import.meta.url), 'utf8')
const flow = readFileSync(new URL('./src/components/flow-board.jsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('./src/flow-board.css', import.meta.url), 'utf8')

check('三种呈现方式都在', comp.includes('"list"') && comp.includes('"time"') && comp.includes('"net"'))
check('网络图画连线与节点', comp.includes('wb-net-edge') && comp.includes('wb-net-node') && comp.includes('<animateMotion'))
check('时间线按泳道画接力', comp.includes('wb-tl-lane') && comp.includes('wb-tl-dot') && comp.includes('wb-tl-link'))
check('流水按两行密集行渲染', comp.includes('wb-row-who') && comp.includes('wb-row-title') && comp.includes('wb-row-when'))
check('关系条与节点都能点选筛选', comp.includes('wb-pair') && comp.includes('onPair?.(pairOn(e) ? null'))
check('交互区读 run_events 与文件邮箱', comp.includes('ask("runEvents"') && comp.includes('ask("mailboxList"'))
check('交互区用共享纯计算', comp.includes('mergeInteractionRows') && comp.includes('buildInteractionEdges'))

check('成员看板接上交互视图', member.includes('TeamInteractions') && member.includes('onHoverName={setHoverName}'))
check('成员看板与交互区共用悬停联动', member.includes('hoverRow') && member.includes('hoverName'))
check('工作流程把 gid / runId 交给成员看板', flow.includes('gid={gid}') && flow.includes('runId={ledger?.runId}'))
// ★ 2026-12-22（用户：「改回去」——只撤回任务视图的页签栏）：
//   FlowBoard 恢复成 标题行(.wb-head) + 页签行(.wb-tabs，看板/任务图/验收) + 右侧工具区。
//   页签按钮由 FlowBoard 自己渲染（不再受控于外层 .fws-tabs）。
check('面板头部与页签用新类名', flow.includes('wb-head') && flow.includes('wb-tabs') && !flow.includes('fb-head'))
check('页签按钮回到 FlowBoard 自己渲染（TABS + wb-tab）', flow.includes('const TABS') && flow.includes('TABS.map') && flow.includes('"wb-tab"'))
check('工具钮不再包在 .wb-tabs-actions 里（回到原始结构，直接放在页签行）', !flow.includes('wb-tabs-actions') && !css.includes('.wb-tabs-actions'))
check('旧类名已从看板组件里消失', !/"mb-/.test(member) && !/"mrg-/.test(flow) && !/"fb-/.test(flow))

check('新样式文件提供令牌与两种主题', css.includes('--wb-accent') && css.includes('body[data-ds-dark-theme] .flow-full'))
check('新样式覆盖三种交互视图', css.includes('.wb-net') && css.includes('.wb-tl') && css.includes('.wb-list'))
check('成员行是扁平两行（状态点 + 名字 + 计数）', css.includes('.wb-mstat') && css.includes('.wb-mline') && !css.includes('.wb-mbar'))
check('旧的气泡流样式连着组件一起删干净', !comp.includes('wb-msg') && !css.includes('.wb-msg'))
check('看板自身样式不写 !important（压全局 .avatar 尺寸的除外）', !/(\.[^{}]*\.wb-[^{}]*)\{[^}]*!important/.test(css.replace(/[^{}]*\.avatar[^{}]*\{[^}]*\}/g, '')))
check('覆盖旧页签时 !important 数量受控', (css.match(/!important/g) || []).length <= 40)

console.log(`\n${failures === 0 ? '成员交互视图校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
