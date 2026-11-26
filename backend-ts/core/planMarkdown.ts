/**
 * Markdown 计划 → 可执行计划（工作模式规划轮，2026-11-24）。
 *
 * 背景：规划轮改成 DSH 的 plan mode 之后，模型交给人审批的是一份 **Markdown 计划**
 * （`exit_plan_mode(plan)`），而不是 JSON。工作模式还要派活，所以批准后由这里
 * 把计划里的固定小节和任务表解析成原来的 plan 结构（goal / acceptance / tasks / contract）。
 *
 * 为什么用“固定表头的 Markdown 表”而不是再让模型吐一次 JSON：
 *   · 用户看到的就是最终计划，批准的和执行的是同一份东西（不会“批准一份、执行另一份”）；
 *   · 少一次模型往返；
 *   · 表头按列名认，模型调整列顺序 / 多给一列都能解析。
 *
 * 解析是纯函数，`.run/verify-plan-markdown.mjs` 直接测边界。
 */
import { extractPaths } from './taskplan.ts'

/** 解析后的计划：字段和原 JSON 规划对齐，下游 planTasks / artifacts 不用改。 */
export interface ParsedPlan {
  /** 一句话目标（`## 目标`，没有就用一级标题）。 */
  goal: string
  /** 范围（`## 范围`，可选）。 */
  scope: string
  assumptions: string[]
  acceptance: string[]
  /** 跨任务约定（`## 约定`）；没有就是空串。 */
  contract: string
  /** 原始任务记录：交给 planTasks 做成员匹配 / 依赖归一化。 */
  tasks: Array<Record<string, unknown>>
  /** 原始 Markdown（留档、UI 重放）。 */
  markdown: string
}

