/**
 * 失败自动重编排（P1，2026-11-13）
 *
 * 以前 blocked 的任务只有一个结局：整轮停在那里，等用户说"继续"。
 * 但用户往往不知道该怎么拆 —— 他只知道"这个没做成"。
 * 团队里明明有负责人，应该由它看完报错、把失败的那块**拆成能做的替代任务**，
 * 而不是把原始任务原样再派一遍（同一份提示、同一个坑，大概率再失败一次）。
 *
 * 这里只放"怎么问、怎么解析"两个纯函数：
 *   · buildReplanPrompt —— 把失败任务 + 报错证据 + 名册压成一段提示
 *   · parseReplanTasks  —— 从模型输出里抠 JSON，归一化成可调度的任务
 * 真正跑第二张任务图在 server（它才知道 callMember / 工单 / 账本）。
 */

import { extractJson, salvageTruncatedJson } from './planjson.ts'
import { planTasks, type PlannedTask } from '../core/taskplan.ts'

export interface FailedTaskBrief {
  id: string
  owner: string
  ask: string
  /** 为什么失败（模型回报 / 验收输出 / 上游缺失） */
  reason: string
  /** 验收命令与输出尾部（有就带上） */
  verify?: string
  verifyOutput?: string
  /** 已尝试次数；0 = 还没轮到就因上游失败被跳过 */
  attempt: number
}

/**
 * 拼"重编排"提示。
 *
 * 三条约束是实测出来的，不是客气话：
 *   ① 不许把原任务原样再派一遍 —— 那只会再失败一次；
 *   ② 任务要更小（一个任务 1~2 个文件），失败往往是因为一次要改太多；
 *   ③ 必须给 deliverable 和 verify，否则调度器没法验收，又回到"口头完成"。
 */
export function buildReplanPrompt(opts: {
  request: string
  roster: string
  failed: FailedTaskBrief[]
  maxTasks: number
  /** 已经做完的任务，替代任务不要重复它们 */
  doneTitles?: string[]
}): string {
  const failed = opts.failed
    .slice(0, 8)
    .map((f) => {
      const detail = [
        `- ${f.id}（${f.owner}）：${f.ask.slice(0, 200)}`,
        `  失败原因：${f.reason.slice(0, 400) || '（没有说明）'}`,
        f.verify ? `  验收命令：${f.verify.slice(0, 200)}` : '',
        f.verifyOutput ? `  命令输出尾部：\n${f.verifyOutput.slice(-700)}` : '',
      ]
        .filter(Boolean)
        .join('\n')
      return detail
    })
    .join('\n\n')
  const done = (opts.doneTitles ?? []).filter(Boolean).slice(0, 8)
  return (
    `你是负责人。下面这些任务**没有做成**，需要你拆"替代任务"让团队接着干。\n\n` +
    `用户的原始需求：${opts.request.slice(0, 1200)}\n\n` +
    `团队成员：${opts.roster}\n\n` +
    `没做成的任务：\n${failed}\n\n` +
    (done.length ? `已经做完的（不要重复）：${done.join('；')}\n\n` : '') +
    `拆任务的要求（照做，不要发挥）：\n` +
    `1) **不要**把原任务原样再派一遍 —— 它已经失败过一次，原样重派大概率再失败；\n` +
    `2) 每个替代任务只做一小块（改 1~2 个文件 / 修一个具体报错），可以多拆几个；\n` +
    `3) 必须写 deliverable（要产出的文件相对路径）和 verify（可执行命令，例如 ` +
    `npm run build、node --check src/x.js）；\n` +
    `4) owner 只能从上面的成员里选；同一个人的任务会被自动串行；\n` +
    `5) 最多 ${opts.maxTasks} 个任务；能一个任务修完就只给一个；\n` +
    `6) 只输出一个 JSON，不要解释、不要写计划书：\n` +
    `{"tasks":[{"id":"r1","to":"成员名","ask":"做什么（60 字内）",` +
    `"deliverable":["src/x.js"],"deps":[],"verify":"node --check src/x.js"}]}\n\n` +
    `思考控制在 8 行内：只写"为什么失败、该改哪、谁来做"，不要推演代码。`
  )
}

export interface ReplanParse {
  tasks: PlannedTask[]
  /** 解析失败/模型没给任务时的原因 */
  error: string
}

/**
 * 解析重编排结果。
 *
 * 比普通规划更严格：没有 deliverable 或 verify 的任务直接补齐/丢弃 ——
 * 重编排的目的就是让"下一次能验收"，再收下一堆没法验的活没有意义。
 */
export function parseReplanTasks(
  text: string,
  resolveOwner: (name: string) => string | null,
  maxTasks = 4,
  opts?: { existingIds?: Set<string> },
): ReplanParse {
  const raw = String(text ?? '')
  const json = extractJson(raw) ?? salvageTruncatedJson(raw)
  if (!json) return { tasks: [], error: '负责人没有输出可解析的 JSON' }
  const arr = (json.tasks ?? json.replace ?? json.items) as unknown
  if (!Array.isArray(arr) || arr.length === 0) {
    return { tasks: [], error: '负责人没有拆出替代任务' }
  }
  const existing = opts?.existingIds ?? new Set<string>()
  const { tasks } = planTasks(arr as Array<Record<string, unknown>>, resolveOwner)
  const out: PlannedTask[] = []
  let n = 0
  for (const t of tasks) {
    if (out.length >= maxTasks) break
    // id 不能跟本轮已有任务撞（撞了会覆盖账本/看板记录）
    let id = String(t.id ?? '').trim()
    if (!id || existing.has(id)) {
      n += 1
      id = `r${n}`
      while (existing.has(id)) {
        n += 1
        id = `r${n}`
      }
    }
    existing.add(id)
    const deliverable = t.deliverable.filter(Boolean).slice(0, 6)
    if (!deliverable.length) continue // 没产物的活会被验收门判死，别派
    out.push({
      ...t,
      id,
      deliverable,
      verify: String(t.verify ?? '').trim() || undefined,
      deps: (t.deps ?? []).filter((d) => !existing.has(d) || out.some((x) => x.id === d)),
      phase: 'dev',
    })
  }
  if (!out.length) {
    return {
      tasks: [],
      error: '负责人给的替代任务都没有 deliverable（系统无法验收，已丢弃）',
    }
  }
  return { tasks: out, error: '' }
}
