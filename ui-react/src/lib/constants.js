/**
 * 界面常量表（2026-11-22 从 main.jsx 抽出）
 *
 * 这个文件是**逐字从 main.jsx 复制**的（用脚本提取，不手写），
 * 所以内容和原来完全一致，只是加了 export。
 *
 * 抽出来的理由：这些映射散在 main.jsx 的十几处（13k 行里），
 * 改一个工具名或文件图标颜色都要在大文件里翻。
 *
 * 提取自 main.jsx 的行号：
 *   STEP_ICON        3939-3953
 *   TOOL_LABEL       3957-3978
 *   STEP_ACT         1660-1668
 *   TICKET_STATES    3815-3824
 *   SIDE_LABEL       3825-3825
 *   FILE_TYPES       5759-5805
 *   SPECIAL_FILES    5723-5756
 *   CODE_TINTS       5808-5808
 */

/** 工作流程：把引擎的工具调用渲染成一条时间线（读取/修改/运行…） */
export const STEP_ICON = {
  read_file: "◍",
  write_file: "✎",
  edit_file: "✎",
  glob_search: "⌕",
  grep_search: "⌕",
  run_command: "▸",
  bash: "▸",
  Bash: "▸",
  todo_write: "☑",
  web_fetch: "☁",
  notebook_edit: "▤",
  delegate: "⇢",
  delegate_result: "⇠",
};

/** 工具名 → 人话（工作流程面板里别直接甩英文工具名） */
export const TOOL_LABEL = {
  pwsh: "执行命令",
  powershell: "执行命令",
  bash: "执行命令",
  shell: "执行命令",
  tool: "工具调用",
  web_fetch: "抓取网页",
  web_search: "联网搜索",
  read_file: "读文件",
  write_file: "写文件",
  edit_file: "改文件",
  str_replace_editor: "改文件",
  list_dir: "列目录",
  glob_workspace: "找文件",
  grep_workspace: "搜内容",
  grep_search: "搜内容",
  delegate: "派出任务",
  delegate_result: "交付结果",
  present: "产出交付物",
  ask_user_question: "询问用户",
  todo_write: "记录待办",
};

/** 工具名 → 一句人话（成员状态、最近动作共用） */
export const STEP_ACT = {  write: '写文件', edit: '改文件', read: '读文件', bash: '跑命令', pwsh: '跑命令',  shell: '跑命令', terminal: '跑命令', bash_persistent: '跑命令', glob: '找文件',
  grep: '搜代码', web_search: '查资料', web_fetch: '读网页', task: '派活',
  delegate: '派活', delegate_result: '交活',
  mcp__agentteams__task_complete: '报完成',
  mcp__agentteams__task_claim: '接活',
  mcp__agentteams__board_list: '看任务板',
  mcp__agentteams__board_post: '留言',
  mcp__agentteams__memory_add: '写记忆',
};

/** 缺陷工单看板：状态流转 + 指派（测试报单 → 负责人分诊 → 开发修复 → 回归关闭） */
export const TICKET_STATES = {
  new: { label: "新建", color: "#6B7280" },
  reproduced: { label: "已复现", color: "#B26A00" },
  assigned: { label: "已指派", color: "#2F6BFF" },
  fixing: { label: "修复中", color: "#7C3AED" },
  testing: { label: "测试中", color: "#C2410C" },
  verify: { label: "待回归", color: "#0E7490" },
  closed: { label: "已关闭", color: "#15803D" },
  rejected: { label: "已作废", color: "#9AA3AF" },
};

export const SIDE_LABEL = { frontend: "前端", backend: "后端", contract: "契约", "": "待定" };

