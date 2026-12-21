/**
 * Design Workbench 2.0 的唯一状态模型。
 *
 * 提案、画布、草稿、交付摘要和执行提示词都从这里生成。这里不依赖 React，
 * 方便 SSR 验证、草稿迁移和后端载荷测试复用。
 */

export const DESIGN_CHANGE_TYPES = Object.freeze([
  { id: "new", label: "新建界面", description: "从现有契约和任务新增页面或完整界面。" },
  { id: "redesign", label: "视觉改版", description: "保留业务能力，重做视觉层级、布局和组件表达。" },
  { id: "refinement", label: "局部调整", description: "只改动指定区域，沿用其余页面与交互。" },
]);

export const DESIGN_DEVICES = Object.freeze([
  { id: "desktop", label: "桌面", width: 1440, breakpoint: ">= 1200px" },
  { id: "tablet", label: "平板", width: 820, breakpoint: "768px - 1199px" },
  { id: "mobile", label: "手机", width: 390, breakpoint: "< 768px" },
]);

const DESIGN_STORAGE_PREFIX = "at.uiDesign.draft.";
const DESIGN_PROPOSAL_PREFIX = "at.uiDesign.proposal.";
const PAGE_FILE = /\.(?:tsx|jsx|vue|svelte|html)$/i;
const DESIGN_SOURCES = new Set(["contract", "repo", "inferred"]);

const TOKEN_DEFAULTS = Object.freeze({
  background: "#F4F4F2",
  surface: "#FFFFFF",
  surfaceAlt: "#FAFAF9",
  text: "#171717",
  muted: "#737373",
  accent: "#111111",
  accentText: "#FFFFFF",
  border: "#E5E5E5",
  soft: "#EFEFED",
  radius: "10px",
  panelRadius: "14px",
  font: "Inter",
  spacing: "4 / 8 / 12 / 16 / 24 / 32",
});

const LAYER_PRESETS = Object.freeze({
  workspace: [
    { id: "canvas", label: "页面画板", kind: "page" },
    { id: "sidebar", label: "侧边导航", kind: "component" },
    { id: "header", label: "顶部栏", kind: "frame" },
    { id: "metrics", label: "指标卡片", kind: "component" },
    { id: "taskboard", label: "任务表格", kind: "component" },
    { id: "activity", label: "团队动态", kind: "component" },
  ],
  analytics: [
    { id: "canvas", label: "页面画板", kind: "page" },
    { id: "header", label: "顶部导航", kind: "frame" },
    { id: "title", label: "页面标题", kind: "text" },
    { id: "metrics", label: "指标卡片", kind: "component" },
    { id: "trend", label: "趋势图", kind: "chart" },
    { id: "breakdown", label: "任务分布", kind: "chart" },
    { id: "table", label: "交付明细", kind: "component" },
  ],
  focus: [
    { id: "canvas", label: "页面画板", kind: "page" },
    { id: "header", label: "命令栏", kind: "frame" },
    { id: "timeline", label: "构建过程", kind: "component" },
    { id: "workers", label: "执行成员", kind: "component" },
    { id: "output", label: "代码输出", kind: "code" },
  ],
  commerce: [
    { id: "canvas", label: "页面画板", kind: "page" },
    { id: "header", label: "商店导航", kind: "frame" },
    { id: "hero", label: "品牌主视觉", kind: "frame" },
    { id: "filters", label: "筛选条", kind: "component" },
    { id: "products", label: "商品列表", kind: "grid" },
  ],
  auth: [
    { id: "canvas", label: "页面画板", kind: "page" },
    { id: "hero", label: "品牌叙事", kind: "frame" },
    { id: "form", label: "登录表单", kind: "component" },
  ],
});

