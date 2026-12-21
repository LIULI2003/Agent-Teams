/**
 * 前端离线兜底：只用于“后端不可达 / 模型失败”时生成草稿推断。
 *
 * 主路径永远是后端 uiDesignBrief RPC。这里刻意保留与后端一致的功能流
 * （商城至少六页），避免在没有桥接的浏览器里退回通用 HomePage 模板。
 * 每一页都带 source:'inferred' + confidence，UI 会明确标「草稿推断」。
 */

const PAGE_FILE = /\.(?:tsx|jsx|vue|svelte)$/i

const MALL_PAGES = [
  { id: "login", name: "登录", route: "/login", purpose: "账号登录、错误反馈与会话建立", base: "Login", layout: "auth", components: ["AuthForm", "TextField", "Button"], fields: ["username", "password"], keywords: ["登录", "认证"] },
  { id: "products", name: "商品列表", route: "/products", purpose: "商品搜索、分类筛选与加入购物车", base: "ProductList", layout: "commerce", components: ["AppShell", "SearchBar", "FilterChips", "ProductCard"], fields: ["name", "price", "stock"], keywords: ["商品", "列表", "product"] },
  { id: "product-detail", name: "商品详情", route: "/products/:id", purpose: "商品信息、规格选择与购买入口", base: "ProductDetail", layout: "commerce", components: ["AppShell", "ProductGallery", "SpecSelector", "Button"], fields: ["name", "price", "description", "stock"], keywords: ["商品", "详情", "detail"] },
  { id: "cart", name: "购物车", route: "/cart", purpose: "修改数量、删除条目与合计金额", base: "Cart", layout: "commerce", components: ["AppShell", "CartLine", "QuantityStepper", "SummaryCard"], fields: ["productName", "price", "quantity", "subtotal"], keywords: ["购物车", "cart"] },
  { id: "checkout", name: "结算", route: "/checkout", purpose: "收货地址、支付方式与订单提交", base: "Checkout", layout: "auth", components: ["AppShell", "AddressForm", "PaymentMethod", "OrderSummary"], fields: ["address", "paymentMethod", "total"], keywords: ["结算", "支付", "checkout"] },
  { id: "orders", name: "订单", route: "/orders", purpose: "订单状态、金额与操作记录", base: "Orders", layout: "workspace", components: ["AppShell", "OrderTable", "StatusBadge", "EmptyState"], fields: ["orderNo", "status", "total"], keywords: ["订单", "order"] },
]

const TODO_PAGES = [
  { id: "login", name: "登录", route: "/login", purpose: "账号登录与会话建立", base: "Login", layout: "auth", components: ["AuthForm", "TextField", "Button"], fields: ["username", "password"], keywords: ["登录"] },
  { id: "overview", name: "待办总览", route: "/", purpose: "统计全部、待处理、进行中和已完成", base: "Overview", layout: "workspace", components: ["AppShell", "MetricGrid", "QuickAdd", "TaskList"], fields: ["title", "status"], keywords: ["总览", "统计"] },
  { id: "todos", name: "待办列表", route: "/todos", purpose: "搜索、筛选、分页、编辑和删除", base: "TodoList", layout: "workspace", components: ["AppShell", "SearchBar", "StatusFilter", "TaskTable"], fields: ["title", "priority", "status"], keywords: ["待办", "列表", "todo"] },
  { id: "todo-detail", name: "编辑待办", route: "/todos/:id", purpose: "标题、内容、优先级、状态与保存删除", base: "TodoDetail", layout: "focus", components: ["AppShell", "Form", "PriorityPicker", "Button"], fields: ["title", "content", "priority", "status"], keywords: ["编辑", "详情"] },
]

const DASHBOARD_PAGES = [
  { id: "overview", name: "数据总览", route: "/", purpose: "核心指标、趋势与异常", base: "Overview", layout: "analytics", components: ["AppShell", "MetricGrid", "TrendChart", "AlertList"], fields: ["metric", "value", "change"], keywords: ["总览", "指标"] },
  { id: "reports", name: "报表明细", route: "/reports", purpose: "按维度筛选、导出与对比", base: "Reports", layout: "workspace", components: ["AppShell", "FilterBar", "DataTable", "ExportButton"], fields: ["name", "value", "period"], keywords: ["报表", "明细"] },
  { id: "settings", name: "设置", route: "/settings", purpose: "数据源、成员与通知设置", base: "Settings", layout: "workspace", components: ["AppShell", "SettingsForm", "Switch", "Button"], fields: ["name", "enabled"], keywords: ["设置", "配置"] },
]

