/**
 * 团队实时验收（2026-12-08 首版，2026-12-17 改版为 Orca 视觉语言，同日下半截改成产出总结，
 * 2026-12-21 「交付物」改名「产出」）
 *
 * 设计：聊天卡里的成员栏 = Orca 成员行（两行密集行 + 状态色点）+ 进度清单（本轮任务一行一条，
 *       已完成画实心勾）+ 产出（一条任务一行「做了什么」的总结，点开才列文件）。
 *       样式直接复用 flow-board.css 的 .wb-*；team-live.css 只补面板外壳，不复制 Orca 数值。
 *       不画头像、胶囊、脉冲动画、块状光标、等宽日志带、分隔条；私聊是行 hover 浮出的图标 → 悬浮小卡。
 *
 * 验证：
 *   1. 接线：TeamLivePanel 走聊天卡里的固定宽成员栏；旧入口删干净。
 *   2. 头部：只有「实时」两个字（工具钮 2026-12-19 起在聊天卡右上角、窗口控制键下方；进度搬进分节了）。
 *   3. 成员行：Orca 两行结构、状态点、在跑/阻塞/完成各自的文案与用时、点行就地展开。
 *   4. 分节：成员 / 进度 / 产出都能折叠（照工作区面板的分节箭头）。
 *   5. 进度：本轮任务一行一条，已完成画实心勾、其余空心圆 + 行尾状态词；任务顺序跟任务先后。
 *   6. 产出：一条任务一行总结（句子 = 工单标题），文件合进这一行、点开才列；没归到任务的改动合成兜底行；
 *      写类工具 + 工单交付物 / touchPaths，按路径去重；只读工具不算。
 *   6b. 分节标题不重样：「进度」和「产出」两节都按任务列一遍，标题必须能一眼分开（2026-12-21）。
 *   7. 悬浮私聊：ensureDirect(agentId) → 按 direct gid 拉 thread → sendAsync{chatOnly}；Esc 关闭。
 *   8. 样式：复用 Orca 而不是抄一份；令牌作用域扩到 .pane-live；不写 !important；不做脉冲；不画分隔条。
 *
 * 用法：cd ui-react && node verify-team-live-panel.mjs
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

const calls = []
const now = Date.now()
const TEAM_THREAD = {
  gid: 'g1',
  group: 'Agent Teams',
  busy: true,
  members: [
    { name: '架构师', color: '#4b6f5a', avatar: '', role: '架构' },
    { name: '前端', color: '#4b6f5a', avatar: '', role: '实现' },
    { name: '测试', color: '#4b6f5a', avatar: '', role: '验证' },
  ],
  messages: [{ role: 'ai', author: '架构师', text: '窗口底已改成 #f6f6f6。' }],
  steps: [
    { agent: '前端', name: 'edit', label: '修改', target: 'main.jsx', ok: null, startedAt: now - 42000 },
    { agent: '测试', name: 'run', label: '运行', target: 'verify-css-integrity.mjs', ok: false, ms: 1200, startedAt: now - 90000 },
    { agent: '架构师', name: 'read', label: '读取', target: 'server.ts', ok: true, ms: 65000, startedAt: now - 120000 },
  ],
  streams: { 前端: '正在把团队实时并进聊天卡片…' },
  workers: {
    测试: { agent: '测试', taskId: 't1', status: 'blocked', reason: '校验脚本报了 1 项失败', at: now - 90000 },
    架构师: { agent: '架构师', taskId: 't2', status: 'done', at: now },
  },
  activity: [{ agent: '前端', kind: 'think', text: '前端 正在输出…（3s，持续产出中）', ts: '10:00:00' }],
  tickets: [{ id: 't1', no: 8, assignee: '测试', title: '写零依赖脚本', deliverable: ['scripts/e2e.mjs'] }],
}
const IDLE_THREAD = { ...TEAM_THREAD, busy: false, steps: [], streams: {}, workers: {}, activity: [], tickets: [] }
const MANY_STEPS = Array.from({ length: 25 }, (_, i) => ({
  agent: '前端',
  name: 'read',
  label: '读取',
  target: `file-${i + 1}.jsx`,
  ok: i === 24 ? null : true,
  ms: 800,
  startedAt: now - (25 - i) * 1000,
}))
const MANY_THREAD = {
  ...TEAM_THREAD,
  steps: MANY_STEPS,
  streams: {},
  workers: {},
  activity: [{ agent: '前端', kind: 'think', text: '前端 正在输出…', ts: '10:00:00' }],
  tickets: [],
}
// 交付物口径：同一文件写两次只算一个；工单的 deliverable 可能是 JSON 字符串；touchPaths 也算
const PROD_THREAD = {
  ...TEAM_THREAD,
  steps: [
    { agent: '前端', name: 'edit', label: '修改', target: 'src/a.jsx', ok: true, ms: 10, startedAt: now - 4000 },
    { agent: '前端', name: 'write', label: '写入', target: 'src/a.jsx', ok: true, ms: 10, startedAt: now - 3000 },
    { agent: '前端', name: 'edit', label: '修改', target: 'src/b.jsx', ok: true, ms: 10, startedAt: now - 2000 },
  ],
  streams: {},
  workers: {},
  activity: [],
  tickets: [{
    id: 't2',
    no: 9,
    assignee: '前端',
    title: '重做交付物区',
    deliverable: '["src/c.jsx","src/a.jsx","web/（含 src/api.ts 按契约生成类型）"]',
    touchPaths: ['src/d.jsx'],
  }],
}
// 进度口径：已交付（交付回执成功）/ 总任务；失败任务在后面补一句
const PROG_THREAD = {
  ...TEAM_THREAD,
  busy: false,
  steps: [
    { agent: '前端', name: 'write', label: '写入', target: 'src/a.jsx', ok: true, ms: 10, startedAt: now - 9000, taskId: 't1' },
    { agent: '前端', name: 'delegate_result', label: '交付 ← 前端', target: '写完了', ok: true, ms: 0, startedAt: now - 8800, taskId: 't1' },
    { agent: '前端', name: 'bash', label: '运行', target: 'npm test', ok: true, ms: 10, startedAt: now - 8600, taskId: 't1' },
    { agent: '测试', name: 'write', label: '写入', target: 'scripts/e2e.mjs', ok: true, ms: 10, startedAt: now - 7000, taskId: 't2' },
    { agent: '测试', name: 'delegate_result', label: '交付 ← 测试', target: '写完了', ok: true, ms: 0, startedAt: now - 6800, taskId: 't2' },
    { agent: '架构师', name: 'write', label: '写入', target: 'server.ts', ok: true, ms: 10, startedAt: now - 6000, taskId: 't3' },
    { agent: '架构师', name: 'delegate_result', label: '交付 ← 架构师', target: '没写完', ok: false, ms: 0, startedAt: now - 5800, taskId: 't3' },
  ],
  streams: {},
  workers: {},
  activity: [],
  tickets: [
    { id: 't1', no: 1, assignee: '前端', title: '重做交付物区', deliverable: ['src/a.jsx'] },
    { id: 't2', no: 2, assignee: '测试', title: '补一条零依赖脚本', deliverable: ['scripts/e2e.mjs'] },
    { id: 't3', no: 3, assignee: '架构师', title: '改 server.ts', deliverable: ['server.ts'] },
  ],
}
const DIRECT_THREADS = {
  'direct-a2': {
    gid: 'direct-a2',
    group: '前端',
    busy: false,
    members: [{ name: '前端', color: '#4b6f5a', avatar: '', role: '实现' }],
    messages: [
      { role: 'user', author: '你', text: '按钮加好了吗' },
      { role: 'ai', author: '前端', text: '加好了，就在成员行上。' },
    ],
    steps: [],
    streams: {},
    workers: {},
    activity: [],
  },
}
window.agentTeams = {
  isElectron: true,
  invoke: async (cmd, payload) => {
    calls.push({ cmd, payload: payload || null })
    if (cmd === 'ensureDirect') {
      return { cmd, data: { ok: true, id: `direct-${payload?.agentId}`, created: false }, error: null, id: 'm' }
    }
    if (cmd === 'thread') {
      const gid = String(payload?.groupId || '')
      return { cmd, data: DIRECT_THREADS[gid] || TEAM_THREAD, error: null, id: 'm' }
    }
    if (cmd === 'sendAsync') return { cmd, data: { ok: true, jobId: 'job-1' }, error: null, id: 'm' }
    return { cmd, data: null, error: null, id: 'm' }
  },
  onPush: () => {},
}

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
const component = read('components/team-live-panel.jsx')
const main = read('main.jsx')
const teamLiveCss = read('team-live.css')
const chatCss = read('chat.css')
const flowCss = read('flow.css')
const boardCss = read('flow-board.css')
const stylesCss = read('styles.css')

// ── 1. 接线：并进聊天卡片的悬浮卡片（.team-rail），不再是右侧面板 ──────────
check(
  '团队实时渲染在聊天卡（.stage-main）里的悬浮卡片（.team-rail）',
  main.includes('<aside className="team-rail"') && main.includes('<TeamLivePanel') && main.includes('onChat={setDmWith}'),
)
check('聊天列包在 .stage-chat 里（输入框跟着它定位）', main.includes('<div className="stage-chat">') && /\.stage-chat > \.composer-wrap/.test(flowCss))
check(
  '团队实时是聊天列右侧的悬浮卡片：行内占位 + 固定 280px + 上 24 / 其余三边各 20px',
  /flex:\s*none;/.test(block(chatCss, '.team-rail')) &&
    /width:\s*280px;/.test(block(chatCss, '.team-rail')) &&
    /margin:\s*24px 20px 20px 20px;/.test(block(chatCss, '.team-rail')),
)
const railShadowLayers = (block(chatCss, '.team-rail').match(/box-shadow:([^;]+);/) || ['', ''])[1]
  .replace(/rgba\([^)]*\)/g, 'C')
  .split(',')
  .map((l) => l.trim())
  .filter(Boolean)
check(
  '卡片有描边 + 圆角 + 自己的底色 + 四周均匀发散的阴影（每层都是 0 偏移，只靠模糊半径往外晕）',
  /border:\s*1px solid/.test(block(chatCss, '.team-rail')) &&
    /border-radius:\s*10px/.test(block(chatCss, '.team-rail')) &&
    /background:\s*var\(--fx-card/.test(block(chatCss, '.team-rail')) &&
    railShadowLayers.length >= 2 &&
    railShadowLayers.every((l) => /^0 0\s/.test(l)),
  railShadowLayers.join(' | '),
)
check(
  '鼠标放上去整张卡上浮、阴影加深（浮动效果）；系统开了「减少动态效果」时不做位移',
  /transform:\s*translateY\(-2px\)/.test(block(chatCss, '.team-rail:hover')) &&
    /box-shadow:/.test(block(chatCss, '.team-rail:hover')) &&
    /transition:\s*transform/.test(block(chatCss, '.team-rail')) &&
    /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]{0,240}?\.team-rail:hover\s*\{\s*transform:\s*none/.test(chatCss),
)
check(
  '面板里的行跟着做小一档（宽度 320 → 280：只调内边距与行高，不动 Orca 的行结构）',
  /padding:\s*5px 4px 5px 6px/.test(block(teamLiveCss, '.pane-live .wb-mrow')) &&
    /height:\s*22px/.test(block(teamLiveCss, '.pane-live .wb-sec')) &&
    /padding:\s*3px 6px/.test(block(teamLiveCss, '.tl-sum-row')) &&
    /padding:\s*3px 6px/.test(block(teamLiveCss, '.tl-prog-row')),
)
check(
  '卡片不盖住聊天（不是绝对定位、没有左边线、不叠在聊天上面）',
  !/position:\s*absolute/.test(block(chatCss, '.team-rail')) &&
    !/z-index/.test(block(chatCss, '.team-rail')) &&
    !/border-left/.test(block(chatCss, '.team-rail')),
)
check(
  '卡片高度跟着内容走（不拉伸到整行；内容多到顶也停在行高以内，里面各自滚动）',
  /align-self:\s*flex-start/.test(block(chatCss, '.team-rail')) &&
    /max-height:\s*calc\(100% - 44px\)/.test(block(chatCss, '.team-rail')),
)
check(
  '聊天列自己让出宽度（.stage-chat 是弹性列 + min-width: 0）',
  /flex:\s*1 1 auto;/.test(block(chatCss, '.stage-chat')) && /min-width:\s*0;/.test(block(chatCss, '.stage-chat')),
)
check(
  '聊天列至少 360px：窗口不够宽时右侧面板收一点',
  /\.grid:has\(\.stage-main > \.team-rail\) > \.stage-main\s*\{\s*min-width:\s*680px/.test(chatCss) &&
    /\.grid:has\(\.stage-main > \.team-rail\) > \.stage-pane\s*\{\s*flex:\s*0 1/.test(chatCss),
)
check(
  '聊天列底线只在卡片真会显示的区间生效（≥1201，卡片被收掉时不会把面板挤出屏幕）',
  /@media \(min-width: 1201px\)\s*\{[\s\S]{0,400}?min-width:\s*680px/.test(chatCss),
)
check(
  '窗口太窄时整张收掉（1080 以下；右侧面板开着时 1200 以下）',
  /@media \(max-width: 1080px\)\s*\{\s*\.team-rail\s*\{\s*display:\s*none;?\s*\}\s*\}/.test(chatCss) &&
    /@media \(max-width: 1200px\)\s*\{\s*\.grid:has\(\.stage-pane\) \.team-rail\s*\{\s*display:\s*none;?\s*\}\s*\}/.test(chatCss),
)
check(
  '聊天卡与聊天列都是定位参照（.stage-main / .stage-chat 是 relative）',
  /\.stage-main\s*\{\s*position:\s*relative;\s*\}/.test(stylesCss) && /position:\s*relative;/.test(block(chatCss, '.stage-chat')),
)
check('常驻栏里不再显示收起按钮', /\.team-rail \.pane-live-fold\s*\{[\s\S]{0,80}?display:\s*none/.test(chatCss))
check(
  '团队实时不再是右侧面板的一个模式',
  !main.includes('stagePane === "live"') && !main.includes('setStagePane("live")'),
)
check('悬浮私聊卡由 dmWith 控制', main.includes('MemberDmCard') && main.includes('dmWith'))
check('面板组件导出 TeamLivePanel / MemberDmCard', /export function TeamLivePanel/.test(component) && /export function MemberDmCard/.test(component))
check('常驻私聊块已删除（没有 .tlp-chat 结构）', !component.includes('tlp-chat') && !component.includes('tlp-pane'))
check(
  '看板回到右侧独立卡片（不再嵌在聊天卡里）',
  !main.includes('className="flow-top pane-board"') &&
    /<div className="pane-board">\s*\{renderFlowBoard\(\)\}/.test(main),
)
check(
  '聊天卡和右侧卡各自有描边和圆角',
  /#root \.stage-main\s*\{[\s\S]*?border:\s*1px solid var\(--fx-line\)[\s\S]*?border-radius:\s*10px/.test(read('qoder-skin.css')),
)

// ── 2. 挂载 + 头部 ─────────────────────────────────────────────────────
const mod = await server.ssrLoadModule('/src/components/team-live-panel.jsx')
const host = document.getElementById('host')
const root = createRoot(host)
const h = React.createElement

let chatWith = ''
let foldCount = 0
await act(async () => {
  root.render(h(mod.TeamLivePanel, {
    thread: TEAM_THREAD,
    onChat: (name) => { chatWith = name },
    onClose: () => { foldCount += 1 },
  }))
})

const text = document.body.textContent || ''
const rowOf = (name) =>
  [...host.querySelectorAll('.wb-mrow')].find((el) => el.querySelector('.wb-mtop b')?.textContent === name)
const cell = (name, cls) => rowOf(name)?.querySelector(cls)?.textContent || ''
const click = async (el) => {
  await act(async () => {
    el?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}

check(
  '面板是 Orca 成员区 + 进度 + 产出三段',
  !!host.querySelector('.pane-live') && !!host.querySelector('.wb-members') && !!host.querySelector('.tl-prog') && !!host.querySelector('.tl-prod'),
)
check('三个分节标题都是 Orca 的 .wb-sec', host.querySelectorAll('.wb-sec').length === 3)
check(
  '成员分节带计数胶囊；进度 / 产出分节带自己的实时计数（不是 Orca 的 <i> 胶囊）',
  !!host.querySelector('.wb-members .wb-sec-t i') &&
    !host.querySelector('.tl-prog .wb-sec-t i') &&
    !host.querySelector('.tl-prod .wb-sec-t i') &&
    !!host.querySelector('.tl-prog .tl-sec-n') &&
    !!host.querySelector('.tl-prod .tl-sec-n'),
)
const secTitles = [...host.querySelectorAll('.wb-sec-t')].map((el) => el.textContent)
check(
  '分节标题依次是 成员 / 进度 / 产出',
  secTitles.length === 3 &&
    secTitles[0].startsWith('成员') &&
    secTitles[1].startsWith('进度') &&
    secTitles[2].startsWith('产出'),
  secTitles.join(' / '),
)
// 2026-12-21：进度与产出两节都按任务列一遍，标题重样会让人以为看重了
check(
  '三个分节标题互不重样（进度 / 产出一眼能分开）',
  new Set(secTitles.map((t) => t.trim().replace(/\s*[\d/]+.*$/, ''))).size === 3,
  secTitles.join(' / '),
)
check('分节里不再出现「交付物」这个标题', !secTitles.some((t) => t.includes('交付物')), secTitles.join(' / '))
check('右上角有收起按钮', !!host.querySelector('.pane-live-fold'))
await click(host.querySelector('.pane-live-fold'))
check('点收起按钮会通知外层关面板', foldCount === 1, String(foldCount))

// 工具钮（2026-12-19 起在聊天卡右上角、窗口控制键下方）：点开是右侧一整页，四个功能在页顶做页签
check('实时卡头部不再有工具钮', !host.querySelector('.pane-live-tool') && !component.includes('pane-live-tool'))
check('工具菜单内容由组件导出给聊天卡用', /export const PANE_TOOLS/.test(component) && /export function PaneToolIcon/.test(component))
check(
  '四个功能还是 文件 / 浏览器 / 终端 / 任务视图',
  /"files",\s*"文件"/.test(component) && /"terminal",\s*"终端"/.test(component) && /"board",\s*"任务视图"/.test(component) && main.includes('openPaneTool'),
)
const barAt = main.indexOf('<div className="win-ctrl">')
const chatAt = main.indexOf('<div className="stage-chat">')
const toolAt = main.indexOf('className="chat-pane-tool"')
const stageAt = main.indexOf('<main className="stage">')
check(
  '工具钮在聊天卡里（标题栏之后、舞台之内、聊天卡之内），不在标题栏',
  barAt > 0 && stageAt > barAt && chatAt > stageAt && toolAt > chatAt,
  `bar=${barAt} stage=${stageAt} chat=${chatAt} tool=${toolAt}`,
)
check(
  '标题栏不再有工具钮（.bar-pane-tool 从 JSX 和样式里都删干净）',
  !main.includes('bar-pane-tool') && !teamLiveCss.includes('bar-pane-tool'),
)
check(
  '点开是一整页：右侧面板顶上有四个页签',
  main.includes('className="pane-tabs"') && main.includes('PANE_TOOLS.map') && main.includes('className={"pane-tab"'),
)
check(
  '终端是整页而不是文件区下方的 dock（stagePane === "terminal" + .pane-terminal，终端页下不再叠 dock）',
  main.includes('stagePane === "terminal"') &&
    main.includes('className="pane-terminal"') &&
    main.includes('dockTerm && stagePane !== "terminal"'),
)
check(
  '工具钮样式：聊天卡口径（absolute 贴右上角 + 30×30 + 8px 圆角 + 透明底；颜色用 --subtle / --accent-soft，不写死）',
  /position:\s*absolute/.test(block(teamLiveCss, '.chat-pane-tools')) &&
    /width:\s*30px/.test(block(teamLiveCss, '.chat-pane-tool')) &&
    /height:\s*30px/.test(block(teamLiveCss, '.chat-pane-tool')) &&
    /border-radius:\s*8px/.test(block(teamLiveCss, '.chat-pane-tool')) &&
    !/#[0-9a-f]{3,6}/i.test(block(teamLiveCss, '.chat-pane-tool')),
)
check(
  '外部编辑器胶囊跟工具钮并排（EditorPicker + .ed-pill / .ed-menu）',
  main.includes('<EditorPicker target={filesRoot || ""} />') &&
    /editor-picker/.test(main) &&
    !!block(teamLiveCss, '.ed-pill') &&
    !!block(teamLiveCss, '.ed-menu'),
)

check(
  '头部只剩「实时」（进度搬进分节了，不再画细条 / 在跑胶囊）',
  !!host.querySelector('.pane-live-head b') && !host.querySelector('.pane-live-prog') && !host.querySelector('.pane-live-head .wb-pill'),
)

// ── 3. Orca 成员行 ─────────────────────────────────────────────────────
check('成员都列出来了', ['架构师', '前端', '测试'].every((n) => text.includes(n)))
check('每个成员一行（.wb-mrow）', host.querySelectorAll('.wb-mrow').length === 3)
check('运行中的成员排在最前', host.querySelector('.wb-mrow .wb-mtop b')?.textContent === '前端')
check(
  '每行都是 Orca 两行结构（状态点 + 主体 + 右侧图标钮）',
  [...host.querySelectorAll('.wb-mrow')].every(
    (el) => !!el.querySelector('.wb-mstat') && !!el.querySelector('.wb-mmain .wb-mtop b') && !!el.querySelector('.wb-mpin'),
  ),
)
check('行里带角色（.wb-mrole）', cell('前端', '.wb-mrole') === '实现')
check('状态点：在跑 on / 阻塞 s-bad / 完成 s-done', rowOf('前端')?.querySelector('.wb-mstat')?.className.includes('on') && rowOf('测试')?.querySelector('.wb-mstat')?.className.includes('s-bad') && rowOf('架构师')?.querySelector('.wb-mstat')?.className.includes('s-done'))
check('在跑那行第二行是正在跑的工具（不是巡检文案）', cell('前端', '.wb-mline').includes('改文件') && cell('前端', '.wb-mline').includes('main.jsx'))
check('在跑那行第二行用次要亮色（.wb-mline.live）', !!rowOf('前端')?.querySelector('.wb-mline.live'))
check('阻塞行显示原因 + 行尾「已阻塞」', cell('测试', '.wb-mline').includes('校验脚本报了 1 项失败') && cell('测试', '.wb-mwhen') === '已阻塞')
check('阻塞行第二行标红（.wb-mline.bad）', !!rowOf('测试')?.querySelector('.wb-mline.bad'))
check('完成行显示上一步动作 + 行尾「已完成」', cell('架构师', '.wb-mline').includes('读文件') && cell('架构师', '.wb-mline').includes('server.ts') && cell('架构师', '.wb-mwhen') === '已完成')
check(
  '用时：在跑是秒表（自己走）、阻塞是从"被阻塞"起算的秒表、完成是最后一步的耗时',
  /^\d+s$/.test(cell('前端', '.wb-mcount')) &&
    /^1m3\d?s$/.test(cell('测试', '.wb-mcount')) &&
    cell('架构师', '.wb-mcount') === '1m05s',
  `前端=${cell('前端', '.wb-mcount')} 测试=${cell('测试', '.wb-mcount')} 架构师=${cell('架构师', '.wb-mcount')}`,
)
check('在跑那行不写状态词（色点 + 秒表已经说完了）', !rowOf('前端')?.querySelector('.wb-mwhen'))
check(
  '不再渲染「还没有任务 / 这一轮还没有输出 / 待命 / 空闲」这类拟人文案',
  !text.includes('还没有任务') && !text.includes('这一轮还没有输出') && !text.includes('待命') && !text.includes('空闲'),
)
check('行里不画头像', host.querySelectorAll('.wb-mrow .avatar').length === 0)

// 私聊：行尾图标钮（默认隐藏，hover / 选中才浮出来）
check(
  '每行都有私聊入口，而且是图标钮（不是文字、不是 chip）',
  [...host.querySelectorAll('.wb-mrow')].every((el) => {
    const btn = el.querySelector('.wb-mpin')
    return !!btn && !!btn.querySelector('svg') && !btn.textContent.trim()
  }),
)
await click(rowOf('前端')?.querySelector('.wb-mpin'))
check('点私聊图标把成员名抛给悬浮卡', chatWith === '前端', chatWith)
check('点私聊图标不会顺带展开这一行', !rowOf('前端')?.classList.contains('open'))

// 点行展开 / 收起：就地长出输出与最近动作
await click(rowOf('前端'))
check('点行展开（行上带 open）', !!rowOf('前端')?.classList.contains('open') && !!rowOf('前端')?.querySelector('.wb-mexp'))
check(
  '展开区有本轮输出',
  (rowOf('前端')?.querySelector('.tl-out')?.textContent || '').includes('正在把团队实时并进聊天卡片'),
)
check('展开区有最近动作（.wb-exp-step）', !!rowOf('前端')?.querySelector('.wb-exp-step'))
check('展开区的小标题是 Orca 的 .wb-exp-sec', (rowOf('前端')?.querySelector('.wb-exp-sec')?.textContent || '') === '本轮输出')
await click(rowOf('前端'))
check('再点一次收起', !rowOf('前端')?.querySelector('.wb-mexp') && !rowOf('前端')?.classList.contains('open'))

// ── 4. 分节折叠（照工作区面板） ─────────────────────────────────────────
const carets = [...host.querySelectorAll('.wb-sec .wb-close')]
check('三个分节各有一个折叠箭头（成员 / 进度 / 产出）', carets.length === 3 && carets.every((el) => !!el.querySelector('svg')))
await click(carets[0])
check('点箭头收起成员区', host.querySelectorAll('.wb-mrow').length === 0)
await click([...host.querySelectorAll('.wb-sec .wb-close')][0])
check('再点一次展开成员区', host.querySelectorAll('.wb-mrow').length === 3)
await click([...host.querySelectorAll('.wb-sec .wb-close')][1])
check('点箭头收起进度', !host.querySelector('.tl-prog .wb-list'))
await click([...host.querySelectorAll('.wb-sec .wb-close')][1])
check('再点一次展开进度', !!host.querySelector('.tl-prog .wb-list'))
await click([...host.querySelectorAll('.wb-sec .wb-close')][2])
check('点箭头收起产出', !host.querySelector('.tl-prod .wb-list'))
await click([...host.querySelectorAll('.wb-sec .wb-close')][2])
check('再点一次展开产出', !!host.querySelector('.tl-prod .wb-list'))

// ── 5. 产出：一条任务一行「做了什么」的总结 ───────────────────────────
const sumRows = [...host.querySelectorAll('.tl-sum')]
check(
  '产出是「一条任务一行总结」，不是按成员分组的文件清单',
  sumRows.length === 2 && [...host.querySelectorAll('.tl-sum-t')].map((el) => el.textContent).join(',') === '写零依赖脚本,其他改动',
)
check('总结句就是工单标题（做了什么）', sumRows[0]?.querySelector('.tl-sum-t')?.textContent === '写零依赖脚本')
check(
  '产出分节的实时计数：一共写了多少个文件',
  (host.querySelector('.tl-prod .tl-sec-n')?.textContent || '') === '2 个文件',
  host.querySelector('.tl-prod .tl-sec-n')?.textContent,
)
check(
  '进度分节的实时计数：已验收 / 总任务',
  (host.querySelector('.tl-prog .tl-sec-n')?.textContent || '') === '0/1',
  host.querySelector('.tl-prog .tl-sec-n')?.textContent,
)
check('没归到任何任务的改动合成一行兜底', sumRows[1]?.querySelector('.tl-sum-t')?.textContent === '其他改动')
const sumIcons = [...host.querySelectorAll('.tl-sum-ic svg')]
check(
  '每行带文档图标（单色描边，不按文件类型上色）',
  sumIcons.length === 2 && sumIcons.every((el) => /currentColor/.test(el.outerHTML) && !/#[0-9a-f]{3,6}/i.test(el.outerHTML)),
)
check('总结行是整行可点的 div（role=button），不是按钮', !!sumRows[0]?.querySelector('.tl-sum-row[role="button"]') && !host.querySelector('.tl-sum button'))
check('默认不列文件（点开才列）', host.querySelectorAll('.tl-sum-f').length === 0)

await click(sumRows[0]?.querySelector('.tl-sum-row'))
check('点开这一条才列它的文件', !!sumRows[0]?.querySelector('.tl-sum-exp') && sumRows[0].querySelectorAll('.tl-sum-f').length === 1)
check(
  '文件行把目录让给省略号、文件名完整',
  sumRows[0]?.querySelector('.tl-sum-dir')?.textContent === 'scripts/' && sumRows[0]?.querySelector('.tl-sum-base')?.textContent === 'e2e.mjs',
)
check(
  '行尾直接写文件数（不用点开才知道写了几个），展开区头写负责人',
  (sumRows[0]?.querySelector('.tl-sum-n')?.textContent || '') === '1 个文件' &&
    (sumRows[0]?.querySelector('.tl-sum-eh')?.textContent || '').includes('测试'),
  `${sumRows[0]?.querySelector('.tl-sum-n')?.textContent || ''} / ${sumRows[0]?.querySelector('.tl-sum-eh')?.textContent || ''}`,
)
await click(sumRows[0]?.querySelector('.tl-sum-row'))
check('再点一次收起', !sumRows[0]?.querySelector('.tl-sum-exp'))

await click(sumRows[1]?.querySelector('.tl-sum-row'))
check('兜底行收走没归到任务的改动（前端写出的 main.jsx）', sumRows[1]?.querySelector('.tl-sum-base')?.textContent === 'main.jsx')
await click(sumRows[1]?.querySelector('.tl-sum-row'))
check(
  '只读工具不算产出（架构师只读了 server.ts，产出里没有它）',
  ![...host.querySelectorAll('.tl-sum-base')].some((el) => el.textContent === 'server.ts'),
)
check(
  '产出区不按成员分组（结构与样式里都没有成员组头）',
  !host.querySelector('.tl-prod-g') && !component.includes('tl-prod-g') && !component.includes('memberFiles'),
)

// 一个任务一行：工单声明的交付物与写类工具写出的文件合成一条
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: PROD_THREAD, onChat: () => {}, onClose: () => {} }))
})
const prodSums = [...host.querySelectorAll('.tl-sum')]
check(
  '一个任务一行：写类工具的文件与工单声明的交付物合成一条总结',
  prodSums.length === 1 && prodSums[0]?.querySelector('.tl-sum-t')?.textContent === '重做交付物区',
)
await click(prodSums[0]?.querySelector('.tl-sum-row'))
const prodFiles = [...host.querySelectorAll('.tl-sum-f .tl-sum-base')].map((el) => el.textContent)
check('同一个文件写两次只算一个', prodFiles.filter((n) => n === 'a.jsx').length === 1)
check('工单的 deliverable 是 JSON 字符串也能解析', prodFiles.includes('c.jsx'))
check('工单的 touchPaths 也算交付物', prodFiles.includes('d.jsx'))
check(
  '文件按来源先后排（步骤写出的在前，工单声明的接在后面）',
  prodFiles.join(',') === 'a.jsx,b.jsx,c.jsx,web/（含 src/api.ts 按契约生成类型）,d.jsx',
)
const proseRow = [...host.querySelectorAll('.tl-sum-f')].find((el) => (el.textContent || '').includes('按契约生成类型'))
check('工单里写的一句说明不按路径拆（整句一行、没有目录段）', !!proseRow && !proseRow.querySelector('.tl-sum-dir'))
check('展开区头的文件数跟着走', (prodSums[0]?.querySelector('.tl-sum-n')?.textContent || '') === '5 个文件')

// 进度：已交付 / 总任务，失败任务在后面补一句
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: PROG_THREAD, onChat: () => {}, onClose: () => {} }))
})
const progRows = [...host.querySelectorAll('.tl-prog-row')]
check(
  '进度区一条任务一行（顺序跟任务先后）',
  progRows.length === 3 && progRows.map((el) => el.querySelector('.tl-prog-t')?.textContent).join(',') === '重做交付物区,补一条零依赖脚本,改 server.ts',
)
check(
  '已完成的任务画实心勾（.tl-prog-ic.done），行尾不写状态词',
  !!progRows[0]?.querySelector('.tl-prog-ic.done circle[fill="currentColor"]') && !progRows[0]?.querySelector('.tl-prog-w'),
)
check(
  '交付了但没验收的任务画空心圆 + 行尾「待验收」',
  !!progRows[1]?.querySelector('.tl-prog-ic.pending') && progRows[1]?.querySelector('.tl-prog-w')?.textContent === '待验收',
)
check(
  '没交出活的任务画空心圆 + 行尾「未完成」',
  !!progRows[2]?.querySelector('.tl-prog-ic.failed') && progRows[2]?.querySelector('.tl-prog-w')?.textContent === '未完成',
)
check(
  '进度分节的实时计数跟着任务走（已交活 / 总任务）',
  (host.querySelector('.tl-prog .tl-sec-n')?.textContent || '') === '2/3',
  host.querySelector('.tl-prog .tl-sec-n')?.textContent,
)
check(
  '进度行写负责人（谁在干这个任务）',
  [...host.querySelectorAll('.tl-prog-who')].map((el) => el.textContent).join(',') === '前端,测试,架构师',
  [...host.querySelectorAll('.tl-prog-who')].map((el) => el.textContent).join(','),
)
check(
  '状态词带上状态类（上色靠这个类）',
  !!progRows[1]?.querySelector('.tl-prog-w.pending') && !!progRows[2]?.querySelector('.tl-prog-w.failed'),
)
check('进度行只是清单（不可点、没有按钮）', !host.querySelector('.tl-prog-row[role="button"]') && !host.querySelector('.tl-prog-row button'))
check(
  '三条任务三行总结，句子就是工单标题',
  [...host.querySelectorAll('.tl-sum-t')].map((el) => el.textContent).join(',') === '重做交付物区,补一条零依赖脚本,改 server.ts',
)

// 只读步骤不产出
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: MANY_THREAD, onChat: () => {}, onClose: () => {} }))
})
check('25 条只读步骤不产出（整节不出现）', !host.querySelector('.tl-prod') && host.querySelectorAll('.tl-sum').length === 0)
await click(rowOf('前端'))
const manySteps = [...(rowOf('前端')?.querySelectorAll('.wb-exp-step') || [])]
check('展开区最多列 6 条最近动作，最新的在最上', manySteps.length === 6 && (manySteps[0]?.querySelector('i')?.textContent || '') === 'file-25.jsx')

// ── 5.5 实时（2026-12-19）：状态由 live 步骤流判定，不等巡检快照 ──────────
//
// 巡检快照（activity）是 1.2 秒一拍的；以前成员行要等这一拍才从"空闲"变"在跑"，
// 看起来像卡住。现在只看 live 的步骤流（ok === null = 工具还在跑，40ms 一帧）。
const LIVE_ONLY = {
  ...TEAM_THREAD,
  busy: true,
  activity: [],
  workers: {},
  steps: [
    { agent: '前端', name: 'edit', label: '修改', target: 'main.jsx', ok: null, startedAt: now - 5000 },
  ],
}
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: LIVE_ONLY, onChat: () => {}, onClose: () => {} }))
})
check(
  '巡检快照还没跟上时，live 步骤流也能判定成员在跑（不等下一拍）',
  !!rowOf('前端')?.querySelector('.wb-mstat.on'),
  rowOf('前端')?.querySelector('.wb-mstat')?.className,
)
check(
  '在跑行写的是正在跑的那个工具',
  (rowOf('前端')?.querySelector('.wb-mline')?.textContent || '').includes('main.jsx'),
  rowOf('前端')?.querySelector('.wb-mline')?.textContent,
)
check(
  '在跑行的秒表从这一步开始起跳',
  /^\d+s$/.test(cell('前端', '.wb-mcount')),
  cell('前端', '.wb-mcount'),
)

// 完成态：最后一条是思考正文时，不把它当动作行（截图踩过：一屏 thinking 糊在成员名下面）
const THINK_DONE = {
  ...TEAM_THREAD,
  busy: false,
  activity: [],
  workers: { 前端: { agent: '前端', taskId: 't3', status: 'done', at: now } },
  steps: [
    { agent: '前端', name: 'edit', label: '修改', target: 'main.jsx', ok: true, ms: 800, startedAt: now - 9000 },
    { agent: '前端', name: 'thinking', label: '思考', target: 'thinking: app.js uses doc…', ok: true, ms: 100, startedAt: now - 1000 },
  ],
}
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: THINK_DONE, onChat: () => {}, onClose: () => {} }))
})
check(
  '完成态不把思考正文当动作行（退回最近一条真正的动作）',
  (rowOf('前端')?.querySelector('.wb-mline')?.textContent || '').includes('main.jsx') &&
    !(rowOf('前端')?.querySelector('.wb-mline')?.textContent || '').includes('thinking'),
  rowOf('前端')?.querySelector('.wb-mline')?.textContent,
)

// ── 6. 空闲 ─────────────────────────────────────────────────────────────
await act(async () => {
  root.render(h(mod.TeamLivePanel, { thread: IDLE_THREAD, onChat: () => {}, onClose: () => {} }))
})
check('这一轮没有任务时进度整节不出现（不留空文案）', !host.querySelector('.tl-prog') && host.querySelectorAll('.tl-prog-row').length === 0)
check('空闲成员只留一行（不写第二行占位文案）', host.querySelectorAll('.wb-msub').length === 0)
check('空闲成员不写用时', host.querySelectorAll('.wb-mcount').length === 0)
check('空闲成员的行带 idle 标记', host.querySelectorAll('.wb-mrow.idle').length === 3)
check('没有产出时产出整节不出现（不留空文案）', !host.querySelector('.tl-prod') && host.querySelectorAll('.tl-sum').length === 0)
check(
  '两节的空态文案连结构一起删掉（只剩成员区的「这个团队还没有成员」）',
  !component.includes('本轮还没有任务') && !component.includes('本轮还没有交付物') && component.includes('这个团队还没有成员'),
)

// ── 7. 悬浮私聊卡挂载 ───────────────────────────────────────────────────
let dmClosed = 0
await act(async () => {
  root.render(h(mod.MemberDmCard, { name: '前端', agentId: 'a2', avatar: '', onClose: () => { dmClosed += 1 } }))
})
await act(async () => {
  await new Promise((r) => setTimeout(r, 60))
})
const ensure = calls.find((c) => c.cmd === 'ensureDirect')
check('私聊走 ensureDirect(agentId)', ensure?.payload?.agentId === 'a2', JSON.stringify(ensure?.payload))
check('私聊历史按 direct 组的 groupId 拉', !!calls.find((c) => c.cmd === 'thread' && c.payload?.groupId === 'direct-a2'))
check('私聊历史消息上屏', (document.body.textContent || '').includes('加好了，就在成员行上。'))
check('拉私聊历史不会带当前团队的 groupId', !calls.some((c) => c.cmd === 'thread' && c.payload?.groupId === 'g1'))
check('悬浮卡不是常驻的（按需渲染 .dm-float）', !!host.querySelector('.dm-float'))

const input = host.querySelector('.dm-float-input input')
const button = host.querySelector('.dm-float-input button')
check('输入框和发送按钮都在', !!input && !!button)
const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
await act(async () => {
  setter.call(input, '再帮我看看深色模式')
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
})
await act(async () => {
  button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 60))
})
const sent = calls.find((c) => c.cmd === 'sendAsync')
check('发送走 sendAsync', !!sent, JSON.stringify(calls.map((c) => c.cmd)))
check(
  '发送带 groupId + chatOnly，且不带 directTo',
  sent?.payload?.groupId === 'direct-a2' && sent?.payload?.chatOnly === true && !('directTo' in (sent?.payload || {})),
  JSON.stringify(sent?.payload),
)
check('发送后输入框清空', (host.querySelector('.dm-float-input input')?.value || '') === '')

await act(async () => {
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }))
})
check('Esc 能关悬浮私聊卡', dmClosed === 1)

// ── 8. 样式 ─────────────────────────────────────────────────────────────
check('成员行 / 分节 / 列表容器的样式来自 flow-board.css（Orca 那套）', boardCss.includes('.wb-mrow') && boardCss.includes('.wb-sec') && boardCss.includes('.wb-list'))
check('team-live.css 不另抄一份 Orca 行布局', !/grid-template-columns/.test(teamLiveCss))
check('team-live.css 只引用 --wb-* 令牌、不自己定义', !/--wb-[\w-]+\s*:/.test(teamLiveCss))
check('令牌作用域已经扩到面板（浅色）', /\.flow-full,\s*\.pane-live\s*\{/.test(boardCss))
check('令牌作用域已经扩到面板（深色）', /body\[data-ds-dark-theme\] \.flow-full,\s*body\[data-ds-dark-theme\] \.pane-live\s*\{/.test(boardCss))
check('面板样式不写 !important', !/!important/.test(teamLiveCss))
check('状态点不脉冲', /animation:\s*none/.test(block(teamLiveCss, '.pane-live .wb-mstat.on')))
check('面板自身不铺底色（不画卡片）', !/background/.test(block(teamLiveCss, '.pane-live')))
check(
  '产出区不撑满（内容少时卡片就矮）',
  /flex:\s*0 1 auto/.test(block(teamLiveCss, '.tl-prod')) && !/min-height:\s*96px/.test(block(teamLiveCss, '.tl-prod')),
)
check('台账版样式删干净（符号列 / 块状光标 / 等宽日志带）', !/\.tl-row|\.tl-sym|\.tl-caret|tl-blink|\.tl-log-body|monospace/.test(teamLiveCss) && !component.includes('tl-row'))
check(
  '面板不画分隔条（头部下沿 / 展开区上沿 / 进度区上沿 / 产出区上沿 / 总结展开区上沿）',
  !/border-bottom/.test(block(teamLiveCss, '.pane-live-head')) &&
    !/border-top/.test(block(teamLiveCss, '.tl-prog')) &&
    !/border-top/.test(block(teamLiveCss, '.tl-prod')) &&
    !/border-top/.test(block(teamLiveCss, '.tl-sum-exp')) &&
    /border-top:\s*0/.test(block(teamLiveCss, '.pane-live .wb-mexp')),
)
check(
  '产出总结行是单行省略（不换行、不撑高）',
  /text-overflow:\s*ellipsis/.test(block(teamLiveCss, '.tl-sum-t')) && /white-space:\s*nowrap/.test(block(teamLiveCss, '.tl-sum-t')),
)
check(
  '展开后整句放出来（原生 title 提示被 main.jsx 全局关掉，只能靠展开看全）',
  /white-space:\s*normal/.test(block(teamLiveCss, '.tl-sum.open .tl-sum-t')),
)
check(
  '总结行图标是单色（用 --wb-* 令牌，不写死颜色）',
  /color:\s*var\(--wb-faint\)/.test(block(teamLiveCss, '.tl-sum-ic')) && !/#[0-9a-f]{3,6}/i.test(block(teamLiveCss, '.tl-sum-ic')),
)
check(
  '进度行是单行省略（不换行、不撑高）',
  /text-overflow:\s*ellipsis/.test(block(teamLiveCss, '.tl-prog-t')) && /white-space:\s*nowrap/.test(block(teamLiveCss, '.tl-prog-t')),
)
check(
  '进度图标只用 --wb-* 令牌（实心勾 / 空心圆都不写死颜色）',
  /color:\s*var\(--wb-muted\)/.test(block(teamLiveCss, '.tl-prog-ic.done')) &&
    /stroke:\s*var\(--wb-surface\)/.test(block(teamLiveCss, '.tl-prog-ic.done path')) &&
    !/#[0-9a-f]{3,6}/i.test(block(teamLiveCss, '.tl-prog-ic')),
)
check(
  '进度状态词按状态上色（用 --wb-* 令牌，不写死颜色）',
  /color:\s*var\(--wb-run\)/.test(block(teamLiveCss, '.tl-prog-w.running')) &&
    /color:\s*var\(--wb-wait\)/.test(block(teamLiveCss, '.tl-prog-w.pending')) &&
    /color:\s*var\(--wb-bad\)/.test(block(teamLiveCss, '.tl-prog-w.failed')) &&
    /color:\s*var\(--wb-bad\)/.test(block(teamLiveCss, '.tl-prog-w.blocked')),
)
check(
  '分节计数 / 负责人 / 文件数都是次要灰（不抢标题）',
  /color:\s*var\(--wb-faint\)/.test(block(teamLiveCss, '.tl-sec-n')) &&
    /color:\s*var\(--wb-faint\)/.test(block(teamLiveCss, '.tl-prog-who')) &&
    /color:\s*var\(--wb-faint\)/.test(block(teamLiveCss, '.tl-sum-n')),
)
check('头部进度条的结构与样式都删干净', !component.includes('pane-live-prog') && !/\.pane-live-prog/.test(teamLiveCss))
check(
  '成员产物（按成员分组）的结构与样式都删干净',
  !component.includes('tl-prod-g') &&
    !component.includes('memberFiles') &&
    !/\.tl-prod-g|\.tl-prod-f|\.tl-prod-dir|\.tl-prod-base/.test(teamLiveCss),
)
check('本轮流水的结构与样式都删干净', !component.includes('tl-log') && !component.includes('stepEvent') && !/\.tl-log/.test(teamLiveCss))
check('产出区只引用 --wb-* 令牌（不自己定义颜色）', !/--tl-[\w-]+\s*:/.test(teamLiveCss))
check('私聊图标默认隐藏（hover / 选中才浮出）', /opacity:\s*0/.test(block(boardCss, '.wb-mpin')))
check(
  '不画头像 / 彩色胶囊 / 脉冲圆点',
  !/\.team-mem/.test(teamLiveCss) && !/mem-state-pulse/.test(teamLiveCss) && !/\.avatar/.test(teamLiveCss.replace(/\.dm-float-head \.avatar/g, '')),
)
check(
  '悬浮私聊卡是 fixed 小卡，不是面板',
  /\.dm-float\s*\{[\s\S]{0,300}?position:\s*fixed;/.test(teamLiveCss) &&
    /\.dm-float\s*\{[\s\S]{0,300}?width:\s*\d+px;/.test(teamLiveCss),
)

await act(async () => {
  root.unmount()
})
await server.close()

console.log(failures ? `\n${failures} 项失败` : '\n团队实时（Orca 成员行 + 进度清单 + 产出总结 + 悬浮私聊）校验通过')
// 2026-12-19：原来写的是 process.exit(failures ? 1 : 0) —— 仓库规矩要求用 process.exitCode，
// 否则 runner 看不到失败（verify-test-hygiene 会拦），而且 process.exit 会截断 stdout。
process.exitCode = failures ? 1 : 0
