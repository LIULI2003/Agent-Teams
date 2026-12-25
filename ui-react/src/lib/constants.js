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
 *   CODE_TINTS       5808-5808
 *
 * 2026-12-25：FILE_TYPES / SPECIAL_FILES（原来那两张手写的「扩展名 → 图标种类 + 颜色」表）
 * 已删除 —— 文件图标整套换成图标主题（lib/file-icon-theme.js），按语言给图标。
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

/**
 * 一条步骤的「人话标题」（2026-12-21 从 dsh-chat/rows.jsx 抽出来共用）
 *
 * CLI 成员的步骤 label 是后端拼的「CLI · <工具名>」（server.ts 的 onStepStart）：
 * 剥掉前缀，工具名再走 TOOL_LABEL，行里不再每行重复一遍「CLI ·」。
 * 其它来源的 label 原样不动。
 *
 * 抽出来是因为多 agent 轮次块的 checkpoint 摘要（「最后在做什么」）要同一套话术 ——
 * 一条事实只写一处，别在两个地方各抄一遍前缀剥除。
 */
export function stepHumanLabel(label, name) {
  const raw = String(label || '')
  const hit = /^CLI\s*·\s*(.+)$/.exec(raw)
  if (!hit) return raw
  const tool = String(name || '').split(':').pop()
  if (/^thinking$/i.test(tool)) return '思考'
  // 只认表里自己有的键：工具名撞上 Object 原型成员（constructor / toString…）时不能把函数当标题渲染
  return Object.prototype.hasOwnProperty.call(TOOL_LABEL, tool) ? TOOL_LABEL[tool] : hit[1]
}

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

// 2026-12-25：FILE_TYPES / SPECIAL_FILES 已删除（文件图标改走 lib/file-icon-theme.js 的图标主题）。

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