const TEAM_PAGES = [
  { id: "overview", name: "工作台", route: "/", purpose: "目标、任务和团队活动", base: "Workspace", layout: "workspace", components: ["AppShell", "SidebarNav", "MetricGrid", "TaskBoard"], fields: ["title", "status", "owner"], keywords: ["工作台", "总览"] },
  { id: "tasks", name: "任务看板", route: "/tasks", purpose: "任务状态、负责人和筛选", base: "TaskBoard", layout: "workspace", components: ["AppShell", "KanbanBoard", "TaskCard", "FilterBar"], fields: ["title", "status", "owner"], keywords: ["任务", "看板"] },
  { id: "runs", name: "执行轨迹", route: "/runs", purpose: "实时执行过程和工具输出", base: "Runs", layout: "focus", components: ["AppShell", "RunTimeline", "WorkerStack", "OutputPanel"], fields: ["step", "status"], keywords: ["执行", "轨迹"] },
]

const FLOWS = { mall: MALL_PAGES, todo: TODO_PAGES, dashboard: DASHBOARD_PAGES, team: TEAM_PAGES }

export function detectDesignDomain(goal = "", tasks = []) {
  const text = `${goal}\n${tasks.map((task) => `${task?.title || ""} ${task?.ask || ""}`).join("\n")}`
  if (/商城|电商|购物|商品|下单|购物车|结算|订单|店铺|sku|product|cart|checkout/i.test(text)) return "mall"
  if (/待办|任务清单|todo|to-do|checklist/i.test(text)) return "todo"
  if (/仪表盘|看板|数据|报表|分析|监控|dashboard|analytics|report/i.test(text)) return "dashboard"
  if (/客户|crm|线索|商机|customer/i.test(text)) return "dashboard"
  if (/团队|协作|工作台|项目|任务|team|workspace|project/i.test(text)) return "team"
  return "generic"
}

