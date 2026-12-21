/**
 * UI 设计简报（P0 数据层）。
 *
 * 真数据规则：
 *   1. 简报由后端/模型生成，前端不再用关键词猜页面；
 *   2. 每个页面字段必须带 source（contract / repo / inferred）与 confidence；
 *   3. 页面上的字段必须能在 OpenAPI / 实体里找到；找不到就降级为 inferred，不能冒充契约；
 *   4. 模型失败时才用确定性 fallback，并明确标成「草稿推断」。
 */
import { extractJson } from '../capability/planjson.ts'
import {
  contractFieldsForPage,
  scanDesignRepo,
  type RepoEntity,
  type RepoField,
  type RepoScan,
  type RepoApiOperation,
} from './uiDesignRepo.ts'

export type DesignSource = 'contract' | 'repo' | 'inferred'
export type DesignEngine = 'model' | 'fallback'

export interface DesignPageField {
  name: string
  type: string
  required: boolean
  source: DesignSource
  confidence: number
}

export interface DesignPage {
  id: string
  name: string
  route: string
  purpose: string
  files: string[]
  layout: string
  components: string[]
  fields: DesignPageField[]
  source: DesignSource
  confidence: number
  evidence: string[]
}

export interface DesignTaskLike {
  id?: string
  title?: string
  ask?: string
  owner?: string
  role?: string
  deliverable?: string[]
  phase?: string
}

export interface DesignBrief {
  version: 3
  goal: string
  projectName: string
  technologyStack: string
  uiLibraryId: string
  uiLibraryName: string
  packageName: string
  changeType: 'new' | 'redesign' | 'refinement'
  pages: DesignPage[]
  currentPageId: string
  targetPageId: string
  targetRegions: string[]
  primaryPageId: string
  frontendTasks: Array<{
    id: string
    title: string
    owner: string
    deliverable: string[]
  }>
  reusableComponents: string[]
  responsive: string[]
  constraints: string[]
  dependencyPolicy: 'allow' | 'reuse' | 'none'
  entities: Array<{ name: string; source: 'contract' | 'repo'; fields: RepoField[] }>
  apiOperations: RepoApiOperation[]
  evidence: string[]
  engine: {
    provider: DesignEngine
    model: string
    status: 'ready' | 'fallback'
    generatedAt: string
    reason: string
  }
}

export interface DesignDirection {
  id: string
  name: string
  subtitle: string
  description: string
  recommended: boolean
  source: DesignEngine
  confidence: number
  pageId: string
  layout: string
  libraryId: string
  libraryName: string
  packageName: string
  tokens: Record<string, string>
  font: string
  radius: string
  density: 'compact' | 'standard' | 'comfortable'
  components: string[]
  sampleRows: Array<{ title: string; owner: string; status: string }>
}

export interface DesignDirections {
  version: 3
  generatedAt: string
  directions: DesignDirection[]
  engine: {
    provider: DesignEngine
    model: string
    status: 'ready' | 'fallback'
    reason: string
  }
}

export interface DesignBriefInput {
  goal: string
  tasks: DesignTaskLike[]
  workspacePath?: string
  projectName?: string
  planMarkdown?: string
  scan?: RepoScan
  model?: string
}

export interface DesignValidation {
  ok: boolean
  issues: string[]
  brief: DesignBrief
}

const PAGE_FILE = /\.(?:tsx|jsx|vue|svelte|html)$/i
const SOURCES = new Set<DesignSource>(['contract', 'repo', 'inferred'])

const DOMAIN_RULES: Array<{ domain: string; pattern: RegExp }> = [
  { domain: 'mall', pattern: /商城|电商|购物|商品|下单|购物车|结算|订单|店铺|sku|product|cart|checkout|order/i },
  { domain: 'todo', pattern: /待办|任务清单|todo|to-do|checklist/i },
  { domain: 'crm', pattern: /crm|客户|线索|商机|销售|customer|lead/i },
  { domain: 'chat', pattern: /聊天|对话|消息|客服|会话|chat|message|inbox/i },
  { domain: 'content', pattern: /博客|文章|内容|发布|专栏|blog|post|article|cms/i },
  { domain: 'dashboard', pattern: /仪表盘|看板|数据|报表|分析|监控|dashboard|analytics|report|metric/i },
  { domain: 'team', pattern: /团队|协作|工作台|项目|任务|team|workspace|project|task/i },
]

interface DomainPageSpec {
  id: string
  name: string
  route: string
  purpose: string
  fileBase: string
  layout: string
  components: string[]
  fields: Array<{ name: string; type: string; required?: boolean }>
  keywords: string[]
}

interface DomainFlow {
  id: string
  label: string
  pages: DomainPageSpec[]
}

const MALL_FLOW: DomainFlow = {
  id: 'mall',
  label: '商城系统',
  pages: [
    {
      id: 'login', name: '登录', route: '/login', purpose: '账号登录、错误反馈与会话建立', fileBase: 'Login', layout: 'auth',
      components: ['AuthForm', 'TextField', 'Button', 'Alert'],
      fields: [
        { name: 'username', type: 'string', required: true },
        { name: 'password', type: 'string', required: true },
      ],
      keywords: ['用户', '账号', '登录', '认证'],
    },
    {
      id: 'products', name: '商品列表', route: '/products', purpose: '商品搜索、分类筛选与加入购物车', fileBase: 'ProductList', layout: 'commerce',
      components: ['AppShell', 'SearchBar', 'FilterChips', 'ProductCard', 'Pagination'],
      fields: [
        { name: 'name', type: 'string', required: true },
        { name: 'price', type: 'number', required: true },
        { name: 'coverUrl', type: 'string', required: false },
        { name: 'stock', type: 'number', required: true },
      ],
      keywords: ['商品', '产品', '列表', 'product', 'goods'],
    },
    {
      id: 'product-detail', name: '商品详情', route: '/products/:id', purpose: '商品信息、规格选择与购买入口', fileBase: 'ProductDetail', layout: 'commerce',
      components: ['AppShell', 'ProductGallery', 'SpecSelector', 'QuantityInput', 'Button'],
      fields: [
        { name: 'name', type: 'string', required: true },
        { name: 'price', type: 'number', required: true },
        { name: 'description', type: 'string', required: false },
        { name: 'stock', type: 'number', required: true },
      ],
      keywords: ['商品', '详情', 'product', 'detail'],
    },
    {
      id: 'cart', name: '购物车', route: '/cart', purpose: '修改数量、删除条目与合计金额', fileBase: 'Cart', layout: 'commerce',
      components: ['AppShell', 'CartLine', 'QuantityStepper', 'SummaryCard', 'Button'],
      fields: [
        { name: 'productName', type: 'string', required: true },
        { name: 'price', type: 'number', required: true },
        { name: 'quantity', type: 'number', required: true },
        { name: 'subtotal', type: 'number', required: true },
      ],
      keywords: ['购物车', 'cart', 'basket'],
    },
    {
      id: 'checkout', name: '结算', route: '/checkout', purpose: '收货地址、支付方式与订单提交', fileBase: 'Checkout', layout: 'auth',
      components: ['AppShell', 'AddressForm', 'PaymentMethod', 'OrderSummary', 'Button'],
      fields: [
        { name: 'address', type: 'string', required: true },
        { name: 'paymentMethod', type: 'string', required: true },
        { name: 'total', type: 'number', required: true },
      ],
      keywords: ['结算', '支付', 'checkout', 'payment'],
    },
    {
      id: 'orders', name: '订单', route: '/orders', purpose: '订单状态、金额与操作记录', fileBase: 'Orders', layout: 'workspace',
      components: ['AppShell', 'OrderTable', 'StatusBadge', 'Pagination', 'EmptyState'],
      fields: [
        { name: 'orderNo', type: 'string', required: true },
        { name: 'status', type: 'string', required: true },
        { name: 'total', type: 'number', required: true },
        { name: 'createdAt', type: 'string', required: false },
      ],
      keywords: ['订单', 'order', '购买记录'],
    },
  ],
}

