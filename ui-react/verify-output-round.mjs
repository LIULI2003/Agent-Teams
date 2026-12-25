/**
 * 多 agent 轮次「任务单」渲染层守卫（2026-12-25）
 *
 * 计算层在 verify-output-model.mjs；这里守「画出来的东西长什么样」：
 *   1. 一轮一块：任务单里只有任务 —— 没有轮次头目标行 / 并发条 / 协同轨 / 展开全部；
 *   2. 任务按工单顺序固定排（**不按状态重排**），一行 = 符号 + 标题 + 负责人 + 状态词；
 *   3. 成员最新的话写在行里：交回原文 / 实时正文 / 最后一步；
 *   4. 验收未过 / 等谁单独标一行；产物文件带增删；
 *   5. 明细按需展开：点开一行才出工具流水与验收输出；
 *   6. 样式：新类有样式、旧类（产出卡 / 并发条 / 协同轨 / 药丸）删干净、不写 !important。
 *
 * 用法：cd ui-react && node verify-output-round.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'

const { JSDOM } = await import('jsdom')
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.getComputedStyle = dom.window.getComputedStyle
globalThis.ResizeObserver = dom.window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addListener() {}, removeListener() {} }))

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const SRC = join(import.meta.dirname, 'src')
const read = (p) => fs.readFileSync(join(SRC, p), 'utf8')
/** 取某个选择器的规则体（只取它自己那一块，避免正则一路跨到后面的规则） */
const block = (css, sel) =>
  (css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')) || ['', ''])[1]

const outputCss = read('output.css')
const sheetJsx = read('components/output/RoundSheet.jsx')

// ── 数据：五个任务（已交回 / 交付失败 / 在跑 / 被阻塞 / 验收未过）──────────
const at = (hh, mm, ss = 0) => new Date(2026, 11, 21, hh, mm, ss, 0).getTime()
const clock = (hh, mm, ss = 0) =>
  `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`

const members = [
  { name: 'GLM', role: '后端', avatar: '', color: '#222' },
  { name: 'Qwen', role: '前端', avatar: '', color: '#333' },
  { name: 'MiniMax', role: '测试', avatar: '', color: '#444' },
]

const tickets = [
  { id: 'tk1', no: 1, title: '后端骨架', assignee: 'GLM', taskKey: 't1', deps: [], deliverable: ['backend/Api.java'], touchPaths: [] },
  { id: 'tk2', no: 2, title: '前端页面', assignee: 'Qwen', taskKey: 't2', deps: [], deliverable: ['web/Page.vue'], touchPaths: [] },
  { id: 'tk3', no: 3, title: '联调验收', assignee: 'MiniMax', taskKey: 't3', deps: [], deliverable: [], touchPaths: [] },
  { id: 'tk4', no: 4, title: '补充文档', assignee: 'Qwen', taskKey: 't4', deps: ['t2'], deliverable: [], touchPaths: [] },
  { id: 'tk5', no: 5, title: '接口文档', assignee: 'GLM', taskKey: 't5', deps: [], deliverable: [], touchPaths: [] },
]

const steps = [
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → GLM', target: '后端骨架', model: 'GLM', taskId: 'tk1', detail: 'tk:tk1:1', ok: true, ms: 0, ts: clock(10, 0, 0) },
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → Qwen', target: '前端页面', model: 'Qwen', taskId: 'tk2', detail: 'tk:tk2:2', ok: true, ms: 0, ts: clock(10, 0, 1) },
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → MiniMax', target: '联调验收', model: 'MiniMax', taskId: 'tk3', detail: 'tk:tk3:3', ok: true, ms: 0, ts: clock(10, 0, 2) },
  { agent: '负责人', name: 'delegate', kind: 'dispatch', label: '调派 → Qwen', target: '补充文档', model: 'Qwen', taskId: 'tk4', detail: 'tk:tk4:4', ok: true, ms: 0, ts: clock(10, 0, 3) },
  { agent: 'GLM', name: 'write', label: '写入', target: 'backend/Api.java', ok: true, ms: 4000, ts: clock(10, 0, 20), startedAt: at(10, 0, 16), taskId: 'tk1', ticketNo: 1, diff: { added: 86, removed: 3 } },
  { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'mvn -q test', ok: true, ms: 3000, ts: clock(10, 0, 30), startedAt: at(10, 0, 27), taskId: 'tk1', ticketNo: 1, tail: 'BUILD SUCCESS' },
  { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← GLM', target: '接口写好了', fullTarget: '接口写好了，共 3 个文件', model: 'GLM', taskId: 'tk1', ok: true, ms: 60000, ts: clock(10, 1, 0) },
  { agent: '负责人', name: 'delegate_result', kind: 'deliver', label: '交付 ← Qwen', target: '页面没写出来', fullTarget: '页面没写出来：编译报错 3 处', model: 'Qwen', taskId: 'tk2', ok: false, ms: 30000, ts: clock(10, 1, 30) },
  { agent: 'MiniMax', name: 'write', label: '写入', target: 'scripts/e2e.mjs', ok: null, ms: 0, ts: clock(10, 2, 0), startedAt: at(10, 2, 0), taskId: 'tk3', ticketNo: 3 },
  { agent: 'GLM', name: 'pwsh', label: '运行命令', target: 'npm run lint', ok: false, ms: 2000, ts: clock(10, 2, 30), startedAt: at(10, 2, 28), taskId: 'tk5', ticketNo: 5, tail: 'src/api.ts(3,1): error' },
]

const remarks = [
  { key: 'a1', author: '负责人', text: '先让 GLM 写骨架' },
  { key: 'a2', author: '负责人', text: 'Qwen 那边卡住了' },
]

const { buildRound } = await import('./src/lib/output-model.js')
const round = buildRound({ steps, tickets, members, now: at(10, 5), goal: '把登录页改一下' })

// ── 挂载 ────────────────────────────────────────────────────────────────
const { createServer } = await import('vite')
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const act = React.act

const server = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})
const mod = await server.ssrLoadModule('/src/components/output/RoundSheet.jsx')
const host = document.getElementById('host')
const root = createRoot(host)
const h = React.createElement

