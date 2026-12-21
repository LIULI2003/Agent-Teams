/**
 * DSH 原生审批的产品适配。
 *
 * 是否发起审批由 DSH 的 approval/request 决定；产品只负责：
 *   · 把请求落进前端审批队列；
 *   · 把用户的一次性决定返回给 DSH；
 *   · 把权限模式映射成 ask / never / allow。
 *
 * 产品侧不再扫描命令、文件内容或工具参数来判断“危险动作”。
 */

export interface ApprovalRequest {
  tool: string
  /** DSH 提供的人类可读审批原因，例如沙箱提权说明。 */
  reason: string
  /** 当前成员名（谁在申请） */
  agent?: string
}

/**
 * 审批闸门。返回 true = 放行，false = 拒绝。
 *
 * 约定：**任何异常都视为拒绝**（调用方会在 runAgent 里 try/catch）。
 * 实现方可以阻塞（等用户点按钮）也可以立即判定（测试用）。
 */
export interface ApprovalGate {
  ask(req: ApprovalRequest): Promise<boolean>
}

/** 完全访问包含系统自动审批；否则仍按审批策略逐次询问。 */
export function autoApproveFullAccess(
  permission: 'read-only' | 'workspace-write' | 'danger-full-access',
): boolean {
  return permission === 'danger-full-access'
}

/** 权限模式 + 显式审批设置 → 实际审批策略。 */
export function resolveApprovalPolicy(
  permission: 'read-only' | 'workspace-write' | 'danger-full-access',
  configured: unknown,
): 'ask' | 'never' | 'allow' {
  const value = String(configured ?? '').trim()
  // “从不询问”是显式 fail-closed 安全策略，优先级最高。
  if (value === 'never') return 'never'
  if (value === 'allow') return 'allow'
  return permission === 'danger-full-access' ? 'allow' : 'ask'
}