const DOMAIN_FLOWS: Record<string, DomainFlow> = {
  mall: MALL_FLOW,
  todo: {
    id: 'todo', label: '待办应用',
    pages: [
      { id: 'login', name: '登录', route: '/login', purpose: '账号登录与会话建立', fileBase: 'Login', layout: 'auth', components: ['AuthForm', 'TextField', 'Button'], fields: [{ name: 'username', type: 'string', required: true }, { name: 'password', type: 'string', required: true }], keywords: ['登录', '认证'] },
      { id: 'overview', name: '待办总览', route: '/', purpose: '统计全部、待处理、进行中和已完成', fileBase: 'Overview', layout: 'workspace', components: ['AppShell', 'MetricGrid', 'QuickAdd', 'TaskList'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'status', type: 'string', required: true }], keywords: ['总览', '统计', '首页'] },
      { id: 'todos', name: '待办列表', route: '/todos', purpose: '搜索、筛选、分页、编辑和删除', fileBase: 'TodoList', layout: 'workspace', components: ['AppShell', 'SearchBar', 'StatusFilter', 'TaskTable', 'Pagination'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'priority', type: 'string', required: true }, { name: 'status', type: 'string', required: true }, { name: 'dueAt', type: 'string', required: false }], keywords: ['待办', '列表', '任务'] },
      { id: 'todo-detail', name: '编辑待办', route: '/todos/:id', purpose: '标题、内容、优先级、状态与保存删除', fileBase: 'TodoDetail', layout: 'focus', components: ['AppShell', 'Form', 'PriorityPicker', 'StatusPicker', 'Button'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'content', type: 'string', required: false }, { name: 'priority', type: 'string', required: true }, { name: 'status', type: 'string', required: true }], keywords: ['编辑', '详情'] },
    ],
  },
  crm: {
    id: 'crm', label: '客户管理',
    pages: [
      { id: 'login', name: '登录', route: '/login', purpose: '账号登录与权限校验', fileBase: 'Login', layout: 'auth', components: ['AuthForm', 'TextField', 'Button'], fields: [{ name: 'username', type: 'string', required: true }, { name: 'password', type: 'string', required: true }], keywords: ['登录'] },
      { id: 'dashboard', name: '销售总览', route: '/', purpose: '线索、商机与成交指标', fileBase: 'Dashboard', layout: 'analytics', components: ['AppShell', 'MetricGrid', 'TrendChart', 'PipelineBoard'], fields: [{ name: 'total', type: 'number' }, { name: 'stage', type: 'string' }], keywords: ['总览', '销售'] },
      { id: 'customers', name: '客户列表', route: '/customers', purpose: '客户搜索、分级与负责人', fileBase: 'CustomerList', layout: 'workspace', components: ['AppShell', 'SearchBar', 'CustomerTable', 'Tag', 'Pagination'], fields: [{ name: 'name', type: 'string', required: true }, { name: 'company', type: 'string', required: false }, { name: 'level', type: 'string', required: false }, { name: 'owner', type: 'string', required: true }], keywords: ['客户', 'customer'] },
      { id: 'customer-detail', name: '客户详情', route: '/customers/:id', purpose: '联系人、跟进记录与商机', fileBase: 'CustomerDetail', layout: 'focus', components: ['AppShell', 'ProfileCard', 'Timeline', 'DealList'], fields: [{ name: 'name', type: 'string', required: true }, { name: 'phone', type: 'string', required: false }, { name: 'stage', type: 'string', required: false }], keywords: ['客户', '详情'] },
    ],
  },
  chat: {
    id: 'chat', label: '消息应用',
    pages: [
      { id: 'login', name: '登录', route: '/login', purpose: '账号登录与会话建立', fileBase: 'Login', layout: 'auth', components: ['AuthForm', 'TextField', 'Button'], fields: [{ name: 'username', type: 'string', required: true }, { name: 'password', type: 'string', required: true }], keywords: ['登录'] },
      { id: 'inbox', name: '会话列表', route: '/', purpose: '最近会话、未读和搜索', fileBase: 'Inbox', layout: 'workspace', components: ['AppShell', 'ConversationList', 'SearchBar', 'Avatar'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'lastMessage', type: 'string' }, { name: 'unread', type: 'number' }], keywords: ['会话', '消息', '聊天'] },
      { id: 'conversation', name: '聊天窗口', route: '/channels/:id', purpose: '消息历史、输入与发送状态', fileBase: 'Conversation', layout: 'focus', components: ['AppShell', 'MessageList', 'Composer', 'TypingIndicator'], fields: [{ name: 'content', type: 'string', required: true }, { name: 'sender', type: 'string', required: true }, { name: 'createdAt', type: 'string' }], keywords: ['聊天', '对话', '消息'] },
    ],
  },
  content: {
    id: 'content', label: '内容管理',
    pages: [
      { id: 'posts', name: '文章列表', route: '/', purpose: '文章浏览、分类与分页', fileBase: 'PostList', layout: 'workspace', components: ['AppShell', 'PostCard', 'CategoryFilter', 'Pagination'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'summary', type: 'string' }, { name: 'publishedAt', type: 'string' }], keywords: ['文章', '内容', 'post'] },
      { id: 'post-detail', name: '文章详情', route: '/posts/:id', purpose: '正文、作者信息和相关推荐', fileBase: 'PostDetail', layout: 'focus', components: ['AppShell', 'ArticleBody', 'AuthorCard', 'RelatedPosts'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'content', type: 'string', required: true }, { name: 'author', type: 'string' }], keywords: ['文章', '详情'] },
      { id: 'editor', name: '内容编辑', route: '/admin/posts', purpose: '新建、编辑与发布状态', fileBase: 'PostEditor', layout: 'workspace', components: ['AppShell', 'Editor', 'PublishBar', 'TagInput'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'content', type: 'string', required: true }, { name: 'status', type: 'string' }], keywords: ['发布', '编辑'] },
    ],
  },
  dashboard: {
    id: 'dashboard', label: '数据总览',
    pages: [
      { id: 'overview', name: '数据总览', route: '/', purpose: '核心指标、趋势与异常', fileBase: 'Overview', layout: 'analytics', components: ['AppShell', 'MetricGrid', 'TrendChart', 'AlertList'], fields: [{ name: 'metric', type: 'string', required: true }, { name: 'value', type: 'number', required: true }, { name: 'change', type: 'number' }], keywords: ['总览', '指标', '数据'] },
      { id: 'reports', name: '报表明细', route: '/reports', purpose: '按维度筛选、导出与对比', fileBase: 'Reports', layout: 'workspace', components: ['AppShell', 'FilterBar', 'DataTable', 'ExportButton', 'Pagination'], fields: [{ name: 'name', type: 'string', required: true }, { name: 'value', type: 'number', required: true }, { name: 'period', type: 'string' }], keywords: ['报表', '明细', '分析'] },
      { id: 'settings', name: '设置', route: '/settings', purpose: '数据源、成员与通知设置', fileBase: 'Settings', layout: 'workspace', components: ['AppShell', 'SettingsForm', 'Switch', 'Button'], fields: [{ name: 'name', type: 'string', required: true }, { name: 'enabled', type: 'boolean' }], keywords: ['设置', '配置'] },
    ],
  },
  team: {
    id: 'team', label: '团队工作台',
    pages: [
      { id: 'overview', name: '工作台', route: '/', purpose: '目标、任务和团队活动', fileBase: 'Workspace', layout: 'workspace', components: ['AppShell', 'SidebarNav', 'MetricGrid', 'TaskBoard', 'ActivityFeed'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'status', type: 'string', required: true }, { name: 'owner', type: 'string' }], keywords: ['工作台', '总览'] },
      { id: 'tasks', name: '任务看板', route: '/tasks', purpose: '任务状态、负责人和筛选', fileBase: 'TaskBoard', layout: 'workspace', components: ['AppShell', 'KanbanBoard', 'TaskCard', 'FilterBar'], fields: [{ name: 'title', type: 'string', required: true }, { name: 'status', type: 'string', required: true }, { name: 'owner', type: 'string' }], keywords: ['任务', '看板', 'task'] },
      { id: 'runs', name: '执行轨迹', route: '/runs', purpose: '实时执行过程和工具输出', fileBase: 'Runs', layout: 'focus', components: ['AppShell', 'RunTimeline', 'WorkerStack', 'OutputPanel'], fields: [{ name: 'step', type: 'string', required: true }, { name: 'status', type: 'string', required: true }], keywords: ['执行', '轨迹', '运行'] },
    ],
  },
}

