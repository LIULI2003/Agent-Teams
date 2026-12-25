import { kitsForLibrary } from "./uiDesignKits.js";
import { applyUiuxProMax } from "./uiuxProMaxAdapter.js";

/**
 * UI 设计库目录与提案生成器。
 *
 * 这不是组件运行时：它描述“可以用什么库、库长什么样、生成方案时要锁住
 * 哪些设计令牌”。真正的实现仍由团队按用户选中的方案写进项目代码。
 * 这样设计预览、设置页、生成提示词和未来的 Figma / AI 适配器共用一份数据。
 */

export const UI_LIBRARY_CATALOG = Object.freeze([
  {
    id: "shadcn",
    name: "shadcn/ui",
    packageName: "shadcn/ui",
    license: "MIT",
    website: "https://ui.shadcn.com",
    description: "可复制到项目里的组件与设计令牌，适合需要完全掌控视觉和代码的产品。",
    tags: ["Tailwind", "可复制", "高自由度"],
    frameworks: ["react"],
    components: ["Sidebar", "Card", "DataTable", "Tabs", "Chart", "Badge", "Dialog", "Sheet"],
    style: {
      name: "中性纸面",
      background: "#f6f6f5",
      surface: "#ffffff",
      surfaceAlt: "#fafafa",
      text: "#111111",
      muted: "#737373",
      accent: "#111111",
      accentText: "#ffffff",
      border: "#e5e5e5",
      soft: "#efefed",
      radius: "12px",
      tone: "light",
    },
  },
  {
    id: "mantine",
    name: "Mantine",
    packageName: "@mantine/core",
    license: "MIT",
    website: "https://mantine.dev",
    description: "完整的 React 组件体系，交互细节多，适合快速做出柔和、现代的产品界面。",
    tags: ["React", "组件齐全", "主题系统"],
    frameworks: ["react"],
    components: ["AppShell", "NavLink", "SimpleGrid", "Table", "Progress", "Badge", "Drawer", "Paper"],
    style: {
      name: "柔和蓝灰",
      background: "#f3f7fd",
      surface: "#ffffff",
      surfaceAlt: "#edf4ff",
      text: "#172033",
      muted: "#69768c",
      accent: "#2f6fed",
      accentText: "#ffffff",
      border: "#dbe6f5",
      soft: "#e8f0ff",
      radius: "16px",
      tone: "light",
    },
  },
  {
    id: "antd",
    name: "Ant Design",
    packageName: "antd",
    license: "MIT",
    website: "https://ant.design",
    description: "成熟的企业级控件和数据展示，适合后台、管理台和高密度业务系统。",
    tags: ["企业后台", "表格", "图表"],
    frameworks: ["react"],
    components: ["Layout", "Menu", "Statistic", "Table", "Progress", "Tag", "Drawer", "Card"],
    style: {
      name: "企业控制台",
      background: "#f5f7fa",
      surface: "#ffffff",
      surfaceAlt: "#f0f5ff",
      text: "#162033",
      muted: "#6b778c",
      accent: "#1677ff",
      accentText: "#ffffff",
      border: "#e5e9f0",
      soft: "#eef4ff",
      radius: "10px",
      tone: "light",
    },
  },
  {
    id: "chakra",
    name: "Chakra UI",
    packageName: "@chakra-ui/react",
    license: "MIT",
    website: "https://chakra-ui.com",
    description: "可组合的 React 组件和语义化令牌，适合需要快速迭代、保持无障碍体验的产品。",
    tags: ["React", "无障碍", "语义令牌"],
    frameworks: ["react"],
    components: ["Box", "Flex", "Grid", "Card", "Stat", "Table", "Tabs", "Badge"],
    style: {
      name: "清爽青绿",
      background: "#f3faf8",
      surface: "#ffffff",
      surfaceAlt: "#eaf8f3",
      text: "#17352e",
      muted: "#617b75",
      accent: "#149b78",
      accentText: "#ffffff",
      border: "#d6ebe4",
      soft: "#dff5ed",
      radius: "14px",
      tone: "light",
    },
  },
  {
    id: "mui",
    name: "MUI",
    packageName: "@mui/material",
    license: "MIT",
    website: "https://mui.com/material-ui/",
    description: "Material Design 的 React 实现，组件覆盖广，适合需要成熟交互和大型表单的业务。",
    tags: ["Material", "React", "成熟生态"],
    frameworks: ["react"],
    components: ["AppBar", "Drawer", "Grid", "Card", "DataGrid", "Tabs", "Chip", "LinearProgress"],
    style: {
      name: "靛蓝 Material",
      background: "#f5f6fb",
      surface: "#ffffff",
      surfaceAlt: "#eef1ff",
      text: "#1d2338",
      muted: "#6e7388",
      accent: "#4f5bd5",
      accentText: "#ffffff",
      border: "#e1e4f0",
      soft: "#e9ecff",
      radius: "12px",
      tone: "light",
    },
  },
  {
    id: "daisyui",
    name: "daisyUI",
    packageName: "daisyui",
    license: "MIT",
    website: "https://daisyui.com",
    description: "基于 Tailwind 的主题化组件，适合快速探索更有品牌感、更活泼的视觉方向。",
    tags: ["Tailwind", "主题", "品牌感"],
    frameworks: ["react", "vue", "svelte", "generic"],
    components: ["drawer", "navbar", "stats", "card", "table", "tabs", "badge", "progress"],
    style: {
      name: "莓果品牌",
      background: "#fbf5fa",
      surface: "#ffffff",
      surfaceAlt: "#fff1f7",
      text: "#2b1d2a",
      muted: "#806a7b",
      accent: "#d13f88",
      accentText: "#ffffff",
      border: "#eadde7",
      soft: "#fae4ef",
      radius: "18px",
      tone: "light",
    },
  },
  {
    id: "dark-console",
    name: "Dark Console",
    packageName: "shadcn/ui + Tailwind",
    license: "MIT",
    website: "https://ui.shadcn.com/themes",
    description: "面向 AI、终端、监控类工作的深色高密度方案，强调层次、状态和实时反馈。",
    tags: ["深色", "AI 工作台", "高密度"],
    frameworks: ["react"],
    components: ["Sidebar", "Command", "StatCard", "DataTable", "AreaChart", "Badge", "Sheet", "Resizable"],
    style: {
      name: "夜间控制台",
      background: "#0c1017",
      surface: "#151b24",
      surfaceAlt: "#1b2430",
      text: "#f2f6fb",
      muted: "#92a0b3",
      accent: "#7fa7ff",
      accentText: "#07101e",
      border: "#2a3543",
      soft: "#202b38",
      radius: "12px",
      tone: "dark",
    },
  },
  {
    id: "radix-themes",
    name: "Radix Themes",
    packageName: "@radix-ui/themes",
    license: "MIT",
    website: "https://www.radix-ui.com/themes",
    description: "Radix 的成套主题组件，强调可访问性、清晰的色彩阶梯和紧凑的 API。",
    tags: ["React", "无障碍", "主题"],
    frameworks: ["react"],
    components: ["Box", "Flex", "Grid", "Card", "Table", "Tabs", "Dialog", "Badge", "Progress"],
    style: {
      name: "Radix 蓝灰",
      background: "#f9f9fb",
      surface: "#ffffff",
      surfaceAlt: "#f1f2f6",
      text: "#17171c",
      muted: "#6f7078",
      accent: "#5261e8",
      accentText: "#ffffff",
      border: "#dedfe5",
      soft: "#ecedf8",
      radius: "10px",
      tone: "light",
    },
  },
  {
    id: "flowbite-react",
    name: "Flowbite React",
    packageName: "flowbite-react",
    license: "MIT",
    website: "https://flowbite-react.com",
    description: "基于 Tailwind 的成套 React 组件，模板和后台布局资源丰富，落地速度快。",
    tags: ["Tailwind", "React", "模板丰富"],
    frameworks: ["react"],
    components: ["Sidebar", "Navbar", "Card", "Table", "Tabs", "Badge", "Progress", "Drawer"],
    style: {
      name: "Flowbite 实用蓝",
      background: "#f8fafc",
      surface: "#ffffff",
      surfaceAlt: "#eff6ff",
      text: "#111827",
      muted: "#6b7280",
      accent: "#1d4ed8",
      accentText: "#ffffff",
      border: "#e2e8f0",
      soft: "#dbeafe",
      radius: "10px",
      tone: "light",
    },
  },
  {
    id: "headless-ui",
    name: "Headless UI",
    packageName: "@headlessui/react",
    license: "MIT",
    website: "https://headlessui.com",
    description: "只提供交互和无障碍行为、不锁视觉，适合给现有品牌系统补齐高质量交互控件。",
    tags: ["Headless", "无障碍", "可定制"],
    frameworks: ["react", "vue"],
    components: ["Dialog", "Listbox", "Combobox", "Menu", "Popover", "Switch", "Tabs", "Disclosure"],
    style: {
      name: "克制的自定义系统",
      background: "#f7f7f6",
      surface: "#ffffff",
      surfaceAlt: "#f2f3f2",
      text: "#181a18",
      muted: "#6d716d",
      accent: "#1f5f4a",
      accentText: "#ffffff",
      border: "#e1e4e1",
      soft: "#e7f0eb",
      radius: "13px",
      tone: "light",
    },
  },
  {
    id: "base-ui",
    name: "Base UI",
    packageName: "@base-ui-components/react",
    license: "MIT",
    website: "https://base-ui.com",
    description: "MUI 团队维护的无样式组件基础，交互和可访问性扎实，适合有设计系统的团队。",
    tags: ["Headless", "React", "可访问性"],
    frameworks: ["react"],
    components: ["Dialog", "Menu", "Select", "Tabs", "Accordion", "Switch", "Slider", "Popover"],
    style: {
      name: "Base UI 石墨",
      background: "#f6f7f9",
      surface: "#ffffff",
      surfaceAlt: "#eef1f4",
      text: "#1b1d21",
      muted: "#6c7179",
      accent: "#353b45",
      accentText: "#ffffff",
      border: "#dfe2e7",
      soft: "#e9ecf0",
      radius: "8px",
      tone: "light",
    },
  },
  {
    id: "element-plus",
    name: "Element Plus",
    packageName: "element-plus",
    license: "MIT",
    website: "https://element-plus.org",
    description: "Vue 3 企业级组件库，管理台、表单和数据表格生态成熟，适合中文业务后台。",
    tags: ["Vue 3", "企业后台", "表单"],
    frameworks: ["vue"],
    components: ["ElContainer", "ElAside", "ElMenu", "ElCard", "ElTable", "ElProgress", "ElTag", "ElDrawer"],
    style: {
      name: "Element 商务蓝",
      background: "#f5f7fa",
      surface: "#ffffff",
      surfaceAlt: "#eef4ff",
      text: "#303133",
      muted: "#7b8492",
      accent: "#409eff",
      accentText: "#ffffff",
      border: "#e4e7ed",
      soft: "#ecf5ff",
      radius: "8px",
      tone: "light",
    },
  },
  {
    id: "vuetify",
    name: "Vuetify",
    packageName: "vuetify",
    license: "MIT",
    website: "https://vuetifyjs.com",
    description: "Material Design 的 Vue 实现，布局网格、数据表和高密度业务控件完整。",
    tags: ["Vue 3", "Material", "数据表"],
    frameworks: ["vue"],
    components: ["VApp", "VNavigationDrawer", "VCard", "VDataTable", "VTabs", "VChip", "VProgressLinear", "VDialog"],
    style: {
      name: "Material 靛蓝",
      background: "#f6f7fb",
      surface: "#ffffff",
      surfaceAlt: "#edf0ff",
      text: "#1d2433",
      muted: "#6f7789",
      accent: "#5567e8",
      accentText: "#ffffff",
      border: "#e2e5ef",
      soft: "#e9ecff",
      radius: "12px",
      tone: "light",
    },
  },
  {
    id: "primevue",
    name: "PrimeVue",
    packageName: "primevue",
    license: "MIT",
    website: "https://primevue.org",
    description: "Vue 组件面覆盖广，表格、菜单和企业应用模板充足，适合复杂后台与运营系统。",
    tags: ["Vue 3", "企业应用", "组件齐全"],
    frameworks: ["vue"],
    components: ["Toolbar", "Menu", "Card", "DataTable", "TabView", "Tag", "ProgressBar", "Drawer"],
    style: {
      name: "Prime 翡翠",
      background: "#f6faf8",
      surface: "#ffffff",
      surfaceAlt: "#eaf7f1",
      text: "#1c3028",
      muted: "#6e7f77",
      accent: "#10b981",
      accentText: "#062a1d",
      border: "#dcebe4",
      soft: "#dcf7ea",
      radius: "12px",
      tone: "light",
    },
  },
  {
    id: "nuxt-ui",
    name: "Nuxt UI",
    packageName: "@nuxt/ui",
    license: "MIT",
    website: "https://ui.nuxt.com",
    description: "Nuxt 官方生态的 Tailwind 组件与布局系统，适合内容、SaaS 和全栈 Vue 产品。",
    tags: ["Nuxt", "Vue", "Tailwind"],
    frameworks: ["vue"],
    components: ["UApp", "UNavigationMenu", "UCard", "UTable", "UTabs", "UBadge", "UProgress", "USlideover"],
    style: {
      name: "Nuxt 极简绿",
      background: "#f7faf8",
      surface: "#ffffff",
      surfaceAlt: "#eef8f1",
      text: "#14201a",
      muted: "#6d7b72",
      accent: "#16a34a",
      accentText: "#ffffff",
      border: "#dfe9e2",
      soft: "#dcfce7",
      radius: "12px",
      tone: "light",
    },
  },
  {
    id: "shadcn-vue",
    name: "shadcn-vue",
    packageName: "shadcn-vue",
    license: "MIT",
    website: "https://www.shadcn-vue.com",
    description: "shadcn/ui 的 Vue 版本，可复制组件与 Tailwind 令牌，适合精细控制 Vue 产品。",
    tags: ["Vue 3", "Tailwind", "可复制"],
    frameworks: ["vue"],
    components: ["Sidebar", "Card", "DataTable", "Tabs", "Badge", "Dialog", "Sheet", "Chart"],
    style: {
      name: "Vue 中性纸面",
      background: "#f6f6f5",
      surface: "#ffffff",
      surfaceAlt: "#fafafa",
      text: "#111111",
      muted: "#737373",
      accent: "#111111",
      accentText: "#ffffff",
      border: "#e5e5e5",
      soft: "#efefed",
      radius: "12px",
      tone: "light",
    },
  },
]);

