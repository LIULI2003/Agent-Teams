/** UI 设计工作台验收：P0 数据真源、P1 画布/交付闭环、P2 实时预览入口。 */
const { JSDOM } = await import('jsdom')
const fs = await import('node:fs')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
window.__AT_BRIDGE__ = null
window.matchMedia = window.matchMedia || ((query) => ({ matches: false, media: query, addListener() {}, removeListener() {} }))

const { createServer } = await import('vite')
const React = (await import('react')).default
const { renderToStaticMarkup } = await import('react-dom/server')
const gate = await import('../backend-ts/core/uiDesignGate.ts')

const server = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})

const lib = await server.ssrLoadModule('/src/lib/uiLibraries.js')
const proposalMod = await server.ssrLoadModule('/src/components/design-proposal-card.jsx')
const studioMod = await server.ssrLoadModule('/src/components/ui-design-studio.jsx')
const kitsMod = await server.ssrLoadModule('/src/lib/uiDesignKits.js')
const stateLib = await server.ssrLoadModule('/src/lib/uiDesignState.js')
const domainsMod = await server.ssrLoadModule('/src/lib/uiDesignDomains.js')
const apiMod = await server.ssrLoadModule('/src/lib/uiDesignApi.js')
const briefPanelMod = await server.ssrLoadModule('/src/components/design-brief-panel.jsx')
const pageMapMod = await server.ssrLoadModule('/src/components/page-map.jsx')
const directionGridMod = await server.ssrLoadModule('/src/components/direction-grid.jsx')
const confirmBarMod = await server.ssrLoadModule('/src/components/confirm-bar.jsx')
const kitDrawerMod = await server.ssrLoadModule('/src/components/kit-drawer.jsx')
const deliveryPanelMod = await server.ssrLoadModule('/src/components/delivery-panel.jsx')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

const defaults = lib.normalizeUiLibrarySettings('')
const reactProject = lib.parseProjectDesignContext({
  packageJsonText: JSON.stringify({
    name: 'balance-console',
    dependencies: { react: '^19.0.0', vite: '^7.0.0', '@mantine/core': '^8.0.0' },
    devDependencies: { tailwindcss: '^4.0.0', typescript: '^5.0.0' },
  }),
  fileNames: ['src/pages/Dashboard.tsx', 'vite.config.ts'],
  workspaceName: 'balance-console',
})
const vueProject = lib.parseProjectDesignContext({
  packageJsonText: JSON.stringify({
    name: 'shop-demo',
    dependencies: { vue: '^3.5.0', 'element-plus': '^2.10.0' },
    devDependencies: { typescript: '^5.6.0' },
  }),
  fileNames: ['src/pages/ProductList.vue'],
  workspaceName: 'shop-demo',
})

// ── 触发规则（保留原有关键约束）──
const planTasks = [
  { id: 't1', title: '实现模型余额总览', ask: '实现前端余额总览页面', owner: 'Qwen', role: '前端', deliverable: ['src/pages/Balance.tsx'] },
  { id: 't2', title: '实现余额接口', ask: '实现后端余额查询接口', owner: 'GLM', role: '后端', deliverable: ['backend/balance.ts'] },
]
const maintenanceTasks = [{
  id: 'fix-1',
  title: '修前端 P0/P1 缺陷',
  ask: '修 TodoView.vue 表单/展示的 priority 与字段不一致，补齐依赖并跑构建',
  owner: 'Qwen',
  role: '前端',
  deliverable: ['src/views/TodoView.vue', 'package.json'],
}]
check('只识别真正的前端开发任务', gate.isFrontendGraphTask(planTasks[0]) && !gate.isFrontendGraphTask(planTasks[1]))
check('字段修复和补依赖不触发 UI 设计', !gate.shouldOfferUiDesign('开始吧', maintenanceTasks))
check('明确的页面设计需求会触发 UI 设计', gate.shouldOfferUiDesign('重新设计登录页和团队工作台的视觉', planTasks))
check(
  '沿用现有视觉的执行规格禁止新增 UI 套件',
  gate.designBriefFromAnswer(JSON.stringify({ type: 'ui-design', choice: 'keep-existing' })).includes('不要引入新的 UI 套件'),
)
const payload = gate.buildUiDesignQuestionPayload({
  goal: '做一个商城系统',
  runId: 'run-1',
  workspacePath: 'D:\\shop',
  projectName: 'shop-demo',
  tasks: planTasks,
  triggerTaskId: 't1',
})
check('设计问题带完整任务计划', payload.tasks.length === 2 && payload.frontendTasks.length === 1)