// 扩展名 → [图标种类, 颜色]
export const FILE_TYPES = {
  // JVM
  java: ["java", "#E76F00"], jar: ["archive", "#8B949E"], war: ["archive", "#8B949E"],
  kt: ["kotlin", "#A97BFF"], kts: ["kotlin", "#A97BFF"], groovy: ["code", "#4298B8"], scala: ["code", "#DC322F"],
  // 系统/后端
  rs: ["rust", "#DEA584"], go: ["go", "#00ADD8"], py: ["python", "#3572A5"], pyi: ["python", "#3572A5"],
  rb: ["ruby", "#CC342D"], php: ["php", "#777BB4"], cs: ["csharp", "#68217A"],
  c: ["code", "#555555"], h: ["code", "#A074C4"], cpp: ["code", "#F34B7D"], hpp: ["code", "#A074C4"],
  cc: ["code", "#F34B7D"], swift: ["swift", "#F05138"], m: ["code", "#438EFF"], mm: ["code", "#438EFF"],
  dart: ["code", "#00B4AB"], lua: ["code", "#000080"], r: ["code", "#198CE7"], pl: ["code", "#0298C3"],
  // 前端
  ts: ["ts", "#3178C6"], tsx: ["ts", "#3178C6"], mts: ["ts", "#3178C6"], cts: ["ts", "#3178C6"],
  js: ["js", "#E8C547"], jsx: ["js", "#E8C547"], mjs: ["js", "#E8C547"], cjs: ["js", "#E8C547"],
  vue: ["vue", "#41B883"], svelte: ["svelte", "#FF3E00"], astro: ["astro", "#FF5D01"],
  html: ["html", "#E44D26"], htm: ["html", "#E44D26"],
  css: ["css", "#42A5F5"], scss: ["css", "#CD6799"], sass: ["css", "#CD6799"], less: ["css", "#1D365D"], styl: ["css", "#C0C0C0"],
  // 数据/文档
  json: ["json", "#CBCB41"], jsonc: ["json", "#CBCB41"], json5: ["json", "#CBCB41"],
  md: ["md", "#519ABA"], markdown: ["md", "#519ABA"], mdx: ["md", "#519ABA"],
  xml: ["xml", "#E37933"], xsd: ["xml", "#E37933"], xsl: ["xml", "#E37933"],
  yml: ["yaml", "#CB171E"], yaml: ["yaml", "#CB171E"],
  toml: ["config", "#9C4221"], ini: ["config", "#9C4221"], conf: ["config", "#9C4221"],
  cfg: ["config", "#9C4221"], properties: ["config", "#CBCB41"], env: ["config", "#F1E05A"],
  sql: ["sql", "#E38C00"], db: ["sql", "#E38C00"], sqlite: ["sql", "#E38C00"],
  csv: ["csv", "#4CAF50"], tsv: ["csv", "#4CAF50"],
  pdf: ["pdf", "#E04F5F"],
  doc: ["word", "#2B579A"], docx: ["word", "#2B579A"],
  xls: ["excel", "#217346"], xlsx: ["excel", "#217346"], xlsm: ["excel", "#217346"],
  ppt: ["ppt", "#D24726"], pptx: ["ppt", "#D24726"],
  // 脚本 / 构建 / 配置
  sh: ["shell", "#4EAA25"], bash: ["shell", "#4EAA25"], zsh: ["shell", "#4EAA25"],
  ps1: ["shell", "#5391FE"], psm1: ["shell", "#5391FE"], bat: ["shell", "#C1F12E"], cmd: ["shell", "#C1F12E"],
  dockerfile: ["docker", "#2496ED"], gradle: ["gradle", "#02303A"], cmake: ["make", "#6D8086"],
  lock: ["lock", "#8B949E"], gitignore: ["git", "#F14E32"],
  // 资源
  png: ["image", "#A074C4"], jpg: ["image", "#A074C4"], jpeg: ["image", "#A074C4"], gif: ["image", "#A074C4"],
  webp: ["image", "#A074C4"], bmp: ["image", "#A074C4"], ico: ["image", "#A074C4"], tiff: ["image", "#A074C4"],
  svg: ["svg", "#FFB13B"],
  mp4: ["video", "#E04F5F"], mov: ["video", "#E04F5F"], avi: ["video", "#E04F5F"], mkv: ["video", "#E04F5F"],
  mp3: ["audio", "#E04F5F"], wav: ["audio", "#E04F5F"], flac: ["audio", "#E04F5F"],
  ttf: ["font", "#8B949E"], otf: ["font", "#8B949E"], woff: ["font", "#8B949E"], woff2: ["font", "#8B949E"],
  zip: ["archive", "#8B949E"], tar: ["archive", "#8B949E"], gz: ["archive", "#8B949E"],
  rar: ["archive", "#8B949E"], "7z": ["archive", "#8B949E"],
  exe: ["binary", "#8B949E"], dll: ["binary", "#8B949E"], so: ["binary", "#8B949E"], dylib: ["binary", "#8B949E"],
  // 文本
  txt: ["text", "#9AA3AF"], log: ["text", "#8B949E"], out: ["text", "#8B949E"], rst: ["md", "#519ABA"],
};