await act(async () => {
  root.render(
    h(mod.RoundSheet, {
      node: { round, steps, remarks, live: true },
      workerStreams: [{ nm: 'MiniMax', txt: '正在写 e2e 脚本…' }],
    }),
  )
})

const click = async (el) => {
  await act(async () => {
    el?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}
const rows = () => [...host.querySelectorAll('.ou-task')]
const titles = () => rows().map((el) => el.querySelector('.ou-task__title')?.textContent || '')
const rowOf = (title) => rows().find((el) => el.querySelector('.ou-task__title')?.textContent === title)
const bodyCount = () => host.querySelectorAll('.ou-task__body').length

// ── 1. 一轮一块：任务单里只有任务 ──────────────────────────────────────
check('任务单根是 .ou-round', !!host.querySelector('.ou-round'))
check(
  '头是一行计数（任务 / 成员 / 用时）',
  /5 个任务/.test(host.querySelector('.ou-round__head')?.textContent || '') &&
    /3 个成员/.test(host.querySelector('.ou-round__head')?.textContent || '') &&
    /用时/.test(host.querySelector('.ou-round__head')?.textContent || ''),
  host.querySelector('.ou-round__head')?.textContent,
)
check('需要关注的任务数写在头上（等谁 + 验收未过 = 2）', /2 个需要关注/.test(host.querySelector('.ou-round__head')?.textContent || ''))
check(
  '不再有轮次头目标行 / 并发条 / 协同轨 / 展开全部',
  !host.querySelector('.ou-round__goal') &&
    !host.querySelector('.ou-round__status') &&
    !host.querySelector('.ou-round__toggle') &&
    !host.querySelector('.ou-strip') &&
    !host.querySelector('.ou-rail') &&
    !host.querySelector('.ou-card'),
)
check('不重复用户原话当标题', !host.textContent.includes('把登录页改一下'))

// ── 2. 任务按工单顺序固定排 ────────────────────────────────────────────
check('一个任务一行（5 个任务 = 5 行）', rows().length === 5, String(rows().length))
check(
  '按工单顺序排（不按状态重排：失败 / 等谁不会跳到最前）',
  titles().join(' > ') === '后端骨架 > 前端页面 > 联调验收 > 补充文档 > 接口文档',
  titles().join(' > '),
)
check(
  '每行结构：符号 + 标题 + 负责人 + 状态词',
  rows().every(
    (el) =>
      !!el.querySelector('.ou-task__mark') &&
      !!el.querySelector('.ou-task__title') &&
      !!el.querySelector('.ou-task__who') &&
      !!el.querySelector('.ou-task__state'),
  ),
)
check(
  '状态符号跟着状态走（已交回 ✓ / 交付失败 ✕ / 在跑 ▸ / 等谁 – / 验收未过 ✕）',
  rowOf('后端骨架')?.querySelector('.ou-task__mark')?.textContent === '✓' &&
    rowOf('前端页面')?.querySelector('.ou-task__mark')?.textContent === '✕' &&
    rowOf('联调验收')?.querySelector('.ou-task__mark')?.textContent === '▸' &&
    rowOf('补充文档')?.querySelector('.ou-task__mark')?.textContent === '–' &&
    rowOf('接口文档')?.querySelector('.ou-task__mark')?.textContent === '✕',
)
check(
  '状态词：已交回 / 交付失败 / 进行中 / 未开始 / 验收未过',
  ['已交回', '交付失败', '进行中', '未开始', '验收未过'].every((word, index) => rows()[index]?.querySelector('.ou-task__state')?.textContent === word),
  rows().map((el) => el.querySelector('.ou-task__state')?.textContent).join(' / '),
)
check(
  '行里没有头像 / 角色徽章 / 工单号徽章 / 状态药丸',
  !host.querySelector('.ou-task__ava') && !host.querySelector('.ou-task__role') && !host.querySelector('.ou-task__no'),
)
check('默认收起：初始没有展开体', bodyCount() === 0, String(bodyCount()))

// ── 3. 成员最新的话写在行里 ────────────────────────────────────────────
const doneRow = rowOf('后端骨架')
const failedRow = rowOf('前端页面')
const runningRow = rowOf('联调验收')
const blockedRow = rowOf('补充文档')
const verifyRow = rowOf('接口文档')
check(
  '交回原文写在行里（带「交回」标签）',
  doneRow?.querySelector('.ou-task__k')?.textContent === '交回' &&
    (doneRow?.querySelector('.ou-task__say')?.textContent || '').includes('接口写好了，共 3 个文件'),
  doneRow?.querySelector('.ou-task__say')?.textContent,
)
check(
  '交回失败的那条也给原文',
  (failedRow?.querySelector('.ou-task__say')?.textContent || '').includes('页面没写出来：编译报错 3 处'),
)
check(
  '正在跑的任务：实时正文写在自己那一行（带脉冲点）',
  runningRow?.querySelector('.ou-task__say')?.getAttribute('data-kind') === 'live' &&
    (runningRow?.querySelector('.ou-task__say')?.textContent || '').includes('正在写 e2e 脚本…') &&
    !!runningRow?.querySelector('.ou-live-dot'),
)
check(
  '正在跑的工具步单独一行「正在 <目标>」',
  (runningRow?.querySelector('.ou-task__doing')?.textContent || '').includes('scripts/e2e.mjs'),
  runningRow?.querySelector('.ou-task__doing')?.textContent,
)
check(
  '没交回就看最后一步（动作走人话）',
  verifyRow?.querySelector('.ou-task__k')?.textContent === '最后一步' &&
    (verifyRow?.querySelector('.ou-task__say')?.textContent || '').includes('跑命令：npm run lint'),
  verifyRow?.querySelector('.ou-task__say')?.textContent,
)
check('被阻塞的行不重复说理由（等谁在下面那行）', !blockedRow?.querySelector('.ou-task__say'))

// ── 4. 需要关注的地方单独标一行 ────────────────────────────────────────
check(
  '验收未过单独一行，带命令',
  (verifyRow?.querySelector('.ou-task__flag')?.textContent || '').includes('验收未过') &&
    (verifyRow?.querySelector('.ou-task__flag code')?.textContent || '') === 'npm run lint',
  verifyRow?.querySelector('.ou-task__flag')?.textContent,
)
check(
  '等谁写清（#工单号 + 标题）',
  (blockedRow?.querySelector('.ou-task__flag')?.textContent || '').includes('等 #2 前端页面'),
  blockedRow?.querySelector('.ou-task__flag')?.textContent,
)
check(
  '原因只在比状态词多说了东西时才占一行（交付失败不写两遍）',
  !failedRow?.querySelector('.ou-task__flag'),
  failedRow?.querySelector('.ou-task__flag')?.textContent,
)
check(
  '产物文件带增删（+86 −3；增删为 0 不写）',
  (doneRow?.querySelector('.ou-task__files')?.textContent || '').includes('backend/Api.java') &&
    (doneRow?.querySelector('.ou-task__delta')?.textContent || '') === '+86 −3' &&
    (failedRow?.querySelector('.ou-task__files')?.textContent || '').includes('web/Page.vue') &&
    !failedRow?.querySelector('.ou-task__delta'),
  doneRow?.querySelector('.ou-task__files')?.textContent,
)

// ── 5. 明细按需展开 ────────────────────────────────────────────────────
await click(doneRow?.querySelector('.ou-task__head'))
check('点行展开：出现展开体', bodyCount() === 1, String(bodyCount()))
check(
  '展开体里是该任务的工具流水（派活 / 交回这类记账步骤不进）',
  doneRow?.querySelectorAll('.ou-proc li').length === 2 &&
    (doneRow?.querySelector('.ou-proc')?.textContent || '').includes('backend/Api.java') &&
    (doneRow?.querySelector('.ou-proc')?.textContent || '').includes('mvn -q test') &&
    !(doneRow?.querySelector('.ou-proc')?.textContent || '').includes('调派'),
)
check(
  '展开体里有验收命令与结论（通过时不铺输出）',
  (doneRow?.querySelector('.ou-verify')?.textContent || '').includes('mvn -q test') &&
    (doneRow?.querySelector('.ou-verify')?.textContent || '').includes('通过') &&
    !doneRow?.querySelector('.ou-task__out'),
)
await click(doneRow?.querySelector('.ou-task__head'))
check('再点收起', bodyCount() === 0, String(bodyCount()))

await click(verifyRow?.querySelector('.ou-task__head'))
check(
  '验收未过：展开体里给失败输出',
  (verifyRow?.querySelector('.ou-verify')?.textContent || '').includes('未通过') &&
    (verifyRow?.querySelector('.ou-task__out')?.textContent || '').includes('src/api.ts(3,1): error'),
)
await click(verifyRow?.querySelector('.ou-task__head'))

await click(blockedRow?.querySelector('.ou-task__head'))
check(
  '还没动手的任务：展开体说清没有工具步骤',
  (blockedRow?.querySelector('.ou-task__empty')?.textContent || '').includes('还没有工具步骤'),
)

// ── 6. 负责人的过程备注 ────────────────────────────────────────────────
const latest = host.querySelector('.ou-note--latest')
check(
  '运行中：最新一条备注直接给',
  (latest?.textContent || '').includes('Qwen 那边卡住了') && (latest?.textContent || '').includes('负责人'),
)
const notesBtn = host.querySelector('.ou-notes__btn')
check('更早的备注收在开关里', !!notesBtn && notesBtn.textContent === '更早 1 条 · 展开', notesBtn?.textContent)
await click(notesBtn)
check(
  '点开看更早的备注',
  host.querySelectorAll('.ou-note').length === 2 &&
    (host.querySelector('.ou-notes')?.textContent || '').includes('先让 GLM 写骨架'),
)

// 收口后：全部备注收在开关里
const host2 = document.createElement('div')
document.body.appendChild(host2)
const root2 = createRoot(host2)
await act(async () => {
  root2.render(h(mod.RoundSheet, { node: { round, steps, remarks, live: false } }))
})
check('收口后：没有「最新一条」直出', !host2.querySelector('.ou-note--latest'))
check(
  '收口后：全部备注收在开关里',
  host2.querySelector('.ou-notes__btn')?.textContent === '负责人过程备注 2 条 · 展开' &&
    !host2.textContent.includes('Qwen 那边卡住了'),
  host2.querySelector('.ou-notes__btn')?.textContent,
)

// 实时正文没了（成员已收工）→ 退回「最后一步」
const host3 = document.createElement('div')
document.body.appendChild(host3)
const root3 = createRoot(host3)
await act(async () => {
  root3.render(h(mod.RoundSheet, { node: { round, steps, remarks: [], live: true }, workerStreams: [] }))
})
const idleRow = [...host3.querySelectorAll('.ou-task')].find((el) => el.querySelector('.ou-task__title')?.textContent === '联调验收')
check(
  '没有实时正文时退回「最后一步」',
  idleRow?.querySelector('.ou-task__say')?.getAttribute('data-kind') === 'doing' &&
    (idleRow?.querySelector('.ou-task__say')?.textContent || '').includes('写文件：scripts/e2e.mjs'),
  idleRow?.querySelector('.ou-task__say')?.textContent,
)

// ── 7. 样式 ─────────────────────────────────────────────────────────────
const NEW_CLASSES = [
  '.ou-round__head',
  '.ou-round__list',
  '.ou-task',
  '.ou-task__mark',
  '.ou-task__head',
  '.ou-task__title',
  '.ou-task__who',
  '.ou-task__state',
  '.ou-task__say',
  '.ou-task__k',
  '.ou-live-dot',
  '.ou-task__doing',
  '.ou-task__flag',
  '.ou-task__files',
  '.ou-task__body',
  '.ou-proc',
  '.ou-verify',
  '.ou-task__out',
  '.ou-note',
  '.ou-notes__btn',
]
check(
  '任务单新类都有样式',
  NEW_CLASSES.every((sel) => !!block(outputCss, sel)),
  NEW_CLASSES.filter((sel) => !block(outputCss, sel)).join(', '),
)
// 注释里提到的旧类名不算数，去掉注释再查
const cssBody = outputCss.replace(/\/\*[\s\S]*?\*\//g, '')
const OLD_CLASSES = [
  '.ou-card',
  '.ou-strip',
  '.ou-rail',
  '.ou-roster',
  '.ou-agent',
  '.ou-round__goal',
  '.ou-round__status',
  '.ou-round__toggle',
  '.ou-round__meta',
]
check(
  '旧类（产出卡 / 并发条 / 协同轨 / 花名册 / 轮次头目标行）在样式里删干净',
  OLD_CLASSES.every((sel) => !cssBody.includes(sel)),
  OLD_CLASSES.filter((sel) => cssBody.includes(sel)).join(', '),
)
check(
  '旧类在组件里也删干净',
  OLD_CLASSES.every((sel) => !sheetJsx.includes(sel.replace('.', ''))),
  OLD_CLASSES.filter((sel) => sheetJsx.includes(sel.replace('.', ''))).join(', '),
)
check(
  '旧组件文件已删（任务单是唯一入口）',
  ['RoundCard.jsx', 'DeliverableCard.jsx', 'EventRail.jsx', 'ConcurrencyStrip.jsx'].every(
    (name) => !fs.existsSync(join(SRC, 'components/output', name)),
  ),
)
check('output.css 不写 !important', !/!important/.test(cssBody))
check(
  '任务单跟着聊天列铺满（不锁 680px）',
  /width:\s*100%/.test(block(outputCss, '.ou-round')) && !/max-width:\s*680px/.test(block(outputCss, '.ou-round')),
  block(outputCss, '.ou-round'),
)
check(
  '任务行是扁平的：不垫底色、不圆角、不投影',
  !/background:/.test(block(outputCss, '.ou-task')) &&
    !/border-radius:/.test(block(outputCss, '.ou-task')) &&
    !/box-shadow:/.test(block(outputCss, '.ou-task')),
  block(outputCss, '.ou-task'),
)

// 关掉 vite server：不然进程不退出（脚本会挂住）
await server.close()

console.log('')
if (failures) {
  console.error(`✗ 多 agent 任务单渲染校验：${failures} 项失败`)
  // 仓库规矩：用 process.exitCode，别用 process.exit（会截断 stdout，runner 也看不到失败码）
  process.exitCode = 1
} else {
  console.log('✓ 多 agent 任务单渲染校验通过')
}