const ROUTE_KEYWORDS: Array<[RegExp, string]> = [
  [/商品|产品|product|goods/i, 'products'],
  [/详情|detail/i, 'detail'],
  [/购物车|cart/i, 'cart'],
  [/结算|支付|checkout|payment/i, 'checkout'],
  [/订单|order/i, 'orders'],
  [/客户|customer/i, 'customers'],
  [/用户|user|member|成员/i, 'users'],
  [/任务|task|todo/i, 'tasks'],
  [/项目|project/i, 'projects'],
  [/报表|report|分析|analytics/i, 'reports'],
  [/设置|setting|config/i, 'settings'],
  [/登录|login|signin/i, 'login'],
  [/聊天|消息|对话|chat|message/i, 'messages'],
  [/文章|post|article|blog/i, 'posts'],
]

function clean(value: unknown, max = 300): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values.filter(Boolean))]
}

function pascalCase(value: string): string {
  const words = String(value || '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!words.length) return 'Page'
  return words
    .map((word) => (/^[a-z]/.test(word) ? word[0].toUpperCase() + word.slice(1) : word[0] + word.slice(1)))
    .join('')
}

export function pageFileFor(name: string, scan?: RepoScan, explicitBase = ''): string {
  const extension = scan?.frameworkKey === 'vue'
    ? 'vue'
    : scan?.frameworkKey === 'svelte'
      ? 'svelte'
      : scan?.language === 'TypeScript'
        ? 'tsx'
        : 'jsx'
  const base = pascalCase(explicitBase || name || 'Page')
  const folder = scan?.pageFiles?.length && scan.pageFiles.every((page) => /\/views\//i.test(page.file))
    ? 'views'
    : 'pages'
  return `src/${folder}/${base}.${extension}`
}

export function detectDomain(goal: string, tasks: DesignTaskLike[] = []): string {
  const text = [goal, ...tasks.map((task) => `${task?.title ?? ''} ${task?.ask ?? ''}`)].join('\n')
  for (const rule of DOMAIN_RULES) if (rule.pattern.test(text)) return rule.domain
  return 'generic'
}

function frontendTasksOf(tasks: DesignTaskLike[]): DesignTaskLike[] {
  const filtered = tasks.filter((task) => {
    if (!task) return false
    const files = Array.isArray(task.deliverable) ? task.deliverable : []
    return /前端|ui|页面|界面|组件|样式|frontend/i.test(`${task.role ?? ''} ${task.ask ?? ''}`)
      || files.some((file) => PAGE_FILE.test(String(file)))
  })
  return filtered.length ? filtered : tasks
}

function taskForPage(page: DomainPageSpec, tasks: DesignTaskLike[], used: Set<DesignTaskLike>): DesignTaskLike | undefined {
  let best: { task: DesignTaskLike; score: number } | null = null
  for (const task of tasks) {
    if (used.has(task)) continue
    const text = `${task?.title ?? ''} ${task?.ask ?? ''}`
    let score = 0
    if (text.includes(page.name)) score += 10
    if (text.includes(page.fileBase)) score += 6
    for (const keyword of page.keywords) {
      if (keyword && text.toLowerCase().includes(keyword.toLowerCase())) score += Math.min(4, Math.max(1, keyword.length))
    }
    // 页面名是关键区分信号：商品列表任务不能同时充当商品详情。
    if (page.id === 'product-detail' && /详情|detail/i.test(text)) score += 8
    if (page.id === 'products' && /详情|detail/i.test(text)) score -= 6
    if (score > (best?.score ?? 0)) best = { task, score }
  }
  return best && best.score >= 4 ? best.task : undefined
}

function deliverableFile(task: DesignTaskLike | undefined): string[] {
  return Array.isArray(task?.deliverable)
    ? unique(task.deliverable.filter((file) => PAGE_FILE.test(String(file)))).map(String)
    : []
}

function fieldsForPage(
  spec: DomainPageSpec,
  scan: RepoScan | undefined,
): { fields: DesignPageField[]; entity: string; source: DesignSource; evidence: string[] } {
  if (scan) {
    const matched = contractFieldsForPage(scan, {
      name: spec.name,
      route: spec.route,
      purpose: spec.purpose,
      keywords: spec.keywords,
    })
    if (matched) {
      return {
        fields: matched.fields.slice(0, 8).map((field) => ({
          name: field.name,
          type: field.type,
          required: field.required,
          source: 'contract' as const,
          confidence: 0.95,
        })),
        entity: matched.entity,
        source: 'contract',
        evidence: [`契约实体 ${matched.entity} 提供 ${matched.fields.length} 个字段`],
      }
    }
  }
  return {
    fields: spec.fields.map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required !== false,
      source: 'inferred' as const,
      confidence: 0.55,
    })),
    entity: '',
    source: 'inferred',
    evidence: ['没有匹配到接口契约或实体，字段按最小可用线框推断'],
  }
}