/** 去掉行内反引号 / 首尾空白 / 列表符号。 */
function cleanCell(v: unknown): string {
  return String(v ?? '')
    .replace(/`/g, '')
    .replace(/^\s*(?:[-*·]|\d+[.)])\s+/, '')
    .trim()
}

/** 只保留“像一句话”的内容：去掉 Markdown 强调符号和多余空白。 */
function cleanText(v: string): string {
  return String(v ?? '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*(?:[-*·]|\d+[.)])\s+/gm, '')
    .replace(/[ \t]+$/gm, '')
    .trim()
}

/** `- a` / `* a` / `1. a` 这类列表行 → 字符串数组。 */
function listItems(lines: string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    const m = /^\s*(?:[-*·]|\d+[.)])\s+(.+?)\s*$/.exec(line)
    if (m) {
      const item = cleanText(m[1])
      if (item) out.push(item)
    }
  }
  return out
}

/** 段落文本（标题之间的非空行，保留换行）。 */
function paragraph(lines: string[]): string {
  return lines
    .map((x) => x.trim())
    .filter((x) => x !== '' && !/^\|/.test(x))
    .join('\n')
    .trim()
}

/** 把 `a、b，c` / `a,b` / `a; b` 拆开；`-` / `无` 当空。 */
function splitList(raw: string): string[] {
  const s = cleanCell(raw)
  if (!s || /^(?:-|—|无|没有|none|null|n\/a)$/i.test(s)) return []
  return s
    .split(/[、,，;；]+|\s*<br\s*\/?>\s*/i)
    .map((x) => cleanCell(x))
    .filter((x) => x && !/^(?:-|—|无|没有|none|null|n\/a)$/i.test(x))
}

/** 表头列名 → 标准字段（按包含关系认，顺序无关）。 */
function columnKeyOf(header: string): string {
  const h = cleanCell(header).toLowerCase()
  if (/编号|序号|^id$|任务号|^#$/.test(h)) return 'id'
  if (/负责人|执行人|成员|owner|指派|assignee/.test(h)) return 'to'
  if (/角色|标签|职责|身份|role|tag/.test(h)) return 'role'
  if (/里程碑|milestone|stage|阶段分组/.test(h)) return 'milestone'
  if (/阶段|phase|类型/.test(h)) return 'phase'
  if (/任务|描述|内容|ask|要做什么/.test(h)) return 'ask'
  if (/产出|交付|deliverable|文件|产物/.test(h)) return 'deliverable'
  if (/依赖|前置|deps|depends/.test(h)) return 'deps'
  if (/验收|验证|verify|命令|检查/.test(h)) return 'verify'
  return ''
}

/** 解析一个 Markdown 表格块 → 任务记录。 */
function parseTaskTable(tableLines: string[]): Array<Record<string, unknown>> {
  const rows = tableLines
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    // 去掉表格首尾的 |，保留单元格里的内容
    .map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
  if (rows.length === 0) return []
  const header = rows[0]
  const keys = header.map(columnKeyOf)
  if (!keys.includes('to') || !keys.includes('ask')) return []
  const body = rows.slice(1).filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c) || c === ''))
  const tasks: Array<Record<string, unknown>> = []
  for (const cells of body) {
    const task: Record<string, unknown> = {}
    keys.forEach((key, index) => {
      const value = cells[index] ?? ''
      if (!key) return
      if (key === 'ask') {
        if (value) task.ask = cleanCell(value)
        return
      }
      task[key] = value
    })
    // 任务列为空但产出列有内容：至少别丢行
    if (!task.ask) {
      const fallback = String(task.deliverable ?? '').trim()
      if (!fallback) continue
      task.ask = `产出 ${cleanCell(fallback)}`
    }
    const id = cleanCell(task.id) || `t${tasks.length + 1}`
    const to = cleanCell(task.to)
    if (!to) continue
    const ask = String(task.ask).trim()
    const deliverableRaw = splitList(String(task.deliverable ?? ''))
    const deliverable = deliverableRaw.length ? deliverableRaw : extractPaths(ask)
    const deps = splitList(String(task.deps ?? ''))
    const verify = cleanCell(task.verify)
    const roleRaw = cleanCell(task.role)
    // 角色列的占位符（- / 无）不落值：表示"保留这个人原来的角色"
    const role = /^(?:-|—|无|没有|none|n\/a)$/i.test(roleRaw) ? '' : roleRaw
    // 阶段只看「阶段」列：没写就当开发任务。不按任务正文里出现“测试”猜，
    // 否则“实现登录并补单测”会被误判成测试阶段（测试阶段要等所有开发任务）。
    const phase = /test|测试|验收/i.test(cleanCell(task.phase)) ? 'test' : 'dev'
    const milestone = cleanCell(task.milestone)
    tasks.push({
      id,
      to,
      ask,
      deliverable,
      deps,
      ...(verify ? { verify } : {}),
      ...(role ? { role } : {}),
      ...(phase === 'test' ? { phase: 'test' } : {}),
      ...(milestone ? { milestone } : {}),
    })
  }
  return tasks
}

/**
 * 解析 Markdown 计划。
 *
 * 规则：
 *   · 一级标题当 `goal` 兜底；`## 目标` 优先；
 *   · `## 任务分工` 里第一张带「负责人 / 任务」表头的表 → tasks；
 *   · `## 验收标准` / `## 约定` / `## 假设` / `## 范围` 各自取内容；
 *   · 认不出任务表时 tasks 为空（调用方当“纯问答/纯计划”处理，不硬派活）。
 *
 * @param markdown `exit_plan_mode` 收到的整份计划。
 */
export function parsePlanMarkdown(markdown: string): ParsedPlan {
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const titleLine = lines.find((line) => /^#\s+\S/.test(line))
  const title = titleLine ? cleanText(titleLine.replace(/^#\s+/, '')).replace(/^计划[：:]\s*/, '') : ''

  // 按二级标题切段
  const sections = new Map<string, string[]>()
  let current = ''
  const preamble: string[] = []
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line)
    if (m) {
      current = cleanText(m[1])
      if (!sections.has(current)) sections.set(current, [])
      continue
    }
    if (/^#\s+/.test(line)) continue
    if (!current) {
      preamble.push(line)
      continue
    }
    sections.get(current)!.push(line)
  }
  const section = (...names: string[]): string[] => {
    for (const [name, body] of sections) {
      if (names.some((want) => name === want || name.includes(want))) return body
    }
    return []
  }

  const goalBody = section('目标', 'goal')
  const goal = cleanText(paragraph(goalBody) || title || paragraph(preamble)).split('\n')[0] ?? ''
  const scope = cleanText(paragraph(section('范围', 'scope')))
  const assumptions = listItems(section('假设', 'assumption'))
  const acceptance = listItems(section('验收标准', '验收', 'acceptance'))
  const contractBody = paragraph(section('约定', '契约', 'contract', '接口约定'))
  const contract = contractBody && !/^(?:无|没有|none)$/i.test(contractBody) ? contractBody.slice(0, 1500) : ''

  const taskBody = section('任务分工', '任务图', '任务', 'tasks')
  const tableLines = taskBody.filter((line) => line.trim().startsWith('|'))
  let tasks = parseTaskTable(tableLines)
  // 兜底：小节标题写成 ### / 或换了名字时，全文找第一张带「负责人 / 任务」表头的表。
  // 只认带这两列的表，避免把验收标准之类的普通表误当任务表。
  if (tasks.length === 0) {
    const blocks: string[][] = []
    let current: string[] = []
    for (const line of lines) {
      if (line.trim().startsWith('|')) {
        current.push(line)
      } else if (current.length) {
        blocks.push(current)
        current = []
      }
    }
    if (current.length) blocks.push(current)
    for (const block of blocks) {
      const parsed = parseTaskTable(block)
      if (parsed.length) {
        tasks = parsed
        break
      }
    }
  }

  return { goal, scope, assumptions, acceptance, contract, tasks, markdown: text }
}

/** 给 runMode 用的 JSON 形态（旧计划卡已删，这里只喂任务图）。 */
export function parsedPlanToJson(plan: ParsedPlan): Record<string, unknown> {
  return {
    reply: '',
    goal: plan.goal,
    scope: plan.scope,
    assumptions: plan.assumptions,
    acceptance: plan.acceptance,
    contract: plan.contract,
    tasks: plan.tasks,
  }
}
