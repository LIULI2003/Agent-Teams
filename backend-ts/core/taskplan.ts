/**
 * 工作模式的任务规划：把模型给的 JSON 变成一份"谁做什么、先后怎么排"的可执行清单。
 *
 * 为什么抽成独立模块：
 * 这段逻辑以前内联在 server.ts 的 runMode 里，出过两个**静默丢活**的 bug，
 * 而且从外面完全看不出来：
 *   ① "一个成员只保留第一个任务" —— 同一人的后续任务被悄悄丢掉。
 *      模型规划"先搭脚手架、再写业务页面"时，只剩前者，
 *      真正写业务代码的那部分根本没人接，成员写了个占位页就交差。
 *   ② 依赖归一化时 `.filter(d => knownIds.has(d))` —— 对不上的依赖全被扔掉，
 *      本该"等后端定好接口再写前端"就变成了两边同时开跑，最后谁也合不上。
 *
 * 抽成纯函数之后就能直接测：丢没丢活、依赖怎么解析、顺序对不对，一眼看得见。
 */

import {
  isFullBuildCommand,
  isFullTestSuiteCommand,
  verificationPlanIssue,
} from './verificationPolicy.ts'

/** 模型给的原始任务对象（字段名很随意，都兼容） */
export type RawTask = Record<string, unknown>

/** 规划后的任务 */
export interface PlannedTask {
  id: string
  owner: string
  ask: string
  deliverable: string[]
  deps: string[]
  verify?: string
  /** 计划里给这个成员定的角色（后端 / 前端 / 测试…）。批准后写进 group_agents.role，成员每轮都带着 */
  role?: string
  /** 里程碑（M1/M2…）。同一里程碑内并行，跨里程碑串行（闸门：上一阶段不全过，下一阶段不开工） */
  milestone?: string
  /** 阶段内的角色：dev=开发（默认） / test=测试。同一里程碑内先全开发，再测试 */
  phase?: 'dev' | 'test'
  /** 负责人声明的上游产物（相对路径）：有它就不靠文本猜依赖，直接转成文件级依赖 */
  needs?: string[]
}

/** 文件级依赖的前缀：file:xxx 表示"等这个文件落盘就行"，不必等上游整个任务跑完 */
export const FILE_DEP_PREFIX = 'file:'

/**
 * 这个任务是不是"验收步骤"而不是开发（2026-11-26）
 *
 * 识别"起后端 → 登录取 token → POST → 期望 200"这类纯验证任务，
 * 让调度器把它当 phase='test' 走系统 runSmoke，而不是再派一个模型去手工起服务。
 * 有"实现/开发/修复"等动词的任务不判验收，避免把开发任务误吞。
 */
export function isVerificationAsk(ask: string): boolean {
  const s = String(ask ?? '')
  // 注意：不能因为出现 `POST /api/...` 就判验收 —— 开发任务描述接口清单时
  // 也会写满 POST/GET。只有出现“起服务 / 登录拿 token / 发请求 / 期望 200”
  // 这类**验证动作**才交给 runSmoke；否则后端实现任务会被误吞成测试任务，
  // 直接走 smoke 失败并把整轮结束（2026-12-06 商城 t1 的根因）。
  const verifyAction =
    /(启动后端|起后端|启动服务|起服务|登录.{0,12}(token|拿|获取)|拿\s*token|获取\s*token|发请求|curl|访问\s*https?:|期望.{0,8}200|确认.{0,8}(返回|状态码)|冒烟|smoke|回归验证|跑一遍接口)/i.test(s)
    || /(?:POST|GET|PUT|DELETE)\s+\/[^\n]{0,120}?(?:期望|确认|状态码)/i.test(s)
  const dev = /(实现|开发|编写|新增|修改|修复|创建|重构|设计|调整|优化|改造)/i
  return verifyAction && !dev.test(s)
}