function existingPageFile(spec: DomainPageSpec, scan: RepoScan | undefined): string {
  if (!scan?.pageFiles?.length) return ''
  const target = spec.fileBase.toLowerCase()
  const match = scan.pageFiles.find((page) =>
    page.file.toLowerCase().endsWith(`${target}.${page.file.split('.').pop()?.toLowerCase()}`)
    || page.route === spec.route)
  return match?.file || ''
}

function makePage(
  spec: DomainPageSpec,
  input: DesignBriefInput,
  scan: RepoScan | undefined,
  tasks: DesignTaskLike[],
  used: Set<DesignTaskLike>,
): DesignPage {
  const task = taskForPage(spec, tasks, used)
  if (task) used.add(task)
  const taskFiles = deliverableFile(task)
  const repoFile = existingPageFile(spec, scan)
  const files = taskFiles.length
    ? unique(taskFiles)
    : repoFile
      ? [repoFile]
      : [pageFileFor(spec.name, scan, spec.fileBase)]
  const contract = fieldsForPage(spec, scan)
  const source: DesignSource = contract.source === 'contract'
    ? 'contract'
    : repoFile
      ? 'repo'
      : 'inferred'
  const confidence = source === 'contract'
    ? 0.95
    : source === 'repo'
      ? 0.8
      : taskFiles.length
        ? 0.7
        : 0.55
  const evidence = [
    ...contract.evidence,
    taskFiles.length ? `任务计划交付：${taskFiles.join('、')}` : '',
    repoFile ? `仓库已有页面：${repoFile}` : '',
  ].filter(Boolean)
  return {
    id: spec.id,
    name: spec.name,
    route: spec.route,
    purpose: spec.purpose,
    files,
    layout: spec.layout,
    components: spec.components,
    fields: contract.fields,
    source,
    confidence,
    evidence,
  }
}

function genericPages(input: DesignBriefInput, scan: RepoScan | undefined): DesignPage[] {
  const tasks = frontendTasksOf(input.tasks).filter((task) => clean(task.title || task.ask))
  if (!tasks.length) {
    return [{
      id: 'overview', name: '工作台', route: '/', purpose: '承载当前任务的唯一页面', files: [pageFileFor('Workspace', scan, 'Workspace')],
      layout: 'workspace', components: ['AppShell', 'PageHeader', 'ContentPanel', 'EmptyState'],
      fields: [{ name: 'title', type: 'string', required: true, source: 'inferred', confidence: 0.5 }],
      source: 'inferred', confidence: 0.5, evidence: ['没有任务计划和契约，保留单页线框'],
    }]
  }
  return tasks.slice(0, 8).map((task, index) => {
    const rawTitle = clean(task.title || task.ask || `页面 ${index + 1}`, 80)
    const name = rawTitle.replace(/^(实现|开发|完成|搭建|创建|新增|重构)\s*/, '').replace(/(页面|界面|模块)$/, '') || rawTitle
    const routeKey = ROUTE_KEYWORDS.find(([pattern]) => pattern.test(`${rawTitle} ${task.ask ?? ''}`))?.[1]
    const route = routeKey === 'products' && /详情|detail/i.test(rawTitle) ? '/products/:id' : `/${routeKey || `page-${index + 1}`}`
    const taskFiles = deliverableFile(task)
    const file = taskFiles[0] || pageFileFor(name, scan)
    const contract = scan ? contractFieldsForPage(scan, { name, route, purpose: rawTitle, keywords: [name] }) : null
    const fields = contract
      ? contract.fields.slice(0, 8).map((field) => ({ ...field, source: 'contract' as const, confidence: 0.9 }))
      : [{ name: 'title', type: 'string', required: true, source: 'inferred' as const, confidence: 0.5 }]
    return {
      id: routeKey || `page-${index + 1}`,
      name,
      route,
      purpose: clean(task.ask || task.title || '业务页面', 120),
      files: unique([file]),
      layout: /详情|编辑|编辑|设置/i.test(rawTitle) ? 'focus' : 'workspace',
      components: ['AppShell', 'PageHeader', 'ContentPanel', 'ActionBar'],
      fields,
      source: contract ? 'contract' : taskFiles.length ? 'repo' : 'inferred',
      confidence: contract ? 0.9 : taskFiles.length ? 0.7 : 0.45,
      evidence: [
        contract ? `契约实体 ${contract.entity} 提供字段` : '',
        taskFiles.length ? `任务计划交付：${taskFiles.join('、')}` : '',
      ].filter(Boolean),
    }
  })
}

