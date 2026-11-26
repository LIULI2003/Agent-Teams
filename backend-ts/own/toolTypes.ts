/**
 * 工具结构（2026-11-24）。
 *
 * 这个类型原来定义在 `own/agent.ts`（自有引擎的 agent 循环）里。自有引擎删掉之后，
 * 审批闸门 / MCP 客户端 / 团队协作工具仍然按它实现，所以单独留一份类型定义，
 * 不要再把它挂回某个具体引擎。
 */
import type { ToolDef } from './llm.ts'

export interface AgentTool {
  /** 给模型看的定义 */
  def: ToolDef
  /**
   * 执行。返回字符串会作为 role:"tool" 的内容回填给模型。
   * 抛异常 = 失败，异常信息也会回填（让模型知道错在哪，而不是静默）。
   */
  run: (args: Record<string, unknown>) => Promise<string>
}
