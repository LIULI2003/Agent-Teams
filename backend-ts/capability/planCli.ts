/**
 * CLI-first 规划（M2）：让负责人的原生 CLI 出一份 JSON 任务表。
 *
 * 设计 §8：prompt 极短（目标 + 成员名单 + 产出格式），输出 JSON 任务表，
 * **不带技能、不带 plan card、不带 OpenAPI 校验**。规划模型只回答
 * 「分几个任务、谁做、产出什么、验收命令是什么」。
 *
 * 产出经 `parsePlanJson` 抠出 JSON 数组后，交给现有编排器（`runTaskGraph`）
 * 在 `AT_CLI_TEAM=1` 下写进 `.agentteams/team/tasks/<id>.json`（见 §5.2 派单）。
 */
import { writeRun } from '../core/mailbox.ts'
import { runMemberCliTurn, type MemberCliConfig } from './memberCli.ts'

export interface CliPlanTask {
  taskId: string
  owner: string
  role: string
  ask: string
  deliverable: string[]
  deps: string[]
  needs: string[]
  verify: string
  phase: 'dev' | 'test'
}

export interface CliPlanResult {
  ok: boolean
  tasks: CliPlanTask[]
  text: string
  rawError: string
  elapsedMs: number
}

/** 极短规划提示：目标 + 成员名单 + 可拉的人 + 固定 JSON schema。 */
export function buildPlanPrompt(
  goal: string,
  members: string[],
  outside: Array<{ name: string; model?: string }> = [],
): string {
  const roster = members.map((m, i) => `${i + 1}. ${m}`).join('\n') || '（未给成员名单）'
  const outsideRoster = outside
    .map((c, i) => `${i + 1}. ${c.name}${c.model ? `（${c.model}）` : ''}`)
    .join('\n')
  const outsideBlock = outsideRoster
    ? `\n\n【组外名册（可拉人）】\n${outsideRoster}\n` +
      '缺角色时可以拉上面的人：把名字写进 owner，并在 role 里写清身份；批准后系统会自动把人加进团队。'
    : ''
  return [
    '你是团队负责人，把下面这个目标拆成一组可执行的任务。',
    '',
    `【目标】${goal}`,
    '',
    `【成员名单】\n${roster}${outsideBlock}`,
    '',
    '【产出格式】只输出一个 JSON 数组，不要任何其它文字。每个元素字段：',
    '  taskId(string) 唯一编号，如 "t1"',
    '  owner(string) 成员名：成员名单或组外名册里的人',
    '  role(string) 后端/前端/测试/集成',
    '  ask(string) 一句话任务说明',
    '  deliverable(string[]) 必须产出的文件（相对工作区，带扩展名）',
    '  deps(string[]) 依赖的 taskId，可为空数组',
    '  needs(string[]) 本任务要读的上游产物（相对路径）；没有就空数组',
    '  verify(string) 验收命令，可为空字符串',
    '  phase(string) dev 或 test',
    '',
    '【依赖规则】deps 只写真实数据依赖：本任务确实要读/复用上游产物时才写，并在 needs 里列出文件路径。',
    '接口约定由批准时冻结的契约承载，前后端联调不算互相依赖；测试任务依赖全部开发任务。',
    '任务之间不要拆太碎（3~6 个任务为宜）。',
  ].join('\n')
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => String(x ?? '')).filter(Boolean)
}

function normalizeTask(raw: unknown, index: number): CliPlanTask | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const owner = String(r.owner ?? '').trim()
  const ask = String(r.ask ?? '').trim()
  if (!owner || !ask) return null
  const phase = String(r.phase ?? 'dev').trim() === 'test' ? 'test' : 'dev'
  return {
    taskId: String(r.taskId ?? r.id ?? `t${index + 1}`).trim() || `t${index + 1}`,
    owner,
    role: String(r.role ?? '').trim(),
    ask,
    deliverable: strArr(r.deliverable),
    deps: strArr(r.deps),
    needs: strArr(r.needs ?? r.requires ?? r.inputs),
    verify: String(r.verify ?? '').trim(),
    phase,
  }
}

/** 从 CLI 输出里抠出第一个 JSON 数组（容忍前后有解释文字）；解析失败返回 []。 */
export function parsePlanJson(text: string): CliPlanTask[] {
  const t = String(text ?? '')
  const start = t.indexOf('[')
  const end = t.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let arr: unknown
  try {
    arr = JSON.parse(t.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(arr)) return []
  return arr.map((x, i) => normalizeTask(x, i)).filter((x): x is CliPlanTask => Boolean(x))
}

/**
 * 跑一轮负责人 CLI 规划：起 CLI → 读 JSON 任务表 → 落 run.json（观测用）。
 * 只有「CLI 正常退出 + 至少解析出一个合法任务」才 ok=true。
 */
export async function planWithCli(params: {
  workspace: string
  goal: string
  members: string[]
  outside?: Array<{ name: string; model?: string }>
  cfg: MemberCliConfig
  timeoutMs?: number
}): Promise<CliPlanResult> {
  const result = await runMemberCliTurn({
    sessionKey: `plan-cli-${Date.now()}`,
    cfg: params.cfg,
    workspace: params.workspace,
    prompt: buildPlanPrompt(params.goal, params.members, params.outside ?? []),
    permission: 'read-only',
    timeoutMs: params.timeoutMs,
    memberName: 'lead',
  })
  const tasks = parsePlanJson(result.text)
  if (result.ok && tasks.length) {
    try {
      writeRun(params.workspace, { goal: params.goal, plan: JSON.stringify(tasks, null, 2), status: 'planned' })
    } catch {
      /* 计划落盘失败不影响结果 */
    }
  }
  return {
    ok: result.ok && tasks.length > 0,
    tasks,
    text: result.text,
    rawError: result.rawError,
    elapsedMs: result.elapsedMs,
  }
}