/** 确定性 fallback（模型失败时才使用）。每个页面都带 source 和 confidence。 */
export function inferDesignBrief(input: DesignBriefInput): DesignBrief {
  const scan = input.scan || scanDesignRepo(input.workspacePath || process.cwd(), { planMarkdown: input.planMarkdown })
  // 没有 package.json 时，至少从任务交付文件推断框架，避免把 .vue 项目写成 .jsx。
  if (scan.frameworkKey === 'unknown') {
    const files = input.tasks.flatMap((task) => (Array.isArray(task.deliverable) ? task.deliverable : []))
    if (files.some((file) => /\.vue$/i.test(String(file)))) scan.frameworkKey = 'vue'
    else if (files.some((file) => /\.svelte$/i.test(String(file)))) scan.frameworkKey = 'svelte'
    else if (files.some((file) => /\.tsx$/i.test(String(file)))) scan.frameworkKey = 'react'
  }
  const domain = detectDomain(input.goal, input.tasks)
  const flow = DOMAIN_FLOWS[domain]
  const tasks = frontendTasksOf(input.tasks)
  const used = new Set<DesignTaskLike>()
  const pages = flow
    ? flow.pages.map((spec) => makePage(spec, input, scan, tasks, used))
    : genericPages({ ...input, scan }, scan)
  const primary = pages.find((page) => page.layout !== 'auth') || pages[0]
  const reusable = unique([
    ...pages.flatMap((page) => page.components.slice(0, 2)),
  ]).slice(0, 6)
  const changeType: DesignBrief['changeType'] = /改版|重新设计|重做|换肤|redesign/i.test(input.goal)
    ? 'redesign'
    : /局部|微调|只改|refinement/i.test(input.goal)
      ? 'refinement'
      : 'new'
  return {
    version: 3,
    goal: clean(input.goal || '设计当前业务界面', 300),
    projectName: clean(input.projectName || scan.projectName, 120),
    technologyStack: scan.contextLine || '沿用项目现有技术栈',
    uiLibraryId: scan.uiLibraryId,
    uiLibraryName: scan.uiLibraryName,
    packageName: scan.uiLibraryPackage,
    changeType,
    pages,
    currentPageId: pages[0]?.id || '',
    targetPageId: primary?.id || '',
    targetRegions: primary?.components.slice(0, 2) || [],
    primaryPageId: primary?.id || '',
    frontendTasks: tasks.map((task, index) => ({
      id: clean(task.id || task.title || `task-${index + 1}`, 80),
      title: clean(task.title || task.ask || `前端任务 ${index + 1}`, 160),
      owner: clean(task.owner || '待分派', 80),
      deliverable: Array.isArray(task.deliverable) ? unique(task.deliverable.map(String)) : [],
    })),
    reusableComponents: reusable,
    responsive: ['desktop', 'tablet', 'mobile'],
    constraints: [
      '沿用现有技术栈和已分派任务',
      '页面、路由和组件必须进入真实代码',
      '空态、加载态、失败态和键盘操作必须可用',
    ],
    dependencyPolicy: 'allow',
    entities: scan.entities.slice(0, 12).map((entity) => ({
      name: entity.name,
      source: entity.source,
      fields: entity.fields,
    })),
    apiOperations: scan.apiOperations.slice(0, 40),
    evidence: scan.evidence,
    engine: {
      provider: 'fallback',
      model: '',
      status: 'fallback',
      generatedAt: new Date().toISOString(),
      reason: '模型未返回可用简报，使用确定性功能映射生成草稿',
    },
  }
}