function pascal(value) {
  const words = String(value || "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(Boolean)
  if (!words.length) return "Page"
  return words.map((word) => word[0].toUpperCase() + word.slice(1)).join("")
}

function extensionOf(projectContext = {}, tasks = []) {
  const framework = String(projectContext.frameworkKey || "").toLowerCase()
  if (framework === "vue" || projectContext.framework === "Vue") return "vue"
  if (framework === "svelte") return "svelte"
  if (tasks.some((task) => (task.deliverable || []).some((file) => /\.vue$/i.test(String(file))))) return "vue"
  if (tasks.some((task) => (task.deliverable || []).some((file) => /\.tsx$/i.test(String(file))))) return "tsx"
  if (projectContext.language === "TypeScript" || /typescript/i.test(String(projectContext.contextLine || ""))) return "tsx"
  return "jsx"
}

function fileFor(page, projectContext, tasks) {
  const taskFile = tasks.flatMap((task) => task.deliverable || []).find((file) => PAGE_FILE.test(String(file)) && String(file).toLowerCase().includes(page.base.toLowerCase()))
  if (taskFile) return String(taskFile).replace(/\\/g, "/")
  const folder = (projectContext.pageFiles || []).some((file) => /\/views\//i.test(String(file))) ? "views" : "pages"
  return `src/${folder}/${page.base || pascal(page.name)}.${extensionOf(projectContext, tasks)}`
}

function taskFor(page, tasks, used) {
  let best = null
  for (const task of tasks) {
    if (used.has(task)) continue
    const text = `${task.title || ""} ${task.ask || ""}`
    let score = text.includes(page.name) ? 10 : 0
    for (const keyword of page.keywords) if (text.toLowerCase().includes(keyword.toLowerCase())) score += 2
    if (page.id === "product-detail" && /详情|detail/i.test(text)) score += 8
    if (page.id === "products" && /详情|detail/i.test(text)) score -= 6
    if (score > (best?.score || 0)) best = { task, score }
  }
  return best && best.score >= 4 ? best.task : null
}

/** 后端不可达时的最小草稿：仍按功能生成，不出现 HomePage 占位。 */
export function inferClientDesignBrief({ goal = "", tasks = [], projectContext = {}, projectName = "", reason = "后端简报不可用" } = {}) {
  const domain = detectDesignDomain(goal, tasks)
  const flow = FLOWS[domain]
  const used = new Set()
  const pages = (flow || TEAM_PAGES).map((spec) => {
    const task = taskFor(spec, tasks, used)
    if (task) used.add(task)
    const taskFile = task?.deliverable?.find((file) => PAGE_FILE.test(String(file)))
    return {
      id: spec.id,
      name: spec.name,
      route: spec.route,
      purpose: spec.purpose,
      files: [taskFile ? String(taskFile).replace(/\\/g, "/") : fileFor(spec, projectContext, tasks)],
      layout: spec.layout,
      components: spec.components,
      fields: spec.fields.map((name) => ({ name, type: "string", required: true, source: "inferred", confidence: 0.45 })),
      source: taskFile ? "inferred" : "inferred",
      confidence: taskFile ? 0.62 : 0.45,
      evidence: [taskFile ? `任务计划交付：${taskFile}` : "没有后端证据，按功能流生成线框"],
    }
  })
  const primary = pages.find((page) => page.layout !== "auth") || pages[0]
  const frontendTasks = tasks
    .filter((task) => /前端|ui|页面|界面|组件|样式/i.test(`${task.role || ""} ${task.ask || ""}`))
    .map((task) => ({
      id: String(task.id || task.title || ""),
      title: String(task.title || "前端任务"),
      owner: String(task.owner || "待分派"),
      deliverable: Array.isArray(task.deliverable) ? task.deliverable.map(String) : [],
    }))
  return {
    version: 3,
    goal: String(goal || "设计当前业务界面"),
    projectName: String(projectName || projectContext.projectName || ""),
    technologyStack: String(projectContext.contextLine || projectContext.summary || "沿用项目现有技术栈"),
    uiLibraryId: String(projectContext.existingLibraryIds?.[0] || projectContext.uiLibraryId || ""),
    uiLibraryName: String(projectContext.existingLibraryNames?.[0] || ""),
    packageName: "",
    changeType: "new",
    pages,
    currentPageId: pages[0]?.id || "",
    targetPageId: primary?.id || "",
    targetRegions: primary?.components.slice(0, 2) || [],
    primaryPageId: primary?.id || "",
    frontendTasks,
    reusableComponents: [...new Set(pages.flatMap((page) => page.components.slice(0, 2)))].slice(0, 6),
    responsive: ["desktop", "tablet", "mobile"],
    constraints: ["沿用现有技术栈和已分派任务", "页面、路由和组件必须进入真实代码"],
    dependencyPolicy: "allow",
    entities: [],
    apiOperations: [],
    evidence: [reason],
    engine: {
      provider: "fallback",
      model: "",
      status: "fallback",
      generatedAt: new Date().toISOString(),
      reason,
    },
  }
}

const DIRECTIONS = [
  {
    id: "quiet-operator", name: "Quiet Operator / 克制", subtitle: "暖白纸面 · 细边框 · 标准密度",
    description: "低噪音的运营界面，信息层级靠留白和字重建立，适合长时间操作。",
    recommended: true, font: "Inter / Noto Sans SC", radius: "10px", density: "standard",
    tokens: { background: "#F8F7F3", surface: "#FFFFFF", surfaceAlt: "#FBFAF6", text: "#171717", muted: "#77756E", accent: "#111111", accentText: "#FFFFFF", border: "#D8D5CC", soft: "#EFEDE6" },
  },
  {
    id: "precision-grid", name: "Precision Grid / 精密", subtitle: "冷灰网格 · 小圆角 · 紧凑密度",
    description: "更紧凑的表格与筛选密度，强调比较、批量和快速定位。",
    recommended: false, font: "IBM Plex Sans / Noto Sans SC", radius: "6px", density: "compact",
    tokens: { background: "#F4F6F7", surface: "#FFFFFF", surfaceAlt: "#F8FAFB", text: "#0F1720", muted: "#64707A", accent: "#1F4B5F", accentText: "#FFFFFF", border: "#D4DDE2", soft: "#EAF0F3" },
  },
  {
    id: "soft-editorial", name: "Soft Editorial / 柔和", subtitle: "米色画布 · 大圆角 · 舒适密度",
    description: "更大的留白和标题字，适合品牌展示、详情阅读和引导式表单。",
    recommended: false, font: "Source Serif 4 / Noto Serif SC", radius: "16px", density: "comfortable",
    tokens: { background: "#F6F1E8", surface: "#FFFDF9", surfaceAlt: "#FAF5EC", text: "#231F1A", muted: "#7B7064", accent: "#8A4B32", accentText: "#FFFFFF", border: "#E0D5C6", soft: "#F1E8DA" },
  },
]

export function inferClientDesignDirections(brief, reason = "后端方向不可用，使用同页三方向草稿") {
  const page = (brief?.pages || []).find((item) => item.id === brief.primaryPageId)
    || (brief?.pages || []).find((item) => item.layout !== "auth")
    || brief?.pages?.[0]
  return {
    version: 3,
    generatedAt: new Date().toISOString(),
    engine: { provider: "fallback", model: "", status: "fallback", reason },
    directions: DIRECTIONS.map((preset) => ({
      ...preset,
      source: "fallback",
      confidence: 0.5,
      pageId: page?.id || "",
      layout: page?.layout || "workspace",
      libraryId: brief?.uiLibraryId || "",
      libraryName: brief?.uiLibraryName || "",
      packageName: brief?.packageName || "",
      components: page?.components?.slice(0, 6) || [],
      sampleRows: (brief?.frontendTasks || []).slice(0, 3).map((task) => ({ title: task.title, owner: task.owner, status: "待开始" })),
    })),
  }
}