export const DEFAULT_UI_LIBRARY_SETTINGS = Object.freeze({
  enabledIds: ["shadcn", "mantine", "antd", "chakra"],
  defaultId: "shadcn",
  customLibraries: [],
});

const LAYOUTS = ["workspace", "analytics", "focus"];
const LAYOUT_LABEL = {
  workspace: "协作工作台",
  analytics: "数据总览",
  focus: "任务驾驶舱",
  commerce: "商品陈列",
  auth: "登录入口",
};

const REFERENCE_PROFILES = Object.freeze([
  {
    id: "linear",
    match: /linear\.app|\blinear\b|极简精准/i,
    name: "Linear 精准基线",
    mood: "单一参考 · 中性灰阶 · 精准留白 · 弱装饰",
    fontMood: "Inter Variable · 精准工程感",
    tags: ["单一参考", "中性灰阶", "精准留白"],
    style: {
      background: "#F7F7F5",
      surface: "#FFFFFF",
      surfaceAlt: "#F3F3F1",
      text: "#171717",
      muted: "#737373",
      accent: "#111111",
      accentText: "#FFFFFF",
      border: "#E5E5E5",
      soft: "#EFEFED",
      tone: "light",
    },
  },
]);

const DIRECTION_VARIANTS = Object.freeze([
  {
    id: "standard",
    label: "精准标准",
    density: "标准",
    radius: "10px",
    background: "#F7F7F5",
    surfaceAlt: "#F3F3F1",
    border: "#E5E5E5",
    copy: "默认采用，平衡信息密度与页面呼吸感",
  },
  {
    id: "airy",
    label: "舒适留白",
    density: "舒适",
    radius: "14px",
    background: "#F9F9F7",
    surfaceAlt: "#F5F5F2",
    border: "#E8E8E4",
    copy: "放大留白和区块间距，适合低频操作与内容浏览",
  },
  {
    id: "dense",
    label: "紧凑控制",
    density: "紧凑",
    radius: "10px",
    background: "#F4F4F2",
    surfaceAlt: "#EEEEEB",
    border: "#DDDDD9",
    copy: "收紧表格与导航节奏，适合高频后台和监控工作",
  },
]);