// ── 目录 / Kit 仍然可用（makeDesignProposals 仅作为旧画布 fixture）──
const proposals = lib.makeDesignProposals({ prompt: '做一个 AI 团队数据仪表盘', settings: defaults, nonce: 2 })
check('目录包含至少 16 个开源 UI 体系', lib.UI_LIBRARY_CATALOG.length >= 16)
check('所有内置库均标注许可证', lib.UI_LIBRARY_CATALOG.every((library) => library.license && library.website))
check('至少提供 12 套完整设计 Kit', kitsMod.UI_DESIGN_KITS.length >= 12)
check('每套 Kit 至少 4 个页面', kitsMod.UI_DESIGN_KITS.every((kit) => kit.pages.length >= 4))
check('旧提案生成器仍可作为 fallback', proposals.length === 3 && proposals.every((item) => item.pages.length >= 4))
const studioDesign = lib.makeDesignProposals({
  prompt: 'AI 团队任务工作台',
  settings: { enabledIds: ['shadcn'], defaultId: 'shadcn' },
  project: reactProject,
  nonce: 0,
})[0]

// ── P0：商城简报按功能生成，每页有 source/confidence ──
const mallBrief = apiMod.normalizeBriefPayload(domainsMod.inferClientDesignBrief({
  goal: '做一个商城系统',
  projectName: 'shop-demo',
  tasks: [
    { id: 't1', title: '实现商品列表页', owner: 'Qwen', role: '前端', deliverable: ['src/pages/ProductList.vue'] },
    { id: 't2', title: '实现购物车', owner: 'Qwen', role: '前端' },
  ],
  projectContext: vueProject,
}))
const mallDirections = apiMod.normalizeDirectionsPayload(
  domainsMod.inferClientDesignDirections(mallBrief),
  mallBrief,
).directions

check(
  '商城简报至少覆盖登录/商品列表/详情/购物车/结算/订单',
  ['/login', '/products', '/products/:id', '/cart', '/checkout', '/orders'].every((route) =>
    mallBrief.pages.some((page) => page.route === route)),
  mallBrief.pages.map((page) => `${page.route}:${page.name}`).join('、'),
)
check(
  '每页都有真实路由和交付文件，禁止 HomePage 模板',
  mallBrief.pages.every((page) => page.files.length && page.files.every((file) => /^src\/(?:pages|views)\/.+\.vue$/.test(file)))
    && !mallBrief.pages.some((page) => page.files.some((file) => /HomePage\./.test(file))),
  mallBrief.pages.flatMap((page) => page.files).join('、'),
)
check(
  '每页都有 source 与 confidence',
  mallBrief.pages.every((page) => ['contract', 'repo', 'inferred'].includes(page.source) && Number.isFinite(page.confidence)),
)
check('本地兜底明确标记草稿推断', mallBrief.engine.provider === 'fallback' && mallBrief.engine.status === 'fallback')
const noSourceBrief = stateLib.normalizeDesignBrief({
  ...mallBrief,
  pages: mallBrief.pages.map((page, index) => (index === 0 ? { ...page, source: '', confidence: NaN } : page)),
}, mallBrief)
const noSourceValidation = stateLib.validateDesignBrief(noSourceBrief)
check(
  '无 source 的页面字段不能提交',
  !noSourceValidation.ok && noSourceValidation.issues.some((issue) => issue.field?.endsWith('.source')),
  noSourceValidation.issues.map((issue) => issue.message).join('；'),
)
check(
  '三套方向是同一页面且 token/字体/圆角/密度不同',
  mallDirections.length === 3
    && mallDirections.every((direction) => direction.pageId === mallBrief.primaryPageId)
    && new Set(mallDirections.map((direction) => direction.tokens.accent)).size === 3
    && new Set(mallDirections.map((direction) => direction.font)).size === 3
    && new Set(mallDirections.map((direction) => direction.radius)).size === 3
    && new Set(mallDirections.map((direction) => direction.density)).size === 3,
)

