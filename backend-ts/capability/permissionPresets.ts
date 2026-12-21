/**
 * 权限预设（2026-11-27，DSH `interaction-permission-presets` 的产品版）
 *
 * DSH 的服务把 sandbox mode + approval policy 打成一个用户级选择，但它的实现要求
 * `ctx.shell.sandboxMode` 与 `ctx.settings`（我们没挂 settings），所以这里做**产品级**
 * 预设：选中一个档位 = 同时写 `perm.<gid>` 与 `approval.<gid>` 两个设置，
 * 读取方（resolvedPerm / resolvedApproval）完全不用改。
 *
 * 档位刻意只给四个，避免又长出一堆组合：
 *   readonly  只读 + 需要时问        —— 看代码/审计
 *   standard  工作区可写 + 需要时问  —— 默认
 *   full      完全权限 + 自动批准    —— 本机可信项目
 *   yolo      完全权限 + 从不询问    —— 无人值守（危险操作直接拒绝）
 */

export type PermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type ApprovalPolicy = 'ask' | 'never' | 'allow'

export interface PermissionPreset {
  key: 'readonly' | 'standard' | 'full' | 'yolo'
  label: string
  sandbox: PermissionMode
  approval: ApprovalPolicy
  hint: string
}

export const PERMISSION_PRESETS: readonly PermissionPreset[] = [
  { key: 'readonly', label: '只读（看代码 / 审计）', sandbox: 'read-only', approval: 'ask', hint: '不许写文件、不许跑命令' },
  { key: 'standard', label: '标准（工作区可写，推荐）', sandbox: 'workspace-write', approval: 'ask', hint: '能改工作区，高危操作弹卡' },
  { key: 'full', label: '完全权限（可信项目）', sandbox: 'danger-full-access', approval: 'allow', hint: '不限制路径，系统自动批准操作' },
  { key: 'yolo', label: '无人值守（完全权限 + 从不询问）', sandbox: 'danger-full-access', approval: 'never', hint: '需要审批的操作直接 fail-closed 拒绝' },
]

/** 按 key 找预设；未知/空返回 null（= custom，不做映射）。 */
export function permissionPresetOf(key: unknown): PermissionPreset | null {
  const want = String(key ?? '').trim()
  return PERMISSION_PRESETS.find((preset) => preset.key === want) ?? null
}

/** 由当前两个旋钮反推预设 key；对不上任何预设就是 custom。 */
export function presetFor(sandbox: unknown, approval: unknown): PermissionPreset['key'] | 'custom' {
  const mode = String(sandbox ?? '')
  const policy = String(approval ?? '')
  return PERMISSION_PRESETS.find((preset) => preset.sandbox === mode && preset.approval === policy)?.key ?? 'custom'
}