function cloneSettings(settings) {
  return {
    enabledIds: [...settings.enabledIds],
    defaultId: settings.defaultId,
    customLibraries: settings.customLibraries.map((library) => ({ ...library })),
  };
}

/** 兼容老设置里的空值、字符串 JSON 和对象三种形态。 */
export function normalizeUiLibrarySettings(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return cloneSettings(DEFAULT_UI_LIBRARY_SETTINGS);
  }
  const allIds = new Set([
    ...UI_LIBRARY_CATALOG.map((library) => library.id),
    ...(Array.isArray(value.customLibraries) ? value.customLibraries.map((library) => String(library?.id || "")) : []),
  ]);
  const seen = new Set();
  const enabledIds = (Array.isArray(value.enabledIds) ? value.enabledIds : [])
    .map(String)
    .filter((id) => allIds.has(id) && !seen.has(id) && (seen.add(id) || true));
  if (!enabledIds.length) enabledIds.push(DEFAULT_UI_LIBRARY_SETTINGS.defaultId);
  const defaultId = enabledIds.includes(String(value.defaultId || ""))
    ? String(value.defaultId)
    : enabledIds[0];
  const customLibraries = (Array.isArray(value.customLibraries) ? value.customLibraries : [])
    .filter((library) => library && library.id && library.name)
    .map((library) => ({
      id: String(library.id),
      name: String(library.name),
      packageName: String(library.packageName || library.name),
      license: String(library.license || "待确认"),
      website: String(library.website || ""),
      description: String(library.description || "团队自定义 UI 库"),
      tags: Array.isArray(library.tags) ? library.tags.map(String).slice(0, 4) : ["自定义"],
      frameworks: Array.isArray(library.frameworks) ? library.frameworks.map(String).slice(0, 4) : ["generic"],
      components: Array.isArray(library.components) ? library.components.map(String).slice(0, 16) : [],
      style: library.style && typeof library.style === "object" ? { ...library.style } : {},
      custom: true,
    }));
  return {
    enabledIds,
    defaultId,
    customLibraries,
  };
}

export function uiLibrarySettingsFromConfig(cfg) {
  return normalizeUiLibrarySettings(cfg?.ui_libraries);
}

export function allUiLibraries(settings) {
  const normalized = normalizeUiLibrarySettings(settings);
  return [...UI_LIBRARY_CATALOG, ...normalized.customLibraries];
}

export function enabledUiLibraries(settings) {
  const normalized = normalizeUiLibrarySettings(settings);
  const byId = new Map(allUiLibraries(normalized).map((library) => [library.id, library]));
  const orderedIds = [
    normalized.defaultId,
    ...normalized.enabledIds.filter((id) => id !== normalized.defaultId),
  ];
  return orderedIds.map((id) => byId.get(id)).filter(Boolean);
}

