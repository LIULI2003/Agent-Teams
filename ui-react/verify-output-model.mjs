/**
 * AI 输出内容新方案 · 纯计算守卫（2026-12-08）
 *
 * 守四组：
 *   ① 多 agent 轮次判定（只用 distinct agent / 工单数 / 协同步骤，不用工具条数）
 *   ② 任务归组（工单坐标优先；无坐标工具步骤并进"唯一归属"的工单任务）
 *   ③ 状态映射与失败原因（连续失败 / 被阻塞 / 主动中止 / 验收未通过）
 *   ④ 并发口径（墙钟 / 模型占用=并集 / 空闲 / 峰值并发；跨午夜；零长度步骤）
 *
 * 用法：cd ui-react && node verify-output-model.mjs
 */
import {
  buildDeliverable,
  buildRound,
  concurrencyStrip,
  isMultiAgentRound,
  parseTicketRef,
  stepInterval,
} from './src/lib/output-model.js'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const T0 = new Date(2026, 11, 8, 10, 0, 0, 0).getTime()
const at = (hh, mm, ss = 0) => new Date(2026, 11, 8, hh, mm, ss, 0).getTime()
const clock = (hh, mm, ss = 0) =>
  `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`

const members = [
  { name: '负责人', role: '负责人', avatar: '', color: '#111' },
  { name: 'GLM', role: '后端', avatar: '', color: '#222' },
  { name: 'Qwen', role: '前端', avatar: '', color: '#333' },
  { name: 'MiniMax', role: '测试', avatar: '', color: '#444' },
]

// ── ① 多 agent 轮次判定 ────────────────────────────────────────────
const oneAgentManyTools = Array.from({ length: 10 }, (_, i) => ({
  agent: 'GLM',
  name: 'read',
  label: '读取',
  target: `src/f${i}.ts`,
  ok: true,
  ms: 100,
  ts: clock(10, 0, i),
  startedAt: at(10, 0, i),
}))
check(
  '一个 agent 调 10 次工具不算多 agent',
  isMultiAgentRound({ steps: oneAgentManyTools, tickets: [] }) === false,
)
check(
  '两个 agent 就是多 agent',
  isMultiAgentRound({
    steps: [...oneAgentManyTools, { agent: 'Qwen', name: 'read', label: '读取', target: 'a', ok: true, ms: 1, ts: clock(10, 1) }],
    tickets: [],
  }) === true,
)
check(
  '一个 agent + 两张工单也是多 agent',
  isMultiAgentRound({ steps: oneAgentManyTools, tickets: [{ id: 'tk1' }, { id: 'tk2' }] }) === true,
)
check(
  '出现 delegate 步骤就是多 agent',
  isMultiAgentRound({
    steps: [{ agent: '负责人', name: 'delegate', label: '调派 → GLM', target: 'x', ok: true, ms: 0, ts: clock(10, 0) }],
    tickets: [],
  }) === true,
)
check(
  '出现 task_reassign 步骤就是多 agent',
  isMultiAgentRound({
    steps: [{ agent: '负责人', name: 'task_reassign', label: '换人 → GLM', target: 't1 A → GLM', ok: true, ms: 0, ts: clock(10, 0) }],
    tickets: [],
  }) === true,
)
check('空输入不算多 agent', isMultiAgentRound({}) === false && isMultiAgentRound() === false)