const COMPONENT_LAYER_HINTS = Object.freeze([
  [/sidebar|drawer/i, "sidebar"],
  [/metric|stat/i, "metrics"],
  [/table|grid|datatable|data table/i, "taskboard,table"],
  [/chart|graph|trend/i, "trend"],
  [/activity|feed/i, "activity"],
  [/filter|search/i, "filters"],
  [/auth|login|form|field/i, "form"],
  [/hero|brand/i, "hero"],
  [/output|code/i, "output"],
  [/worker|member|team/i, "workers"],
  [/timeline|progress|step/i, "timeline"],
]);

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function unique(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function currentGoal(design, prompt) {
  const first = String(prompt || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .find(Boolean);
  return first || design?.subtitle || design?.description || "设计当前业务界面";
}

function inferChangeType(value) {
  const text = String(value || "");
  if (/局部|调整|微调|只改|refinement|polish/i.test(text)) return "refinement";
  if (/改版|重新设计|重做|换肤|升级视觉|redesign/i.test(text)) return "redesign";
  return "new";
}

function routePageFile(route, projectContext = {}) {
  const raw = String(route || "/").split("?")[0].replace(/[:*]/g, "");
  const parts = raw.split("/").map((part) => part.trim()).filter(Boolean);
  const name = parts.length
    ? parts.map((part) => part.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase())).join("")
    : "Home";
  const extension = projectContext?.frameworkKey === "vue"
    ? "vue"
    : projectContext?.language === "TypeScript" || projectContext?.frameworkKey === "react"
      ? "tsx"
      : "jsx";
  const folder = projectContext?.frameworkKey === "vue" ? "views" : "pages";
  return `src/${folder}/${name}Page.${extension}`;
}

function filesFromTask(task) {
  return Array.isArray(task?.deliverable)
    ? unique(task.deliverable.filter((file) => PAGE_FILE.test(String(file))))
    : [];
}

function completeBriefPages({ design, projectContext = {}, tasks = [] }) {
  const sourcePages = Array.isArray(design?.pages) && design.pages.length
    ? design.pages
    : [{
        id: "overview",
        name: "首页",
        route: "/",
        purpose: design?.description || "业务首页",
        components: design?.components || [],
      }];
  const taskFiles = tasks.flatMap(filesFromTask);
  return sourcePages.map((page, index) => {
    const files = unique([
      ...(Array.isArray(page.files) ? page.files : []),
      ...(taskFiles[index] ? [taskFiles[index]] : []).flat(),
      routePageFile(page.route || (index ? `/page-${index + 1}` : "/"), projectContext),
    ]);
    return {
      id: String(page.id || `page-${index + 1}`),
      name: String(page.name || `页面 ${index + 1}`),
      route: String(page.route || (index ? `/page-${index + 1}` : "/")),
      purpose: String(page.purpose || design?.description || "业务页面"),
      files,
      layout: String(page.layout || design?.layout || "workspace"),
      components: unique(page.components || design?.components || []),
      fields: Array.isArray(page.fields) ? page.fields : [],
      source: DESIGN_SOURCES.has(String(page.source)) ? String(page.source) : "inferred",
      confidence: Number.isFinite(Number(page.confidence)) ? Math.max(0, Math.min(1, Number(page.confidence))) : 0.45,
      evidence: Array.isArray(page.evidence) ? page.evidence : [],
    };
  });
}

export function defaultDesignBrief({ design, prompt = "", projectContext = {} }) {
  const allTasks = Array.isArray(projectContext?.tasks)
    ? projectContext.tasks
    : Array.isArray(projectContext?.featureRows)
      ? projectContext.featureRows
      : [];
  const tasks = Array.isArray(projectContext?.frontendTasks)
    ? projectContext.frontendTasks
    : allTasks.filter((task) =>
        /前端|ui|页面|界面|组件|样式/i.test(String(task?.role || task?.ask || ""))
        || filesFromTask(task).some((file) => PAGE_FILE.test(file)),
      );
  const pages = completeBriefPages({ design, projectContext, tasks });
  const pageComponents = unique(
    (design?.pages || []).flatMap((page) => page.components || []).concat(design?.components || []),
  );
  const changeType = inferChangeType(`${prompt}\n${tasks.map((task) => task.title).join(" ")}`);
  const firstPage = pages[0] || {};
  return {
    goal: currentGoal(design, prompt),
    projectName: String(projectContext?.projectName || ""),
    technologyStack: String(
      projectContext?.contextLine || projectContext?.summary || "沿用项目现有技术栈",
    ),
    uiLibrary: design
      ? `${design.libraryName || "项目现有组件"}${design.packageName ? ` · ${design.packageName}` : ""}`
      : "沿用项目现有组件",
    frontendTasks: tasks.map((task) => ({
      id: String(task.id || task.title || ""),
      title: String(task.title || task.name || "前端任务"),
      owner: String(task.owner || task.assignee || "待分派"),
      deliverable: Array.isArray(task.deliverable) ? task.deliverable.map(String) : [],
    })),
    changeType,
    pages,
    currentPageId: String(firstPage.id || ""),
    targetPageId: String(firstPage.id || ""),
    targetRegions: unique(firstPage.components || pageComponents).slice(0, 2),
    preserveCapabilities: changeType === "redesign"
      ? ["保留现有业务能力、状态流转和接口契约"]
      : [],
    immutableScope: changeType === "redesign"
      ? "不修改后端接口、权限规则和既有业务流程"
      : "",
    uiLibraryId: String(
      projectContext?.existingLibraryIds?.[0]
      || projectContext?.uiLibraryId
      || "",
    ),
    reusableComponents: pageComponents.slice(0, 5),
    responsive: DESIGN_DEVICES.map((device) => device.id),
    constraints: [
      "沿用现有技术栈和已分派任务",
      "页面、路由和组件必须进入真实代码",
      "空态、加载态、失败态和键盘操作必须可用",
    ],
    dependencyPolicy: "allow",
    engine: {
      provider: "fallback",
      model: "",
      status: "fallback",
      generatedAt: "",
      reason: "前端本地草稿：没有后端简报",
    },
    evidence: [],
  };
}

export function normalizeDesignBrief(value, fallback) {
  const base = fallback || {};
  const brief = value && typeof value === "object" ? value : {};
  const changeTypes = new Set(DESIGN_CHANGE_TYPES.map((item) => item.id));
  const devices = new Set(DESIGN_DEVICES.map((item) => item.id));
  return {
    goal: String(brief.goal || base.goal || "").trim(),
    projectName: String(brief.projectName || base.projectName || ""),
    technologyStack: String(brief.technologyStack || base.technologyStack || "沿用项目现有技术栈"),
    uiLibrary: String(brief.uiLibrary || base.uiLibrary || "沿用项目现有组件"),
    frontendTasks: (Array.isArray(brief.frontendTasks) ? brief.frontendTasks : base.frontendTasks || []).map(
      (task) => ({
        id: String(task?.id || task?.title || ""),
        title: String(task?.title || "前端任务"),
        owner: String(task?.owner || "待分派"),
        deliverable: Array.isArray(task?.deliverable) ? task.deliverable.map(String) : [],
      }),
    ),
    changeType: changeTypes.has(String(brief.changeType || ""))
      ? String(brief.changeType)
      : base.changeType || "new",
    pages: (Array.isArray(brief.pages) ? brief.pages : base.pages || []).map((page, index) => ({
      id: String(page?.id || `page-${index + 1}`),
      name: String(page?.name || ""),
      route: String(page?.route || ""),
      purpose: String(page?.purpose || ""),
      files: unique(Array.isArray(page?.files) ? page.files : []),
      layout: String(page?.layout || "workspace"),
      components: unique(Array.isArray(page?.components) ? page.components : []),
      fields: (Array.isArray(page?.fields) ? page.fields : []).map((field) => ({
        name: String(field?.name || ""),
        type: String(field?.type || "string"),
        required: field?.required !== false,
        source: DESIGN_SOURCES.has(String(field?.source)) ? String(field.source) : "",
        confidence: Number.isFinite(Number(field?.confidence))
          ? Math.max(0, Math.min(1, Number(field.confidence)))
          : NaN,
      })).filter((field) => field.name),
      source: DESIGN_SOURCES.has(String(page?.source)) ? String(page.source) : "",
      confidence: Number.isFinite(Number(page?.confidence))
        ? Math.max(0, Math.min(1, Number(page.confidence)))
        : NaN,
      evidence: Array.isArray(page?.evidence) ? page.evidence.map(String) : [],
    })),
    currentPageId: String(brief.currentPageId || base.currentPageId || ""),
    targetPageId: String(brief.targetPageId || base.targetPageId || ""),
    targetRegions: unique(
      Array.isArray(brief.targetRegions) ? brief.targetRegions : base.targetRegions || [],
    ),
    preserveCapabilities: unique(
      Array.isArray(brief.preserveCapabilities)
        ? brief.preserveCapabilities
        : base.preserveCapabilities || [],
    ),
    immutableScope: String(brief.immutableScope ?? base.immutableScope ?? ""),
    uiLibraryId: String(brief.uiLibraryId ?? base.uiLibraryId ?? ""),
    reusableComponents: unique(
      Array.isArray(brief.reusableComponents)
        ? brief.reusableComponents
        : base.reusableComponents || [],
    ),
    responsive: unique(
      Array.isArray(brief.responsive) ? brief.responsive : base.responsive || [],
    ).filter((id) => devices.has(id)),
    constraints: unique(
      Array.isArray(brief.constraints) ? brief.constraints : base.constraints || [],
    ),
    dependencyPolicy: ["reuse", "allow", "none"].includes(String(brief.dependencyPolicy))
      ? String(brief.dependencyPolicy)
      : base.dependencyPolicy || "allow",
    engine: {
      provider: brief?.engine?.provider === "model" ? "model" : base.engine?.provider === "model" ? "model" : "fallback",
      model: String(brief?.engine?.model || base.engine?.model || ""),
      status: brief?.engine?.status === "ready" ? "ready" : base.engine?.status === "ready" ? "ready" : "fallback",
      generatedAt: String(brief?.engine?.generatedAt || base.engine?.generatedAt || ""),
      reason: String(brief?.engine?.reason || base.engine?.reason || ""),
    },
    evidence: unique(Array.isArray(brief.evidence) ? brief.evidence : base.evidence || []),
  };
}

export function validateDesignBrief(brief) {
  const normalized = normalizeDesignBrief(brief);
  const issues = [];
  if (!String(normalized.goal || "").trim()) {
    issues.push({ field: "goal", message: "请填写本次设计目标" });
  }
  if (!normalized.responsive.length) {
    issues.push({ field: "responsive", message: "请至少选择一个响应式范围" });
  }
  if (!normalized.pages.length) {
    issues.push({ field: "pages", message: "页面清单不能为空" });
  }
  for (const [index, page] of normalized.pages.entries()) {
    const label = String(page.name || `页面 ${index + 1}`);
    if (!String(page.name || "").trim()) {
      issues.push({ field: `pages.${index}.name`, message: `第 ${index + 1} 页缺少名称` });
    }
    if (!/^\//.test(String(page.route || "").trim())) {
      issues.push({ field: `pages.${index}.route`, message: `${label} 的路由必须以 / 开头` });
    }
    if (!String(page.purpose || "").trim()) {
      issues.push({ field: `pages.${index}.purpose`, message: `${label} 缺少用途` });
    }
    if (!page.files.length) {
      issues.push({ field: `pages.${index}.files`, message: `${label} 缺少交付文件` });
    }
    if (!DESIGN_SOURCES.has(String(page.source || ""))) {
      issues.push({ field: `pages.${index}.source`, message: `${label} 缺少来源（contract / repo / inferred）` });
    }
    if (!Number.isFinite(Number(page.confidence))) {
      issues.push({ field: `pages.${index}.confidence`, message: `${label} 缺少置信度` });
    }
    for (const field of page.fields || []) {
      if (!DESIGN_SOURCES.has(String(field.source || ""))) {
        issues.push({ field: `pages.${index}.fields`, message: `${label} 的字段 ${field.name} 缺少来源` });
      }
    }
  }
  if (
    normalized.changeType === "refinement"
    && !normalized.pages.some((page) => page.id === normalized.targetPageId)
  ) {
    issues.push({ field: "targetPageId", message: "请选择局部调整的页面" });
  }
  if (
    normalized.changeType === "refinement"
    && !normalized.targetRegions.length
  ) {
    issues.push({ field: "targetRegions", message: "请至少选择一个局部调整区域或组件" });
  }
  if (
    normalized.changeType === "redesign"
    && !normalized.preserveCapabilities.length
  ) {
    issues.push({ field: "preserveCapabilities", message: "请填写需要保留的业务能力" });
  }
  if (
    normalized.changeType === "redesign"
    && !String(normalized.immutableScope || "").trim()
  ) {
    issues.push({ field: "immutableScope", message: "请填写不可改动范围" });
  }
  return {
    ok: issues.length === 0,
    issues,
    brief: normalized,
  };
}

export function briefIsValid(brief) {
  return validateDesignBrief(brief).ok;
}

function layersForPage(page, existing = []) {
  const preset = LAYER_PRESETS[page?.layout] || LAYER_PRESETS.workspace;
  const byId = new Map((Array.isArray(existing) ? existing : []).map((layer) => [layer.id, layer]));
  return preset.map((layer, index) => {
    const current = byId.get(layer.id) || {};
    return {
      ...layer,
      label: String(current.label || layer.label),
      visible: current.visible !== false,
      order: Number.isFinite(current.order) ? current.order : index,
      x: Number(current.x) || 0,
      y: Number(current.y) || 0,
    };
  }).sort((a, b) => a.order - b.order);
}

function componentLayerId(name, layout) {
  const presetIds = new Set((LAYER_PRESETS[layout] || LAYER_PRESETS.workspace).map((layer) => layer.id));
  for (const [pattern, ids] of COMPONENT_LAYER_HINTS) {
    if (!pattern.test(String(name || ""))) continue;
    return ids.split(",").find((id) => presetIds.has(id)) || "";
  }
  return "";
}

export function makeDesignProject({
  design,
  prompt = "",
  brief,
  projectContext = {},
  revision = 1,
}) {
  const normalizedBrief = normalizeDesignBrief(
    brief,
    defaultDesignBrief({ design, prompt, projectContext }),
  );
  const direction = {
    id: String(design?.id || design?.kitId || "current"),
    name: String(design?.name || design?.kitName || "当前方案"),
    subtitle: String(design?.subtitle || design?.description || ""),
    libraryId: String(design?.libraryId || ""),
    libraryName: String(design?.libraryName || ""),
    packageName: String(design?.packageName || ""),
    density: String(design?.density || "标准"),
    versionStrategy: String(design?.versionStrategy || "锁定精确版本"),
    fontMood: String(design?.fontMood || TOKEN_DEFAULTS.font),
    directionLabel: String(design?.directionLabel || ""),
    directionDescription: String(design?.directionDescription || ""),
    referenceId: String(design?.referenceId || ""),
    referenceName: String(design?.referenceName || ""),
    tone: String(design?.tone || design?.style?.tone || "light"),
  };
  const pages = (Array.isArray(design?.pages) && design.pages.length
    ? design.pages
    : [{
        id: "overview",
        name: "首页",
        route: "/",
        layout: design?.layout || "workspace",
        purpose: design?.description || "业务首页",
        components: design?.components || [],
      }]
  ).map((page, index) => ({
    ...clone(page),
    id: String(page.id || `page-${index + 1}`),
    name: String(page.name || `页面 ${index + 1}`),
    route: String(page.route || (index ? `/page-${index + 1}` : "/")),
    purpose: String(page.purpose || "业务页面"),
    layout: String(page.layout || design?.layout || "workspace"),
    components: unique(page.components || design?.components || []),
    fields: Array.isArray(page.fields) ? page.fields : [],
    source: DESIGN_SOURCES.has(String(page.source)) ? String(page.source) : "",
    confidence: Number.isFinite(Number(page.confidence)) ? Number(page.confidence) : NaN,
    evidence: Array.isArray(page.evidence) ? page.evidence : [],
    files: unique(
      Array.isArray(page.files) && page.files.length
        ? page.files
        : normalizedBrief.pages.find((item) => item.id === page.id || item.route === page.route)?.files
          || [routePageFile(page.route, projectContext)],
    ),
  }));
  const layers = {};
  for (const page of pages) {
    layers[page.id] = layersForPage(page, []).map((layer, index) => ({ ...layer, order: index }));
  }
  const componentNames = unique([
    ...pages.flatMap((page) => page.components),
    ...normalizedBrief.reusableComponents,
  ]);
  const components = componentNames.map((name, index) => ({
    id: `component-${index + 1}`,
    name,
    visible: true,
    order: index,
    layerIds: pages
      .map((page) => ({ pageId: page.id, layerId: componentLayerId(name, page.layout) }))
      .filter((item) => item.layerId),
  }));
  const style = {
    ...TOKEN_DEFAULTS,
    ...(design?.style || {}),
  };
  const sampleRows = Array.isArray(design?.sampleRows) ? design.sampleRows : [];
  return {
    version: 2,
    brief: normalizedBrief,
    selectedDirection: direction,
    pages,
    layers,
    tokens: {
      ...style,
      tone: String(style.tone || "light"),
      radius: String(style.radius || TOKEN_DEFAULTS.radius),
      font: String(design?.fontMood || TOKEN_DEFAULTS.font),
      spacing: String(design?.spacing || TOKEN_DEFAULTS.spacing),
    },
    components,
    content: {
      headline: String(design?.headline || pages[0]?.name || design?.title || ""),
      primaryAction: String(design?.primaryAction || "新建"),
      searchPlaceholder: String(design?.searchPlaceholder || "搜索标题、成员或状态"),
      heroTitle: String(design?.heroTitle || "让团队把想法更快地变成产品。"),
      heroBody: String(design?.heroBody || "一个共享的工作现场，计划和执行始终看得见。"),
      sampleRows: clone(sampleRows),
    },
    responsive: {
      selected: "desktop",
      enabled: normalizedBrief.responsive,
      breakpoints: Object.fromEntries(
        DESIGN_DEVICES.map((device) => [device.id, {
          width: device.width,
          rule: device.breakpoint,
        }]),
      ),
    },
    impact: {
      files: unique([
        ...pages.flatMap((page) => page.files || []),
        ...normalizedBrief.pages.flatMap((page) => page.files || []),
        ...normalizedBrief.frontendTasks.flatMap((task) => task.deliverable || []),
      ]),
      dependencyPolicy: normalizedBrief.dependencyPolicy,
      introducesNewDependencies: Boolean(
        design?.impact?.introducesNewDependencies
        && normalizedBrief.dependencyPolicy !== "none",
      ),
      dependencies: design?.impact?.introducesNewDependencies
        ? unique(design?.impact?.dependencies || [design?.packageName])
        : [],
    },
    revision: Math.max(1, Number(revision) || 1),
    status: "draft",
    /** 简报来源：model（模型/后端生成）或 fallback（草稿推断）。 */
    source: normalizedBrief.engine?.provider === "model" ? "model" : "fallback",
    evidence: normalizedBrief.evidence || [],
    savedAt: "",
    sourceDesign: clone(design || {}),
    prompt: String(prompt || ""),
  };
}

export function normalizeDesignProject(value, fallbackDesign, prompt = "", projectContext = {}) {
  const fallback = makeDesignProject({
    design: fallbackDesign,
    prompt,
    projectContext,
  });
  if (!value || typeof value !== "object") return fallback;
  const result = {
    ...fallback,
    ...clone(value),
  };
  result.brief = normalizeDesignBrief(result.brief, fallback.brief);
  result.pages = (Array.isArray(result.pages) && result.pages.length ? result.pages : fallback.pages).map(
    (page, index) => ({
      ...page,
      id: String(page?.id || `page-${index + 1}`),
      name: String(page?.name || `页面 ${index + 1}`),
      route: String(page?.route || (index ? `/page-${index + 1}` : "/")),
      purpose: String(page?.purpose || "业务页面"),
      layout: String(page?.layout || fallback.pages[0]?.layout || "workspace"),
      components: unique(page?.components || []),
      fields: Array.isArray(page?.fields) ? page.fields : [],
      source: DESIGN_SOURCES.has(String(page?.source)) ? String(page.source) : "",
      confidence: Number.isFinite(Number(page?.confidence)) ? Number(page.confidence) : NaN,
      evidence: Array.isArray(page?.evidence) ? page.evidence : [],
    }),
  );
  result.selectedDirection = {
    ...fallback.selectedDirection,
    ...(result.selectedDirection && typeof result.selectedDirection === "object"
      ? result.selectedDirection
      : {}),
  };
  result.tokens = {
    ...fallback.tokens,
    ...(result.tokens && typeof result.tokens === "object" ? result.tokens : {}),
  };
  const savedLayers = result.layers && typeof result.layers === "object" ? result.layers : {};
  result.layers = {};
  for (const page of result.pages) {
    const existing = Array.isArray(savedLayers[page.id]) ? savedLayers[page.id] : [];
    result.layers[page.id] = layersForPage(page, existing);
  }
  result.components = (Array.isArray(result.components) ? result.components : fallback.components)
    .map((component, index) => ({
      id: String(component?.id || `component-${index + 1}`),
      name: String(component?.name || `Component ${index + 1}`),
      visible: component?.visible !== false,
      order: Number.isFinite(component?.order) ? component.order : index,
      layerIds: Array.isArray(component?.layerIds) ? component.layerIds : [],
    }))
    .sort((a, b) => a.order - b.order)
    .map((component, index) => ({ ...component, order: index }));
  result.content = {
    ...fallback.content,
    ...(result.content && typeof result.content === "object" ? result.content : {}),
  };
  result.responsive = {
    ...fallback.responsive,
    ...(result.responsive && typeof result.responsive === "object" ? result.responsive : {}),
    breakpoints: {
      ...fallback.responsive.breakpoints,
      ...(result.responsive?.breakpoints || {}),
    },
    enabled: normalizeDesignBrief(result.brief).responsive,
  };
  result.revision = Math.max(1, Number(result.revision) || 1);
  result.status = ["draft", "saved", "conflict", "applying", "failed", "applied"].includes(
    String(result.status),
  )
    ? String(result.status)
    : "draft";
  result.savedAt = String(result.savedAt || "");
  result.pages = result.pages.map((page) => ({
    ...page,
    files: unique(
      Array.isArray(page.files) && page.files.length
        ? page.files
        : [routePageFile(page.route, projectContext)],
    ),
  }));
  const pageFiles = unique(result.pages.flatMap((page) => page.files || []));
  result.impact = {
    ...fallback.impact,
    ...(result.impact && typeof result.impact === "object" ? result.impact : {}),
    files: unique([
      ...pageFiles,
      ...(result.impact?.files || []),
      ...result.brief.frontendTasks.flatMap((task) => task.deliverable || []),
    ]),
  };
  return result;
}

export function hiddenLayerIds(project) {
  const hidden = new Set();
  for (const page of project.pages || []) {
    for (const layer of project.layers?.[page.id] || []) {
      if (layer.visible === false) hidden.add(`${page.id}:${layer.id}`);
    }
  }
  for (const component of project.components || []) {
    if (component.visible !== false) continue;
    for (const binding of component.layerIds || []) {
      hidden.add(`${binding.pageId}:${binding.layerId}`);
    }
  }
  return [...hidden];
}

export function buildDesignDelivery(project) {
  const visibleComponents = (project.components || [])
    .filter((component) => component.visible !== false)
    .sort((a, b) => a.order - b.order)
    .map((component) => component.name);
  const enabledDevices = DESIGN_DEVICES.filter((device) =>
    (project.responsive?.enabled || []).includes(device.id),
  );
  const files = unique(
    (project.pages || []).flatMap((page) => page.files || [])
      .concat((project.brief?.frontendTasks || []).flatMap((task) => task.deliverable || [])),
  );
  const tokens = project.tokens || {};
  return {
    pages: (project.pages || []).map((page) => ({
      id: page.id,
      name: page.name,
      route: page.route,
      purpose: page.purpose,
      files: page.files || [],
      source: page.source || "",
      confidence: Number.isFinite(Number(page.confidence)) ? Number(page.confidence) : null,
      fields: (page.fields || []).map((field) => ({
        name: field.name,
        type: field.type,
        required: field.required !== false,
        source: field.source || "",
      })),
    })),
    components: visibleComponents,
    tokens: {
      background: tokens.background,
      surface: tokens.surface,
      text: tokens.text,
      muted: tokens.muted,
      accent: tokens.accent,
      border: tokens.border,
      radius: tokens.radius,
      panelRadius: tokens.panelRadius,
      font: tokens.font,
      spacing: tokens.spacing,
    },
    responsive: enabledDevices.map((device) => ({
      id: device.id,
      label: device.label,
      width: device.width,
      rule: device.breakpoint,
    })),
    files,
    dependencies: project.impact?.introducesNewDependencies
      ? unique(project.impact.dependencies || [project.selectedDirection?.packageName])
      : [],
    dependencyPolicy: project.impact?.dependencyPolicy || project.brief?.dependencyPolicy || "reuse",
    introducesNewDependencies: Boolean(project.impact?.introducesNewDependencies),
    files,
    acceptance: [
      "所有页面与路由可从共享导航进入",
      "画布中的颜色、圆角、文案和组件显隐进入真实代码",
      `${enabledDevices.map((device) => device.label).join("、")}均无横向溢出`,
      ...((project.brief?.reusableComponents || []).length
        ? [`必须保留组件：${project.brief.reusableComponents.join("、")}`]
        : []),
      "空态、加载态、失败态与键盘操作可用",
      "真实构建命令退出码为 0",
    ],
    verifyCommand: "npm run build",
    revision: project.revision,
  };
}

export function buildDesignAnswer(project, fallbackDesign) {
  const visibleComponents = (project.components || [])
    .filter((component) => component.visible !== false)
    .sort((a, b) => a.order - b.order)
    .map((component) => component.name);
  return {
    ...fallbackDesign,
    ...project.sourceDesign,
    id: project.selectedDirection?.id || fallbackDesign?.id,
    name: project.selectedDirection?.name || fallbackDesign?.name,
    density: project.selectedDirection?.density || fallbackDesign?.density,
    versionStrategy: project.selectedDirection?.versionStrategy || fallbackDesign?.versionStrategy,
    fontMood: project.selectedDirection?.fontMood || fallbackDesign?.fontMood,
    directionLabel: project.selectedDirection?.directionLabel || fallbackDesign?.directionLabel,
    referenceId: project.selectedDirection?.referenceId || fallbackDesign?.referenceId,
    referenceName: project.selectedDirection?.referenceName || fallbackDesign?.referenceName,
    pages: project.pages,
    components: visibleComponents,
    navigation: project.pages.map((page) => ({
      id: page.id,
      name: page.name,
      route: page.route,
    })),
    style: project.tokens,
    tokens: project.tokens,
    brief: project.brief,
    selectedDirection: project.selectedDirection,
    source: project.source,
    evidence: project.evidence,
    layers: project.layers,
    content: project.content,
    responsive: project.responsive,
    impact: project.impact,
    revision: project.revision,
    status: project.status,
    delivery: buildDesignDelivery(project),
    verifyCommand: "npm run build",
  };
}

export function deliveryReadiness(project) {
  const brief = normalizeDesignBrief(project?.brief);
  const briefValidation = validateDesignBrief(brief);
  const issues = briefValidation.issues.map((issue) => ({
    kind: "draft",
    field: issue.field,
    message: issue.message,
  }));
  if (!(project?.components || []).some((component) => component.visible !== false)) {
    issues.push({ kind: "spec", field: "components", message: "没有可交付组件" });
  }
  for (const key of ["background", "surface", "text", "accent", "radius"]) {
    if (!String(project?.tokens?.[key] || "").trim()) {
      issues.push({ kind: "spec", field: `tokens.${key}`, message: `设计令牌缺少 ${key}` });
    }
  }
  if (!(project?.responsive?.enabled || []).length) {
    issues.push({ kind: "spec", field: "responsive", message: "没有启用响应式断点" });
  }
  for (const device of project?.responsive?.enabled || []) {
    if (!project?.responsive?.breakpoints?.[device]) {
      issues.push({ kind: "spec", field: `breakpoints.${device}`, message: `${device} 缺少断点规则` });
    }
  }
  const delivery = buildDesignDelivery(project || {});
  if (!delivery.files.length) {
    issues.push({ kind: "spec", field: "files", message: "没有可交付或预计修改文件" });
  }
  if (!delivery.verifyCommand) {
    issues.push({ kind: "spec", field: "verifyCommand", message: "缺少验收命令" });
  }
  return {
    ok: issues.length === 0,
    issues,
    delivery,
    checklist: [
      { id: "pages", label: "页面", ok: delivery.pages.length > 0 },
      { id: "routes", label: "路由", ok: delivery.pages.every((page) => /^\//.test(page.route)) },
      { id: "components", label: "组件", ok: delivery.components.length > 0 },
      { id: "tokens", label: "令牌", ok: Boolean(delivery.tokens.background && delivery.tokens.text) },
      { id: "responsive", label: "断点", ok: delivery.responsive.length > 0 },
      { id: "files", label: "修改文件", ok: delivery.files.length > 0 },
      { id: "verify", label: "验收命令", ok: Boolean(delivery.verifyCommand) },
    ],
  };
}

export function draftStorageKey(questionId) {
  return `${DESIGN_STORAGE_PREFIX}${String(questionId || "local")}`;
}

export function proposalStorageKey(questionId) {
  return `${DESIGN_PROPOSAL_PREFIX}${String(questionId || "local")}`;
}

function browserStorage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function saveDesignDraft(project, questionId) {
  const storage = browserStorage();
  const savedAt = new Date().toISOString();
  const saved = {
    ...clone(project),
    status: "saved",
    savedAt,
  };
  try {
    storage?.setItem(draftStorageKey(questionId), JSON.stringify(saved));
  } catch {
    return { ok: false, savedAt: "", error: "浏览器草稿存储不可用" };
  }
  return { ok: Boolean(storage), savedAt, project: saved };
}

export function loadDesignDraft(questionId) {
  const storage = browserStorage();
  try {
    const raw = storage?.getItem(draftStorageKey(questionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveDesignProposalState(questionId, value) {
  const storage = browserStorage();
  if (!storage || !questionId) return false;
  try {
    storage.setItem(proposalStorageKey(questionId), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadDesignProposalState(questionId) {
  const storage = browserStorage();
  if (!storage || !questionId) return null;
  try {
    const raw = storage.getItem(proposalStorageKey(questionId));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** 把项目状态合并回 DesignPreview 读取的形状，避免预览读旧提案。 */
export function designProjectForPreview(project, activePage, fallbackDesign = {}) {
  const page = activePage || project.pages?.[0] || {};
  const tokens = project.tokens || {};
  return {
    ...fallbackDesign,
    ...project.sourceDesign,
    id: project.selectedDirection?.id || fallbackDesign.id,
    name: project.selectedDirection?.name || fallbackDesign.name,
    title: fallbackDesign.title || page.name,
    libraryName: project.selectedDirection?.libraryName || fallbackDesign.libraryName,
    packageName: project.selectedDirection?.packageName || fallbackDesign.packageName,
    layout: page.layout,
    pageName: page.name,
    style: {
      ...(fallbackDesign.style || {}),
      ...tokens,
      font: tokens.font || project.selectedDirection?.fontMood,
    },
    tone: tokens.tone,
    font: tokens.font || project.selectedDirection?.fontMood,
    density: project.selectedDirection?.density,
    source: project.source,
    evidence: project.evidence,
    pages: project.pages,
    navigation: project.pages.map((item) => ({
      id: item.id,
      name: item.name,
      route: item.route,
    })),
    components: (project.components || []).filter((item) => item.visible !== false).map((item) => item.name),
    sampleRows: project.content?.sampleRows || [],
    headline: project.content?.headline,
    primaryAction: project.content?.primaryAction,
    searchPlaceholder: project.content?.searchPlaceholder,
    heroTitle: project.content?.heroTitle,
    heroBody: project.content?.heroBody,
    hiddenLayers: hiddenLayerIds(project),
    editableLayers: page.id,
  };
}