/** 从一句描述里抠出像路径的词（模型没写 deliverable 时的兜底） */
export function extractPaths(text: string): string[] {
  const out: string[] = []
  const re = /[A-Za-z0-9_\-./\\]+\.(js|ts|jsx|tsx|vue|html|css|json|java|xml|md|py|yml|yaml|sql|go|rs)\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) && out.length < 12) {
    const p = m[0].replace(/^[./\\]+/, '')
    if (!p.includes('node_modules') && !out.includes(p)) out.push(p)
  }
  return out
}

function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  const s = String(v ?? '').trim()
  if (!s) return []
  return s
    .split(/[、,，;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * 把模型给的原始任务变成"谁做什么"。
 *
 * 关键：**同一个成员可以接多个任务**，全部保留。
 * （以前这里是 `if (tasks.some(x => x.member.id === m.id)) continue`，后面的全被丢掉。）
 * 找不到人的任务单独返回，不静默吞掉。
 *
 * @param resolveOwner 名字 → 成员名；返回 null 表示找不到这个人
 */
export function planTasks(
  rawTasks: RawTask[],
  resolveOwner: (name: string) => string | null,
): { tasks: PlannedTask[]; unmatched: Array<{ to: string; ask: string }> } {
  const tasks: PlannedTask[] = []
  const unmatched: Array<{ to: string; ask: string }> = []

  for (const raw of rawTasks) {
    const to = String(raw.to ?? raw.owner ?? raw.member ?? raw.assignee ?? '').trim()
    // 模型有时用 task / prompt / detail 而不是 ask，都要认
    const ask = String(raw.ask ?? raw.task ?? raw.prompt ?? raw.detail ?? '').trim()
    if (!ask) continue
    const owner = resolveOwner(to)
    if (!owner) {
      unmatched.push({ to: to || '(未指派)', ask: ask.slice(0, 40) })
      continue
    }
    const decl = raw.deliverable ?? raw.deliverables ?? raw.files
    const deliverable = Array.isArray(decl) || (decl && String(decl).trim())
      ? asList(decl)
      : extractPaths(ask)
    const roleRaw = String(raw.role ?? raw.tag ?? raw.identity ?? '').trim()
    const role = /^(?:-|—|无|没有|none|n\/a)$/i.test(roleRaw) ? '' : roleRaw.slice(0, 20)
    tasks.push({
      id: String(raw.id ?? raw.task_id ?? `t${tasks.length + 1}`),
      owner,
      ask,
      deliverable,
      deps: asList(raw.deps ?? raw.depends_on ?? raw.dependsOn),
      needs: asList(raw.needs ?? raw.requires ?? raw.inputs),
      verify: String(raw.verify ?? raw.accept ?? '').trim() || undefined,
      role: role || undefined,
      milestone: String(raw.milestone ?? raw.stage ?? '').trim() || undefined,
      phase: (() => {
        const v = String(raw.phase ?? raw.role ?? raw.kind ?? '').trim().toLowerCase()
        if (v === 'test' || v === 'testing' || v === '测试') return 'test' as const
        // 没写阶段、但任务本身是"起服务/登录/POST/期望 200"这类验收步骤：
        // 交给系统 runSmoke，不再派模型手工跑（2026-11-26）
        if (isVerificationAsk(ask)) return 'test' as const
        return 'dev' as const
      })(),
    })
  }
  return { tasks, unmatched }
}

/**
 * 依赖归一化。返回没解析出来的依赖（不再静默丢弃）。
 *
 * 规则：
 *   · 成员名 → 该成员的任务 id（模型爱写 deps:["GLM"]）
 *   · 已知的 task id → 原样保留
 *   · 像路径的 → 文件级依赖（file: 前缀）：文件落盘即放行，
 *     不用等上游任务跑完 + 验收 —— 这是效率的关键
 *   · 其余 → 记进 unresolved，由上层报警
 */
export function normalizeDeps(
  tasks: PlannedTask[],
  satisfiedIds: Iterable<string> = [],
): { unresolved: string[] } {
  // 续跑时 graph 里只剩未完成任务；对已完成任务的历史依赖必须视为已满足，
  // 否则每次「继续」都会把 t1/t2 这类已完成编号误判成不存在。
  const satisfied = new Set([...satisfiedIds].map((id) => String(id ?? '').trim()).filter(Boolean))
  const idOfOwner = new Map<string, string>()
  for (const t of tasks) {
    // 一个成员多个任务时，deps 写成员名只能指向"该成员的第一个任务"
    if (!idOfOwner.has(t.owner)) idOfOwner.set(t.owner, t.id)
  }
  const knownIds = new Set(tasks.map((t) => t.id))
  const unresolved: string[] = []

  for (const t of tasks) {
    const mapped: string[] = []
    for (const raw of t.deps) {
      const d = String(raw ?? '').trim()
      if (!d || d === t.id) continue
      if (satisfied.has(d)) continue
      const byOwner = idOfOwner.get(d)
      if (byOwner) {
        mapped.push(byOwner)
        continue
      }
      if (knownIds.has(d)) {
        mapped.push(d)
        continue
      }
      if (/[./\\]/.test(d)) {
        mapped.push(`${FILE_DEP_PREFIX}${d}`)
        continue
      }
      unresolved.push(`${t.id}→${d}`)
    }
    t.deps = [...new Set(mapped)]
  }
  return { unresolved }
}

/**
 * 计划执行前的硬校验。
 *
 * 用户已经批准的计划不能因为负责人名字拼错、拉人失败或依赖编号写错而
 * 静默少做几步。这里把"会改变执行范围"的问题集中成可读反馈，交给
 * 计划评审拦回模型修稿。
 */
export function validatePlannedTasks(
  tasks: PlannedTask[],
  unmatched: Array<{ to: string; ask: string }>,
  unresolvedDeps: string[],
): string[] {
  const issues: string[] = []
  if (unmatched.length) {
    issues.push(
      `以下任务找不到负责人：${unmatched.map((x) => `${x.to}（${x.ask}）`).join('、')}`,
    )
  }
  if (unresolvedDeps.length) {
    issues.push(`以下依赖对不上任何任务或成员：${unresolvedDeps.join('、')}`)
  }
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const t of tasks) {
    if (seen.has(t.id)) dup.add(t.id)
    seen.add(t.id)
  }
  if (dup.size) issues.push(`任务编号重复：${[...dup].join('、')}`)
  // 防止每个 dev 任务都把全量构建或整套测试跑一遍。
  for (const t of tasks) {
    if (!t.verify) continue
    const issue = verificationPlanIssue(t.phase, t.verify)
    if (issue) {
      issues.push(`${t.id}：${issue}`)
    }
  }
  const finalBuilds = tasks.filter((t) => t.verify && isFullBuildCommand(t.verify))
  if (finalBuilds.length > 1) {
    issues.push(
      `完整构建只保留一次，当前有 ${finalBuilds.length} 个任务会执行：${finalBuilds.map((t) => t.id).join('、')}`,
    )
  }
  const fullSuites = tasks.filter((t) => t.verify && isFullTestSuiteCommand(t.verify))
  if (fullSuites.length > 1) {
    issues.push(
      `整套回归只保留一次，当前有 ${fullSuites.length} 个任务会执行：${fullSuites.map((t) => t.id).join('、')}`,
    )
  }
  return issues
}

/** 老账本 / 重编排缺少 phase 时，从任务正文与验收命令推断测试类任务。 */
export function inferTaskPhase(
  ask: unknown,
  deliverable: Iterable<unknown> = [],
  verify: unknown = '',
): 'dev' | 'test' {
  const text = [String(ask ?? ''), ...[...deliverable].map(String), String(verify ?? '')].join('\n')
  return /(?:review|审查|核对|测试|验证|验收|接口测试|冒烟|e2e|端到端)/i.test(text) ? 'test' : 'dev'
}

/**
 * 同一个成员不能并发调（inproc 引擎按成员配置算签名，并发会互相把引擎踢掉重启），
 * 所以同一人接的多个任务按顺序串起来 —— 宁可慢一点，也不能让引擎打架。
 */
export function serializeSameOwner(tasks: PlannedTask[]): void {
  const lastOfOwner = new Map<string, string>()
  for (const t of tasks) {
    const prev = lastOfOwner.get(t.owner)
    if (prev && !t.deps.includes(prev)) t.deps.push(prev)
    lastOfOwner.set(t.owner, t.id)
  }
}

/** 里程碑排序：M1 < M2 < ... ；没有序号（或没写）的排最后 */
function milestoneRank(m: string): number {
  const hit = String(m ?? '').match(/(\d+)/)
  return hit ? Number(hit[1]) : Number.MAX_SAFE_INTEGER
}

/**
 * 里程碑闸门：把"阶段"变成真正的依赖。
 *
 * 负责人的计划里每个任务可以带 milestone（M1/M2…）。
 * 规则是「上一阶段不全过，下一阶段不开工」，而调度器本来就懂 deps ——
 * 所以这里不去改调度器，而是给后一阶段的每个任务补齐"依赖前一阶段全部任务"。
 *
 * 效果：
 *   · 同一里程碑内：并发（受 concurrency 与同人串行约束）
 *   · 跨里程碑：严格串行
 *   · 前一阶段有任务 blocked（根本没产出）→ 后一阶段被连坐跳过，原因写在结果里
 *   · 前一阶段只是"验收命令没过"→ 不算 blocked，不连坐（沿用既有语义）
 */
export function applyMilestoneGates(tasks: PlannedTask[]): {
  batches: Array<{ milestone: string; ids: string[] }>
  /** 每个里程碑的"开发全做完"才算待测 —— 测试任务依赖的就是这一批 */
  devIds: Map<string, string[]>
  testIds: Map<string, string[]>
} {
  const byMs = new Map<string, PlannedTask[]>()
  for (const t of tasks) {
    const key = String(t.milestone ?? '').trim() || '__none__'
    if (!byMs.has(key)) byMs.set(key, [])
    byMs.get(key)!.push(t)
  }
  const keys = [...byMs.keys()].sort((a, b) => {
    if (a === '__none__') return -1
    if (b === '__none__') return 1
    return milestoneRank(a) - milestoneRank(b) || a.localeCompare(b)
  })

  const devIds = new Map<string, string[]>()
  const testIds = new Map<string, string[]>()
  for (const k of keys) {
    const group = byMs.get(k)!
    devIds.set(k, group.filter((t) => (t.phase ?? 'dev') === 'dev').map((t) => t.id))
    testIds.set(k, group.filter((t) => t.phase === 'test').map((t) => t.id))
  }

  // ① 同一里程碑内：测试任务依赖该阶段**全部开发任务**
  //    （"开发做完、在板上标阶段完成，测试才能开始"）
  for (const k of keys) {
    const devs = devIds.get(k) ?? []
    for (const t of byMs.get(k)!) {
      if (t.phase !== 'test') continue
      for (const d of devs) {
        if (d !== t.id && !t.deps.includes(d)) t.deps.push(d)
      }
    }
  }

  // ② 跨里程碑：后一阶段依赖前一阶段的**测试任务**（没有测试任务则依赖全部任务）
  //    （"测试通过才进行下一阶段"）
  for (let i = 1; i < keys.length; i++) {
    const prevTests = testIds.get(keys[i - 1]) ?? []
    const prevAll = byMs.get(keys[i - 1])!.map((t) => t.id)
    const gateOn = prevTests.length ? prevTests : prevAll
    for (const t of byMs.get(keys[i])!) {
      for (const d of gateOn) {
        if (d !== t.id && !t.deps.includes(d)) t.deps.push(d)
      }
    }
  }

  const batches = keys.map((k) => ({
    milestone: k === '__none__' ? '' : k,
    ids: byMs.get(k)!.map((t) => t.id),
  }))
  return { batches, devIds, testIds }
}