// 文件名优先匹配（同一扩展名但含义不同的文件）
export const SPECIAL_FILES = {
  "dockerfile": ["docker", "#2496ED"],
  "docker-compose.yml": ["docker", "#2496ED"],
  "docker-compose.yaml": ["docker", "#2496ED"],
  ".dockerignore": ["docker", "#2496ED"],
  ".gitignore": ["git", "#F14E32"],
  ".gitattributes": ["git", "#F14E32"],
  ".gitmodules": ["git", "#F14E32"],
  ".editorconfig": ["config", "#9C4221"],
  ".env": ["config", "#F1E05A"],
  ".env.local": ["config", "#F1E05A"],
  "makefile": ["make", "#6D8086"],
  "cmakelists.txt": ["make", "#6D8086"],
  "license": ["license", "#D4A017"],
  "license.txt": ["license", "#D4A017"],
  "readme": ["md", "#519ABA"],
  "package.json": ["npm", "#CB3837"],
  "package-lock.json": ["npm", "#CB3837"],
  "pnpm-lock.yaml": ["npm", "#CB3837"],
  "yarn.lock": ["npm", "#CB3837"],
  "pom.xml": ["maven", "#C71A36"],
  "build.gradle": ["gradle", "#02303A"],
  "build.gradle.kts": ["gradle", "#02303A"],
  "settings.gradle": ["gradle", "#02303A"],
  "cargo.toml": ["rust", "#DEA584"],
  "cargo.lock": ["rust", "#DEA584"],
  "go.mod": ["go", "#00ADD8"],
  "go.sum": ["go", "#00ADD8"],
  "requirements.txt": ["python", "#3572A5"],
  "pyproject.toml": ["python", "#3572A5"],
  "vite.config.js": ["js", "#F1E05A"],
  "vite.config.ts": ["ts", "#3178C6"],
  "tsconfig.json": ["ts", "#3178C6"],
};

// 代码类文件按文件名给一个稳定色（Trae 里同名不同色的观感）
export const CODE_TINTS = ["#E76F00", "#2FA8A0", "#4CAF50", "#7E57C2", "#D9534F", "#519ABA", "#C77D3A", "#2F6BFF"];

/** 运行事件类型 → 中文短标签（看板"动态"里的状态词） */
export const EVENT_LABEL = {
  execute_start: "开跑",
  execute_end: "收尾",
  task_start: "接活",
  task_attempt: "重试",
  task_end: "交活",
  task_deps: "改依赖",
  task_review_blocked: "评审拦截",
  // 2026-11-27：变更探针 / 证据门 / 换人 / 工人卡收尾
  "task/reassign": "换人",
  task_write: "写文件",
  task_complete: "完成信号",
  "worker/closed": "工人收尾",
  run_paused_before_start: "起跑前暂停",
  tool: "工具",
};