// ── ② 任务归组 ────────────────────────────────────────────────────
const tickets = [
  { id: 'tk1', no: 1, title: '后端骨架', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: ['backend/Api.java'], touchPaths: [], status: 'closed' },
  { id: 'tk2', no: 2, title: '前端页面', assignee: 'Qwen', taskKey: 't2', deps: ['t1'], deliverable: ['web/Page.vue'], touchPaths: [], status: 'new' },
]
const steps = [
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → GLM', target: '后端骨架', fullTarget: '后端骨架（不截断的原文）', model: 'GLM', taskId: 'tk1', ticketNo: 1, detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0, 0) },
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → Qwen', target: '前端页面', fullTarget: '前端页面', model: 'Qwen', taskId: 'tk2', ticketNo: 2, detail: 'tk:tk2:2', ok: true, ms: 0, ts: clock(10, 0, 1) },
  { agent: 'GLM', name: 'write', label: '写入', target: 'backend/Api.java', ok: true, ms: 4000, ts: clock(10, 0, 20), startedAt: at(10, 0, 16) },
  { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'mvn -q test', ok: true, ms: 3000, ts: clock(10, 0, 30), startedAt: at(10, 0, 27), tail: 'BUILD SUCCESS' },
  { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← GLM', target: '接口写好了', fullTarget: '接口写好了，共 3 个文件', model: 'GLM', taskId: 'tk1', ticketNo: 1, ok: true, ms: 60000, ts: clock(10, 1, 0) },
  { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← Qwen', target: '页面没写出来', fullTarget: '页面没写出来', model: 'Qwen', taskId: 'tk2', ticketNo: 2, ok: false, ms: 30000, ts: clock(10, 1, 30) },
]
const round = buildRound({ steps, tickets, members, now: at(10, 2), goal: '把登录页改一下' })

check('两个工单 → 两张任务卡', round.tasks.length === 2, round.tasks.map((t) => t.key).join(','))
check('任务按工单坐标归组', round.tasks.every((t) => t.key.startsWith('t:')), round.tasks.map((t) => t.key).join(','))
check('无坐标的工具步骤并进唯一归属的工单任务', round.tasks.every((t) => t.stepCount > 0))
check('任务标题取工单标题', round.tasks.find((t) => t.id === 'tk1')?.title === '后端骨架')
check('负责人取工单 assignee', round.tasks.find((t) => t.id === 'tk1')?.who === 'GLM')
check('任务带成员角色', round.tasks.find((t) => t.id === 'tk1')?.role === '后端')
check('轮次统计带待验收口径', 'pending' in round.totals)
check('调派步骤的不截断原文可取', steps[0].fullTarget.includes('不截断的原文'))
check('产物清单合并写类工具与工单交付物', round.tasks.find((t) => t.id === 'tk1')?.files.map((f) => f.path).join(',') === 'backend/Api.java')
check('验收命令取任务里最后一条命令', round.tasks.find((t) => t.id === 'tk1')?.verify?.command === 'mvn -q test')
check('验收输出整段保留', round.tasks.find((t) => t.id === 'tk1')?.verify?.output === 'BUILD SUCCESS')
check('轮次目标一句话带过来', round.goal === '把登录页改一下')
check('参与 agent 只算真正干活的', round.agents.map((a) => a.name).join(',') === 'GLM,Qwen', round.agents.map((a) => a.name).join(','))
check('事件轨收下调派 / 交付', round.events.filter((e) => e.kind === 'dispatch').length === 2 && round.events.filter((e) => e.kind === 'deliver').length === 2)
check('事件轨按时间排序', round.events.every((e, i) => i === 0 || round.events[i - 1].at <= e.at))

// ── ②b. checkpoint（2026-12-21 V3）：这个任务「交回了什么 / 最后在做什么」──
// 行上那句摘要的来源：交回优先（那才是 agent 的"回答"），没交回就看最后一个工具步。
const tk1 = round.tasks.find((t) => t.id === 'tk1')
const tk2 = round.tasks.find((t) => t.id === 'tk2')
check(
  'checkpoint：交回优先，动作写「交回」',
  tk1?.last?.action === '交回',
  JSON.stringify(tk1?.last),
)
check(
  'checkpoint：交回摘要用交付回执的预览',
  tk1?.last?.detail === '接口写好了',
  tk1?.last?.detail,
)
check(
  'checkpoint：交回全文整段留着（以前被 EventRail 丢掉）',
  tk1?.last?.full === '接口写好了，共 3 个文件',
  tk1?.last?.full,
)
check(
  'checkpoint：交回失败的那条也给摘要',
  tk2?.last?.detail === '页面没写出来',
  tk2?.last?.detail,
)

// ── ②c. 交回的来源：都是「总体循环自己的记录」────────────────────
// 两个来源：① DSH 的 delegate_result 步（总体循环的交回，live）；
// ② 账本里任务项的收口（ledger.output，含成员原话，跨重启也在）。
// 两者都没有才退回最后一个工具步 —— 那句「改了哪个文件」只是兜底，不是叙事主线。
const ledger = {
  tasks: [
    {
      id: 't3',
      who: 'Qwen',
      task: '收尾',
      ticketId: 'tk3',
      output: '✅ 收尾｜产物 1 个：a.txt\n✅ 成员原话：收尾做完了',
    },
  ],
}
const ledgerRound = buildRound({
  steps: [
    { agent: 'Qwen', name: 'write', label: '写入', target: 'a.txt', ok: true, ms: 100, ts: clock(10, 0, 5), startedAt: at(10, 0, 4) },
  ],
  tickets: [
    { id: 'tk3', no: 3, title: '收尾', assignee: 'Qwen', taskKey: 't3', deps: [], deliverable: [], touchPaths: [], status: 'new' },
  ],
  members,
  ledger,
  now: at(10, 2),
})
const tk3 = ledgerRound.tasks.find((t) => t.id === 'tk3')
check('交回：账本任务项按 ticketId 挂回工单', Boolean(tk3), JSON.stringify(ledgerRound.tasks.map((t) => t.id)))
check('交回：账本的收口当成交回', tk3?.last?.action === '交回', JSON.stringify(tk3?.last))
check(
  '交回：摘要取成员原话（跳过合成的「｜产物」那行）',
  tk3?.last?.detail === '✅ 成员原话：收尾做完了',
  tk3?.last?.detail,
)
check('交回：全文整段留着', String(tk3?.last?.full || '').includes('产物 1 个'), String(tk3?.last?.full || ''))

// 两份交回都在：delegate_result（总体循环的交回）优先于账本收口
const bothRound = buildRound({
  steps: [
    { agent: 'Qwen', name: 'write', label: '写入', target: 'a.txt', ok: true, ms: 100, ts: clock(10, 0, 5), startedAt: at(10, 0, 4) },
    { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← Qwen', target: '交回预览', fullTarget: '交回全文', model: 'Qwen', taskId: 'tk3', ticketNo: 3, ok: true, ms: 10, ts: clock(10, 0, 30) },
  ],
  tickets: [
    { id: 'tk3', no: 3, title: '收尾', assignee: 'Qwen', taskKey: 't3', deps: [], deliverable: [], touchPaths: [], status: 'new' },
  ],
  members,
  ledger,
  now: at(10, 2),
})
check(
  '两份交回都在时：delegate_result 优先',
  bothRound.tasks[0]?.last?.detail === '交回预览',
  JSON.stringify(bothRound.tasks[0]?.last),
)

// 既没有交回也没有账本收口，才退回最后一个工具步
const bareRound = buildRound({
  steps: [
    { agent: 'GLM', name: 'write', label: '写入', target: 'b.ts', ok: true, ms: 100, ts: clock(10, 0, 5), startedAt: at(10, 0, 4) },
  ],
  tickets: [
    { id: 'tk4', no: 4, title: '写文件', assignee: 'GLM', taskKey: 't4', deps: [], deliverable: [], touchPaths: [], status: 'new' },
  ],
  members,
  now: at(10, 2),
})
const tk4 = bareRound.tasks.find((t) => t.id === 'tk4')
check(
  '没有交回时才退回最后一个工具步',
  tk4?.last?.action === '写文件' && tk4?.last?.detail === 'b.ts',
  JSON.stringify(tk4?.last),
)

// 工单坐标只在 detail 里（老数据）
check('detail 里的 tk 坐标能解析', parseTicketRef('tk:abc:7')?.id === 'abc' && parseTicketRef('tk:abc:7')?.no === 7)
check('不是 tk 坐标就返回 null', parseTicketRef('随便什么') === null)
const legacy = buildRound({
  steps: [
    { agent: '负责人', name: 'delegate', label: '调派 → GLM', target: '后端骨架', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0) },
    { agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '好了', ok: true, ms: 1000, ts: clock(10, 1) },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '后端骨架', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check('老数据（只有 label 字符串）也能归到同一个任务', legacy.tasks.length === 1 && legacy.tasks[0].id === 'tk1', legacy.tasks.map((t) => t.key).join(','))
check('老数据的承接人从 label 解析', legacy.tasks[0].who === 'GLM')

// 一个 agent 负责两个工单时，无坐标的工具步骤不硬塞
const ambiguous = buildRound({
  steps: [
    { agent: 'GLM', name: 'write', label: '写入', target: 'a.java', ok: true, ms: 10, ts: clock(10, 0), startedAt: at(10, 0) },
    { agent: '负责人', name: 'delegate', label: '调派 → GLM', target: '活一', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0) },
    { agent: '负责人', name: 'delegate', label: '调派 → GLM', target: '活二', detail: 'tk:tk2:2', ok: true, ms: 0, ts: clock(10, 0) },
  ],
  tickets: [
    { id: 'tk1', no: 1, title: '活一', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] },
    { id: 'tk2', no: 2, title: '活二', assignee: 'GLM', taskKey: 't2', deps: [], deliverable: [] },
  ],
  members,
  now: at(10, 1),
})
check('同一 agent 负责两个工单时工具步骤不乱塞', ambiguous.tasks.length === 2, ambiguous.tasks.map((t) => t.key).join(','))
check('没有标题的桶不画成任务卡', !ambiguous.tasks.some((t) => !t.title))

// 只有"两个 agent 各自调了些工具"、没有工单也没有派活记录 → 一个任务都归不出来
const noEvidence = buildRound({
  steps: [
    { agent: 'deepseek', name: 'pwsh', label: '运行命令', target: 'Get-ChildItem -Recurse', ok: true, ms: 1000, ts: clock(10, 0), startedAt: at(10, 0), tail: 'x'.repeat(1000) },
    { agent: 'GLM', name: 'read', label: '读取', target: 'src/a.ts', ok: true, ms: 10, ts: clock(10, 1), startedAt: at(10, 1) },
  ],
  tickets: [],
  members,
  now: at(10, 2),
})
check('没有工单也没有派活记录 → 不造任务卡', noEvidence.tasks.length === 0, noEvidence.tasks.map((t) => t.key).join(','))
check('没有任务时事件轨也清空', noEvidence.events.length === 0)
check('`Get-ChildItem` 不算验收命令', noEvidence.tasks.every((t) => !t.verify))
const withList = buildRound({
  steps: [
    { agent: 'GLM', name: 'delegate', label: '调派 → GLM', target: '活', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0) },
    { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'Get-ChildItem -Recurse', ok: true, ms: 10, ts: clock(10, 1), startedAt: at(10, 1) },
    { agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '好了', ok: true, ms: 1000, ts: clock(10, 2), taskId: 'tk1' },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 3),
})
check('任务里只有非验收命令 → 未验收', withList.tasks[0].verify === null && withList.tasks[0].state === 'pending', withList.tasks[0].state)

// 换人步骤带的是计划任务号（t1），要能对回工单
const reassigned = buildRound({
  steps: [
    { agent: '负责人', name: 'delegate', label: '调派 → MiniMax', target: '后端骨架', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0) },
    { agent: '负责人', name: 'task_reassign', kind: 'reassign', label: '换人 → GLM', target: 't1 MiniMax → GLM', model: 'GLM', from: 'MiniMax', taskId: 't1', ok: true, ms: 0, ts: clock(10, 1) },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '后端骨架', assignee: 'MiniMax', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check('换人步骤按计划任务号对回工单', reassigned.tasks.length === 1 && reassigned.tasks[0].id === 'tk1', reassigned.tasks.map((t) => t.key).join(','))
check('换人后负责人是接手的那位', reassigned.tasks[0].who === 'GLM', reassigned.tasks[0].who)
check('换人记了第几次尝试', reassigned.tasks[0].attempts === 2 && reassigned.events.find((e) => e.kind === 'reassign')?.attempt === 2)
check(
  'checkpoint：只有记账步骤时没有摘要',
  reassigned.tasks[0].last === null,
  JSON.stringify(reassigned.tasks[0].last),
)

// CLI 步骤（2026-12-21）：label 是后端拼的「CLI · <工具名>」，target 是整坨 JSON
const cliRound = buildRound({
  steps: [
    {
      agent: 'Qwen',
      name: 'cli:qwen:write_file',
      label: 'CLI · write_file',
      target: '{"file_path":"D:/Agent shop/web/index.html","content":"..."}',
      ok: true,
      ms: 20,
      ts: clock(10, 0),
      startedAt: at(10, 0),
    },
    {
      agent: 'Qwen',
      name: 'cli:qwen:thinking',
      label: 'CLI · thinking',
      target: 'Now I am done.',
      ok: true,
      ms: 4,
      ts: clock(10, 1),
      startedAt: at(10, 1),
    },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'Qwen', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check(
  'checkpoint：CLI 步骤走人话表（剥掉「CLI · 」前缀）',
  cliRound.tasks[0].last?.action === '写文件',
  JSON.stringify(cliRound.tasks[0].last),
)
check(
  'checkpoint：目标解析成路径（不是整坨 JSON）',
  cliRound.tasks[0].last?.detail === 'D:/Agent shop/web/index.html',
  cliRound.tasks[0].last?.detail,
)
check(
  'checkpoint：思考步不算「做了什么」（落到真正动过的文件上）',
  cliRound.tasks[0].last?.detail === 'D:/Agent shop/web/index.html',
  cliRound.tasks[0].last?.detail,
)

const thinkingOnly = buildRound({
  steps: [
    { agent: 'Qwen', name: 'cli:qwen:thinking', label: 'CLI · thinking', target: '想完了', ok: true, ms: 4, ts: clock(10, 0), startedAt: at(10, 0) },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'Qwen', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check(
  'checkpoint：只有思考步时没有摘要',
  thinkingOnly.tasks[0].last === null,
  JSON.stringify(thinkingOnly.tasks[0].last),
)

// 后端把工具参数截断到 160 字 → CLI 步骤的 target 是**半截 JSON**，严格解析必然失败
const truncated = buildRound({
  steps: [
    {
      agent: 'Qwen',
      name: 'cli:qwen:edit',
      label: 'CLI · edit',
      target: '{"file_path":"D:\\\\shop\\\\web\\\\styles.css","old_string":"背景",',
      ok: true,
      ms: 20,
      ts: clock(10, 0),
      startedAt: at(10, 0),
    },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'Qwen', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check(
  'checkpoint：target 是半截 JSON 也能捞出路径',
  truncated.tasks[0].last?.detail === 'D:\\shop\\web\\styles.css',
  JSON.stringify(truncated.tasks[0].last),
)
check(
  'checkpoint：CLI 工具名末段走 STEP_ACT（改文件）',
  truncated.tasks[0].last?.action === '改文件',
  truncated.tasks[0].last?.action,
)
check(
  '产物清单：半截 JSON 不塞猜出来的路径（宁可少列一条）',
  truncated.tasks[0].files.length === 0,
  JSON.stringify(truncated.tasks[0].files),
)

// ── ③ 状态映射与失败原因 ──────────────────────────────────────────
const byId = (r, id) => r.tasks.find((t) => t.id === id)
check('交付成功 + 验收通过 → 有产物', byId(round, 'tk1').state === 'done' && byId(round, 'tk1').stateLabel === '有产物')
check('交付失败 → 未完成', byId(round, 'tk2').state === 'failed' && byId(round, 'tk2').stateLabel === '未完成')
check('交付失败写清原因', byId(round, 'tk2').reason === '交付失败', byId(round, 'tk2').reason)
check('上游已交付 → 下游不判阻塞', byId(round, 'tk2').blockedBy.length === 0)
check('轮次状态：有失败', round.status === 'failed' && round.statusLabel === '有失败')
check('轮次统计对得上', round.totals.tasks === 2 && round.totals.failed === 1 && round.totals.done === 1 && round.totals.agents === 2, JSON.stringify(round.totals))

const blockedRound = buildRound({
  steps: [
    { agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '没写出来', ok: false, ms: 1000, ts: clock(10, 1), taskId: 'tk1' },
    { agent: '负责人', name: 'delegate_result', label: '交付 ← Qwen', target: '跳过', ok: false, ms: 10, ts: clock(10, 2), taskId: 'tk2' },
  ],
  tickets: [
    { id: 'tk1', no: 1, title: '活一', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] },
    { id: 'tk2', no: 2, title: '活二', assignee: 'Qwen', taskKey: 't2', deps: ['t1'], deliverable: [] },
  ],
  members,
  now: at(10, 3),
})
check('依赖没交出活 → 被阻塞', blockedRound.tasks[1].state === 'blocked' && blockedRound.tasks[1].stateLabel === '被阻塞')
check('被阻塞写清被谁挡（工单号 + 标题，不是内部任务号）', blockedRound.tasks[1].reason === '被 #1 活一 阻塞', blockedRound.tasks[1].reason)
check('挡路的任务带结构化信息', blockedRound.tasks[1].blockers[0]?.no === 1 && blockedRound.tasks[1].blockers[0]?.title === '活一')

const runningRound = buildRound({
  steps: [{ agent: 'GLM', name: 'write', label: '写入', target: 'a.java', ok: null, ms: 0, ts: clock(10, 0), startedAt: at(10, 0) }],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 1),
})
check('还在跑 → 进行中', runningRound.tasks[0].state === 'running' && runningRound.status === 'running')

const reassignFail = buildRound({
  steps: [
    { agent: '负责人', name: 'delegate', label: '调派 → MiniMax', target: '活', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0) },
    { agent: '负责人', name: 'task_reassign', label: '换人 → GLM', target: 't1 MiniMax → GLM', ok: true, ms: 0, ts: clock(10, 1) },
    { agent: '负责人', name: 'task_reassign', label: '换人 → Qwen', target: 't1 GLM → Qwen', ok: true, ms: 0, ts: clock(10, 2) },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'MiniMax', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 3),
})
check('没交付就换人 → 已换人', reassignFail.tasks[0].state === 'reassigned' && reassignFail.tasks[0].stateLabel === '已换人')
check('换人原因写"连续失败 N 次"', reassignFail.tasks[0].reason === '连续失败 2 次', reassignFail.tasks[0].reason)
check('换人次数进 attempts', reassignFail.tasks[0].attempts === 3)

const verifyFail = buildRound({
  steps: [
    { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'npm test', ok: false, ms: 100, ts: clock(10, 0, 30), startedAt: at(10, 0, 30), tail: 'FAIL src/a.test.ts' },
    { agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '写完了', ok: true, ms: 1000, ts: clock(10, 1), taskId: 'tk1' },
  ],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 2),
})
check('交付了但验收没过 → 未完成', verifyFail.tasks[0].state === 'failed')
check('验收失败原因带命令', verifyFail.tasks[0].reason === '验收未通过：npm test', verifyFail.tasks[0].reason)
check('失败输出整段保留（不截断）', verifyFail.tasks[0].verify?.output === 'FAIL src/a.test.ts')

const noVerify = buildRound({
  steps: [{ agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '写完了', ok: true, ms: 1000, ts: clock(10, 1), taskId: 'tk1' }],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: ['a.java'] }],
  members,
  now: at(10, 2),
})
check('交付了但没跑验收 → 待验收', noVerify.tasks[0].state === 'pending' && noVerify.tasks[0].stateLabel === '待验收')

const aborted = buildRound({
  steps: [{ agent: 'GLM', name: 'read', label: '读取', target: 'a.java', ok: false, ms: 10, ts: clock(10, 0), startedAt: at(10, 0), detail: '已被用户终止' }],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] }],
  members,
  now: at(10, 1),
})
check('没有任何产出 → 未完成', aborted.tasks[0].state === 'empty')
check('主动中止写进原因', aborted.tasks[0].reason === '主动中止', aborted.tasks[0].reason)
check(
  'checkpoint：没交回就看最后一个工具步（动作走 STEP_ACT 的人话）',
  aborted.tasks[0].last?.action === '读文件' && aborted.tasks[0].last?.detail === 'a.java',
  JSON.stringify(aborted.tasks[0].last),
)

const depDone = buildRound({
  steps: [
    { agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '好了', ok: true, ms: 10, ts: clock(10, 0), taskId: 'tk1' },
    { agent: '负责人', name: 'delegate_result', label: '交付 ← Qwen', target: '好了', ok: true, ms: 10, ts: clock(10, 1), taskId: 'tk2' },
  ],
  tickets: [
    { id: 'tk1', no: 1, title: '活一', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: [] },
    { id: 'tk2', no: 2, title: '活二', assignee: 'Qwen', taskKey: 't2', deps: ['t1'], deliverable: [] },
  ],
  members,
  now: at(10, 2),
})
check('依赖已交付 → 不判阻塞', depDone.tasks[1].blockedBy.length === 0 && depDone.tasks[1].state !== 'blocked')

const unknownDep = buildRound({
  steps: [{ agent: '负责人', name: 'delegate_result', label: '交付 ← GLM', target: '好了', ok: true, ms: 10, ts: clock(10, 0), taskId: 'tk1' }],
  tickets: [{ id: 'tk1', no: 1, title: '活', assignee: 'GLM', taskKey: 't1', deps: ['t9'], deliverable: [] }],
  members,
  now: at(10, 1),
})
check('依赖不在本轮 → 不凭空判阻塞', unknownDep.tasks[0].blockedBy.length === 0)

// ── ④ 并发口径 ────────────────────────────────────────────────────
const parallel = [
  { agent: 'A', name: 'pwsh', ok: true, ms: 60000, startedAt: T0 + 1000, ts: clock(10, 1, 1) },
  { agent: 'B', name: 'pwsh', ok: true, ms: 60000, startedAt: T0 + 1000, ts: clock(10, 1, 1) },
  { agent: 'C', name: 'pwsh', ok: true, ms: 30000, startedAt: T0 + 120000, ts: clock(10, 2, 30) },
]
const strip = concurrencyStrip(parallel, T0 + 200000)
check('墙钟 = 最早开始到最晚结束', strip.wallMs === 149000, String(strip.wallMs))
check('模型占用 = 区间并集（不是累加）', strip.busyMs === 90000, String(strip.busyMs))
check('空闲 = 墙钟 − 占用', strip.idleMs === 59000, String(strip.idleMs))
check('峰值并发 = 最大重叠数', strip.peak === 2, String(strip.peak))

const serial = [
  { agent: 'A', name: 'pwsh', ok: true, ms: 10000, startedAt: T0, ts: clock(10, 0, 10) },
  { agent: 'B', name: 'pwsh', ok: true, ms: 10000, startedAt: T0 + 10000, ts: clock(10, 0, 20) },
]
const serialStrip = concurrencyStrip(serial, T0 + 60000)
check('首尾相接不算重叠', serialStrip.peak === 1 && serialStrip.busyMs === 20000, `${serialStrip.peak} / ${serialStrip.busyMs}`)

const zeroLength = [{ agent: '负责人', name: 'delegate', label: '调派 → GLM', ok: true, ms: 0, ts: clock(10, 0, 0) }]
check('零长度的记账步骤不占模型时间', concurrencyStrip(zeroLength, at(10, 1)).busyMs === 0)
check('没有区间时三段都是 0', JSON.stringify(concurrencyStrip([], at(10, 1))) === JSON.stringify({ wallMs: 0, busyMs: 0, idleMs: 0, peak: 0, spans: [] }))

// delegate / delegate_result 不写 startedAt → 用 [ts - ms, ts] 反推
const derived = stepInterval({ ok: true, ms: 60000, ts: clock(10, 1, 0) }, at(10, 2))
check('没有 startedAt 时用 [ts - ms, ts] 反推', derived?.start === at(10, 0, 0) && derived?.end === at(10, 1, 0), JSON.stringify(derived))
const derivedStrip = concurrencyStrip(
  [
    { agent: 'A', name: 'delegate_result', ok: true, ms: 60000, ts: clock(10, 1, 0) },
    { agent: 'B', name: 'delegate_result', ok: true, ms: 60000, ts: clock(10, 1, 0) },
  ],
  at(10, 2),
)
check('反推出来的区间照样能算并发', derivedStrip.busyMs === 60000 && derivedStrip.peak === 2, `${derivedStrip.busyMs} / ${derivedStrip.peak}`)

// 运行中的步骤右端拉到 now
const liveSpan = stepInterval({ ok: null, ms: 0, startedAt: at(10, 0), ts: clock(10, 0) }, at(10, 1))
check('运行中的步骤右端拉到 now', liveSpan?.end === at(10, 1) && liveSpan?.running === true)

// 跨午夜：ts 比"现在"还晚 → 那是昨天
const midnight = new Date(2026, 11, 8, 0, 1, 0, 0).getTime()
const lastNight = stepInterval({ ok: true, ms: 30000, ts: '23:59:30' }, midnight)
check(
  '跨午夜：钟点比现在还晚就退到昨天',
  lastNight?.start === new Date(2026, 11, 7, 23, 59, 0, 0).getTime() &&
    lastNight?.end === new Date(2026, 11, 7, 23, 59, 30, 0).getTime(),
  JSON.stringify(lastNight),
)

// ── 单张产出卡 ────────────────────────────────────────────────────
const card = buildDeliverable(
  { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← GLM', target: '接口写好了', fullTarget: '接口写好了，共 3 个文件', model: 'GLM', taskId: 'tk1', ok: true, ms: 5000, ts: clock(10, 1) },
  { ticket: { id: 'tk1', no: 1, title: '后端骨架', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: ['backend/Api.java'] }, members, now: at(10, 2) },
)
check('单张产出卡带负责人 / 标题 / 产物', card.who === 'GLM' && card.title === '后端骨架' && card.files[0].path === 'backend/Api.java')
check('单张产出卡默认状态是待验收', card.state === 'pending' && card.stateLabel === '待验收')
const blockedCard = buildDeliverable(
  { agent: '负责人', name: 'delegate_result', label: '交付 ← Qwen', target: '没写出来', ok: false, ms: 1000, ts: clock(10, 1) },
  { members, blockedBy: ['t1'], now: at(10, 2) },
)
check('单张产出卡能标被阻塞', blockedCard.state === 'blocked' && blockedCard.reason === '被 t1 阻塞')

console.log(`\n${failures === 0 ? 'AI 输出内容新方案 · 纯计算校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