/** 当前项目真正可用的库，已安装的优先；框架不兼容的库不会进入方案。 */
export function librariesForProject(settings, project = {}) {
  const existingIds = new Set(project?.existingLibraryIds || []);
  const installed = UI_LIBRARY_CATALOG.filter(
    (library) => existingIds.has(library.id) && librarySupportsProject(library, project),
  );
  const enabled = enabledUiLibraries(settings).filter((library) =>
    librarySupportsProject(library, project),
  );
  const compatible = [
    ...installed,
    ...enabled.filter((library) => !installed.some((item) => item.id === library.id)),
  ];
  const fallback = UI_LIBRARY_CATALOG.filter((library) =>
    librarySupportsProject(library, project),
  );
  return [...(compatible.length ? compatible : fallback)].sort(
    (a, b) => Number(existingIds.has(b.id)) - Number(existingIds.has(a.id)),
  );
}

export function parseProjectDesignContext({
  packageJsonText = "",
  fileNames = [],
  workspaceName = "",
  packagePath = "",
} = {}) {
  let pkg = {};
  try {
    pkg = packageJsonText ? JSON.parse(packageJsonText) : {};
  } catch {
    pkg = {};
  }
  const dependencies = {
    ...(pkg && typeof pkg.dependencies === "object" ? pkg.dependencies : {}),
    ...(pkg && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {}),
  };
  const deps = Object.keys(dependencies);
  const has = (name) => deps.includes(name);
  const files = fileNames.map(String);
  const frameworkKey = has("next") || has("react")
    ? "react"
    : has("nuxt") || has("vue")
      ? "vue"
      : has("svelte") || has("@sveltejs/kit")
        ? "svelte"
        : "generic";
  const framework = has("next")
    ? "Next.js"
    : has("nuxt")
      ? "Nuxt"
      : has("vue")
        ? "Vue"
        : has("svelte") || has("@sveltejs/kit")
          ? "Svelte"
          : has("react")
            ? "React"
            : "通用前端";
  const buildTool = has("vite") ? "Vite" : has("webpack") ? "Webpack" : has("next") ? "Next" : has("nuxt") ? "Nuxt" : "";
  const styling = has("tailwindcss") || files.some((file) => /tailwind\.config\./i.test(file))
    ? "Tailwind CSS"
    : has("sass") || has("sass-embedded")
      ? "Sass"
      : has("@emotion/react")
        ? "Emotion"
        : "项目现有样式";
  const libraryMatchers = [
    ["shadcn", /^(shadcn|class-variance-authority|tailwind-merge)$/],
    ["mantine", /^@mantine\//],
    ["antd", /^antd$/],
    ["chakra", /^@chakra-ui\//],
    ["mui", /^@mui\/(material|system)$/],
    ["radix-themes", /^@radix-ui\/themes$/],
    ["flowbite-react", /^flowbite-react$/],
    ["headless-ui", /^@headlessui\//],
    ["base-ui", /^@base-ui-components\//],
    ["element-plus", /^element-plus$/],
    ["vuetify", /^vuetify$/],
    ["primevue", /^primevue$/],
    ["nuxt-ui", /^@nuxt\/ui$/],
    ["shadcn-vue", /^shadcn-vue$/],
    ["daisyui", /^daisyui$/],
  ];
  const existingLibraryIds = libraryMatchers
    .filter(([, matcher]) => deps.some((name) => matcher.test(name)))
    .map(([id]) => id);
  const existingLibraryNames = existingLibraryIds
    .map((id) => UI_LIBRARY_CATALOG.find((library) => library.id === id)?.name || id)
    .filter(Boolean);
  const currentPages = files
    .filter((file) => /(^|[\\/])(pages|views|app|routes)([\\/]|$)/i.test(file) || /\.(page|view)\./i.test(file))
    .map((file) => file.split(/[\\/]/).pop())
    .filter(Boolean)
    .slice(0, 12);
  const summaryParts = [framework, buildTool, styling].filter(Boolean);
  const summary = summaryParts.join(" · ");
  return {
    projectName: String(pkg.name || workspaceName || "").trim(),
    packagePath,
    framework,
    frameworkKey,
    buildTool,
    styling,
    language: has("typescript") || files.some((file) => file.endsWith(".ts") || file.endsWith(".tsx")) ? "TypeScript" : "JavaScript",
    dependencies: deps.slice(0, 80),
    existingLibraryIds,
    existingLibraryNames,
    currentPages,
    summary,
    contextLine: `${summary}${existingLibraryNames.length ? ` · 已使用 ${existingLibraryNames.join("、")}` : ""}`,
  };
}

function librarySupportsProject(library, project) {
  const framework = project?.frameworkKey || "generic";
  if (framework === "generic") return true;
  const supported = Array.isArray(library.frameworks) ? library.frameworks : ["generic"];
  return supported.includes(framework) || supported.includes("generic");
}

function libraryComponentNames(library) {
  return Array.isArray(library.components) && library.components.length
    ? library.components
    : ["AppShell", "Navigation", "ContentGrid", "DataView", "Status"];
}

function selectLibraryComponents(library, layout) {
  const components = libraryComponentNames(library);
  const slots = {
    workspace: [0, 1, 2, 5, 6],
    analytics: [0, 3, 4, 5, 6],
    focus: [0, 1, 4, 6, 7],
    commerce: [0, 1, 2, 3, 6],
    auth: [0, 1, 6, 7, 5],
  };
  return [...new Set((slots[layout] || slots.workspace).map((index) => components[index % components.length]))];
}

function inferLayouts(prompt, currentPages = []) {
  const text = String(prompt || "").toLowerCase();
  const files = currentPages.join(" ").toLowerCase();
  if (/login|signin|auth|登录|注册/.test(files) && !/login|signin|auth|登录|注册/.test(text)) {
    return ["workspace", "auth", "analytics"];
  }
  if (/登录|注册|账号|sign.?in|log.?in|auth/.test(text)) {
    return ["auth", "workspace", "analytics"];
  }
  if (/商城|电商|商品|购物|价格|pricing|commerce|shop/.test(text)) {
    return ["commerce", "workspace", "analytics"];
  }
  if (/数据|报表|分析|仪表盘|dashboard|analytics|metric/.test(text)) {
    return ["analytics", "workspace", "focus"];
  }
  return LAYOUTS;
}

function deliveryFileForRoute(route, project = {}) {
  const parts = String(route || "/")
    .split("?")[0]
    .replace(/[:*]/g, "")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  const name = parts.length
    ? parts.map((part) => part.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase())).join("")
    : "Home";
  const extension = project?.frameworkKey === "vue"
    ? "vue"
    : project?.language === "TypeScript" || project?.frameworkKey === "react"
      ? "tsx"
      : "jsx";
  const folder = project?.frameworkKey === "vue" ? "views" : "pages";
  return `src/${folder}/${name}Page.${extension}`;
}

function referenceForPrompt(prompt) {
  const text = String(prompt || "");
  return REFERENCE_PROFILES.find((profile) => profile.match.test(text)) || null;
}

function domainPageNames(prompt) {
  const text = String(prompt || "").toLowerCase();
  if (/余额|额度|余额看板|quota|balance/.test(text)) {
    return ["余额总览", "模型明细", "调用与告警", "接入设置"];
  }
  if (/用户|成员|角色|权限|member|user|role/.test(text)) {
    return ["用户总览", "成员与角色", "权限审计", "系统设置"];
  }
  if (/订单|商品|库存|电商|购物|order|product|inventory/.test(text)) {
    return ["业务总览", "订单管理", "商品与库存", "运营设置"];
  }
  if (/任务|协作|agent|团队|task|collaboration/.test(text)) {
    return ["工作台", "任务看板", "执行轨迹", "团队设置"];
  }
  return [];
}

function completeKitForLibrary(library, prompt, layouts) {
  const kit = kitsForLibrary(library.id)[0];
  if (kit) return kit;
  const pageLayouts = [...layouts, layouts[0]];
  return {
    id: `${library.id}-starter`,
    name: `${library.name} 产品套件`,
    libraryId: library.id,
    audience: "当前项目用户",
    mood: library.style?.name || "与项目一致",
    pages: pageLayouts.map((layout, index) => ({
      id: ["overview", "detail", "settings", "more"][index] || `page-${index + 1}`,
      name: ["总览", "明细", "设置", "更多"][index] || `页面 ${index + 1}`,
      route: index === 0 ? "/" : `/${["detail", "settings", "more"][index - 1] || `page-${index + 1}`}`,
      layout,
      purpose: proposalsForLayout(layout, index)?.description || "核心业务页面",
    })),
  };
}

function titleFromPrompt(prompt, index, projectName = "") {
  if (String(projectName || "").trim()) return String(projectName).trim();
  const clean = String(prompt || "")
    .replace(/\s+/g, " ")
    .replace(/^[#*\-\d.\s]+/, "")
    .trim();
  if (!clean) return ["Northstar", "Orbit", "Relay"][index] || "Project";
  const short = clean
    .replace(/^(请|帮我|给我|做一个|搭建|设计|实现|创建)\s*/i, "")
    .slice(0, 16)
    .trim();
  return short || ["Northstar", "Orbit", "Relay"][index] || "Project";
}

function styleForVariant(style, index, reference, variant) {
  const base = {
    background: "#f6f6f5",
    surface: "#ffffff",
    surfaceAlt: "#fafafa",
    text: "#111111",
    muted: "#737373",
    accent: "#111111",
    accentText: "#ffffff",
    border: "#e5e5e5",
    soft: "#efefed",
    radius: "12px",
    tone: "light",
    ...style,
  };
  if (reference) {
    return {
      ...base,
      ...reference.style,
      background: variant?.background || reference.style.background,
      surfaceAlt: variant?.surfaceAlt || reference.style.surfaceAlt,
      border: variant?.border || reference.style.border,
      radius: variant?.radius || "10px",
      tone: "light",
      name: reference.name,
    };
  }
  if (index !== 2 || base.tone === "dark") return base;
  return {
    ...base,
    background: "#111318",
    surface: "#191c22",
    surfaceAlt: "#20242c",
    text: "#f6f7f8",
    muted: "#9ca3ae",
    accent: base.accent,
    accentText: base.accentText,
    border: "#30343c",
    soft: "#242830",
    tone: "dark",
  };
}

function cleanBusinessPageName(value) {
  return String(value || "")
    .replace(/^(?:重新|继续)?(?:实现|开发|完成|搭建|创建|设计|修改|修复|调整|改一下|改造|升级)\s*/i, "")
    .split(/[：:·|—]/)[0]
    .replace(/\s+/g, "")
    .trim()
    .slice(0, 12);
}

function taskDrivenPageNames(taskNames) {
  const processOnly = /设计基线|全局令牌|参考风格|设计语言|视觉规范|组件规范|样式规范|前端\s*UI|ui\s*界面|基础设施|接入参考/i;
  const businessHint = /总览|看板|列表|详情|登录|设置|订单|余额|告警|用户|成员|权限|账单|任务|报表|审计|流程|工作台|首页|仪表盘|监控|模型|客户|商品/i;
  return taskNames
    .filter((name) => !processOnly.test(name) && businessHint.test(name))
    .map(cleanBusinessPageName)
    .filter((name) => name && !processOnly.test(name));
}

function currentProjectPageNames(fileNames) {
  const labels = {
    login: "登录",
    signin: "登录",
    dashboard: "工作台",
    home: "首页",
    overview: "总览",
    settings: "设置",
    profile: "个人中心",
    users: "用户管理",
    members: "成员管理",
    tasks: "任务列表",
    orders: "订单管理",
    reports: "报表中心",
    audit: "审计中心",
  };
  return fileNames
    .map((file) => {
      const base = String(file || "")
        .split(/[\\/]/)
        .pop()
        .replace(/\.(?:vue|tsx|jsx|svelte|html)$/i, "")
        .replace(/(?:view|page|screen|route)$/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
      if (!base) return "";
      const key = base.replace(/\s+/g, "").toLowerCase();
      return labels[key] || base.replace(/\b\w/g, (char) => char.toUpperCase()).slice(0, 12);
    })
    .filter(Boolean);
}

function mergePageNames(taskNames, domainNames, currentPages, fallbackPages) {
  const fromTasks = taskDrivenPageNames(taskNames);
  const candidates = [...fromTasks, ...domainNames, ...currentProjectPageNames(currentPages)];
  const seen = new Set();
  return fallbackPages.map((page, index) => {
    const candidate = candidates.find((name) => name && !seen.has(name));
    if (candidate) seen.add(candidate);
    return candidate || page.name;
  });
}

function layoutForPageName(name, fallback) {
  const text = String(name || "");
  if (/登录|注册|认证|checkout/i.test(text)) return "auth";
  if (/详情|记录|轨迹|审计/i.test(text)) return "focus";
  if (/总览|仪表|报表|分析|指标|趋势/i.test(text)) return "analytics";
  if (/商品|商城|品牌|结算/i.test(text)) return "commerce";
  return text ? "workspace" : fallback || "workspace";
}

function proposalsForLayout(layout, index) {
  const common = {
    workspace: {
      eyebrow: "TEAM WORKSPACE",
      description: "左侧导航、实时任务和团队活动同屏，适合把协作过程放在主舞台。",
      components: ["AppShell", "SidebarNav", "StatusBar", "TaskBoard", "ActivityFeed"],
    },
    analytics: {
      eyebrow: "OVERVIEW / LIVE",
      description: "先给结论再给细节，指标、趋势和明细形成清晰阅读路径。",
      components: ["TopNav", "MetricGrid", "TrendChart", "DataTable", "FilterBar"],
    },
    focus: {
      eyebrow: "BUILD IN PROGRESS",
      description: "把当前任务、执行成员和产出放在一个高密度驾驶舱里。",
      components: ["CommandBar", "RunTimeline", "WorkerStack", "OutputPanel", "Inspector"],
    },
    commerce: {
      eyebrow: "CURATED COLLECTION",
      description: "大图卡片与筛选并重，先建立品牌印象，再支持快速比较。",
      components: ["StoreNav", "HeroBanner", "FilterChips", "ProductGrid", "CartButton"],
    },
    auth: {
      eyebrow: "WELCOME BACK",
      description: "品牌叙事与登录表单左右分工，减少首次进入的认知负担。",
      components: ["SplitHero", "BrandStory", "AuthForm", "SocialLogin", "LegalNote"],
    },
  };
  return common[layout];
}

/**
 * 根据已启用 UI 库和用户需求生成 3 套可比较方案。
 * nonce 只用于“换一组”：同一 nonce、prompt、settings 的输出是稳定的。
 */
/**
 * 旧提案生成器：已降级为「离线/旧画布 fallback」。
 *
 * 主路径是后端 `uiDesignBrief` / `uiDesignDirections`（模型 + schema 校验 +
 * 按 questionId 持久化）。这里只在后端不可达、旧画布测试或历史草稿回放时使用；
 * 新 UI 的简报与三套方向不再从这里生成页面。
 */
export function makeDesignProposals({
  prompt = "",
  settings,
  project = {},
  brief = {},
  nonce = 0,
  count = 3,
} = {}) {
  const existingIds = new Set(project?.existingLibraryIds || []);
  const compatible = librariesForProject(settings, project);
  const requestedLibraryId = String(brief?.uiLibraryId || "");
  const requestedLibrary = requestedLibraryId
    ? compatible.find((library) => library.id === requestedLibraryId)
    : null;
  const layouts = inferLayouts(prompt, project?.currentPages || []);
  const reference = referenceForPrompt(prompt);
  const layout = layouts[0] || "workspace";
  const safeCount = Math.max(1, Math.min(6, Number(count) || 3));
  const configuredPages = Array.isArray(brief?.pages) ? brief.pages : [];
  const changeType = ["new", "redesign", "refinement"].includes(String(brief?.changeType))
    ? String(brief.changeType)
    : "new";
  const requiredComponents = Array.isArray(brief?.reusableComponents)
    ? brief.reusableComponents.map(String).filter(Boolean)
    : [];
  const targetRegions = Array.isArray(brief?.targetRegions)
    ? brief.targetRegions.map(String).filter(Boolean)
    : [];
  const dependencyPolicy = String(brief?.dependencyPolicy || "allow");
  const existingLibraries = compatible.filter((library) => existingIds.has(library.id));
  const policyLibraries = ["none", "reuse"].includes(dependencyPolicy) && existingLibraries.length
    ? existingLibraries
    : compatible;
  const allowedLibraries = requestedLibrary && policyLibraries.includes(requestedLibrary)
    ? [requestedLibrary]
    : policyLibraries;
  const responsiveIds = Array.isArray(brief?.responsive)
    ? brief.responsive.map(String)
    : ["desktop", "tablet", "mobile"];
  const proposals = Array.from({ length: safeCount }, (_, index) => {
    const library = allowedLibraries[Number(nonce || 0) % Math.max(1, allowedLibraries.length)]
      || UI_LIBRARY_CATALOG[0];
    const variant = DIRECTION_VARIANTS[(index + Number(nonce || 0)) % DIRECTION_VARIANTS.length];
    const info = proposalsForLayout(layout, index);
    const style = styleForVariant(library.style, index, reference, variant);
    const title = titleFromPrompt(prompt, index, project?.projectName);
    const existing = existingIds.has(library.id);
    const packageName = library.id === "headless-ui" && project?.frameworkKey === "vue"
      ? "@headlessui/vue"
      : library.packageName;
    const kit = completeKitForLibrary(library, prompt, layouts);
    const taskNames = (Array.isArray(project?.featureNames) ? project.featureNames : [])
      .map((name) => String(name || "").trim())
      .filter(Boolean);
    const domainNames = domainPageNames(prompt);
    const customNames = mergePageNames(taskNames, domainNames, project?.currentPages || [], kit.pages);
    const generatedPages = kit.pages.map((page, pageIndex) => ({
      ...page,
      name: customNames[pageIndex] || page.name,
    }));
    const scopedPages = configuredPages.length ? configuredPages : generatedPages;
    const targetPage = scopedPages.find((page) => page.id === brief?.targetPageId)
      || scopedPages[0];
    const pageSeeds = changeType === "refinement" && targetPage
      ? [targetPage]
      : scopedPages;
    const pages = pageSeeds.map((page, pageIndex) => {
      const generatedPage = generatedPages[pageIndex] || kit.pages[pageIndex] || {};
      const name = page.name || generatedPage.name || `页面 ${pageIndex + 1}`;
      const pageLayout = layoutForPageName(name, page.layout);
      const pageComponents = changeType === "refinement" && targetRegions.length
        ? targetRegions
        : selectLibraryComponents(library, pageLayout);
      const route = page.route || generatedPage.route || (pageIndex ? `/page-${pageIndex + 1}` : "/");
      return {
        ...generatedPage,
        ...page,
        id: String(page.id || generatedPage.id || `page-${pageIndex + 1}`),
        name,
        route: String(route),
        purpose: String(page.purpose || generatedPage.purpose || "核心业务页面"),
        layout: pageLayout,
        components: [...new Set([...pageComponents, ...requiredComponents])],
        files: [...new Set([
          ...(Array.isArray(page.files) ? page.files.map(String) : []),
          deliveryFileForRoute(route, project),
        ])],
      };
    });
    const primaryPage = pages[0];
    const allComponents = [...new Set(pages.flatMap((page) => page.components))];
    const sampleRows = (Array.isArray(project?.featureRows) ? project.featureRows.map((row) => ({
      ...row,
      title: cleanBusinessPageName(row.title) || row.title,
    })) : pages.map((page) => ({
      title: page.name,
      owner: "前端",
      status: "待开始",
    }))).slice(0, 3);
    const density = variant.density;
    const versionStrategy = existing ? "锁定当前已安装版本" : "锁定精确版本并提交锁文件";
    const fontMood = reference?.fontMood || (
      index === 0
        ? "Inter · 克制工程感"
        : index === 1
          ? "DM Sans · 友好产品感"
          : "Geist · 高密度数据感"
    );
    const directionName = reference
      ? `${reference.name} · ${variant.label}`
      : `${kit.name} · ${index === 0 ? "主方案" : index === 1 ? "备选 A" : index === 2 ? "备选 B" : `备选 ${index}`}`;
    const directionDescription = reference
      ? `${variant.copy}。严格沿用 Linear 的单一参考语言，不混入其他组件库视觉。`
      : info.description;
    const expectedFiles = [...new Set([
      ...pages.flatMap((page) => page.files || []),
      ...(Array.isArray(brief?.frontendTasks)
        ? brief.frontendTasks.flatMap((task) => task.deliverable || [])
        : []),
    ])];
    const dependencyNames = existing ? [] : [packageName];
    const introducesNewDependencies = Boolean(
      dependencyNames.length
      && dependencyPolicy !== "none",
    );
    return {
      id: `${library.id}-${variant.id}-${nonce}-${index}`,
      name: `${directionName}${existing ? " · 贴合现有项目" : ""}`,
      kitId: kit.id,
      kitName: reference?.name || kit.name,
      kitMood: reference?.mood || kit.mood,
      audience: reference ? "需要建立统一视觉基线的产品界面" : kit.audience,
      libraryId: library.id,
      libraryName: library.name,
      packageName,
      license: library.license,
      layout,
      title,
      subtitle: project?.summary
        ? `基于 ${project.contextLine || project.summary}，以 ${reference?.name || kit.name} 统一导航、令牌与 ${pages.length} 个业务页面。`
        : `${directionDescription} 整套包含 ${pages.length} 个页面和统一壳层。`,
      eyebrow: info.eyebrow,
      description: directionDescription,
      components: allComponents,
      pages,
      navigation: pages.map((page) => ({ id: page.id, name: page.name, route: page.route })),
      sampleRows,
      primaryPageId: primaryPage.id,
      style,
      tone: style.tone,
      tags: [
        existing ? "现有库" : "新引入",
        ...(reference?.tags || library.tags || []).slice(0, 3),
        LAYOUT_LABEL[layout],
      ],
      projectFit: project?.contextLine
        ? `${project.projectName ? `${project.projectName} · ` : ""}${project.contextLine}`
        : "",
      framework: project?.framework || "通用前端",
      density,
      versionStrategy,
      fontMood,
      directionId: variant.id,
      directionLabel: variant.label,
      directionDescription,
      changeType,
      brief: {
        ...brief,
        pages: pages.map((page) => ({
          id: page.id,
          name: page.name,
          route: page.route,
          purpose: page.purpose,
          files: page.files,
        })),
        reusableComponents: requiredComponents,
        responsive: responsiveIds,
      },
      impact: {
        files: expectedFiles,
        introducesNewDependencies,
        dependencies: introducesNewDependencies ? dependencyNames : [],
        dependencyPolicy,
        affectedPages: pages.map((page) => page.name),
      },
      responsive: {
        enabled: responsiveIds,
        breakpoints: {
          desktop: { width: 1440, rule: ">= 1200px" },
          tablet: { width: 820, rule: "768px - 1199px" },
          mobile: { width: 390, rule: "< 768px" },
        },
      },
      scope: {
        changeType,
        targetPageId: changeType === "refinement" ? targetPage?.id || "" : "",
        targetRegions: changeType === "refinement" ? targetRegions : [],
      },
      referenceId: reference?.id || "",
      referenceName: reference?.name || "",
      spacing: variant.density === "紧凑" ? "4 / 8 / 12 / 16 / 24" : variant.density === "舒适" ? "8 / 12 / 16 / 24 / 32" : "4 / 8 / 12 / 16 / 24 / 32",
      searchPlaceholder: index === 0 ? "搜索任务、成员或状态" : "快速筛选当前业务数据",
    };
  });
  return applyUiuxProMax(proposals, { prompt, project, brief });
}

/** 把已选方案变成可交给团队的实现说明，避免只传一张图而没有可执行约束。 */
export function designImplementationPrompt(design, userPrompt = "") {
  if (!design) return "";
  const tokens = { ...(design.style || {}), ...(design.tokens || {}) };
  const pages = Array.isArray(design.pages) ? design.pages : [];
  const components = Array.isArray(design.components)
    ? design.components
        .filter((component) => typeof component === "string" || component?.visible !== false)
        .map((component) => (typeof component === "string" ? component : component.name))
    : [];
  const devices = Array.isArray(design.responsive?.enabled)
    ? design.responsive.enabled
    : ["desktop", "tablet", "mobile"];
  const files = [...new Set([
    ...(Array.isArray(design.impact?.files) ? design.impact.files : []),
    ...pages.flatMap((page) => page.files || []),
    ...(Array.isArray(design.brief?.frontendTasks)
      ? design.brief.frontendTasks.flatMap((task) => task.deliverable || [])
      : []),
  ])];
  const requiredComponents = Array.isArray(design.brief?.reusableComponents)
    ? design.brief.reusableComponents.map(String)
    : [];
  const kitSelections = (Array.isArray(design.kit) ? design.kit : [])
    .flatMap((entry) => (Array.isArray(entry?.categories) ? entry.categories : []))
    .filter((entry) => entry && entry.category && entry.id)
    .slice(0, 8);
  const introducesNewDependencies = Boolean(design.impact?.introducesNewDependencies);
  return [
    "请按下面已经确认的 UI 方案继续实现前端。",
    "",
    `用户需求：${String(userPrompt || design.title || "").trim() || design.title}`,
    introducesNewDependencies
      ? `依赖影响：会新增 ${(design.impact?.dependencies || [design.packageName]).join("、")}；必须锁定精确版本。`
      : "依赖影响：不得引入新的 UI 库或设计依赖，只能复用项目现有组件与样式。",
    ...(requiredComponents.length
      ? [`必须沿用组件：${requiredComponents.join("、")}；不得用视觉近似组件替换。`]
      : []),
    ...(kitSelections.length
      ? [
          "组件来源：使用组件抽屉里已选的真实组件；换组件只能在同语义分类里替换。",
          ...kitSelections.map((entry) => `- ${entry.category}: ${entry.id}`),
        ]
      : ["组件来源：只使用当前项目 UI 库里的组件，不引入无关素材墙或随机组件。"]),
    "组件落地规则：先复用项目现有组件与样式令牌；新增项目里没有的控件（按钮、开关、滑块、输入、菜单、弹窗、列表、图表、加载动画）之前，先用 uiverse_search / uiverse_get 或 dawnui_search / dawnui_get 查社区参考，适配分低于 50 的不采用。",
    "社区参考只是参考：必须改写成本项目的色板与层级（去掉社区渐变、跑马灯、3D 投影与外部图片依赖），保证可读可访问；不得为此引入新的 UI 库或第三方样式依赖。",
    "许可：DawnUI 仅限非商业用途，商业交付（含客户项目）须先取得作者许可；Uiverse 为 MIT。许可不清时只参考交互思路、自行实现，不要复制受限代码。",
    "落地后：把改写完成的组件写进 components/ 下的独立文件（下次设计提案的组件抽屉能看到它），并在 task_progress 写明用了哪个组件 id、改了什么。",
    ...(design.uiuxProMax ? [
      `设计智能来源：${design.uiuxProMax.sourceLabel}`,
      `来源版本：${design.uiuxProMax.provenance.commit}（${design.uiuxProMax.provenance.license}）`,
      `官方产品类型：${design.uiuxProMax.productType}`,
      `官方视觉风格：${design.uiuxProMax.styleName}；${design.uiuxProMax.styleBestFor}`,
      `官方字体配对：${design.uiuxProMax.typographyName} · ${design.uiuxProMax.headingFont} / ${design.uiuxProMax.bodyFont}`,
      ...(design.uiuxProMax.guidelines?.length
        ? [
          "官方 UX 检查项：",
          ...design.uiuxProMax.guidelines.map((item) => `- ${item.issue}：${item.do || item.description}`),
        ]
        : []),
    ] : []),
    ...(design.brief?.changeType === "redesign"
      ? [
          `需要保留的业务能力：${(design.brief.preserveCapabilities || []).join("；") || "沿用现有能力"}`,
          `不可改动范围：${design.brief.immutableScope || "后端接口、权限和既有流程"}`,
        ]
      : []),
    ...(design.brief?.changeType === "refinement"
      ? [`局部调整范围：${design.scope?.targetPageId || ""} / ${(design.scope?.targetRegions || []).join("、") || "指定区域"}；不得重构无关页面。`]
      : []),
    ...(design.projectFit ? [`项目上下文：${design.projectFit}`] : []),
    `技术栈：${design.framework || "沿用项目现有技术栈"}`,
    `设计方向：${design.name}`,
    ...(design.referenceName ? [`单一参考语言：${design.referenceName}；不得混入其他产品的视觉特征`] : []),
    `UI 库：${design.libraryName}（${design.packageName}，${design.license}）`,
    ...(design.versionStrategy ? [`版本策略：${design.versionStrategy}`] : []),
    `完整方案：${design.kitName || design.name}（${design.kitMood || "统一视觉"}）`,
    "页面蓝图：",
    ...pages.map(
      (page, index) =>
        `${index + 1}. ${page.route} · ${page.name} · ${page.purpose} · 来源：${page.source || "缺来源"}${Number.isFinite(Number(page.confidence)) ? `(${Math.round(Number(page.confidence) * 100)}%)` : ""} · 组件：${(page.components || []).join(" / ")} · 字段：${(page.fields || []).map((field) => `${field.name}[${field.source || "缺来源"}]`).join(" / ") || "线框"} · 文件：${(page.files || []).join(" / ")}`,
    ),
    `共享组件：${components.join(" → ")}`,
    ...(design.layers && typeof design.layers === "object" ? [
      "图层顺序与可见性：",
      ...Object.entries(design.layers).flatMap(([pageId, layers]) =>
        (Array.isArray(layers) ? layers : [])
          .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
          .map((layer) => `- ${pageId} / ${layer.label || layer.id} / ${layer.visible === false ? "隐藏" : "显示"} / offset ${Number(layer.x) || 0},${Number(layer.y) || 0}`),
      ),
    ] : []),
    "",
    "设计令牌（必须落进项目的主题变量/CSS 变量，不要只在截图里体现）：",
    `- background: ${tokens.background}`,
    `- surface: ${tokens.surface}`,
    `- text: ${tokens.text}`,
    `- muted: ${tokens.muted}`,
    `- accent: ${tokens.accent}`,
    `- border: ${tokens.border}`,
    `- radius: ${tokens.radius}`,
    `- tone: ${tokens.tone}`,
    ...(tokens.font ? [`- font: ${tokens.font}`] : []),
    ...(tokens.spacing ? [`- spacing: ${tokens.spacing}`] : []),
    `响应式：${devices.map((id) => ({ desktop: "桌面 1440px", tablet: "平板 820px", mobile: "手机 390px" })[id] || id).join(" / ")}`,
    ...(files.length ? ["预计修改文件：", ...files.map((file) => `- ${file}`)] : []),
    ...(design.content ? [
      "画布文案与示例数据：",
      `- 标题：${design.content.headline || ""}`,
      `- 主按钮：${design.content.primaryAction || ""}`,
      `- 搜索占位：${design.content.searchPlaceholder || ""}`,
      `- 示例数据：${JSON.stringify(design.content.sampleRows || [])}`,
    ] : []),
    "",
    "实现要求：",
    "1. 先复用项目已有的框架、路由、状态管理和组件，不要为空方案另起一套技术栈。",
    introducesNewDependencies
      ? `2. UI 库必须真实接入：使用 ${design.packageName}，用项目现有包管理器安装并锁定版本，不要手写近似替代。`
      : `2. UI 库必须真实复用项目已有的 ${design.packageName}；不得新增其他 UI 库或手写近似组件。`,
    `3. 响应式边界仅限 ${devices.join(" / ")}；不要为未选设备生成布局、断点或交付任务。`,
    "3. 按组件清单使用库的真实组件；需要扩展时沿用该库的令牌、无障碍语义和交互模式。",
    "4. 保持键盘操作、焦点可见、对比度和响应式；窄屏时导航和检查器可折叠。",
    "5. 必须交付整套可路由页面、共享导航壳、页面标题/面包屑和移动端折叠方案，不能只做首页。",
    "6. 每个页面要有真实交互和空/加载/错误状态，不要只交付静态效果图。",
    `7. 开发过程中只跑受影响文件的定向检查；系统最终执行一次 ${design.verifyCommand || "项目现有的构建与验收命令"}，不要提前重复同一完整命令。完成后把可预览的本地地址告诉我。`,
  ].join("\n");
}