// ── 首屏结构：SSR 检查各面板 ──
const proposalHtml = renderToStaticMarkup(
  React.createElement(proposalMod.DesignProposalCard, {
    initialPrompt: '做一个商城系统',
    projectContext: vueProject,
    onCancel() {},
    onOpenStudio() {},
    onManageLibraries() {},
  }),
)
check('提案卡沿用输入框接管结构', proposalHtml.includes('plan-takeover design-proposal-card'))
check('生成中不拿旧方案占位', proposalHtml.includes('正在生成设计简报') && proposalHtml.includes('确认方案并继续'))
check('提案卡没有 88 组件素材墙和 03/04 死入口', !proposalHtml.includes('88') && !proposalHtml.includes('03 画布') && !proposalHtml.includes('04 交付'))

const briefPanelHtml = renderToStaticMarkup(
  React.createElement(briefPanelMod.DesignBriefPanel, {
    brief: mallBrief,
    engine: mallBrief.engine,
    scan: { pageCount: 1, operationCount: 3, entityCount: 3 },
    patchBrief() {},
    libraryOptions: [{ id: 'element-plus', name: 'Element Plus', packageName: 'element-plus' }],
    onManageLibraries() {},
  }),
)
check('简报面板展示项目/技术栈/目标', briefPanelHtml.includes('设计简报') && briefPanelHtml.includes('shop-demo') && briefPanelHtml.includes('设计目标'))
check('简报面板标记草稿推断', briefPanelHtml.includes('草稿推断') && briefPanelHtml.includes(mallBrief.engine.reason))
check('简报面板展示契约/仓库/推断统计', briefPanelHtml.includes('契约') && briefPanelHtml.includes('仓库') && briefPanelHtml.includes('推断'))
check('简报面板展示扫描证据', briefPanelHtml.includes('个页面文件') && briefPanelHtml.includes('个接口'))

const pageMapHtml = renderToStaticMarkup(
  React.createElement(pageMapMod.PageMap, { brief: mallBrief, onChangePage() {} }),
)
check(
  '功能地图逐页显示名称/路由/用途/交付文件',
  pageMapHtml.includes('页面名称') && pageMapHtml.includes('路由') && pageMapHtml.includes('页面用途') && pageMapHtml.includes('交付文件'),
)
check(
  '功能地图展示六页真实路由',
  ['/login', '/products', '/products/:id', '/cart', '/checkout', '/orders'].every((route) => pageMapHtml.includes(route)),
)
check('功能地图显示来源与置信度', pageMapHtml.includes('推断') && pageMapHtml.includes('%'))
check('功能地图没有 HomePage', !pageMapHtml.includes('HomePage'))
check('功能地图字段带来源或不编造提示', pageMapHtml.includes('username') || pageMapHtml.includes('按线框交付'))

