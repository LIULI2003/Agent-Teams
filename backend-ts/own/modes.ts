/**
 * 工具模式（2026-11-22）
 *
 * 解决什么问题：`planMode`（负责人先规划、等用户批准）和 `readOnly`（只读轮）
 * 以前只靠提示词约束"不要改文件"。提示词对模型是**建议**，不是**约束** ——
 * 实测它会照样 write。改成**在工具层直接不给写工具**：想改也没有工具可调。
 *
 * 分类原则（宁可严一点）：
 *   · 只读：read / glob / grep / board_list / mail_read
 *   · 会改文件系统或状态的：write / edit / bash / board_*（写类）/ task_* / delegate
 *
 * bash 一律算"写"：它能 `Remove-Item`、能 `Out-File`，没法静态判定。
 * 规划阶段真要查环境，用 read / glob / grep 就够了。
 */
import type { AgentTool } from './agent.ts'

/** 只读工具白名单（其余一律视为会改状态） */
export const READ_ONLY_TOOLS = new Set([
  'read',
  'glob',
  'grep',
  'board_list',
  'mail_read',
  // 问负责人是"纯通信"，不改任何状态，规划阶段允许
  'ask_coordinator',
])

export type ToolMode = 'normal' | 'plan' | 'readonly'

/**
 * 按模式裁工具。
 *
 * @param tools 原始工具集
 * @param mode  'plan' 和 'readonly' 目前行为一致（都只给只读工具）；
 *              分开是为了以后 plan 模式要放行"提交计划"这类工具时不用改调用方。
 */
export function applyMode(tools: AgentTool[], mode: ToolMode): AgentTool[] {
  if (mode === 'normal') return tools
  return tools.filter((t) => READ_ONLY_TOOLS.has(t.def.name))
}

/**
 * 给系统的约束说明（配合 applyMode 用）。
 *
 * 注意：**这段不是唯一保障**，真正的保障是 applyMode 把写工具摘掉了。
 * 保留它是因为模型知道自己"在规划阶段"，会更愿意先问清楚再动手。
 */
export function modeSystemNote(mode: ToolMode): string {
  if (mode === 'plan') {
    return [
      '【当前是规划阶段】你只能读文件、查目录、搜内容，**没有任何写工具可用**。',
      '请先调研清楚，然后输出一份可执行的计划：目标、范围、假设、验收标准、任务拆分（谁做什么）。',
      '不要试图写文件或跑命令 —— 那些工具在这个阶段不可用，调用只会得到"工具不存在"。',
    ].join('\n')
  }
  if (mode === 'readonly') {
    return [
      '【当前是只读轮】你只能读文件、查目录、搜内容，**没有任何写工具可用**。',
      '请基于看到的内容回答，不要尝试修改任何文件。',
    ].join('\n')
  }
  return ''
}

/** 把模式说明并进系统提示 */
export function withModeNote(system: string | undefined, mode: ToolMode): string {
  const note = modeSystemNote(mode)
  if (!note) return String(system ?? '')
  const base = String(system ?? '').trim()
  return base ? `${note}\n\n${base}` : note
}
