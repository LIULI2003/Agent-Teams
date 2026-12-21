/**
 * 可直接套用的整套 UI 方案。
 *
 * 一个 Kit 不是一张页面截图，而是一套共享壳层、导航、主题和业务页面蓝图。
 * 生成器会把它与当前项目框架、已有依赖和用户需求组合成最终提案。
 */
export const UI_DESIGN_KITS = Object.freeze([
  {
    id: "agent-command-center",
    name: "Agent 协作控制台",
    libraryId: "shadcn",
    audience: "AI 团队与工程协作",
    mood: "克制、清晰、状态优先",
    pages: [
      { id: "overview", name: "工作台", route: "/", layout: "workspace", purpose: "目标、任务和团队活动" },
      { id: "tasks", name: "任务看板", route: "/tasks", layout: "workspace", purpose: "任务状态与分工" },
      { id: "runs", name: "执行轨迹", route: "/runs", layout: "focus", purpose: "实时执行和工具过程" },
      { id: "settings", name: "团队设置", route: "/settings", layout: "workspace", purpose: "成员、权限和模型" },
    ],
  },
  {
    id: "ai-ops-console",
    name: "AI 运维驾驶舱",
    libraryId: "dark-console",
    audience: "模型平台与实时监控",
    mood: "深色、高密度、实时反馈",
    pages: [
      { id: "overview", name: "运行总览", route: "/", layout: "analytics", purpose: "核心指标与告警" },
      { id: "models", name: "模型明细", route: "/models", layout: "analytics", purpose: "模型状态与用量" },
      { id: "runs", name: "实时任务", route: "/runs", layout: "focus", purpose: "运行过程和输出" },
      { id: "settings", name: "接入设置", route: "/settings", layout: "workspace", purpose: "网关与凭据" },
    ],
  },
  {
    id: "enterprise-operations",
    name: "企业运营后台",
    libraryId: "antd",
    audience: "管理后台与复杂业务",
    mood: "高信息密度、稳定、专业",
    pages: [
      { id: "dashboard", name: "运营总览", route: "/", layout: "analytics", purpose: "关键指标与趋势" },
      { id: "records", name: "业务明细", route: "/records", layout: "workspace", purpose: "筛选、表格与批量操作" },
      { id: "audit", name: "审计中心", route: "/audit", layout: "workspace", purpose: "日志、风险和追踪" },
      { id: "settings", name: "系统设置", route: "/settings", layout: "workspace", purpose: "组织、权限与集成" },
    ],
  },
  {
    id: "saas-growth",
    name: "SaaS 增长工作台",
    libraryId: "mantine",
    audience: "B2B SaaS 与增长团队",
    mood: "柔和、现代、重洞察",
    pages: [
      { id: "overview", name: "增长总览", route: "/", layout: "analytics", purpose: "漏斗、指标和趋势" },
      { id: "customers", name: "客户中心", route: "/customers", layout: "workspace", purpose: "客户与健康度" },
      { id: "billing", name: "收入与套餐", route: "/billing", layout: "commerce", purpose: "套餐、账单和续费" },
      { id: "settings", name: "工作区设置", route: "/settings", layout: "workspace", purpose: "团队与品牌" },
    ],
  },
  {
    id: "accessible-data-suite",
    name: "无障碍数据套件",
    libraryId: "radix-themes",
    audience: "公共部门与数据产品",
    mood: "高对比、明确、可访问",
    pages: [
      { id: "overview", name: "数据总览", route: "/", layout: "analytics", purpose: "关键指标" },
      { id: "explore", name: "数据探索", route: "/explore", layout: "workspace", purpose: "筛选和组合分析" },
      { id: "detail", name: "记录详情", route: "/records/:id", layout: "focus", purpose: "明细与操作历史" },
      { id: "settings", name: "偏好设置", route: "/settings", layout: "workspace", purpose: "显示、通知与权限" },
    ],
  },
  {
    id: "flowbite-admin",
    name: "Flowbite 轻量后台",
    libraryId: "flowbite-react",
    audience: "快速交付的运营后台",
    mood: "实用、清爽、上手快",
    pages: [
      { id: "dashboard", name: "仪表盘", route: "/", layout: "analytics", purpose: "核心经营指标" },
      { id: "users", name: "用户管理", route: "/users", layout: "workspace", purpose: "用户与权限" },
      { id: "content", name: "内容管理", route: "/content", layout: "workspace", purpose: "内容列表与发布" },
      { id: "settings", name: "系统设置", route: "/settings", layout: "workspace", purpose: "基础配置" },
    ],
  },
  {
    id: "vue-enterprise-suite",
    name: "Vue 企业应用套件",
    libraryId: "element-plus",
    audience: "Vue 管理台与业务系统",
    mood: "稳重、表单友好、信息完整",
    pages: [
      { id: "overview", name: "业务总览", route: "/", layout: "analytics", purpose: "经营指标" },
      { id: "orders", name: "订单中心", route: "/orders", layout: "workspace", purpose: "订单和状态流转" },
      { id: "people", name: "组织成员", route: "/members", layout: "workspace", purpose: "成员、角色和审批" },
      { id: "settings", name: "系统设置", route: "/settings", layout: "workspace", purpose: "策略与集成" },
    ],
  },
  {
    id: "vuetify-material-admin",
    name: "Vuetify Material 管理台",
    libraryId: "vuetify",
    audience: "Vue + Material Design",
    mood: "规整、层次清楚、移动端友好",
    pages: [
      { id: "overview", name: "总览", route: "/", layout: "analytics", purpose: "指标与图表" },
      { id: "users", name: "用户目录", route: "/users", layout: "workspace", purpose: "用户和数据表" },
      { id: "reports", name: "报表中心", route: "/reports", layout: "analytics", purpose: "导出和分析" },
      { id: "settings", name: "偏好设置", route: "/settings", layout: "workspace", purpose: "主题和通知" },
    ],
  },
  {
    id: "nuxt-product-suite",
    name: "Nuxt 产品工作台",
    libraryId: "nuxt-ui",
    audience: "Nuxt SaaS 与内容产品",
    mood: "轻量、内容友好、留白充分",
    pages: [
      { id: "overview", name: "产品总览", route: "/", layout: "workspace", purpose: "项目和活动" },
      { id: "projects", name: "项目空间", route: "/projects", layout: "workspace", purpose: "项目与成员" },
      { id: "billing", name: "套餐账单", route: "/billing", layout: "commerce", purpose: "订阅和额度" },
      { id: "settings", name: "工作区设置", route: "/settings", layout: "workspace", purpose: "品牌和偏好" },
    ],
  },
  {
    id: "curated-commerce",
    name: "品牌商品陈列套件",
    libraryId: "daisyui",
    audience: "DTC 品牌与商品展示",
    mood: "品牌鲜明、大图、轻松浏览",
    pages: [
      { id: "home", name: "品牌首页", route: "/", layout: "commerce", purpose: "品牌叙事和精选" },
      { id: "collection", name: "商品系列", route: "/collections", layout: "commerce", purpose: "筛选和陈列" },
      { id: "product", name: "商品详情", route: "/products/:id", layout: "commerce", purpose: "规格和购买" },
      { id: "checkout", name: "结算", route: "/checkout", layout: "auth", purpose: "地址、支付和确认" },
    ],
  },
  {
    id: "shadcn-vue-suite",
    name: "shadcn-vue 产品套件",
    libraryId: "shadcn-vue",
    audience: "精细控制视觉的 Vue 产品",
    mood: "中性、可定制、组件完整",
    pages: [
      { id: "overview", name: "工作台", route: "/", layout: "workspace", purpose: "任务和活动" },
      { id: "data", name: "数据列表", route: "/data", layout: "workspace", purpose: "筛选和操作" },
      { id: "detail", name: "详情页", route: "/data/:id", layout: "focus", purpose: "记录和审计" },
      { id: "settings", name: "设置", route: "/settings", layout: "workspace", purpose: "账户和权限" },
    ],
  },
  {
    id: "primevue-operations",
    name: "PrimeVue 运营套件",
    libraryId: "primevue",
    audience: "复杂 Vue 业务系统",
    mood: "紧凑、功能完整、操作高效",
    pages: [
      { id: "overview", name: "运营总览", route: "/", layout: "analytics", purpose: "指标和任务" },
      { id: "records", name: "业务台账", route: "/records", layout: "workspace", purpose: "批量操作和状态" },
      { id: "detail", name: "业务详情", route: "/records/:id", layout: "focus", purpose: "流程和操作记录" },
      { id: "settings", name: "流程设置", route: "/settings", layout: "workspace", purpose: "流程与权限" },
    ],
  },
]);

export function kitsForLibrary(libraryId) {
  return UI_DESIGN_KITS.filter((kit) => kit.libraryId === libraryId);
}