const directionGridHtml = renderToStaticMarkup(
  React.createElement(directionGridMod.DirectionGrid, {
    brief: mallBrief,
    directions: mallDirections,
    selectedId: '',
    onSelect() {},
    onOpenKit() {},
    onReroll() {},
    engine: mallBrief.engine,
  }),
)
check('方向网格渲染三张真实预览卡', (directionGridHtml.match(/class="ud-preview/g) || []).length >= 3)
check(
  '三张方向卡是同一页面的迷你 AppShell',
  (directionGridHtml.match(/商品列表/g) || []).length >= 3 && (directionGridHtml.match(/\/products/g) || []).length >= 3,
)
check('推荐方向只是高亮不是已选择', directionGridHtml.includes('推荐') && !directionGridHtml.includes('✓ 已选择'))
check(
  '方向卡显示 token/字体/圆角/密度',
  directionGridHtml.includes('design-token-swatches') && directionGridHtml.includes('圆角') && /compact|comfortable|standard/.test(directionGridHtml),
)
check('未选方向时提示点卡继续', directionGridHtml.includes('点一张方向卡即可继续'))

const confirmDisabledHtml = renderToStaticMarkup(
  React.createElement(confirmBarMod.ConfirmBar, {
    brief: mallBrief,
    selectedDirection: null,
    engine: mallBrief.engine,
    valid: true,
    issues: [],
    onConfirm() {},
    onOpenStudio() {},
    onKeepExistingRequest() {},
  }),
)
check(
  '未选方向时确认按钮 disabled',
  /<button[^>]*disabled=""[^>]*>确认方案并继续/.test(confirmDisabledHtml.replace(/\n/g, '')),
)
check('未选方向时底栏写清楚下一步', confirmDisabledHtml.includes('点一张方向卡即可继续'))
const confirmSelectedHtml = renderToStaticMarkup(
  React.createElement(confirmBarMod.ConfirmBar, {
    brief: mallBrief,
    selectedDirection: mallDirections[1],
    engine: mallBrief.engine,
    valid: true,
    issues: [],
    onConfirm() {},
    onOpenStudio() {},
    onKeepExistingRequest() {},
  }),
)
check('选中方向后底栏显示名称/页数/密度', confirmSelectedHtml.includes(mallDirections[1].name) && confirmSelectedHtml.includes('6 页') && confirmSelectedHtml.includes('compact'))
check('选中后确认按钮可用', !/<button[^>]*disabled=""[^>]*>确认方案并继续/.test(confirmSelectedHtml.replace(/\n/g, '')))

// ── P1：交付面板包含完整规格 ──
const deliveryProject = stateLib.makeDesignProject({
  design: apiMod.directionToSourceDesign(mallDirections[0], mallBrief),
  prompt: '做一个商城系统',
  brief: mallBrief,
  projectContext: vueProject,
})
const deliveryReadiness = stateLib.deliveryReadiness(deliveryProject)
const deliveryPanelHtml = renderToStaticMarkup(
  React.createElement(deliveryPanelMod.DeliveryPanel, {
    open: true,
    readiness: deliveryReadiness,
    delivery: deliveryReadiness.delivery,
    revision: deliveryProject.revision,
    onClose() {},
    onApply() {},
    onFixIssue() {},
  }),
)
check(
  '交付清单覆盖页面/路由/组件/令牌/断点/文件/验收命令',
  ['页面清单与路由', '组件清单', '设计令牌', '响应式断点', '技术文件与依赖', '验收标准与构建命令'].every((label) => deliveryPanelHtml.includes(label)),
)
check(
  '交付前统一检查含七项',
  ['页面', '路由', '组件', '令牌', '断点', '修改文件', '验收命令'].every((label) => deliveryPanelHtml.includes(label)),
)
check('交付页面显示来源与字段', deliveryPanelHtml.includes('来源') && deliveryPanelHtml.includes('字段'))
check('应用并搭建是唯一最终动作', (deliveryPanelHtml.match(/应用并搭建/g) || []).length === 1)
check('提案卡不再有画布/交付死入口', !proposalHtml.includes('03 画布') && !proposalHtml.includes('04 交付'))

// ── 运行时：本地兜底、选择状态、页面编辑、恢复 ──
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
const questionId = 'verify-workbench-local'
window.localStorage.removeItem(stateLib.proposalStorageKey(questionId))
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
let confirmed = null
let enteredStudio = null
await React.act(async () => {
  root.render(
    React.createElement(proposalMod.DesignProposalCard, {
      initialPrompt: '做一个商城系统',
      projectContext: vueProject,
      questionId,
      onConfirm: async (answer) => { confirmed = answer; return { ok: true } },
      onOpenStudio: (design, prompt, brief) => { enteredStudio = { design, prompt, brief } },
      onManageLibraries() {},
    }),
  )
})
await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

const options = [...host.querySelectorAll('[role="option"]')]
const pageCards = [...host.querySelectorAll('.design-page-card')]
const confirmButton = () => [...host.querySelectorAll('button')].find((button) => button.textContent.includes('确认方案并继续'))
check('本地兜底加载六个页面', pageCards.length === 6, String(pageCards.length))
check('本地兜底加载三张方向卡', options.length === 3 && options.every((option) => option.querySelector('.ud-preview')))
check('推荐方向未被自动选中', options[0].textContent.includes('推荐') && !options[0].classList.contains('is-active'))
check('未选方向时确认按钮不可用', confirmButton()?.disabled === true)
check('底栏提示点方向卡继续', host.querySelector('.design-confirm-summary')?.textContent.includes('点一张方向卡即可继续'))

await React.act(async () => options[1].click())
check(
  '四个位置同步：卡片/勾选/底栏/按钮',
  options[1].classList.contains('is-active')
    && options[1].textContent.includes('✓ 已选择')
    && host.querySelector('.design-confirm-summary')?.textContent.includes(options[1].querySelector('.design-option-title b')?.textContent || '?')
    && confirmButton()?.disabled === false,
)
check(
  '页面编辑区显示真实路由文件',
  host.querySelector('input[aria-label="页面 2 路由"]')?.value === '/products'
    && host.querySelector('input[aria-label="页面 2 交付文件"]')?.value.includes('ProductList.vue'),
)
const firstPageInput = host.querySelector('input[aria-label="页面 1 名称"]')
await React.act(async () => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(firstPageInput, '')
  firstPageInput.dispatchEvent(new window.Event('input', { bubbles: true }))
})
check('页面名称不完整时不能确认', confirmButton()?.disabled === true && host.querySelector('.design-confirm-note')?.textContent.includes('缺少名称'))
const pageSourceAfterEdit = host.querySelector('.design-page-card .design-page-source')?.textContent
check('手动编辑页面降级为推断来源', pageSourceAfterEdit === '推断')

await React.act(async () => root.unmount())
host.remove()

const restoredHost = document.createElement('div')
document.body.append(restoredHost)
const restoredRoot = createRoot(restoredHost)
await React.act(async () => {
  restoredRoot.render(
    React.createElement(proposalMod.DesignProposalCard, {
      initialPrompt: '做一个商城系统',
      projectContext: vueProject,
      questionId,
      onConfirm: async () => ({ ok: true }),
      onOpenStudio() {},
      onManageLibraries() {},
    }),
  )
})
await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const restoredOptions = [...restoredHost.querySelectorAll('[role="option"]')]
check(
  '刷新后恢复简报与已选方向',
  restoredHost.querySelectorAll('.design-page-card').length === 6
    && restoredOptions[1]?.classList.contains('is-active'),
)
await React.act(async () => restoredRoot.unmount())
restoredHost.remove()
window.localStorage.removeItem(stateLib.proposalStorageKey(questionId))

// ── 运行时：后端模型路径 ──
{
  const originalHost = window.agentTeams
  const calls = []
  const modelBrief = apiMod.normalizeBriefPayload({
    ...mallBrief,
    engine: { provider: 'model', model: 'fake-model', status: 'ready', generatedAt: new Date().toISOString(), reason: '' },
    pages: mallBrief.pages.map((page, index) => ({
      ...page,
      source: index < 2 ? 'contract' : 'inferred',
      confidence: index < 2 ? 0.95 : 0.55,
      fields: page.fields.map((field) => ({ ...field, source: index < 2 ? 'contract' : 'inferred' })),
    })),
  })
  const modelDirections = mallDirections.map((direction) => ({ ...direction, source: 'model' }))
  window.agentTeams = {
    invoke: async (cmd) => {
      calls.push(cmd)
      if (cmd === 'settings') return { data: { uiLibraries: defaults } }
      if (cmd === 'uiDesignBrief') {
        return { data: { ok: true, brief: modelBrief, engine: modelBrief.engine, scan: { pageCount: 1, operationCount: 3, entityCount: 3, evidence: ['OpenAPI Product'] }, cached: false } }
      }
      if (cmd === 'uiDesignDirections') {
        return { data: { ok: true, directions: modelDirections, engine: { provider: 'model', status: 'ready' }, cached: false } }
      }
      return { data: null }
    },
  }
  const modelQuestionId = 'verify-workbench-model'
  window.localStorage.removeItem(stateLib.proposalStorageKey(modelQuestionId))
  const modelHost = document.createElement('div')
  document.body.append(modelHost)
  const modelRoot = createRoot(modelHost)
  let modelAnswer = null
  await React.act(async () => {
    modelRoot.render(
      React.createElement(proposalMod.DesignProposalCard, {
        initialPrompt: '做一个商城系统',
        projectContext: vueProject,
        questionId: modelQuestionId,
        onConfirm: async (answer) => { modelAnswer = answer; return { ok: true } },
        onOpenStudio() {},
        onManageLibraries() {},
      }),
    )
  })
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  check('前端调用后端简报与方向 RPC', calls.includes('uiDesignBrief') && calls.includes('uiDesignDirections'), calls.join(','))
  check(
    '模型简报不显示草稿推断',
    !modelHost.querySelector('.design-draft-banner') && modelHost.querySelector('.design-engine-badge')?.textContent.includes('模型生成'),
  )
  const modelOptions = [...modelHost.querySelectorAll('[role="option"]')]
  await React.act(async () => modelOptions[0].click())
  const modelConfirm = [...modelHost.querySelectorAll('button')].find((button) => button.textContent.includes('确认方案并继续'))
  await React.act(async () => { modelConfirm.click(); await Promise.resolve() })
  check(
    '确认提交携带模型简报来源',
    modelAnswer?.brief?.engine?.provider === 'model' && modelAnswer?.source === 'model',
    JSON.stringify(modelAnswer?.brief?.engine),
  )
  await React.act(async () => modelRoot.unmount())
  modelHost.remove()
  window.agentTeams = originalHost
  window.localStorage.removeItem(stateLib.proposalStorageKey(modelQuestionId))
}

// ── 组件抽屉：只列项目真实组件（B 方案，不拉 Uiverse 素材） ──
{
  const kitHost = document.createElement('div')
  document.body.append(kitHost)
  const kitRoot = createRoot(kitHost)
  const scan = {
    projectName: 'shop-demo',
    uiLibraryName: 'Element Plus',
    componentFiles: [
      { name: 'Button', file: 'src/components/Button.tsx' },
      { name: 'Card', file: 'src/components/Card.tsx' },
      { name: 'Input', file: 'src/components/Input.tsx' },
    ],
  }
  await React.act(async () => {
    kitRoot.render(
      React.createElement(kitDrawerMod.KitDrawer, {
        open: true,
        scan,
        direction: mallDirections[0],
        onClose() {},
      }),
    )
  })
  check('组件抽屉列出项目真实组件文件', kitHost.querySelectorAll('.kit-project-component').length === 3)
  check(
    '组件抽屉显示组件名与路径',
    kitHost.textContent.includes('Button') && kitHost.textContent.includes('src/components/Button.tsx'),
  )
  check(
    '组件抽屉不再拉 Uiverse 素材',
    !kitHost.querySelector('.kit-group')
      && !kitHost.querySelector('.kit-item')
      && !kitHost.textContent.includes('Uiverse'),
  )
  const pick = kitHost.querySelector('.kit-project-component button')
  await React.act(async () => { pick?.click(); await new Promise((resolve) => setTimeout(resolve, 0)) })
  check('点「用这个」会选中该组件', Boolean(kitHost.querySelector('.kit-project-component.is-selected')))
  await React.act(async () => kitRoot.unmount())
  kitHost.remove()
}

// ── P1：画布与交付 ──
const studioHtml = renderToStaticMarkup(
  React.createElement(studioMod.UiDesignStudio, {
    design: studioDesign,
    prompt: 'AI 团队任务工作台',
    projectContext: reactProject,
    questionId: 'ssr-studio',
    busy: false,
    onClose() {},
    onBuild() {},
  }),
)
check('画布包含图层树', studioHtml.includes('图层') && (studioHtml.includes('页面标题') || studioHtml.includes('侧边导航')))
check('画布包含三维设备预览', ['桌面', '平板', '手机'].every((label) => studioHtml.includes(label)))
check('画布包含设计检查器', studioHtml.includes('属性检查器') && studioHtml.includes('颜色与字体') && studioHtml.includes('组件显隐与顺序'))
check('画布页面可编辑', studioHtml.includes('当前页面') && studioHtml.includes('新建') && studioHtml.includes('检查并交付'))
check('画布保留 03/04 步骤', studioHtml.includes('03 画布') && !studioHtml.includes('04 交付确认'))

const studioHost = document.createElement('div')
document.body.append(studioHost)
const studioRoot = createRoot(studioHost)
const studioQuestionId = 'verify-studio-runtime'
window.localStorage.removeItem(stateLib.draftStorageKey(studioQuestionId))
let applyCalls = 0
let applyMessage = '模拟应用失败'
await React.act(async () => {
  studioRoot.render(
    React.createElement(studioMod.UiDesignStudio, {
      design: studioDesign,
      prompt: 'AI 团队任务工作台',
      projectContext: reactProject,
      questionId: studioQuestionId,
      busy: false,
      onClose() {},
      async onBuild() {
        applyCalls += 1
        return { ok: false, error: applyMessage }
      },
    }),
  )
})
const routeInput = [...studioHost.querySelectorAll('.ud-prop-grid input')]
  .find((input) => input.closest('label')?.textContent.startsWith('路由'))
await React.act(async () => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(routeInput, '/studio-route')
  routeInput.dispatchEvent(new window.Event('input', { bubbles: true }))
})
check('路由修改实时进入画布', studioHost.querySelector('.ud-artboard-label')?.textContent.includes('/studio-route'))
const accentInput = studioHost.querySelector('input[aria-label="强调色颜色"]')
await React.act(async () => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(accentInput, '#c24b36')
  accentInput.dispatchEvent(new window.Event('input', { bubbles: true }))
})
check('颜色修改实时进入预览令牌', studioHost.querySelector('.ud-preview')?.style.getPropertyValue('--ud-accent') === '#c24b36')
const saveButton = [...studioHost.querySelectorAll('button')].find((button) => button.textContent.trim() === '保存草稿')
await React.act(async () => saveButton.click())
check('保存草稿写入本地存储', Boolean(window.localStorage.getItem(stateLib.draftStorageKey(studioQuestionId))))
await React.act(async () => studioRoot.unmount())
studioHost.remove()

