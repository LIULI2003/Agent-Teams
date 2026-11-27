/**
 * 成员能力预设（2026-11-27，DSH `preset-agent-preset` 的产品版）
 *
 * DSH 的 preset 是声明式档案：persona + 工具 + 沙箱一起决定一个 agent。产品里
 * persona 已接（`agents.system_prompt`，见 dshRuntime 的 `product:member-persona`），
 * 这轮把 **工具白名单 + 沙箱档** 也做成成员级声明，存在 `settings.memberPreset.<id>`：
 *
 *   { "sandbox": "read-only|workspace-write|danger-full-access", "tools": ["read","grep"] }
 *
 * 安全原则：预设只能**收紧**，不能放大 ——
 *   · 沙箱取"更严"的那个（read-only < workspace-write < danger-full-access）；
 *   · 工具与角色白名单取交集（角色没给白名单时才用预设自己的）。
 */

export type PresetSandbox = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface MemberPreset {
  sandbox?: PresetSandbox
  tools?: string[]
}

const MODES: readonly PresetSandbox[] = ['read-only', 'workspace-write', 'danger-full-access']

/** 解析设置里的 JSON；坏数据/未知字段一律当没有（fail-closed 到角色默认）。 */
export function parseMemberPreset(raw: unknown): MemberPreset | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null
  let data: any = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!data || typeof data !== 'object') return null
  const preset: MemberPreset = {}
  const sandbox = String(data.sandbox ?? '')
  if ((MODES as readonly string[]).includes(sandbox)) preset.sandbox = sandbox as PresetSandbox
  if (Array.isArray(data.tools)) {
    const tools = [...new Set(data.tools.map((tool: unknown) => String(tool ?? '').trim()).filter(Boolean))].slice(0, 64)
    if (tools.length) preset.tools = tools
  }
  return Object.keys(preset).length ? preset : null
}

/** 从 settings 读成员预设；没有就是 null。 */
export function readMemberPreset(
  db: { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } } | null | undefined,
  agentId: string,
): MemberPreset | null {
  if (!db || !agentId) return null
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key=?1').get(`memberPreset.${agentId}`) as
      | { value?: string }
      | undefined
    return parseMemberPreset(row?.value)
  } catch {
    return null
  }
}

/** 取更严格的沙箱档；未知值按 base。 */
export function stricterMode(base: string, preset?: PresetSandbox): PresetSandbox {
  const rank = (mode: string) => (mode === 'read-only' ? 0 : mode === 'workspace-write' ? 1 : mode === 'danger-full-access' ? 2 : 3)
  if (!preset) return (MODES as readonly string[]).includes(base) ? (base as PresetSandbox) : 'workspace-write'
  return rank(preset) < rank(base) ? preset : (base as PresetSandbox)
}

/**
 * 工具交集：
 *   · 角色白名单存在 → 只保留两边都有的（预设只能减，不能加）；
 *   · 角色没白名单 → 用预设的（预设成为唯一限制）。
 */
export function intersectTools(roleTools: string[] | undefined, presetTools?: string[]): string[] | undefined {
  if (!presetTools?.length) return roleTools
  if (!roleTools?.length) return [...presetTools]
  const allowed = new Set(roleTools)
  return presetTools.filter((tool) => allowed.has(tool))
}
