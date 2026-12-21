/**
 * 计划评审图的硬校验（照 CrewVela `plan_validation.rs`，2026-11-27）
 *
 * 原文规则（并行实现任务 ≥2 且跨 ≥2 个 Runtime 时）：
 *   ① 每个实现任务必须用独立 Worktree；
 *   ② 每个实现任务必须有**另一个 Runtime** 的只读 Review 任务依赖它；
 *   ③ 必须有 Integrator 任务依赖全部 Review，且 Integrator 也用 Worktree。
 *
 * 我们是单一 DSH 通道，"Runtime" 映射为 **provider/model**：同一模型的两个成员算同一 Runtime。
 * 计划表里的「角色」列 + 成员档案里的角色用来认 Review / 集成；`phase=test` 也算 Review
 * （工作模式里测试任务就是只读验证任务）。
 *
 * 为什么不校验 ①③ 的 Worktree：我们的任务隔离由 `AT_ISOLATE` 统一控制，计划层写单任务
 * 工作区模式会造出"计划说 worktree、运行时不隔离"的假承诺。写冲突另有 `core/writeScope.ts`
 * 的串行化兜底 —— 这里只管**审查与集成有没有人负责**。
 *
 * 只在"真的并行、真的跨模型"时触发：单模型多任务不拦（同一模型内部串行/自审是现有语义）。
 */

export interface ReviewPlanTask {
  id: string
  owner: string
  /** dev / test；test 视为只读验证任务 */
  phase?: 'dev' | 'test'
  /** 计划里给这个成员定的角色（后端 / 前端 / 测试 / 集成…） */
  role?: string
  deps: string[]
  /** 任务描述，仅用于报错文案 */
  ask?: string
}

export interface ReviewPlanLookup {
  /** 成员的 Runtime 标识（我们传 provider/model；没有模型就退回名字） */
  runtimeOf: (owner: string) => string
  /** 成员档案里的角色（计划没写「角色」列时兜底） */
  roleOf: (owner: string) => string
  /** 负责人名：负责人默认就是集成人，不需要单独「集成」角色任务（2026-12-06） */
  leadName?: string
}

const REVIEWER_RE = /测试|审查|review|qa|验收/i
const INTEGRATOR_RE = /集成|整合|integrator/i

function roleOfTask(t: ReviewPlanTask, lookup: ReviewPlanLookup): string {
  const fromPlan = String(t.role ?? '').trim()
  if (fromPlan && !/^(?:-|—|无|没有|none|n\/a)$/i.test(fromPlan)) return fromPlan
  try {
    return String(lookup.roleOf(t.owner) ?? '').trim()
  } catch {
    return ''
  }
}

function runtimeOf(owner: string, lookup: ReviewPlanLookup): string {
  try {
    return String(lookup.runtimeOf(owner) ?? '').trim() || owner
  } catch {
    return owner
  }
}

function isReviewTask(t: ReviewPlanTask, lookup: ReviewPlanLookup): boolean {
  const role = roleOfTask(t, lookup)
  return t.phase === 'test' || REVIEWER_RE.test(role)
}

function isIntegratorTask(t: ReviewPlanTask, lookup: ReviewPlanLookup): boolean {
  return INTEGRATOR_RE.test(roleOfTask(t, lookup))
}

/**
 * 自动修复可确定的计划表问题：集成任务漏依赖某些 Review。
 *
 * 这是纯结构补全，不改变任务内容、负责人或验收范围；修好后仍会走完整校验。
 * 这样常见问题不必多花一整轮规划让模型重写。
 */