function pagePathKey(value: string): string {
  return String(value || '')
    .replace(/:[^/]+/g, ':id')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function normalizeSource(value: unknown): DesignSource | '' {
  const text = String(value || '').toLowerCase()
  return SOURCES.has(text as DesignSource) ? (text as DesignSource) : ''
}

function normalizePage(
  value: Record<string, unknown>,
  index: number,
  input: DesignBriefInput,
  scan: RepoScan | undefined,
): DesignPage {
  const name = clean(value.name, 60) || `页面 ${index + 1}`
  const route = clean(value.route, 120)
  const files = Array.isArray(value.files) ? value.files.map((file) => clean(file, 240)).filter(Boolean) : []
  const fields = Array.isArray(value.fields)
    ? value.fields
        .map((field) => {
          const raw = (typeof field === 'string'
            ? { name: field, type: 'string', required: true, source: value.source, confidence: value.confidence }
            : field) as Record<string, unknown>
          const fieldName = clean(raw?.name, 80)
          if (!fieldName) return null
          return {
            name: fieldName,
            type: clean(raw?.type || 'string', 40),
            required: raw?.required !== false,
            source: normalizeSource(raw?.source) || 'inferred',
            confidence: Number.isFinite(Number(raw?.confidence)) ? Math.max(0, Math.min(1, Number(raw.confidence))) : 0.5,
          }
        })
        .filter(Boolean) as DesignPageField[]
    : []
  return {
    id: clean(value.id, 60) || `page-${index + 1}`,
    name,
    route: route || '/',
    purpose: clean(value.purpose, 200),
    files,
    layout: clean(value.layout || 'workspace', 30),
    components: Array.isArray(value.components) ? unique(value.components.map((item) => clean(item, 80))).slice(0, 12) : [],
    fields,
    source: normalizeSource(value.source) as DesignSource,
    confidence: Number.isFinite(Number(value.confidence)) ? Math.max(0, Math.min(1, Number(value.confidence))) : NaN,
    evidence: Array.isArray(value.evidence) ? value.evidence.map((item) => clean(item, 160)).slice(0, 6) : [],
  }
}

/**
 * schema 校验 + 规范化。模型输出不合法时返回 issues，调用方会再重试一次，
 * 仍失败才回退到 fallback。
 */
export function validateDesignBriefPayload(
  value: unknown,
  input: DesignBriefInput,
  scan?: RepoScan,
): DesignValidation {
  const fallback = inferDesignBrief({ ...input, scan })
  const resolvedScan = scan || input.scan
  const issues: string[] = []
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
  if (!raw) {
    return { ok: false, issues: ['模型输出不是 JSON 对象'], brief: fallback }
  }
  const rawPages = Array.isArray(raw.pages) ? raw.pages : []
  if (!rawPages.length) issues.push('简报缺少 pages')
  if (rawPages.length > 12) issues.push('页面数量超过 12，无法保证一次交付')
  const pages = rawPages.map((page, index) =>
    normalizePage((page && typeof page === 'object' ? page : {}) as Record<string, unknown>, index, input, scan))

  if (pages.length) {
    const domain = detectDomain(input.goal, input.tasks)
    if (domain === 'mall') {
      const keys = new Set(pages.map((page) => pagePathKey(page.route)))
      for (const required of ['/login', '/products', '/products/:id', '/cart', '/checkout', '/orders']) {
        if (!keys.has(required)) issues.push(`商城简报缺少必要页面：${required}`)
      }
    }
    for (const [index, page] of pages.entries()) {
      if (!page.name) issues.push(`第 ${index + 1} 页缺少名称`)
      if (!/^\//.test(page.route)) issues.push(`${page.name || `第 ${index + 1} 页`} 的路由必须以 / 开头`)
      if (!page.purpose) issues.push(`${page.name || `第 ${index + 1} 页`} 缺少用途`)
      if (!page.files.length) issues.push(`${page.name || `第 ${index + 1} 页`} 缺少交付文件`)
      if (page.files.some((file) => !PAGE_FILE.test(file))) {
        issues.push(`${page.name} 的交付文件必须是真实组件文件`)
      }
      if (resolvedScan?.frameworkKey === 'vue' && page.files.some((file) => !/\.vue$/i.test(file))) {
        issues.push(`${page.name} 是 Vue 项目，交付文件必须是 .vue`)
      }
      if (resolvedScan?.frameworkKey === 'react' && page.files.some((file) => !/\.(?:tsx|jsx)$/i.test(file))) {
        issues.push(`${page.name} 是 React 项目，交付文件必须是 .tsx/.jsx`)
      }
      if (!page.source) issues.push(`${page.name} 缺少 source（contract / repo / inferred）`)
      if (!Number.isFinite(page.confidence)) issues.push(`${page.name} 缺少 confidence`)
      if (page.source === 'repo' && !page.files.some((file) => file.includes('/'))) {
        issues.push(`${page.name} 标为 repo 但没有仓库文件证据`)
      }
      if (page.source === 'contract' && !page.fields.length) {
        issues.push(`${page.name} 标为 contract 但没有契约字段`)
      }
      const contractNames = new Set(
        (resolvedScan?.entities || []).flatMap((entity) => entity.fields.map((field) => field.name.toLowerCase())),
      )
      for (const field of page.fields) {
        if (!field.name) issues.push(`${page.name} 存在空字段`)
        if (field.source === 'contract' && contractNames.size && !contractNames.has(field.name.toLowerCase())) {
          issues.push(`${page.name} 的字段 ${field.name} 不在接口契约里`)
        }
      }
      if (page.fields.length && page.fields.every((field) => field.source === 'contract') && !contractNames.size) {
        issues.push(`${page.name} 声称字段来自契约，但仓库里没有可读取的契约`)
      }
      if (/HomePage\.(?:tsx|jsx|vue)$/i.test(page.files.join(' '))) {
        issues.push(`${page.name} 不允许使用通用 HomePage 模板文件`)
      }
    }
  }

  const normalized: DesignBrief = {
    ...fallback,
    goal: clean(raw.goal || input.goal || fallback.goal, 300),
    projectName: clean(raw.projectName || fallback.projectName, 120),
    technologyStack: clean(raw.technologyStack || fallback.technologyStack, 200),
    uiLibraryId: clean(raw.uiLibraryId || fallback.uiLibraryId, 80),
    uiLibraryName: clean(raw.uiLibraryName || fallback.uiLibraryName, 120),
    packageName: clean(raw.packageName || fallback.packageName, 120),
    changeType: ['new', 'redesign', 'refinement'].includes(String(raw.changeType))
      ? String(raw.changeType) as DesignBrief['changeType']
      : fallback.changeType,
    pages,
    currentPageId: clean(raw.currentPageId || fallback.currentPageId, 80),
    targetPageId: clean(raw.targetPageId || fallback.targetPageId, 80),
    targetRegions: Array.isArray(raw.targetRegions) ? unique(raw.targetRegions.map(String)).slice(0, 6) : fallback.targetRegions,
    primaryPageId: clean(raw.primaryPageId || fallback.primaryPageId, 80),
    responsive: Array.isArray(raw.responsive)
      ? unique(raw.responsive.map(String)).filter((id) => ['desktop', 'tablet', 'mobile'].includes(id))
      : fallback.responsive,
    constraints: Array.isArray(raw.constraints)
      ? unique(raw.constraints.map(String)).slice(0, 8)
      : fallback.constraints,
    reusableComponents: Array.isArray(raw.reusableComponents)
      ? unique(raw.reusableComponents.map(String)).slice(0, 10)
      : fallback.reusableComponents,
    engine: {
      provider: 'model',
      model: clean(input.model || '', 120),
      status: 'ready',
      generatedAt: new Date().toISOString(),
      reason: '',
    },
  }
  if (!normalized.responsive.length) issues.push('至少选择一个响应式范围')
  return { ok: issues.length === 0, issues, brief: normalized }
}

export function parseModelBrief(
  text: string,
  input: DesignBriefInput,
  scan?: RepoScan,
): DesignValidation {
  const parsed = extractJson(String(text || ''))
  if (!parsed) return { ok: false, issues: ['模型输出里找不到 JSON 对象'], brief: inferDesignBrief({ ...input, scan }) }
  return validateDesignBriefPayload(parsed, input, scan)
}

function scanEvidence(scan: RepoScan | undefined): string {
  if (!scan) return '没有仓库扫描结果'
  const lines = [
    `工作区：${scan.workspacePath}`,
    `框架：${scan.framework} / ${scan.language} / ${scan.contextLine}`,
    `UI 库：${scan.uiLibraryName || '未识别'}${scan.uiLibraryPackage ? ` (${scan.uiLibraryPackage})` : ''}`,
    scan.pageFiles.length ? `已有页面：${scan.pageFiles.slice(0, 12).map((page) => page.file).join('、')}` : '已有页面：无',
    scan.apiOperations.length ? `接口：${scan.apiOperations.slice(0, 16).map((op) => `${op.method} ${op.path}`).join('、')}` : '接口：无',
    scan.entities.length
      ? `实体：\n${scan.entities.slice(0, 8).map((entity) => `- ${entity.name}: ${entity.fields.slice(0, 10).map((field) => `${field.name}:${field.type}`).join(', ')}`).join('\n')}`
      : '实体：无',
    scan.evidence.length ? `证据：${scan.evidence.join('；')}` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

function taskEvidence(tasks: DesignTaskLike[]): string {
  if (!tasks.length) return '没有任务计划'
  return tasks.slice(0, 12).map((task) =>
    `- ${task.id || ''} ${task.title || ''}（${task.owner || '待分派'}${task.role ? ` / ${task.role}` : ''}）` +
    `${task.deliverable?.length ? ` → ${task.deliverable.join('、')}` : ''}`,
  ).join('\n')
}

/** 模型简报提示词。要求每个页面带 source/confidence，禁止编造契约字段。 */
export function buildBriefPrompt(input: DesignBriefInput): string {
  const scan = input.scan
  const domain = detectDomain(input.goal, input.tasks)
  const flow = DOMAIN_FLOWS[domain]
  const requiredFlows = domain === 'mall'
    ? '商城系统必须至少包含：登录 /login、商品列表 /products、商品详情 /products/:id、购物车 /cart、结算 /checkout、订单 /orders。'
    : flow
      ? `当前功能域是「${flow.label}」，请参考这些功能：${flow.pages.map((page) => `${page.name}(${page.route})`).join('、')}，但可以根据任务计划增删。`
      : '没有已知功能域，请严格按任务计划里的功能生成页面，不要套用通用工作台模板。'
  return [
    '你是产品设计负责人。请根据【任务计划】【仓库证据】【接口契约】生成一份可执行的 UI 设计简报。',
    '只输出一个 JSON 对象，不要 Markdown、不要解释。',
    '',
    '硬规则：',
    '1. 页面必须按功能生成，不按模板生成；不要出现 HomePage.jsx / 通用工作台占位页。',
    '2. 每个页面必须有 id、name、route、purpose、files、fields、source、confidence。',
    '3. source 只能是 contract / repo / inferred。',
    '   - contract：有 OpenAPI 或实体字段证据；fields 里的 name 必须逐字来自契约；',
    '   - repo：仓库里已有对应页面文件；',
    '   - inferred：没有证据的推断，confidence 不得高于 0.65。',
    '4. 没有契约依据的字段宁可不写或写最小线框字段，不能编造接口字段。',
    '5. route 必须以 / 开头；files 必须是真实前端组件文件路径，并与框架一致。',
    '6. 返回 3 到 8 个页面，覆盖用户能走通的主流程。',
    requiredFlows,
    '',
    'JSON 结构：',
    '{"goal":"","projectName":"","technologyStack":"","uiLibraryId":"","uiLibraryName":"","packageName":"","changeType":"new|redesign|refinement","primaryPageId":"","pages":[{"id":"products","name":"商品列表","route":"/products","purpose":"","files":["src/pages/ProductList.tsx"],"layout":"commerce","components":["ProductCard"],"fields":[{"name":"price","type":"number","required":true,"source":"contract","confidence":0.95}],"source":"contract","confidence":0.95,"evidence":["OpenAPI Product"]}],"responsive":["desktop","tablet","mobile"]}',
    '',
    `【用户目标】\n${input.goal || '（未提供）'}`,
    '',
    `【任务计划】\n${taskEvidence(input.tasks)}`,
    '',
    `【仓库与契约证据】\n${scanEvidence(scan)}`,
  ].join('\n')
}

const DIRECTION_PRESETS = [
  {
    id: 'quiet-operator',
    name: 'Quiet Operator / 克制',
    subtitle: '暖白纸面 · 细边框 · 标准密度',
    description: '低噪音的运营界面，信息层级靠留白和字重建立，适合长时间操作。',
    recommended: true,
    font: 'Inter / Noto Sans SC',
    radius: '10px',
    density: 'standard' as const,
    tokens: {
      background: '#F8F7F3', surface: '#FFFFFF', surfaceAlt: '#FBFAF6', text: '#171717',
      muted: '#77756E', accent: '#111111', accentText: '#FFFFFF', border: '#D8D5CC',
      soft: '#EFEDE6',
    },
  },
  {
    id: 'precision-grid',
    name: 'Precision Grid / 精密',
    subtitle: '冷灰网格 · 小圆角 · 紧凑密度',
    description: '更紧凑的表格与筛选密度，强调比较、批量和快速定位。',
    recommended: false,
    font: 'IBM Plex Sans / Noto Sans SC',
    radius: '6px',
    density: 'compact' as const,
    tokens: {
      background: '#F4F6F7', surface: '#FFFFFF', surfaceAlt: '#F8FAFB', text: '#0F1720',
      muted: '#64707A', accent: '#1F4B5F', accentText: '#FFFFFF', border: '#D4DDE2',
      soft: '#EAF0F3',
    },
  },
  {
    id: 'soft-editorial',
    name: 'Soft Editorial / 柔和',
    subtitle: '米色画布 · 大圆角 · 舒适密度',
    description: '更大的留白和标题字，适合品牌展示、详情阅读和引导式表单。',
    recommended: false,
    font: 'Source Serif 4 / Noto Serif SC',
    radius: '16px',
    density: 'comfortable' as const,
    tokens: {
      background: '#F6F1E8', surface: '#FFFDF9', surfaceAlt: '#FAF5EC', text: '#231F1A',
      muted: '#7B7064', accent: '#8A4B32', accentText: '#FFFFFF', border: '#E0D5C6',
      soft: '#F1E8DA',
    },
  },
]

/** 三个方向必须是同一个页面、不同 token/字体/圆角/密度。 */
export function inferDirections(brief: DesignBrief, reason = '模型未返回方向，按简报生成三套同页方向'): DesignDirections {
  const page = brief.pages.find((item) => item.id === brief.primaryPageId)
    || brief.pages.find((item) => item.layout !== 'auth')
    || brief.pages[0]
  const sampleRows = brief.frontendTasks.slice(0, 3).map((task) => ({
    title: task.title,
    owner: task.owner,
    status: '待开始',
  }))
  const directions: DesignDirection[] = DIRECTION_PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    subtitle: preset.subtitle,
    description: preset.description,
    recommended: preset.recommended,
    source: 'fallback',
    confidence: 0.6,
    pageId: page?.id || '',
    layout: page?.layout || 'workspace',
    libraryId: brief.uiLibraryId,
    libraryName: brief.uiLibraryName,
    packageName: brief.packageName,
    tokens: { ...preset.tokens },
    font: preset.font,
    radius: preset.radius,
    density: preset.density,
    components: page?.components.slice(0, 6) || [],
    sampleRows,
  }))
  return {
    version: 3,
    generatedAt: new Date().toISOString(),
    directions,
    engine: { provider: 'fallback', model: '', status: 'fallback', reason },
  }
}

export function buildDirectionsPrompt(brief: DesignBrief): string {
  const page = brief.pages.find((item) => item.id === brief.primaryPageId) || brief.pages[0]
  return [
    '你是 UI 视觉方向负责人。为下面这同一个页面生成三套可比较的视觉方向。',
    '只输出一个 JSON 对象，不要 Markdown、不要解释。',
    '三套方向必须使用同一个 pageId 和同一个页面结构，只改变设计令牌、字体、圆角、密度和组件强调；',
    '不能只是文字卡，前端会用 tokens 渲染三个迷你 AppShell。',
    'recommended 只能有一套为 true；source 固定为 model；confidence 0-1。',
    '',
    'JSON 结构：',
    '{"directions":[{"id":"quiet-operator","name":"","subtitle":"","description":"","recommended":true,"pageId":"","layout":"workspace","tokens":{"background":"#F8F7F3","surface":"#FFFFFF","surfaceAlt":"#FBFAF6","text":"#171717","muted":"#77756E","accent":"#111111","accentText":"#FFFFFF","border":"#D8D5CC","soft":"#EFEDE6"},"font":"Inter / Noto Sans SC","radius":"10px","density":"standard","components":["ProductCard"],"confidence":0.8}]}',
    '',
    `【页面】${page?.name || ''} ${page?.route || ''} · ${page?.purpose || ''}`,
    `【布局】${page?.layout || 'workspace'}`,
    `【页面组件】${(page?.components || []).join('、')}`,
    `【项目与 UI 库】${brief.projectName} · ${brief.technologyStack} · ${brief.uiLibraryName || '沿用现有组件'}`,
    `【目标】${brief.goal}`,
  ].join('\n')
}

export function validateDirectionsPayload(value: unknown, brief: DesignBrief): {
  ok: boolean
  issues: string[]
  result: DesignDirections
} {
  const fallback = inferDirections(brief, '模型方向不可用，退回同页三方向草稿')
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
  const list = Array.isArray(raw?.directions)
    ? raw.directions
    : Array.isArray(raw)
      ? raw
      : []
  const issues: string[] = []
  if (list.length !== 3) issues.push(`方向必须正好 3 套，当前 ${list.length} 套`)
  const page = brief.pages.find((item) => item.id === brief.primaryPageId)
    || brief.pages.find((item) => item.layout !== 'auth')
    || brief.pages[0]
  const directions: DesignDirection[] = list.slice(0, 3).map((item, index) => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const tokensRaw = (entry.tokens && typeof entry.tokens === 'object' ? entry.tokens : {}) as Record<string, unknown>
    const tokens = {
      background: clean(tokensRaw.background, 20),
      surface: clean(tokensRaw.surface, 20),
      surfaceAlt: clean(tokensRaw.surfaceAlt, 20),
      text: clean(tokensRaw.text, 20),
      muted: clean(tokensRaw.muted, 20),
      accent: clean(tokensRaw.accent, 20),
      accentText: clean(tokensRaw.accentText, 20),
      border: clean(tokensRaw.border, 20),
      soft: clean(tokensRaw.soft, 20),
    }
    if (!/^#[0-9a-f]{3,8}$/i.test(tokens.background)) issues.push(`第 ${index + 1} 套方向缺少背景色`)
    if (!/^#[0-9a-f]{3,8}$/i.test(tokens.text)) issues.push(`第 ${index + 1} 套方向缺少文字色`)
    if (!/^#[0-9a-f]{3,8}$/i.test(tokens.accent)) issues.push(`第 ${index + 1} 套方向缺少强调色`)
    const density = clean(entry.density, 20)
    if (!['compact', 'standard', 'comfortable'].includes(density)) issues.push(`第 ${index + 1} 套方向的密度不合法`)
    const pageId = clean(entry.pageId || page?.id, 80)
    if (page && pageId !== page.id) issues.push(`第 ${index + 1} 套方向必须使用同一个页面 ${page.id}`)
    const radius = clean(entry.radius || '10px', 20)
    if (!/^\d+(?:\.\d+)?(?:px|rem)$/.test(radius)) issues.push(`第 ${index + 1} 套方向的圆角不合法`)
    return {
      id: clean(entry.id || `direction-${index + 1}`, 60),
      name: clean(entry.name || `方向 ${index + 1}`, 80),
      subtitle: clean(entry.subtitle, 120),
      description: clean(entry.description, 200),
      recommended: entry.recommended === true,
      source: 'model',
      confidence: Number.isFinite(Number(entry.confidence)) ? Math.max(0, Math.min(1, Number(entry.confidence))) : 0.7,
      pageId,
      layout: clean(entry.layout || page?.layout || 'workspace', 30),
      libraryId: brief.uiLibraryId,
      libraryName: clean(entry.libraryName || brief.uiLibraryName, 80),
      packageName: brief.packageName,
      tokens,
      font: clean(entry.font || 'Inter / Noto Sans SC', 100),
      radius,
      density: density as DesignDirection['density'],
      components: Array.isArray(entry.components)
        ? unique(entry.components.map((component) => clean(component, 80))).slice(0, 8)
        : page?.components.slice(0, 6) || [],
      sampleRows: fallback.directions[index]?.sampleRows || [],
    }
  })
  if (directions.length === 3 && directions.filter((direction) => direction.recommended).length > 1) {
    issues.push('只能有一套方向被标记为推荐')
  }
  return {
    ok: issues.length === 0,
    issues,
    result: issues.length
      ? fallback
      : {
          version: 3,
          generatedAt: new Date().toISOString(),
          directions,
          engine: { provider: 'model', model: '', status: 'ready', reason: '' },
        },
  }
}

export function parseModelDirections(text: string, brief: DesignBrief): {
  ok: boolean
  issues: string[]
  result: DesignDirections
} {
  return validateDirectionsPayload(extractJson(String(text || '')) ?? null, brief)
}

/** 前端/画布共用的默认响应式断点由 uiDesignState/DESIGN_DEVICES 维护。 */