const restoredStudioHost = document.createElement('div')
document.body.append(restoredStudioHost)
const restoredStudioRoot = createRoot(restoredStudioHost)
await React.act(async () => {
  restoredStudioRoot.render(
    React.createElement(studioMod.UiDesignStudio, {
      design: studioDesign,
      prompt: 'AI 团队任务工作台',
      projectContext: reactProject,
      questionId: studioQuestionId,
      busy: false,
      onClose() {},
      async onBuild() {
        applyCalls += 1
        return { ok: false, error: applyMessage }
      },
    }),
  )
})
const restoredRoute = [...restoredStudioHost.querySelectorAll('.ud-prop-grid input')]
  .find((input) => input.closest('label')?.textContent.startsWith('路由'))
check('重新打开画布可恢复草稿', restoredRoute?.value === '/studio-route')
const deliveryButton = [...restoredStudioHost.querySelectorAll('.ud-studio-actions button')]
  .find((button) => button.textContent.trim() === '交付')
await React.act(async () => deliveryButton.click())
check(
  '交付确认展示结构化摘要',
  ['页面清单与路由', '组件清单', '设计令牌', '响应式断点', '验收标准与构建命令'].every((label) =>
    restoredStudioHost.querySelector('.ud-delivery')?.textContent.includes(label)),
)
check(
  '交付前统一检查页面路由组件令牌断点验收和文件',
  ['页面', '路由', '组件', '令牌', '断点', '修改文件', '验收命令'].every((label) =>
    restoredStudioHost.querySelector('.ud-delivery-checklist')?.textContent.includes(label)),
)
const applyButton = restoredStudioHost.querySelector('.ud-delivery footer button.primary')
await React.act(async () => { applyButton.click(); await Promise.resolve() })
check(
  '应用失败保留草稿并允许重试',
  applyCalls === 1
    && restoredStudioHost.querySelector('.ud-delivery-error')?.textContent.includes('草稿已保留')
    && restoredStudioHost.querySelector('.ud-delivery footer button.primary')?.textContent.includes('重试'),
)
applyMessage = '任务恢复失败，请重试'
await React.act(async () => { restoredStudioHost.querySelector('.ud-delivery footer button.primary').click(); await Promise.resolve() })
check(
  '任务恢复失败有独立分类和重试入口',
  restoredStudioHost.querySelector('.ud-delivery-error')?.classList.contains('kind-task')
    && restoredStudioHost.querySelector('.ud-delivery-error')?.textContent.includes('重试恢复任务'),
)
await React.act(async () => restoredStudioRoot.unmount())
restoredStudioHost.remove()
window.localStorage.removeItem(stateLib.draftStorageKey(studioQuestionId))