export function repairPlanReviewDependencies(
  markdown: string,
  tasks: ReviewPlanTask[],
  lookup: ReviewPlanLookup,
): { markdown: string; repairs: string[] } {
  const reviews = tasks.filter((t) => isReviewTask(t, lookup) && !isIntegratorTask(t, lookup))
  const reviewIds = reviews.map((t) => t.id)
  if (!reviewIds.length) return { markdown, repairs: [] }

  const updates = new Map<string, string[]>()
  const repairs: string[] = []
  for (const task of tasks.filter((t) => isIntegratorTask(t, lookup))) {
    const deps = new Set(task.deps)
    const missing = reviewIds.filter((id) => !deps.has(id))
    if (!missing.length) continue
    for (const id of missing) deps.add(id)
    updates.set(task.id, [...deps])
    repairs.push(`${task.id} 补充 Review 依赖：${missing.join('、')}`)
  }
  if (!updates.size) return { markdown, repairs: [] }

  const lines = String(markdown ?? '').split(/\r?\n/)
  let idIndex = -1
  let depsIndex = -1
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim()
    if (!raw.startsWith('|') || !raw.endsWith('|')) continue
    const cells = raw.slice(1, -1).split('|').map((x) => x.trim())
    if (idIndex < 0) {
      const ids = cells.indexOf('编号')
      const deps = cells.indexOf('依赖')
      if (ids >= 0 && deps >= 0) {
        idIndex = ids
        depsIndex = deps
        continue
      }
      if (cells.includes('编号') && cells.includes('任务')) {
        throw new Error('计划任务表缺少「依赖」列，无法自动修复')
      }
      continue
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue
    const id = cells[idIndex]
    const deps = updates.get(id)
    if (!deps) continue
    cells[depsIndex] = deps.length ? deps.join('、') : '-'
    lines[i] = `| ${cells.join(' | ')} |`
  }
  return { markdown: lines.join('\n'), repairs }
}

/**
 * 校验计划里的"交叉审查 + 集成"图。
 *
 * 返回空数组 = 通过；否则是给模型改稿看的可读问题列表。
 */
export function validateReviewGraph(tasks: ReviewPlanTask[], lookup: ReviewPlanLookup): string[] {
  const issues: string[] = []
  if (!tasks.length) return issues

  const reviews = tasks.filter((t) => isReviewTask(t, lookup) && !isIntegratorTask(t, lookup))
  const implementations = tasks.filter((t) => !isReviewTask(t, lookup) && !isIntegratorTask(t, lookup))
  // 触发条件照原文：≥2 个实现任务，且它们跨 ≥2 个 Runtime
  const runtimes = new Set(implementations.map((t) => runtimeOf(t.owner, lookup)))
  if (implementations.length < 2 || runtimes.size < 2) return issues

  const reviewIds = new Set(reviews.map((r) => r.id))
  // ② 每个实现任务都要有一个"不同 Runtime + 依赖它"的只读 Review
  for (const impl of implementations) {
    const implRuntime = runtimeOf(impl.owner, lookup)
    const reviewed = reviews.some(
      (rv) =>
        rv.deps.includes(impl.id) &&
        runtimeOf(rv.owner, lookup) !== implRuntime &&
        // 依赖成环/自依赖不算审查
        rv.id !== impl.id,
    )
    if (!reviewed) {
      issues.push(
        `并行实现任务「${String(impl.ask ?? impl.id).slice(0, 40)}」缺少由不同模型执行的 Review 任务依赖它` +
          `（现在是 ${implementations.length} 个实现任务跨 ${runtimes.size} 个模型并行）。` +
          `请给每个实现任务补一行「阶段=test、负责人=另一个模型的成员、依赖=该实现任务」。`,
      )
    }
  }
  // ③ 集成收口：有「集成」角色任务时必须依赖全部 Review；
  //    没有的话，**负责人默认就是集成人**（它在全部任务跑完后收口合入），不再强求单独一行。
  const integrators = tasks.filter((t) => isIntegratorTask(t, lookup))
  const lead = String(lookup.leadName ?? '').trim()
  if (integrators.length) {
    const missing = [...reviewIds].filter(
      (rid) => !integrators.some((it) => it.deps.includes(rid)),
    )
    if (missing.length) {
      issues.push(
        `集成任务没有依赖全部 Review：缺 ${missing.join('、')}。` +
          `几份并行改动必须由集成任务显式收口，不能默认它们自然兼容。`,
      )
    }
  } else if (!lead) {
    issues.push(
      '多模型并行实现必须有一个集成任务（「角色」列写「集成」），依赖全部 Review 任务后再合入。' +
        '没有集成人，谁来判断几份并行改动能不能拼到一起？',
    )
  }
  return issues
}