// ── 源码守卫：主路径、样式、实时预览 ──
const proposalSource = fs.readFileSync(new URL('./src/components/design-proposal-card.jsx', import.meta.url), 'utf8')
const designCss = fs.readFileSync(new URL('./src/design.css', import.meta.url), 'utf8')
const mainSource = fs.readFileSync(new URL('./src/main.jsx', import.meta.url), 'utf8')
const serverSource = fs.readFileSync(new URL('../backend-ts/server.ts', import.meta.url), 'utf8')
check('提案卡不再把 makeDesignProposals 当主路径', !proposalSource.includes('makeDesignProposals') && proposalSource.includes('loadDesignBrief'))
check('方向卡预览固定 16:10', /\.design-option-preview[^}]*aspect-ratio:\s*16\s*\/\s*10/s.test(designCss))
check('底部确认栏 sticky 不随内容滚走', /\.design-confirm-bar[^}]*position:\s*sticky/s.test(designCss))
check('服务端注册 uiDesignBrief / uiDesignDirections', serverSource.includes('createUiDesignRpc') && serverSource.includes('ui_design_briefs'))
check('应用后提供实时预览入口', mainSource.includes('实时预览') && mainSource.includes('setStagePane("browser")'))
check('应用后真正启动 dev server', mainSource.includes('uiDesignStartPreview') && mainSource.includes('startDesignPreview'))
check(
  '启动失败有日志与重试',
  mainSource.includes('design-preview-log') && mainSource.includes('重试启动') && mainSource.includes('预览启动失败'),
)
check(
  '自动识别 dev server 地址并打开内置浏览器',
  mainSource.includes('autoBrowserRef') && mainSource.includes('127\\.0\\.0\\.1') && mainSource.includes('openBrowser(m[0])'),
)
check(
  '浏览器优先 WebView，普通浏览器退回 iframe',
  mainSource.includes('<webview') && mainSource.includes('<iframe') && mainSource.includes('sandbox="allow-scripts'),
)
check(
  '加载失败显示日志与重试',
  mainSource.includes('browser-log') && mainSource.includes('查看日志') && mainSource.includes('重试') && mainSource.includes('onFail'),
)

await server.close()
console.log(`\n${failed === 0 ? 'UI 设计工作台验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
