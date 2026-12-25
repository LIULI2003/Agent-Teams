/**
 * 任务图调度器（collaboration orchestrator）
 *
 * 为什么需要它：现在的工作模式是"负责人一次性把三个大任务 Promise.all 派出去"，
 * 于是必然出现：任务太大跑不完、前后端没契约、测试等不到上游、完成与否靠模型自述。
 *
 * 这里换成最小可行的 DAG 调度：
 *   · 计划被解析成 task 节点（id / owner / deps / deliverable / verify）
 *   · 只有依赖全部 done 的任务才会启动，并发上限可配
 *   · 每个任务完成后做"验收门"：产物文件真的存在 + 可选命令退出码 0
 *   · 失败重试一次（用更窄的提示），仍失败则 blocked，交回负责人重规划
 *   · 每个任务的 handoff（产物清单 + 摘要）写进记忆池，并注入下游任务的提示
 */

import type { ChangeProbe } from './changeProbe.ts'
import { retryDelayMs } from './taskState.ts'
import { scopesOverlap } from './writeScope.ts'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { runVerifyCommand } from '../capability/verify.ts'
import { recipeInfo, runSmoke, type SmokeResult } from '../capability/smoke.ts'
import { stepBudgetForDeliverables } from './taskBudget.ts'
import { verificationPolicyPrompt } from './verificationPolicy.ts'
import { appendInbox, bumpAttempt, readAnswerFor, writeBoard, writeTask } from './mailbox.ts'
import { recordReject, clearCircuit, circuitThresholdFromEnv } from './circuitBreak.ts'

export interface GraphTask {
  id: string
  title: string
  owner: string
  ask: string
  deps: string[]
  /** 这个任务必须产出的文件（相对工作区） */
  deliverable: string[]
  /** 可选：验收命令（在工作区里跑，退出码 0 视为通过） */
  verify?: string
  /** 计划里给这个 owner 定的角色（后端/前端/测试…）；只用于记账与身份，不参与调度 */
  role?: string
  /** 里程碑（M1/M2…），用于阶段级测试与看板标记 */
  milestone?: string
  /** 阶段内角色：dev（默认）/ test */
  phase?: 'dev' | 'test'
  /** 负责人声明的上游产物（相对路径）；有它就不靠猜 */
  needs?: string[]
  /**
   * ★ 任务级 git worktree（Orca 对齐 R2，AT_WORKTREE=1）
   *
   * 由调度器在任务开跑前写入，只用于记账 / 看板 / 清理，不参与依赖判定。
   * 没有启用 worktree（或降级）时为空。
   */
  worktree?: { path: string; branch: string; baseRef: string }
}

export interface DependencyChange {
  id: string
  owner: string
  /** 被拆掉的任务级依赖（上游没提供可验证的数据依赖） */
  dropped: Array<{ to: string; reason: string }>
  /** 被补上 / 提升为文件级的依赖（`file:路径`） */
  added: string[]
}

/**
 * 依赖推导（2026-12-06）：只保留**有证据的数据依赖**，不按角色/成员写死。
 *
 * 为什么不是「前端不等后端」这种规则：项目形态千变万化，写死角色早晚出错。
 * 任务的真实依赖只有两种证据：
 *   ① 任务自己声明要读上游的产物（`needs` 里的文件路径）；
 *   ② 任务的说明 / 验收命令里出现了上游的产出文件（相对路径或带扩展名的文件名）。
 * 两者都没有时，计划里的任务级 deps 一律视为「怕出错的保险」，拆掉并记日志，
 * 让成员按任务并行。接口约定由批准时冻结的契约承载，不算互相等待的理由。
 *
 * 永远保留的串行：
 *   · 同一成员（同一引擎并发会互相踢重启）；
 *   · 显式文件级依赖（`file:` / 路径）；
 *   · 测试任务（并自动依赖全部 dev 任务；集成永远是最后一步）。
 *
 * 在里程碑闸门**之前**调用：负责人显式写 M1/M2 时，跨阶段仍会被闸门串回去。
 * `AT_DEP_INFER=0` 可整体回滚到「原样执行 deps」。
 */
export function resolveTaskDependencies(tasks: GraphTask[]): DependencyChange[] {
  if (process.env.AT_DEP_INFER === '0') return []
  const norm = (v: string) =>
    String(v ?? '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .trim()
      .toLowerCase()
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const devIds = tasks.filter((t) => (t.phase ?? 'dev') !== 'test').map((t) => t.id)
  const filesOf = (t: GraphTask) => (t.deliverable ?? []).map(norm).filter(Boolean)
  const textOf = (t: GraphTask) => `${t.ask ?? ''}\n${t.verify ?? ''}`.toLowerCase().replace(/\\/g, '/')
  const needsOf = (t: GraphTask) => (t.needs ?? []).map(norm).filter(Boolean)
  const mentions = (text: string, path: string) => {
    if (!path) return false
    if (text.includes(path)) return true
    const base = path.split('/').pop() ?? ''
    // 只提文件名时必须带扩展名，避免 "index" / "server" 这类词误判
    return base.includes('.') && text.includes(base)
  }
  const changes: DependencyChange[] = []
  for (const t of tasks) {
    const owner = String(t.owner ?? '')
    const text = textOf(t)
    const needs = needsOf(t)
    const kept: string[] = []
    const dropped: Array<{ to: string; reason: string }> = []
    const added: string[] = []
    const addFile = (file: string) => {
      const fd = `file:${file}`
      if (!kept.includes(fd)) {
        kept.push(fd)
        if (!added.includes(fd)) added.push(fd)
      }
    }
    for (const d of t.deps ?? []) {
      const up = byId.get(d)
      const explicitFile = d.startsWith('file:') || d.includes('/') || d.includes('\\')
      if (!up || explicitFile) {
        kept.push(d)
        continue
      }
      if (String(up.owner ?? '') === owner) {
        kept.push(d)
        continue
      }
      if ((up.phase ?? 'dev') === 'test') {
        kept.push(d)
        continue
      }
      // 证据：本任务声明 / 文本里引用了上游产物
      const declared = filesOf(up).filter((f) => needs.some((n) => n === f || n.endsWith(`/${f}`) || f.endsWith(`/${n}`)))
      const mentioned = filesOf(up).filter((f) => mentions(text, f))
      const hit = [...new Set([...declared, ...mentioned])]
      if (hit.length) {
        for (const f of hit) addFile(f)
        dropped.push({ to: d, reason: `改为文件依赖 ${hit.join(', ')}` })
      } else {
        dropped.push({ to: d, reason: '说明/验收/needs 里没有引用上游产物' })
      }
    }
    // 计划没写、但文本/needs 明确引用了别人的产物：补文件级依赖
    for (const up of tasks) {
      if (up.id === t.id) continue
      const declared = filesOf(up).filter((f) => needs.some((n) => n === f || n.endsWith(`/${f}`) || f.endsWith(`/${n}`)))
      const mentioned = filesOf(up).filter((f) => mentions(text, f))
      for (const f of [...new Set([...declared, ...mentioned])]) addFile(f)
    }
    // 测试任务：尊重显式依赖；没有显式依赖时等全部 dev（集成验证整轮）
    if ((t.phase ?? 'dev') === 'test') {
      const explicit = kept.filter((d) => byId.has(d))
      if (!explicit.length) for (const id of devIds) if (id !== t.id && !kept.includes(id)) kept.push(id)
    }
    const next = [...new Set(kept)]
    const prev = t.deps ?? []
    t.deps = next
    if (dropped.length || added.length || next.join(',') !== prev.join(',')) {
      changes.push({ id: t.id, owner, dropped, added })
    }
  }
  return changes
}
export interface TaskFileChange {
  file: string
  status: 'added' | 'modified' | 'removed' | 'conflict'
  added: number
  removed: number
  diff: string
}

export interface TaskOutcome {
  id: string
  title: string
  owner: string
  /**
   * 交付是否成立 —— 判据是**产物有没有真的写出来**，不是验收命令跑没跑过。
   *
   * 为什么必须拆开（这是"整轮做一半就停"的根因之一）：
   * 以前 ok = filesOk && verifyOk，把"文件全写齐了"和"验收命令 exit 0"绑成一个开关。
   * 后果是：成员把 20 个文件全写出来了（filesOk=true），但 verify 命令因为
   * 沙箱 EPERM / 依赖没装 / 端口占用而退出非 0 → ok=false → 任务判 blocked →
   * **所有依赖它的下游任务被判"上游未完成"直接跳过**。
   * 一条验收命令失败，整条依赖链全灭，前面写好的代码全白干。
   *
   * 现在：产物齐全 = 交付成立（下游可以接着做），
   * 验收没过只是**待复核**，会如实报给负责人，不会连坐杀掉下游。
   */
  ok: boolean
  /** 验收命令也跑过了并且通过了（产物齐 + verify exit 0） */
  verified: boolean
  /** 验收命令因环境原因跑不起来（沙箱拦截 / 缺依赖 / 端口占用），无法判定对错 */
  verifyUnknown: boolean
  /** 任务卡上的验收命令（系统实际执行的那条）；没写就是空 */
  verifyCmd?: string
  /** 系统是否真的执行了验收命令 */
  verifyRan?: boolean
  /** 验收命令退出码 0 */
  verifyOk?: boolean
  blocked: boolean
  attempt: number
  /**
   * 这一次尝试的 dispatch 编号（`<taskId>#<attempt>#<rand>`）。
   *
   * 为什么必须带上：任务会被重试、被换人、被「继续」重跑，
   * 旧尝试跑完时手里的结论只对它自己那一次有效。调用方拿它对当前在跑的 dispatch 做栅栏，
   * 对不上就丢弃（照 Orca 的 dispatchId 完成权）。
   */
  dispatchId?: string
  /** 这一次尝试重试自哪一次 dispatch（血缘；首次为空） */
  retryOfDispatchId?: string
  elapsedMs: number
  files: string[]
  verifyOutput?: string
  text: string
  /** 阶段测试任务：测试结论是否不通过（打回） */
  testFailed?: boolean
  /** 开发任务是否通过机器契约检查；没配置契约闸门时为空 */
  contractPassed?: boolean
  /** 契约检查详情（字段/接口/查询参数不一致时给开发返工看） */
  contractReport?: string
  /** 逐任务测试关未能取得结论（超时 / 步数耗尽 / 测试员调用失败） */
  testInconclusive?: boolean
  /** 逐任务测试关卡是否已经跑过（server 的 testGate 会置 true，避免重复测） */
  gated?: boolean
  /** 阶段测试任务的里程碑 */
  milestone?: string
  /** 阶段内角色 */
  phase?: 'dev' | 'test'
  /**
   * 实际干活的成员。
   *
   * 原负责人（owner）的网关挂了时（限流 / 余额不足 / 超时），
   * 会换一个还活着的成员接手 —— 这时 actualOwner ≠ owner。
   * 不记这一项的话，看板上会显示"kimi 做了这件事"，其实是他干的。
   */
  actualOwner?: string
  /** 换人接手的说明（给用户看的那句"XX 网关不通，已改派 YY"） */
  failoverNote?: string
  /**
   * ★ 隔离模式的收割总结（2026-11-04）
   *
   * 隔离模式下才有值：这一轮合回了哪些文件、有没有冲突。
   * 用户要看到的正是这一句 —— "任务在独立目录里跑的，跑完合并了什么"。
   */
  harvestSummary?: string
  /** 收割时发现的冲突文件（主目录版本被保留，影子另存） */
  harvestConflicts?: string[]
  /** 每个改动文件的状态/行数/受限 diff（任务证据面板用） */
  changes?: TaskFileChange[]
  /** 任务级 worktree 的绝对路径 / 分支 / 基线（AT_WORKTREE=1 时才有值） */
  worktreePath?: string
  worktreeBranch?: string
  worktreeBase?: string
  /** 是否合并回主工作区；没启用 worktree 时为空 */
  mergeOk?: boolean
  /** 合并产生的提交（任务提交或主工作区合并提交） */
  mergeCommit?: string
  /** 合并失败原因（冲突时 conflicts 里有文件清单） */
  mergeError?: string
  /** worktree 是否按保留策略留在了磁盘上（失败排查 / 冲突待处理） */
  worktreeKept?: boolean
}

/**
 * 一个任务的隔离工作树（Orca 对齐 R2）
 *
 * 由 server 用 `capability/worktree.ts` 实现；orchestrator 只认这个最小接口：
 * 成员在 `dir` 里干活，验收也在 `dir` 里做，任务过了自己的验收门才 `merge()`。
 * 这样调度器不需要知道 git 细节，也能在测试里用假目录验证接线。
 */
export interface TaskWorktree {
  /** 成员干活 / 验收的目录（绝对路径） */
  dir: string
  /** worktree 绝对路径（通常与 dir 相同；给账本/看板） */
  path?: string
  branch?: string
  baseRef?: string
  /** 合并回主工作区；ok=false 时看 conflicts / error */
  merge: () => Promise<{ ok: boolean; conflicts: string[]; merged: string[]; commit?: string; error?: string }>
  /** 丢弃；keep=true 时保留供排查（冲突/失败保留由调度层决定） */
  discard: (opts?: { keep?: boolean }) => Promise<void>
  /** 改动文件（证据面板用）；失败不阻断任务 */
  diff?: () => Promise<Array<{ file: string; status: 'added' | 'modified' | 'removed'; added: number; removed: number }>>
}

export interface OrchestratorDeps {
  workspace: string
  concurrency: number
  /** 负责人定稿的契约正文：每个任务开跑都带着同一份基准 */
  contract?: string
  /** 本轮任务地图：让成员知道依赖、交接边界和其他任务由谁负责，避免重复读/越界改。 */
  projectBrief?: string
  /** 快速通道（直接修/直接指派）：没有显式 verify 时跳过起服务探针，交给整轮构建门兜底 */
  skipSmoke?: boolean
  /** 整轮的时间上限（毫秒）：超过就不再启动新任务，排队中的直接判超时 */
  deadlineMs?: number
  /**
   * ★ 任务隔离：为某个任务准备一个独立工作区（2026-11-04）
   *
   * 返回 undefined = 不隔离，任务照旧在主工作区里跑。
   * 返回一个工作区 = 任务在里面干活，跑完由 Router 收割合并。
   *
   * 为什么要这个钩子放在 orchestrator 而不是 server：
   *   orchestrator 是**唯一知道"一个任务的边界在哪"**的地方 ——
   *   它知道依赖关系、知道验收门、知道重试轮次。
   *   隔离必须精确包住"成员写文件"这一段，而且**验收要在收割之后做**
   *   （不然验的是影子目录，主目录还是空的）。
   *   放在 server 里就得多一套状态跟着任务走，容易漏。
   *
   * 收割的语义由 server 决定（worktree.ts 的 harvest）：
   *   产出合回主目录；主目录被人动过的地方保留主目录版本，影子另存冲突副本。
   */
  isolate?: (
    t: GraphTask,
  ) => {
    /** 任务实际干活的目录 */
    dir: string
    /** 收割：产出合回主目录，返回给人看的总结 */
    harvest: (member: string) => {
      summary: string
      conflicts: string[]
      merged: string[]
      added: string[]
      changes?: TaskFileChange[]
    }
    /** 放弃：不收割，直接清理 */
    discard: () => void
  } | undefined
  /**
   * ★ 任务级 git worktree（Orca 对齐 R2，2026-12-06）
   *
   * 和上面的 `isolate` 是两条互斥路径：
   *   · `isolate`：影子目录 + 收割（工作区不是 git 仓库时的兜底）；
   *   · `worktree`：真 git worktree，验收在树内做，任务完成才合并回主工作区。
   * 返回 undefined = 降级为主工作区；抛错由调度器记日志后同样降级。
   */
  worktree?: (t: GraphTask) => Promise<TaskWorktree | undefined> | TaskWorktree | undefined
  /** 任务失败时保留 worktree 供排查（AT_WORKTREE_KEEP=1）；合并冲突永远保留 */
  keepWorktreeOnFailure?: boolean
  /**
   * 调一个成员干活；silent=true 时不进聊天流。
   *
   * busy 是当前正在跑的成员名单（服务端用它挑替补）：
   * 同一个成员不能并发调（inproc 引擎按成员配置算签名，并发会互相把引擎踢掉重启），
   * 所以换人顶上时必须避开正忙的人。
   *
   * cwd 是任务实际干活的目录（隔离模式下是影子目录，默认是主工作区）。
   *
   * 返回的 actualOwner / failoverNote 是"网关故障转移"的回执：
   * 原负责人的网关挂了时，服务端会换一个成员顶上，这两项如实记下来，
   * 否则看板上会显示"kimi 做了这件事"，其实是他干的。
   */
  call: (
    owner: string,
    ask: string,
    persist: boolean,
    busy?: string[],
    cwd?: string,
    taskId?: string,
    maxSteps?: number,
    /** 本次尝试的 dispatch 凭证（R3）：CLI 环境变量 + outbox 校验用 */
    dispatchId?: string,
  ) => Promise<{
    text: string
    ok: boolean
    actualOwner?: string
    failoverNote?: string
  }>
  /** 记录进度（写记忆池 / 工单） */
  onTaskStart?: (t: GraphTask) => void
  /**
   * 任务第一次真正调模型前的人机预检（例如前端任务先确认整套 UI 方案）。
   * 返回文本会拼进本任务以及后续重试的提示词；返回空串表示不做额外约束。
   */
  beforeTask?: (t: GraphTask) => Promise<string | void> | string | void
  /**
   * 任务每次尝试开始时写一个内部检查点（attempt 从 1 开始）。
   *
   * ★ 2026-11-21：多了 dispatchId —— 一次「任务在某次尝试上的执行」的唯一编号。
   *   照 Orca 的 dispatch_contexts 思路：完成权属于**那一次 dispatch**，不属于任务本身，
   *   所以旧重试跑完时若拿的不是当前 dispatchId，就不能结单（见 onTaskEnd 的栅栏校验）。
   */
  onTaskAttempt?: (t: GraphTask, attempt: number, dispatchId: string) => void
  /** 任务结束；o.dispatchId 是这一次尝试的编号，调用方据此做完成权栅栏 */
  onTaskEnd?: (o: TaskOutcome) => void
  /**
   * ★ 返工反馈通道（2026-11-21）
   *
   * 任务开工前读"这一项还没消费的失败原因"：构建/测试没过、测试员打回、
   * 人工重试都写进同一个地方，由这里统一拼进提示词。
   * 为什么放在 orchestrator：它是**唯一知道"一个任务从哪开始"**的地方，
   * 每条失败来源都往这里加一段提示词，迟早漏；统一读一个通道就不会漏。
   */
  readFeedback?: (taskId: string) => Array<{ kind: string; detail: string; createdAt?: string }>
  /** 任务成功结束后确认已消费（下次不再重复提醒） */
  ackFeedback?: (taskId: string) => void
  /**
   * ★ 测试关卡（2026-11-20 按用户要求恢复）
   *
   * 开发任务**自己**的验收（t.verify 那条命令）过了之后，再把成果交给「测试」角色的成员
   * 真测一遍：环境关（依赖+构建）→ 建测试工单 → 调测试员 → 判定 → 推工单状态。
   * 返回 pass=false 时，本任务进第 2 次尝试，并把 report 当返工依据交给开发。
   *
   * 历史：2026-11-05 曾把逐任务测试删掉（改成"每个阶段一个测试任务"），结果是
   * 「待验收」只代表"跑完了"，不代表"测过了" —— 测试任务挂了也照样进 verify。
   * 现在恢复，并且可以用 AT_TASK_TEST_GATE=0 关掉。
   */
  testGate?: (
    t: GraphTask,
    o: TaskOutcome,
    attempt: number,
    /** 任务实际干活 / 验收的目录（AT_WORKTREE=1 时是 worktree；不传 = 主工作区） */
    cwd?: string,
  ) => Promise<{ pass: boolean; report: string; tookOver?: boolean; inconclusive?: boolean }>
  /**
   * 开发任务的契约测试。产物文件存在后再调用；失败会带着报告返工，
   * 并且本次任务不能进入测试、下游和收口。
   *
   * cwd：任务实际干活的目录（worktree），不传 = 主工作区。
   */
  contractGate?: (t: GraphTask, cwd?: string) => Promise<{ pass: boolean; report: string }>
  /** 注入下游任务的上游交接内容 */
  handoffOf: (id: string) => string
  addHandoff: (o: TaskOutcome) => void
  log?: (msg: string) => void
  /**
   * ★ 取消信号（2026-11-05）
   *
   * 用户点「终止」时，服务端会置上这个标志。
   * 调度器在两个地方查它：
   *   ① 主循环派新任务之前 —— 不再派任何新任务，队列里剩下的直接判「已停止」
   *   ② execOne 的重试循环里 —— 当前任务被打断后**不再进第 2 次尝试**
   *
   * 为什么必须有：以前「停止」只杀了 worker 进程，调度器本身还活着，
   * 主循环照样会从队列里挑下一个任务派出去 —— 用户点了停止，
   * 后台却还在一条接一条地干活、烧钱。
   */
  isCancelled?: () => boolean
  /**
   * ★ 团队全员名单（2026-11-22）：换人重派时用来挑替补。
   *
   * 背景：2026-11-21 那轮，t2/t4 在 2 分 10 秒就判 blocked（一个文件都没写出来），
   * 整轮就此结束；而 deepseek 从头到尾没被派过活。
   * 这种"根本没干活"的失败最值得换个人重来 —— 但调度器原先不知道团队里有谁。
   *
   * 给空数组/不传 = 关掉换人重派（保持旧行为）。
   */
  allMembers?: string[]
  /**
   * ★ 变更探针（2026-11-27）：任务开始时调用一次，拍下"任务开始前"的基线。
   *
   * 返回 null = 这个工作区不拍基线（比如大仓，调用方决定只信写账本）。
   * 为什么由调用方决定：选策略要看"有没有 .git""有没有写账本"，那些信息在 server 手里；
   * orchestrator 只负责在正确的时间点问"到底变了什么"。
   */
  makeProbe?: (t: GraphTask, cwd?: string) => ChangeProbe | null
  /** 任务级写账本：这个任务用 write/edit/apply_patch 写过哪些文件（有记录就不许判"没干活"） */
  taskWrites?: (taskId: string) => string[]
  /** 这个任务有没有收到 task_complete 完成信号 */
  taskCompleted?: (taskId: string) => boolean
  /**
   * ★ 换人重派（2026-11-27）：`from` 两次都没产出证据，由 `to` 接手。
   *
   * 调用方负责落库（task/reassign 事件）、落一条聊天系统消息、把任务卡/工人卡的
   * owner 改成 `to`。notice 是给用户看的那句话（"GLM 两次无产出，已由 Qwen 接手"）。
   */
  onTaskReassign?: (info: {
    taskId: string
    from: string
    to: string
    /** 判定理由（证据口径） */
    reason: string
    /** 直接可显示的短句 */
    notice: string
    /** 换人发生在第几次尝试之后 */
    attempt: number
  }) => void
  /**
   * 任务最多尝试几次（照 CrewVela 的 `max_attempts`，默认 3）。
   *
   * 以前写死 2：一次正常、一次返工。第 3 次只在前两次都留下可行动的失败信号时才有意义
   * （验收失败 / 测试打回 / 没产出），空转的重试会白烧 token —— 由退避和尝试上限一起兜住。
   * `1` = 不重试。
   */
  maxAttempts?: number
  /** 重试退避基数（秒，默认 5）；第 n 次重试等 `base·2^(n-1)`，上限 1 小时。0 = 不等待。 */
  retryBackoffSeconds?: number
  /** 任务开始 / 每 15 秒心跳一次：服务端据此续租（CrewVela 的 heartbeat，120 秒租约）。 */
  onTaskHeartbeat?: (t: GraphTask, attempt: number) => void
  /** 重试已排期（服务端写 `next_retry_at` + 事件，界面/续跑能看到"什么时候再试"）。 */
  onTaskRetryScheduled?: (t: GraphTask, attempt: number, nextRetryAt: number) => void
  /**
   * 停止未确认（照 CrewVela 的 `stopUnverified`）：用户要求停止，但执行句柄没有确认退出。
   * 这时不自动重试、也不装成"已停止"，由服务端落一条显式状态给界面冻结"继续"。
   */
  onStopUnverified?: (t: GraphTask, attempt: number, reason: string) => void
  /**
   * ★ 协作熔断（P0-1，2026-12-22）：同一任务被测试关连续打回达到阈值。
   * 服务端据此落 `circuit-break` 事件 + 一条聊天系统消息，把任务交回负责人。
   */
  onCircuitBreak?: (info: {
    taskId: string
    owner: string
    by: string
    count: number
    threshold: number
    reason: string
    attempt: number
  }) => void
}

/**
 * 把系统 runner（smoke.ts）的结构化结论渲染成"测试报告"文本。
 *
 * 为什么需要：测试任务现在默认由系统跑（不调模型），但上下游都按"报告文本"理解结论 ——
 *   · parseTestVerdict 要能读到「结论：通过 / 不通过」
 *   · 工单证据、交接记录、证据面板都直接展示这段文本
 * 所以这里保持和 AI 测试员完全一样的格式（两行结论 + 明细）。
 */
function renderSmokeVerdict(r: SmokeResult): string {
  const lines = [
    `结论：${r.ok ? '通过' : '不通过'}`,
    `改动：无`,
    ``,
    `（系统执行 · ${r.stack} · 端口 ${r.port} · ${Math.round(r.ms / 100) / 10}s）`,
    ...r.steps.map((s) => `${s.ok ? '✓' : '✗'} ${s.name}${s.skipped ? '（跳过）' : ''} ${s.ms}ms`),
    ...r.probes.map(
      (p) =>
        `${p.ok ? '✓' : '✗'} ${p.method} ${p.path} → ${p.status}（期望 ${p.expect}）${p.detail ? ` ${String(p.detail).slice(0, 160)}` : ''}`,
    ),
  ]
  if (r.error) lines.push(`原因：${r.error}`)
  lines.push(`报告：${r.reportPath}`)
  return lines.join('\n')
}

/**
 * 生成 dispatch 编号：`<taskId>#<attempt>#<rand>`。
 *
 * 照 Orca 的 dispatch_contexts 语义 —— 完成权属于**某一次尝试**，不属于任务。
 * 带上 attempt 和随机后缀，旧的定时器/旧的重试即使晚到，也拿不到当前的编号。
 */
function makeDispatchId(taskId: string, attempt: number): string {
  return `${taskId}#${attempt}#${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 从测试报告里判定通过与否。
 *
 * 判不出来一律算**不通过**：宁可打回让开发返工，也不能让一个
 * 说不清结论的报告把工单直接推到负责人面前。
 */
export function parseTestVerdict(report: string): boolean {
  const s = String(report ?? '')
  // ① 显式结论标记（提示词里要求测试员最后一行写这个）
  const m = s.match(
    /(?:测试结论|测试结果|结论|判定|verdict)\s*[:：]?\s*\**\s*(PASS|FAIL|BUG|通过|不通过|未通过|失败)/i,
  )
  if (m) {
    const v = String(m[1]).toUpperCase()
    return v === 'PASS' || v === '通过'
  }
  // ② 退而求其次：看结尾那一段
  const tail = s.slice(-500)
  if (/(?:FAIL|BUG|不通过|未通过|失败|缺陷)/i.test(tail)) return false
  if (/(?:PASS|通过)/i.test(tail)) return true
  return false
}

export interface TestToolEvidence {
  name?: string
  target?: string
  ok?: boolean | null
}

/**
 * 测试证据不只看模型有没有照抄固定标题。
 *
 * DSH 的工具流水是系统产生的，知道测试员实际执行了什么；只要成功跑过
 * shell / terminal / run_smoke，就已经满足“真的执行了一条命令”的硬要求。
 * 文本里的【执行命令】【命令输出】仍是最完整的展示，但缺标题不能再把
 * 一次真实执行误判成“没证据”。
 */
export function hasTestEvidence(report: string, tools: TestToolEvidence[] = []): boolean {
  if (/【执行命令】[\s\S]{0,4000}?【命令输出】/.test(String(report ?? ''))) return true
  return tools.some(
    (item) =>
      item?.ok === true &&
      /^(pwsh|bash|shell|terminal(?:_\w+)?|exec|exec_command|run_command|run_smoke)$/i.test(
        String(item?.name ?? ''),
      ),
  )
}

/** 自动重编排的失败口径：文件交付成立但测试打回/被阻断，也必须返工。 */
export function tasksNeedingReplan(outcomes: TaskOutcome[]): TaskOutcome[] {
  return (outcomes ?? []).filter(
    (item) => item.attempt > 0 && (!item.ok || item.testFailed || item.blocked),
  )
}

/**
 * 产物文件是否真的存在且非空 */
function fileDelivered(workspace: string, rel: string): boolean {
  const p = isAbsolute(rel) ? rel : resolve(workspace, rel)
  if (!existsSync(p)) return false
  try {
    const st = statSync(p)
    if (st.isDirectory()) return true
    return st.size > 0
  } catch {
    return false
  }
}

/**
 * 快速通道的完成判定。
 *
 * `ok` 只代表文件落盘，`verified` 才代表目标验收真的通过；整轮验证门也必须过。
 * 三者缺一不能显示为完成，避免"改了一下但什么也没验证"被报成 ✅。
 */
export function quickLanePassed(
  outcomes: Array<Pick<TaskOutcome, 'ok' | 'verified'>>,
  gateOk: boolean,
): boolean {
  return outcomes.length > 0 && gateOk && outcomes.every((o) => o.ok && o.verified)
}

/** 拓扑调度 + 验收门 */
export async function runTaskGraph(tasks: GraphTask[], deps: OrchestratorDeps): Promise<TaskOutcome[]> {
  const log = deps.log ?? (() => {})
  const outcomes = new Map<string, TaskOutcome>()
  const doneIds = new Set<string>()
  const running = new Set<string>()
  // ★ 协作熔断（P0-1，2026-12-22）：按 taskId 记「被测试员连续打回几次」。
  //   到阈值 → 熔断该任务（不再调模型），交回负责人。见 circuitBreak.ts。
  const rejectCounts = new Map<string, number>()
  const circuitThreshold = circuitThresholdFromEnv()
  /** 取消判定：deps 没给就永远返回 false（保持旧行为） */
  const cancelled = (): boolean => {
    try {
      return deps.isCancelled?.() === true
    } catch {
      return false
    }
  }
  /** 任务级写账本：有记录 = 真的用工具写过文件（比任何快照都准） */
  const readWrites = (taskId: string): string[] => {
    try {
      return deps.taskWrites?.(taskId) ?? []
    } catch {
      return []
    }
  }
  /** 完成任务信号：成员调过 task_complete */
  const taskCompleted = (taskId: string): boolean => {
    try {
      return deps.taskCompleted?.(taskId) === true
    } catch {
      return false
    }
  }
  /**
   * 问变更探针"这次到底变了什么"。
   * 探针自己炸了不能判"没干活"（否则会白换人）：返回一个哨兵，按"有改动"处理。
   */
  const probeChanged = async (probe: ChangeProbe | null): Promise<string[]> => {
    if (!probe) return []
    try {
      return await probe.changedFiles()
    } catch (e) {
      log(`[orchestrator] 变更探针读取失败（按有改动处理）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      return ['<probe-error>']
    }
  }
  /** 正在跑的成员：同一个成员不能并发调 */
  const runningOwners = new Set<string>()
  /** 正在跑的任务 → 它的写范围（产出文件）：范围重叠的任务排队，避免互相覆盖 */
  const runningScopes = new Map<string, string[]>()
  const blocked = new Set<string>()
  /**
   * 任务没跑就判"跳过"（取消 / 整轮超时 / 上游未完成）。
   *
   * 以前这段"构造对象 + 记账 + 回调 try/catch"在 runTaskGraph 里抄了三遍，
   * 改一个字段要同步改三处。产物一样：blocked=true、零耗时、不给文件。
   */
  const markSkipped = (t: GraphTask, text: string): TaskOutcome => {
    const o: TaskOutcome = {
      id: t.id,
      title: t.title,
      owner: t.owner,
      ok: false,
      verified: false,
      verifyUnknown: false,
      blocked: true,
      attempt: 0,
      elapsedMs: 0,
      files: [],
      text,
    }
    outcomes.set(t.id, o)
    blocked.add(t.id)
    try {
      deps.onTaskEnd?.(o)
    } catch (e) {
      log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
    return o
  }
  /**
   * ★ 已经换过人重派的任务（2026-11-22）：只换一次，防无限循环。
   *
   * 触发条件是「两次尝试都没交付任何文件」—— 那不是做错了，是压根没干活
   * （模型空回、网关报错、被预算拦）。这种换个人重来最划算。
   */
  const requeued = new Set<string>()
  const queue = [...tasks]
  const concurrency = Math.max(1, deps.concurrency)
  const normalizeRel = (p: string): string =>
    String(p ?? '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
      .trim()
  /**
   * 文件级依赖仍记录它的上游任务。
   *
   * 旧实现只看“文件存在”，所以上一轮遗留的产物会在本轮一开始就满足依赖，
   * 测试任务可能和开发任务同时启动。现在文件依赖必须满足其一：
   *   · 上游任务已经结束；或
   *   · 上游本轮写账本里已经出现这个文件。
   */
  const fastDepSources = new Map<string, Set<string>>()
  /** CLI-first 交接投递用：原始「任务级依赖」的反向表（deps 下方会被降级成 file: 级，这里保留 task 依赖） */
  const downstreamOf = new Map<string, Array<{ id: string; owner: string }>>()
  for (const t of tasks) {
    for (const d of t.deps ?? []) {
      if (d.startsWith('file:')) continue
      const arr = downstreamOf.get(d) ?? []
      arr.push({ id: t.id, owner: t.owner })
      downstreamOf.set(d, arr)
    }
  }

  /**
   * ★ 依赖归一化（2026-11-22）：把「任务级依赖」降级成「文件级依赖」。
   *
   * 为什么：任务级 deps 的含义是"上游**整个**跑完并通过验收"，于是
   * 2026-11-21 那轮 t2 硬等 t1 跑了 7 分 53 秒 —— 而 t2 其实只需要 t1 产出的
   * 那几个文件存在。调度器的并发能力（4）就这样被串行链吃掉了。
   *
   * 降级规则：上游有 deliverable 且**本轮已经写下**这些文件 → 视作就绪，不等它验收。
   * 文件存在但只来自上一轮时不算；上游整个任务结束后仍可作为兜底放行。
   * 用「全部 deliverable」而不是「第一个」，避免下游读到写了一半的上游产物。
   *
   * 上游没有 deliverable（或依赖本身是 file:）的不动 —— 那种只能真等它跑完。
   * 可用 AT_FAST_DEPS=0 关掉（回滚用）。
   */
  if (process.env.AT_FAST_DEPS !== '0') {
    const byId = new Map(tasks.map((t) => [t.id, t]))
    for (const t of tasks) {
      const next: string[] = []
      for (const d of t.deps) {
        if (d.startsWith('file:')) {
          next.push(d)
          continue
        }
        const up = byId.get(d)
        const ups = (up?.deliverable ?? []).filter(Boolean)
        if (!ups.length) {
          next.push(d)
          continue
        }
        // 每个上游产物都加一条 file: 依赖（全部存在才算就绪）
        for (const f of ups) {
          next.push(`file:${f}`)
          const rel = normalizeRel(f)
          if (!rel) continue
          const sources = fastDepSources.get(rel) ?? new Set<string>()
          sources.add(d)
          fastDepSources.set(rel, sources)
        }
      }
      t.deps = [...new Set(next)]
    }
    for (const t of tasks) {
      const hasFile = t.deps.some((d) => d.startsWith('file:'))
      if (hasFile) log(`[orchestrator] ${t.id} 依赖降级为文件级：${t.deps.join(', ')}`)
    }
  }

  /**
   * 挑一个还能上场的成员（换人重派用）。
   *
   * 避开：① 当前负责人自己（他已经失败两次）② 正在忙的人（同成员不能并发）。
   * 返回 '' 表示没人可换。
   */
  const pickAlternate = (current: string): string => {
    const all = deps.allMembers ?? []
    if (!all.length) return ''
    const cands = all.filter((n) => !!n && n !== current && !runningOwners.has(n))
    if (!cands.length) return ''
    // 稳定选择：按名字排序取第一个（同一轮里结果可预期，不会随机漂移）
    return cands.sort()[0]
  }

  const buildAsk = (t: GraphTask): string => {
    // ★ 返工反馈：这一项如果上一轮没过，先把原因摆出来（整个工作模式统一走这里）
    let feedbackBlock = ''
    try {
      const fb = deps.readFeedback?.(t.id) ?? []
      if (fb.length) {
        const kindLabel: Record<string, string> = {
          build: '构建/测试失败',
          test: '测试验收打回',
          verify: '验收命令失败',
          retry: '手动重试',
          gate: '决策闸门',
        }
        feedbackBlock =
          `【返工须知：这项工作上一轮没通过，先看这个】\n` +
          fb
            .slice(0, 3)
            .map((f) => `· ${kindLabel[f.kind] || f.kind}：${String(f.detail).slice(0, 900)}`)
            .join('\n') +
          `\n要求：**只修上面这些问题**，不要重写无关部分、不要顺手重构；` +
          `修完在回复里写一句「已修复：<文件>」。\n\n`
        log(`[orchestrator] ${t.id} 带 ${fb.length} 条返工反馈开工`)
      }
    } catch (e) {
      log(`[orchestrator] ${t.id} 读返工反馈失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 100)}`)
    }
    const upstream = t.deps
      .map((d) => {
        // 文件级依赖：文件已经落盘了，就直接告诉下游"前置资料在这里"
        if (d.startsWith('file:')) {
          const f = d.slice(5)
          return fileDelivered(deps.workspace, f) ? `【前置资料已就绪：${f}】` : ''
        }
        const h = deps.handoffOf?.(d) ?? ''
        return h ? `【上游 ${d} 的交接】\n${h}` : ''
      })
      .filter(Boolean)
      .join('\n\n')
    // ★ 契约按任务过滤（2026-11-08）
    //   实测一次成员调用输入 47,981 token，大半是整份契约。
    //   一个任务只碰几个文件，没必要把整本书塞给它。
    const contractForThisTask = filterContractForTask(deps.contract ?? '', t)
    // ★ 不许重构、不许纠结（2026-11-09 实测）
    //   GLM 在任务里花了 3000+ 字权衡"要不要把 Controller/Service 挪进 com.balance 子包"，
    //   而任务根本没让它改目录。规则一句话：任务没让你动的地方，一律不动。
    const noRefactor =
      `\n【不许做的事（违反就是浪费）】\n` +
      `· 不要重构目录、不要改包名、不要"顺手优化"任务没点名的任何文件；\n` +
      `· 文件已存在就**补它缺的部分**，不要重写整个文件、不要搬位置；\n` +
      `· 不要权衡"要不要换个做法"——任务怎么写就怎么做，有冲突就在回复里写一句，不要自己拍板；\n` +
      `· 思考控制在 6 行内：只回答"改哪个文件、改成什么"，不要罗列你排除了哪些方案。\n`
    const deliver = t.deliverable.length
      ? `必须产出这些文件：${t.deliverable.join('、')}`
      : '必须把代码真的写进工作区（这次没指定具体文件名，但一定要落盘产出文件，不接受只写说明、只装依赖、只跑测试）'
    // ★ 测试任务的做法（2026-11-06）
    //
    // 实测事故：测试任务写完测试文件后"不知道干什么"，
    // 在工具循环里来回读源码、反复跑东西，一小时烧掉 147 万输入 token，产出为空。
    // 根因是它没有"先跑命令、只读失败文件"的动作约束，把"调研"当成了主要工作。
    const systemVerifyNote = t.verify
      ? `\n【验收命令由系统执行】\n` +
        `· 交付后系统会执行任务卡上的唯一验收命令：\`${t.verify}\`；\n` +
        `· 不要提前重复执行同一条命令。需要定位问题时，只跑受影响文件或单个用例；\n` +
        `· 源码未变化时的成功完整构建/整套测试会复用系统缓存，不再启动第二次。\n`
      : ''
    const testGuide =
      t.phase === 'test'
        ? `\n【测试任务：只做四步，别想别的】\n` +
          (t.verify
            ? `1) 只准备测试文件、配方和必要检查；完整验收命令由系统在交付后执行，不要提前重复；\n`
            : `1) 跑命令：编译 / 构建 / 探测接口，输出重定向到 tests/last-run.log；\n`) +
          `2) 失败只读相关的那 1 个文件，不要通读源码、不要自己深挖修复；\n` +
          `3) 回复只写两行：` +
          `「结论：通过」或「结论：不通过（哪一项）」 + 「改动：改了哪些文件（没有就写"无"）」；\n` +
          `4) 不要权衡"能不能提改动""三段式还是两行"——按上面写就行，不算违规。\n` +
          `新建测试类、写测试框架、贴日志、解释过程 —— 这些统统**不要做**。\n` +
          // ★ 2026-11-20：实测 kimi 在这里挂了 916 秒 —— 前台起 Spring Boot，
          //   命令不返回，它就一直在"等"，界面看着就是卡死。把"起服务"的规矩写死，
          //   别让它自由发挥（参考 stallguard 的有界失败原则：宁可疑为失败，别无限等）。
          `\n【要起服务做冒烟测试时，照这个来（不要犹豫）】\n` +
          `· **优先直接调用 \`run_smoke\` 工具**：它会替你起服务、等端口、打探针、杀进程、\n` +
          `  写 tests/last-run.json，全程有超时，不会卡住；有它就别自己拼 Start-Sleep 轮询；\n` +
          `· 只有 run_smoke 报"没有配方"时，才按下面自己起：先查端口占用，起服务必须**后台**跑；\n` +
          `· 等就绪最多 60 秒（Start-Sleep 轮询端口即可，这不算违规），超时就判"启动失败"，写进日志收工；\n` +
          `· 探完接口立刻停掉进程（按 PID 杀），不要把它留在后台；\n` +
          `· 单条命令别超过 3 分钟——真需要更久的（大依赖安装）先写日志再分次跑。\n`
        : ''
    return (
      // ★ 返工反馈放在最前面：成员一上来就知道"上次这项工作为什么没过"，
      //   而不是读完整个任务卡才发现有旧账（或者压根不知道）。
      feedbackBlock +
      `【第一步：只处理本任务文件】新文件直接 write；已存在文件先 read 再 edit/write，` +
      `不要先做全仓探索。\n` +
      `${verificationPolicyPrompt()}\n\n` +
      (contractForThisTask ? `${contractForThisTask}\n\n` : '') +
      (deps.projectBrief ? `${deps.projectBrief}\n\n` : '') +
      (upstream ? `${upstream}\n\n` : '') +
      `${t.ask}${systemVerifyNote}${testGuide}\n\n【交付要求】${deliver}；不要只写文档、只装依赖、只跑测试。\n` +
      noRefactor +
      // ★ 汇报格式（2026-11-06）
      //
      // 实测：成员爱写"11 个文件 × 要点"的大表格，每行还塞长句，
      // 在聊天里既排不整齐又占篇幅，用户读起来很累。
      // 固定成四行结构 + 字数上限，既好读也省输出 token。
      // ★ 完成协议（2026-11-07）
      //
      // 实测：Qwen 干完活后用几千字思维反复纠结"该不该调 task_complete""要不要等验收"
      // "看板卡是共享的、前端没完成所以整卡不算完成"……
      // 这些全是**流程歧义**，不是技术问题：提示词里既有"直接回复"又有 MCP 的
      // task_complete / board_update，模型就会在两套协议间来回摇摆。
      // 这里把话说死：调度器负责记账，你只负责干完 + 一行结论。
      // ★ 冲突裁决（2026-11-07）
      //
      // 实测事故：任务卡上写"H2 内置数据库"，而 springboot-backend 技能里写"MySQL 8 + Redis 7"。
      // Qwen 的思维原文：the task says H2 database ... but the skill says MySQL ...
      // Which wins?" —— 它为了裁决这两句话花了几百字。
      // 规则必须显式声明优先级，不能让模型自己猜。
      `【规则冲突时怎么办（不需要犹豫）】\n` +
      `· 本提示词（任务卡） > 技术必读(skill) > 你的习惯：**冲突时以任务卡为准**；\n` +
      `· 数据库默认用内置的（Spring Boot 用 H2，Node 用 better-sqlite3），` +
      `**不要引入 MySQL / Redis**，除非任务卡明确要求；\n` +
      `· 拿不准又没人可问时，选"能跑起来"的那个方案，并在汇报里写一句你选了哪个。\n` +
      // ★ 能力/信息不足时的退出口（2026-11-26）
      //
      // 用户明确要求"靠模型自觉"：不预先给每个 AI 打专长分，让成员按契约自判。
      // 那就必须给一个**可观测的出口** —— 做不了要明说，不能硬写占位交差。
      `【能力/信息不足时（不要硬做）】\n` +
      `· 如果你判断自己无法按契约完成（缺技术栈 / 缺依赖 / 缺权限 / 缺字段定义），` +
      `立刻用 ask_coordinator 说明"卡在哪、需要谁或什么"，然后结束本轮；\n` +
      `· 不要写占位代码、不要写 TODO 空壳、不要假装完成 —— 验收门会判未交付，返工更贵。\n` +
      // ★ 必须用工具写文件（2026-11-07）
      //
      // 实测：Qwen 一次调用生成 8437 个输出 token，把整份代码当正文吐在回复里，
      // 一个文件都没落盘 —— 光生成就 144 秒，而且工作区里什么都没有。
      // 代码必须在工作区里，不在聊天记录里。
      `【必须用工具把代码写进工作区】\n` +
      `· 所有文件都用 write 工具写到工作区，**绝不要把代码贴在回复里**；\n` +
      `· 回复里**禁止出现代码块**（三个反引号）；需要提命令就用行内反引号写一行；\n` +
      `· 贴了代码块 = 这一轮判定为没有交付，会被打回重做（白干一遍，还多花一份钱）；\n` +
      `· 回复只允许三段式（≤200 字），不放代码、不放 diff、不放文件全文。\n` +
      // ★ 改已存在文件前先读（2026-11-27，抄 DSH 的 fs-fs-observation-policy）
      //
      // 多个成员共用同一个工作区：以前"读到旧内容 → 写回去"会把别人这期间的改动静默覆盖。
      // DSH 的文件观察策略要求 write/edit 之前先 read，并在文件被改过时拒绝写入。
      // 这条规则必须写进契约，否则成员第一次覆盖已存在文件就会拿到一个它不认识的错误。
      `【改已存在的文件前先读（工具会拒绝未读覆写）】\n` +
      `· 新建文件直接 write；覆盖/修改**已存在**的文件，先 read 一遍再 write / edit；\n` +
      `· 没读就写会返回 "file has not been read — read the file, then retry"，照着做即可，不算失败；\n` +
      `· 读完又被别人改过会返回 "changed since it was read" —— **重新 read 一遍再写**，` +
      `不要硬覆盖，更不要删了重写；\n` +
      `· 一次 read 可以覆盖同一批文件：先把要改的都读了，再连续写。\n` +
      `【完成协议（照做，不要讨论）】\n` +
      `· 干完直接给最终回复即可 —— **不要调用 task_complete / task_progress / board_claim / board_update**；\n` +
      `  看板与账本由调度器维护，你的最终回复就是交付凭证。\n` +
      `· 不要问"我该不该汇报""要不要等验收""这张卡算不算完成" —— 没有人会回答，按上面做就行。\n` +
      `· 需要跟别的成员说话才用 mail_send；除此之外不要碰协作工具。\n` +
      `【汇报格式（必须照这个结构，不要用表格、不要贴代码）】\n` +
      `✅ 完成：一句话（最多 3 条，用顿号隔开）\n` +
      // 产物只列路径，不做 Markdown 链接（2026-11-07）
      //
      // 我先按 DSH 的写法改成了 [文件名](相对路径)，用户反问"我要这个链接干什么" ——
      // 说得对：链接唯一的用处是"点开文件"，而我们既没做点击打开，
      // 又因为它会把窗口导航到相对 URL 差点白屏。
      // 结论：路径而已，用反引号包一下最省事、最安全、还少占 token。
      `📄 产物：N 个文件，只写路径，用反引号包起来 —— ` +
      `例：\`backend/pom.xml\`、\`frontend/src/App.vue\`\n` +
      `⚠️ 待确认：一句话；没有就写"无"\n` +
      `全文不超过 200 字。不要写"阶段报告"标题，不要复述需求。\n` +
      // ★ 工具效率（2026-11-07）
      //
      // 实测：成员平均 100 秒以上才产出第一段内容，其中大量时间花在
      // "读一个文件 → 想一下 → 再读一个" 这种小步往返上。
      // 这里把动作节奏写死：一轮里把该做的批量做完。
      `【工具效率（必须遵守）】\n` +
      `· 写文件：同一轮里把要写的文件**连续写完**，不要写一个就停下来重新思考；\n` +
      // ★ 改掉"一次最多读 3 个"（2026-11-07）
      //
      // 用户质疑得对：限死 3 个反而逼出更多轮往返。
      // DSH 的做法是**一步之内并行发多个调用**：
      //   agent-loop 的 DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10
      //   tool-executor-native 的 maxParallel 默认 10
      // 也就是"同样的步数，一次读 10 个"，而不是"每步只读 1~3 个、读 4 步"。
      `· 读文件：先 glob / grep 定位，再把**需要的一次并行读完**（同一轮发多个 read，最多 10 个）；` +
      `**互不依赖的调用可以在同一条消息里并行发**（多个 read / glob+grep / read+pwsh 一起发），` +
      `不要一次只发一个、等它回来再发下一个；` +
      `**已经读过的不要再读**；不要为了"稳"一次只读一个来回问；\n` +
      `· 跑定向检查：能在一条命令里串起来就串起来（例如 node --check 文件 && 单文件测试），不要拆成多次；完整构建由系统最终执行；\n` +
      `· 不要在思维里复述文件内容或命令输出，直接给结论和下一步；\n` +
      `· 目标：**简单任务 3~6 次工具调用**；要写的文件多就正常写完，` +
      `**不要为了凑次数把多个文件硬塞进一次调用**；只有反复读同一批文件却没进展才叫打转。\n` +
      // ★ 长命令必须后台 / 带超时（2026-11-26，抄 DSH 的 pwsh 后台 job）
      //
      // 实测事故：GLM 在任务里同步等 `mvn package`，命令三分钟不返回，界面三分钟没有一行字，
      // 用户看到的就是"卡死"。DSH 的 pwsh 本来就支持 run_in_background / timeoutMs，
      // 超时还会自动转成后台 job —— 只是我们以前没在契约里要求用。
      `【长命令：不许同步干等（看起来就是卡死）】\n` +
      `· 预计超过 60 秒的命令（mvn / gradle / npm·pnpm build / dotnet build / pip install / pytest / 起服务）` +
      `→ 调 pwsh 时带 \`run_in_background: true\`，拿到 jobId 立刻返回，接着干别的；\n` +
      `· 要它的结果就用 \`job_output\`（需要等它跑完时带 \`wait: true\`，一次等到结束，**不要** sleep 轮询）；\n` +
      `· 普通命令也带 \`timeoutMs: 120000\`：真超时它会自动转后台 job，不会把这一轮卡住；\n` +
      `· 交付前把还在跑的 job 收干净：\`job_output\` 取结果，或 \`job_kill\` 掉，不要留后台进程；\n` +
      `· 前台只跑 60 秒内的命令（read/glob/grep、git status、单个测试）。\n` +
      // ★ 思考纪律（2026-11-07）
      //
      // 实测：Qwen 的思维里反复推翻自己（"Wait: ADMIN_BCRYPT — 我之前用的哈希…"），
      // 同一件事想三遍，还凭记忆写死了一个属于 "password" 的 bcrypt 哈希，
      // 会导致 admin123 登录不上。这两类都要在提示词里堵死。
      // ★ 消除"规则打架"（2026-11-07）
      //   实测 deepseek 在思考里纠结："任务说只写文件不要探索，但要对齐字段得读契约"。
      //   两条都对，缺的是边界。这里把边界写死。
      // ★ 收尾不许反复思考（2026-11-07）
      //   实测：文件写完后模型还在想"要不要再检查一遍""要不要跑测试""算不算完成"，
      //   白白多花几十秒和几千 token。这里把收尾动作写死成一个固定序列。
      // ★ 遇到契约没写清的地方：用最简方案，写进汇报，不要反复权衡（2026-11-08）
      `【契约没写清时怎么办】\n` +
      `· 选**最简单、改动最小**的做法，直接做，不要比较两三种方案的优劣；\n` +
      `· 在那个文件的注释里写一句"契约未定义，暂按 X 处理"，并在最终汇报里列出来；\n` +
      `· 典型的未定义点：敏感字段（apiKey/password）更新时传空算不算修改、分页默认值、时区。\n\n` +
      `【收尾动作（写完立刻做，不要想）】\n` +
      `1. 最后一个文件写完 → **立刻**调用 \`task_complete\`，参数里写一句结论 + 产物路径；\n` +
      `2. 不要再读一遍自己刚写的文件、不要自检、不要跑测试、不要总结成段落；\n` +
      `3. 验收命令跑不起来（环境缺依赖/命令不存在）时，照样调 \`task_complete\`，` +
      `   在结论里注明"未能本地验证：<原因>"，**不要**为了验证反复尝试；\n` +
      `4. task_complete 之后这一轮就结束了，不用再输出任何东西。\n\n` +
      // ★ 写文件的路径必须完整（2026-11-08）
      //   实测事故：工作区里出现了名为 `p`、`D` 的 0 字节文件 ——
      //   模型把 `backend/pom.xml` 的路径截断了，工具就照着写了个名为 p 的文件。
      `【写文件的路径规则】\n` +
      `· path 必须是**完整相对路径**并且带扩展名，例如 \`backend/src/main/java/com/x/App.java\`；\n` +
      `· 禁止传目录名、禁止传单个字母、禁止省略扩展名 —— 那样会生成垃圾文件；\n` +
      `· 写完如果发现工作区里有你没打算创建的文件（名字只有一个字母之类），说明路径截断了，` +
      `  用 delete/rm 删掉再重写。\n\n` +
      `【允许的读 vs 禁止的探索】\n` +
      `· **契约正文已经在本消息里**（系统从计划文档读出来注入的），不要再 read PLAN.md / API.md / \n` +
      `  TASKS.md —— 内容你已经有了，读一遍等于重复付费。\n` +
      `· **允许**：read 你要改的文件，以及契约里提到但没给正文的具体代码文件（如 ErrorCode.java）；\n` +
      `  这是一种"对齐字段"的必要成本，不是探索，不要为此纠结。\n` +
      `· **禁止**：反复 glob / grep 找文件、为了确认存在性去 ls、把读过的文件再读一遍。\n` +
      `· 文件已存在且内容完整时**不要重写**：直接调 task_complete 汇报路径，说明"已存在、无需改动"。\n\n` +
      `【思考纪律】\n` +
      `· 思维控制在 20 行内，且**只写这三件事**：\n` +
      `    ① 这次要新建/修改哪几个文件（列文件名）；\n` +
      `    ② 每个文件的关键实现点（一句话，不要贴代码）；\n` +
      `    ③ 第一件事先做什么。\n` +
      `  除此之外一律不要想：不要推演完整实现、不要在思考里写代码、不要复述任务原文、` +
      `不要反复确认需求、不要评估工作量。想完立刻调工具。\n` +
      `· 只写「判断 → 决定 → 下一步」，不写散文；\n` +
      `· 已经定下的事**不要再推翻重议**；发现要改就直接改代码，不要反复自我说服；\n` +
      `· **不要凭记忆写常量**（bcrypt 哈希 / 密钥 / 版本号）：要么从文件读，要么让代码生成，\n` +
      `  例如管理员密码就用 \`new BCryptPasswordEncoder().encode("admin123")\` 在启动时生成并打印，\n` +
      `  绝不要硬编码一段"我记得是对的"哈希。\n` +
      `【成本约束】思维链只写你的判断和下一步计划，不要把读到的文件正文、package.json、配置项原样抄进思维链 —— ` +
      `推理 token 按输出计费（推理模型最贵的一档），复述文件内容会让这一轮的账单翻几倍，收益却为零。` +
      `需要确认文件内容就用工具读，读完直接动手改。` +
      // ★ CLI-first 交付收口（AT_CLI_TEAM=1）：成员 CLI 拿不到 task_complete，只认文件。
      (process.env.AT_CLI_TEAM === '1'
        ? `\n\n【CLI 交付收口（必做）】\n` +
          `· 完成后必须把结果写进 \`.agentteams/team/outbox/${t.id}.json\`，` +
          `格式：{"taskId":"${t.id}","status":"done","summary":"一句话","files":["相对路径…"],` +
          `"handoff":"给下游的交接说明","questions":[],"verify":"你自己跑过的命令"}；status 只能是 done / blocked / question。\n` +
          `· 每个交付文件都要列进 files 且真的写进工作区，否则验收判「没交付」。\n`
        : '')
    )
  }

  const execOne = async (t: GraphTask): Promise<void> => {
    running.add(t.id)
    runningOwners.add(t.owner)
    // 同理：onTaskStart 会写工单，失败不能拖垮这一轮
    try {
      deps.onTaskStart?.(t)
    } catch (e) {
      log(`[orchestrator] ${t.id} 开始回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
    // ★ CLI-first 文件邮箱派单（AT_CLI_TEAM=1）：把任务卡写进 .agentteams/team/tasks/<id>.json，
    //   再给成员收件箱发一条 task 通知。CLI 只认文件，不认 DSH 工具（设计 §4 / §5.2）。
    if (process.env.AT_CLI_TEAM === '1') {
      try {
        writeTask(deps.workspace, {
          taskId: t.id,
          owner: t.owner,
          role: t.role ?? '',
          ask: t.ask,
          deliverable: t.deliverable ?? [],
          deps: t.deps ?? [],
          verify: t.verify ?? '',
          phase: t.phase ?? 'dev',
          attempt: 0,
          createdAt: new Date().toISOString(),
        })
        appendInbox(deps.workspace, t.owner, {
          from: 'deepseek', to: t.owner, taskId: t.id, type: 'task', body: t.ask,
        })
      } catch (e) {
        log(`[orchestrator] ${t.id} 文件邮箱派单失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
    const started = Date.now()
    let attempt = 0
    // 尝试上限与退避（照 CrewVela）：默认 3 次、基数 5 秒
    const maxAttempts = Math.max(1, Math.min(5, Math.round(Number(deps.maxAttempts ?? 3) || 3)))
    const retryBackoffSeconds = Math.max(0, Math.min(3600, Number(deps.retryBackoffSeconds ?? 5) || 0))
    // 心跳：每次尝试开始立刻续一次，然后每 15 秒续一次（租约 120 秒由服务端算）
    let heartbeat: ReturnType<typeof setInterval> | null = null
    const stopHeartbeat = (): void => {
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = null
      }
    }
    const startHeartbeat = (n: number): void => {
      stopHeartbeat()
      const beat = (): void => {
        try {
          deps.onTaskHeartbeat?.(t, n)
        } catch {
          /* 心跳失败不打断执行 */
        }
      }
      beat()
      heartbeat = setInterval(beat, 15_000)
      if (typeof heartbeat.unref === 'function') heartbeat.unref()
    }
    let last: TaskOutcome | null = null
    // ★ 协作熔断（P0-1）：本任务已被熔断 → 跳出重试循环，交回负责人
    let circuitBroken = false
    // 测试关卡打回的报告：下一轮提示要带上它，否则开发根本不知道要改什么
    let testFeedback = ''
    // ★ 验收命令的失败证据（P0，2026-11-13）：带命令 + 输出尾部让成员返工一次
    let verifyFeedback = ''
    // 契约字段/路径不一致的返工证据
    let contractFeedback = ''
    // 上一轮的产物是否齐全（决定第二次要不要再调模型）
    let lastFilesOk = false
    // 上一轮模型的正文（第二轮只复验时保留，别把正文弄丢）
    let lastText = ''
    // 本轮测试关卡是否通过（每轮开始重置）
    let gatePassed = true
    // ★ 隔离工作区（2026-11-04）：整个任务（含两轮尝试）共用一个，
    //   跑完统一收割 —— 中途收割会让第二次尝试读到自己的半成品。
    let iso: ReturnType<NonNullable<OrchestratorDeps['isolate']>> = undefined
    let isoBroken = false
    // 最近一次收割的结果（进 TaskOutcome，让用户看到"合并了什么"）
    let lastHarvest: { summary: string; conflicts: string[]; changes?: TaskFileChange[] } | null = null
    let taskPreflight = ''
    // ★ dispatch 栅栏：这一次尝试的编号 + 上一次的（用于血缘）
    let dispatchId = ''
    let lastDispatchId = ''
    let retryOfDispatchId = ''
    // ★ 任务级 git worktree（Orca 对齐 R2，2026-12-06）：整个任务共用一个，
    //   验收在树内做；任务过了自己的门才合并回主工作区（见下面的 merge 段）。
    //   起不来（非 git 工作区 / 磁盘满）就降级为主工作区 —— 隔离是加分项，不是前提。
    let wt: TaskWorktree | null = null
    let wtBroken = false
    /** 任务实际干活 / 验收的目录：有 worktree 就是它，否则主工作区 */
    let taskWs = deps.workspace
    if (deps.worktree && !wtBroken) {
      try {
        wt = (await deps.worktree(t)) ?? null
        if (wt) {
          taskWs = wt.dir
          t.worktree = { path: wt.path ?? wt.dir, branch: wt.branch ?? '', baseRef: wt.baseRef ?? '' }
          log(`[orchestrator] ${t.id} 任务 worktree：${wt.dir}`)
        }
      } catch (e) {
        wtBroken = true
        wt = null
        log(`[orchestrator] ${t.id} worktree 准备失败，改在主工作区跑：${String((e as Error)?.message ?? e).slice(0, 160)}`)
      }
    }
    // ★ 变更探针（2026-11-27）：整个任务（含两次尝试）共用一个基线 ——
    //   第 2 次尝试如果重新拍基线，"第一次改的东西"就会被判成没动。
    let probe: ChangeProbe | null = null
    if (deps.makeProbe) {
      try {
        probe = deps.makeProbe(t, taskWs)
      } catch (e) {
        log(`[orchestrator] ${t.id} 变更探针准备失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }

    try {
    while (attempt < maxAttempts) {
      attempt += 1
      // ★ 2026-11-21 dispatch 栅栏：每次尝试有自己的编号，完成权只属于它
      dispatchId = makeDispatchId(t.id, attempt)
      if (attempt > 1 && lastDispatchId) retryOfDispatchId = lastDispatchId
      lastDispatchId = dispatchId
      try {
        deps.onTaskAttempt?.(t, attempt, dispatchId)
      } catch (e) {
        log(`[orchestrator] ${t.id} attempt 检查点失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      // ★ CLI-first 返工记账（AT_CLI_TEAM=1）：第二次起把 attempt +1（设计 §4「返工时追加 attempt」）。
      if (process.env.AT_CLI_TEAM === '1' && attempt > 1) {
        try {
          bumpAttempt(deps.workspace, t.id)
        } catch (e) {
          log(`[orchestrator] ${t.id} 返工 attempt 记账失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      startHeartbeat(attempt)
      // ★ 取消检查（2026-11-05）：用户点过「终止」就不再往下走了。
      //   特别是第 2 次尝试 —— 那会**再调一次模型**，
      //   用户以为停了，后台却还在烧钱。
      if (cancelled()) {
        log(`[orchestrator] ${t.id} 已被终止，不再重试`)
        break
      }
      if (attempt === 1 && deps.beforeTask) {
        try {
          taskPreflight = String((await deps.beforeTask(t)) ?? '')
        } catch (e) {
          log(`[orchestrator] ${t.id} 开工预检失败（继续执行）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
        if (cancelled()) {
          log(`[orchestrator] ${t.id} 在开工预检时被终止`)
          break
        }
      }
      gatePassed = true
      // ★ 第二次尝试是不是要重新调模型，取决于**第一次到底缺什么**：
      //   · 产物没写出来 → 必须让模型再写一遍
      //   · 产物写齐了、验收命令真跑失败了 → 带着报错让模型修一次（不是白重跑命令）
      //   · 验收命令跑不起来（环境问题）→ 不返工、也不重复调模型
      //   · ★ 测试关卡打回（2026-11-20）→ 必须让模型按测试报告返工，不能只是重跑一遍测试
      const needsModelCallInit =
        attempt === 1 ||
        !lastFilesOk ||
        Boolean(contractFeedback) ||
        Boolean(verifyFeedback) ||
        Boolean(testFeedback)
      let needsModelCall = needsModelCallInit
      const taskPreflightPrefix = taskPreflight ? `${taskPreflight}\n\n` : ''
      let narrow = !needsModelCall
        ? '' // 不调模型
        : attempt > 1
          ? testFeedback
            ? taskPreflightPrefix +
              `（测试人员验收未通过：请按下述测试报告返工后重新交付）\n${testFeedback}\n\n` +
              `只修测试报告里提到的问题，不要重写无关部分。\n\n${t.ask}`
            : contractFeedback
              ? taskPreflightPrefix +
                `（机器契约测试未通过：请只修契约不一致处，并在交付前重新检查）\n${contractFeedback}\n\n${t.ask}`
              : verifyFeedback
              ? taskPreflightPrefix +
                `${verifyFeedback}\n\n只修让这条命令失败的地方，不要重写无关部分。\n\n${t.ask}`
              : taskPreflightPrefix +
                `（上一轮没有产出合格的交付物，这次只做一件事）\n` +
                `只写文件：${t.deliverable.join('、') || '把代码写进工作区'}，不要探索、不要装依赖、不要起服务。\n\n${t.ask}`
          : taskPreflightPrefix + buildAsk(t)
      // ★ CLI-first 问答重启（AT_CLI_TEAM=1）：负责人回答后，答案前置进重试提示（设计 §7.4）。
      if (process.env.AT_CLI_TEAM === '1' && attempt > 1 && needsModelCall) {
        try {
          const answer = readAnswerFor(deps.workspace, t.owner, t.id)
          if (answer) {
            narrow = `【负责人回答】${answer}\n\n${narrow}`
            log(`[orchestrator] ${t.id} 带负责人回答重启`)
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 读负责人回答失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      // ★ 准备隔离工作区（2026-11-04；2026-12-06 起 worktree 优先）
      //   worktree 模式：成员在树里写、验收也在树里做，任务完成才合并。
      //   影子模式（旧路径）：成员在副本里写，跑完收割回主目录（验收前）。
      //   起不来就退回主目录 —— 隔离是加分项，不是前提。
      let workDir = taskWs
      if (!wt && iso) {
        workDir = iso.dir
      } else if (!wt && deps.isolate && !isoBroken) {
        try {
          iso = deps.isolate(t)
          if (iso) {
            workDir = iso.dir
            log(`[orchestrator] ${t.id} 隔离工作区：${iso.dir}`)
          }
        } catch (e) {
          isoBroken = true
          log(
            `[orchestrator] ${t.id} 隔离工作区准备失败，改在主目录跑：${String((e as Error)?.message ?? e).slice(0, 120)}`,
          )
        }
      }
      // 变更探针已经在任务开始时拍好基线（见上面 `probe`）：
      // 验收门 / 重派门都在这一份基线上比，不再有"深度 4 的 mtime 快照"。
      let text = lastText
      // ★ actualOwner 只在**真的换了人**时才填：
      //   没换人就保持 undefined，调用方一看就知道"这活是原负责人干的"。
      let actualOwner: string | undefined
      let failoverNote = ''
      // ★ 2026-11-20：测试任务不再靠模型"自己起服务 / 自己轮询端口" —— 那正是卡死的根源
      //   （实测 kimi 一次调用挂满 916 秒：前台跑 mvn spring-boot:run，命令不返回）。
      //   只要能从项目里认出栈/读到配方，就由系统跑有界 runner（runSmoke），
      //   并且**跳过模型调用**：测试变成确定性的，不可能再卡。
      //   认不出栈时才退回 AI 测试员。想强制走 AI：AT_TEST_MODE=ai。
      let smokeResult: SmokeResult | null = null
      const reviewOnlyTask =
        t.deliverable.length > 0 &&
        t.deliverable.every((file) => /\.md$/i.test(file)) &&
        /(?:review|审查|核对|评审|代码检查)/i.test(`${t.ask}\n${t.deliverable.join('\n')}`)
      // Review 文档任务不能拿“项目能启动”代替“代码被审查”：
      // 8080 被占用时系统 runner 会失败，却根本没有调用负责 Review 的模型。
      if (t.phase === 'test' && !reviewOnlyTask && process.env.AT_TEST_MODE !== 'ai') {
        try {
          const info = recipeInfo(taskWs)
          if (info.port > 0) {
            log(`[orchestrator] ${t.id} 测试走系统 runner（${info.stack} · 端口 ${info.port} · ${info.probes} 个探针）`)
            smokeResult = await runSmoke(taskWs)
            if (needsModelCall) {
              text = renderSmokeVerdict(smokeResult)
              needsModelCall = false
            }
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 系统测试 runner 异常，改走 AI 测试员：${String((e as Error)?.message ?? e).slice(0, 160)}`)
        }
      }
      if (needsModelCall) {
        text = ''
        try {
          // ★ 把"当前正忙的成员"传给服务端：网关故障要换人顶上时，
          //   替补不能挑到正在跑别的任务的成员
          //   （同一个成员并发调会把 inproc 引擎踢掉重启，这一轮直接白跑）。
          const res = await deps.call(
            t.owner,
            narrow,
            false,
            [...runningOwners],
            workDir,
            t.id,
            stepBudgetForDeliverables(
              t.deliverable.length,
              Number(process.env.AT_MAX_STEPS ?? 18),
              32,
              t.phase === 'test' ? 'test' : 'dev',
            ),
            dispatchId,
          )
          text = String(res.text ?? '')
          if (res.actualOwner && res.actualOwner !== t.owner) {
            actualOwner = res.actualOwner
            failoverNote = res.failoverNote ?? ''
            log(`[orchestrator] ${t.id} ${t.owner} 网关故障，改派 ${actualOwner} 接手`)
          }
        } catch (e) {
          text = `调用失败：${String((e as Error)?.message ?? e).slice(0, 200)}`
        }
      }

      // ★ 收割：把产出合回主目录（2026-11-04）
      //
      //   ★ 收割必须发生在**验收之前**：
      //     验收门查的是主工作区（deps.workspace）里的文件。
      //     不先收割的话，成员在影子目录里把文件写好了，
      //     验收却发现主目录里什么都没有 → 判"没产出" → 白跑一轮。
      //
      //   冲突不自动覆盖：主目录被人动过的地方保留主目录版本，
      //   影子另存 `<file>.conflict-<成员>`（worktree.ts 的 harvest 负责）。
      if (iso && needsModelCall) {
        try {
          const h = iso.harvest(t.owner)
          lastHarvest = { summary: h.summary, conflicts: h.conflicts, changes: h.changes }
          if (h.conflicts.length) {
            log(`[orchestrator] ${t.id} 收割有冲突（保留主目录版本）：${h.conflicts.join('、')}`)
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 收割失败（保留主目录现状）：${String((e as Error)?.message ?? e).slice(0, 140)}`)
        }
      }

      // 验收门：文件存在
      const files = t.deliverable.filter((f) => fileDelivered(taskWs, f))
      let filesOk: boolean
      let touched = -1
      if (t.deliverable.length) {
        filesOk = files.length === t.deliverable.length
      } else {
        // 没有指定交付物时，零产出**不算通过**。
        // 以前这里是 `t.deliverable.length === 0 ? true : ...` —— 验收门直接空转，
        // 成员写个占位页面就"通过"了，真正的实现没人做。
        //
        // ★ 2026-11-27：证据优先级 = 任务级写账本（工具写的）→ 变更探针（git / 哈希清单）。
        //   账本按文件记录，不递归扫；探针不再有固定深度，Java 的
        //   backend/src/main/java/com/x/Foo.java 这种深路径也能看到。
        const writes = readWrites(t.id)
        const changed = writes.length ? writes : await probeChanged(probe)
        touched = changed.length
        filesOk = touched > 0
      }
      // ★ 2026-11-20：系统 runner 已经给出结论的测试任务，不再拿"交付物清单是否齐全"卡它
      //   （测试任务常要求 tests/last-run.log + docs/report.md，报告不一定写，
      //    否则明明测过了还判"没产出"）
      if (smokeResult) filesOk = true
      // ── 每任务验收（P0，2026-11-13）──────────────────────────────
      //
      // 任务卡上的 verify_cmd 由**系统执行**，不是成员自述"我跑过了"。
      // 三种结果要分开，否则又会回到"一条命令失败连坐整条依赖链"：
      //   ① 跑通 → verified=true
      //   ② 命令不存在 / 被环境拦截 → "验不了"：产物已落盘，不返工、不阻断下游
      //   ③ 真的编译/测试失败 → 带着命令与输出尾部返工一次；第二次仍失败就如实记"未通过"
      //
      // 测试任务例外：它的证据是 tests/last-run.log（测试员自己跑命令并重定向），
      // 再让系统跑一遍 verify 等于同一件事付两次钱。
      let verifyUnknown = false
      let verifyOutput = ''
      let verifyRan = false
      let verifyOk = false
      const verifyCmd = String(t.verify ?? '').trim()
      if (t.phase === 'test') {
        // ★ 验收步骤带显式命令：系统直接执行，不再派模型（2026-11-26）
        //   "起后端/登录/POST/期望 200"这类任务如果已经写成 verify_cmd，
        //   跑命令比叫一个 AI 去手工起服务快且确定；
        //   没有命令时才走 runSmoke / 测试员兜底。
        if (verifyCmd) {
          try {
            const vr = await runVerifyCommand(
              deps.workspace,
              verifyCmd,
              Number(process.env.AT_TASK_VERIFY_TIMEOUT_MS ?? 5 * 60 * 1000),
            )
            verifyRan = true
            verifyOk = vr.ok
            verifyOutput =
              `$ ${verifyCmd} → exit ${vr.code}${vr.timedOut ? '（超时）' : ''}` +
              (vr.tail ? `\n${vr.tail}` : '')
            if (!vr.ok && (vr.missing || vr.environmental || vr.timedOut)) verifyUnknown = true
            log(`[orchestrator] ${t.id} 验收命令 ${vr.ok ? 'ok' : 'fail'}：${verifyCmd}`)
          } catch (e) {
            verifyUnknown = true
            verifyOutput = `验收命令执行异常：${String((e as Error)?.message ?? e).slice(0, 300)}`
          }
        } else {
        // ★ 测试任务必须真的跑了命令（2026-11-09）
        //   实测：测试员（GLM）只写了 playwright 测试文件，没跑 npx playwright test 就 task_complete。
        //   提示词里说了"要跑"它也不跑，所以这里做系统侧硬校验：
        //   测试任务必须留下 tests/last-run.log（testGuide 第 5 条要求把命令输出重定向进去）。
        //   文件不存在或为空 → 判"未验证"，不能算通过。
        const runLog = join(taskWs, 'tests', 'last-run.log')
        // ★ 2026-11-20：测试任务改成"系统自己跑一遍通用验收"，不再只检查它留下的日志。
        //   以前只 stat 一下 last-run.log 非空就算过 —— 成员跑没跑对、跑没跑完，系统不知道。
        //   现在调 smoke.ts 的有界 runner（起服务→等端口 60s→探针→杀进程），
        //   结论由系统给；没有配方/认不出栈时退回原来的"看日志"逻辑。
        let smokeDone = false
        try {
          const smoke = smokeResult ?? (await runSmoke(taskWs))
          if (smoke.error && /没有可用的测试配方/.test(smoke.error)) {
            smokeDone = false
          } else {
            smokeDone = true
            verifyRan = true
            verifyOk = smoke.ok === true
            const head = `功能验收：${smoke.ok ? '通过' : '不通过'}（${smoke.stack} · 端口 ${smoke.port} · ${Math.round(smoke.ms / 100) / 10}s）`
            const probes = smoke.probes.map(
              (p) => `${p.ok ? '✓' : '✗'} ${p.method} ${p.path} → ${p.status}（期望 ${p.expect}）${p.detail ? ` ${String(p.detail).slice(0, 120)}` : ''}`,
            )
            verifyOutput = [head, smoke.error ? `原因：${smoke.error}` : '', ...probes, `报告：${smoke.reportPath}`]
              .filter(Boolean)
              .join('\n')
            if (!smoke.ok) verifyUnknown = false
            log(`[orchestrator] ${t.id} 功能验收 ${smoke.ok ? 'ok' : 'fail'}（${smoke.stack} ${smoke.port}）`)
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 验收 runner 异常：${String((e as Error)?.message ?? e).slice(0, 160)}`)
        }
        if (!smokeDone) {
          try {
            const st = statSync(runLog)
            if (st.size > 0) {
              verifyOutput = `tests/last-run.log 存在（${st.size} 字节）`
            } else {
              verifyUnknown = true
              verifyOutput = '测试任务没有留下 tests/last-run.log（未真的跑测试）'
            }
          } catch {
            verifyUnknown = true
            verifyOutput = '测试任务没有运行任何测试（缺 tests/last-run.log）'
          }
        }
        }
      } else if (filesOk && verifyCmd) {
        try {
          const vr = await runVerifyCommand(
            deps.workspace,
            verifyCmd,
            Number(process.env.AT_TASK_VERIFY_TIMEOUT_MS ?? 5 * 60 * 1000),
          )
          verifyRan = true
          verifyOk = vr.ok
          verifyOutput =
            `$ ${verifyCmd} → exit ${vr.code}${vr.timedOut ? '（超时）' : ''}` +
            (vr.tail ? `\n${vr.tail}` : '')
          if (!vr.ok && (vr.missing || vr.environmental || vr.timedOut)) {
            // 环境问题：代码可能本来就是对的，别让开发白改一遍
            verifyUnknown = true
            verifyOutput =
              `（验收命令没跑起来：${vr.missing ? '命令不存在，依赖没装' : '被环境拦截'}）\n` + verifyOutput
          }
          log(
            `[orchestrator] ${t.id} 验收 ${vr.ok ? 'ok' : vr.missing || vr.environmental ? '无法判定' : 'fail'}：${verifyCmd}`,
          )
        } catch (e) {
          verifyUnknown = true
          verifyOutput = `验收命令执行异常：${String((e as Error)?.message ?? e).slice(0, 300)}`
        }
      } else if (filesOk && !verifyCmd && t.phase !== 'test' && !deps.skipSmoke) {
        // ★ 2026-11-22：开发任务没写 verify 时，由系统跑一次「起服务 + 打探针」。
        //
        //   以前条件只有 `filesOk && verifyCmd` —— 计划里 verify 留空（模型偷懒时很常见）
        //   就整个验收阶段跳过，任务凭"文件写出来了"直接过。
        //   成员于是养成了"写完就交"的习惯，用户拿到的是没跑过的代码。
        //
        //   现在补一条：verify 缺失 → 用 smoke.ts 的有界 runner 验一次
        //   （skipBuild=true：构建交给实现方，这里只回答"能不能起来、接口通不通"）。
        //
        //   判失败要谨慎：端口被占用 / 依赖没装 都长得像"起不来"，
        //   所以这里只把**明确跑通**记成 ok，其余记 verifyUnknown（不算代码错，
        //   但会在报告里如实写出来，负责人和用户都看得到）。
        let smokeRan = false
        try {
          const sm = await runSmoke(taskWs, { skipBuild: true })
          if (!sm.error || !/没有可用的测试配方/.test(sm.error)) {
            smokeRan = true
            verifyRan = true
            verifyOk = sm.ok === true
            const head = `系统验收（无 verify 命令，跑起服务 + 探针）：${sm.ok ? '通过' : '未通过'}（${sm.stack} · 端口 ${sm.port} · ${Math.round(sm.ms / 100) / 10}s）`
            const probes = sm.probes.map(
              (p) => `${p.ok ? '✓' : '✗'} ${p.method} ${p.path} → ${p.status}（期望 ${p.expect}）`,
            )
            verifyOutput = [head, sm.error ? `原因：${sm.error}` : '', ...probes, `报告：${sm.reportPath}`]
              .filter(Boolean)
              .join('\n')
            // ★ 只有"端口被占用"算环境噪声；超时 / 启动报错都算真失败（要让开发返工）。
            //   2026-11-22 单测：服务 60 秒没起监听时，旧的 !sm.ok && !占用 会判成
            //   verifyUnknown=true —— 等于"起不来也算无法判定"，开发永远不用修。
            const envNoise = Boolean(sm.error && /占用|in use|EADDRINUSE/i.test(sm.error))
            verifyUnknown = envNoise
            log(`[orchestrator] ${t.id} 系统验收 ${sm.ok ? 'ok' : envNoise ? 'unknown（端口占用）' : 'fail'}（${sm.stack} ${sm.port}）`)
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 系统验收异常：${String((e as Error)?.message ?? e).slice(0, 160)}`)
        }
        if (!smokeRan) {
          log(`[orchestrator] ${t.id} 没有 verify 命令，也没有可用的测试配方 —— 这次只验了「文件写出来了」`)
          verifyUnknown = true
          verifyOutput = '这次没有可执行的验收（计划里没写 verify，项目也认不出可启动的栈）'
        }
      } else if (filesOk && !verifyCmd && t.phase !== 'test' && deps.skipSmoke) {
        // 快速通道主动跳过冒烟时，不能把"没有验收动作"默认当成已验证。
        verifyUnknown = true
        verifyOutput = '快速通道没有提供可执行的验收命令，且已跳过功能冒烟；只能判定为已修改、待验证。'
      }

      // ── 机器契约测试：文件存在不等于字段/接口一致 ─────────────────
      let contractPassed = true
      let contractReport = ''
      if (filesOk && t.phase !== 'test' && deps.contractGate) {
        try {
          const contractResult = await deps.contractGate(t)
          contractPassed = contractResult.pass !== false
          contractReport = String(contractResult.report ?? '')
          if (!contractPassed) {
            gatePassed = false
            contractFeedback = contractReport || '契约检查未通过（未提供详情）'
            log(`[orchestrator] ${t.id} 契约测试未通过`)
          } else {
            contractFeedback = ''
          }
        } catch (e) {
          contractPassed = false
          contractReport = `契约测试执行异常：${String((e as Error)?.message ?? e).slice(0, 300)}`
          gatePassed = false
          contractFeedback = contractReport
          log(`[orchestrator] ${t.id} 契约测试异常：${contractReport.slice(0, 160)}`)
        }
        if (contractReport) {
          verifyOutput = [verifyOutput, contractReport].filter(Boolean).join('\n')
        }
      }

      // 交付成立的判据：产物写出来了，并且契约测试没有打回。
      // verified 才代表目标验收（命令 / smoke）也真的通过。
      //
      // ★ 2026-11-22：三种走法分开算，别让"没写 verify"凭空算通过。
      //   · 测试任务：verifyUnknown 为假就算验过（系统/测试员给过结论）
      //   · 有 verify 命令：看命令是不是 0（原来的行为）
      //   · 无 verify 命令但系统跑了 smoke：看 smoke 结论
      //     —— 以前这里落到 `!verifyUnknown`，而 smoke 失败只置 verifyUnknown=false
      //        于是「服务根本起不来」被判成 verified=true（单测抓到的）。
      //   · 两种都没有（认不出栈）：verifyUnknown=true，不算验过
      const taskOk = filesOk && contractPassed
      const verified = taskOk
        ? t.phase === 'test'
          ? !verifyUnknown
          : verifyCmd
            ? verifyOk
            : verifyRan
              ? verifyOk
              : !verifyUnknown
        : false

      last = {
        id: t.id,
        title: t.title,
        owner: t.owner,
        // 产物存在且契约测试通过；验收命令是否通过另看 verified
        ok: taskOk,
        verified,
        verifyUnknown,
        verifyCmd,
        verifyRan,
        verifyOk,
        blocked: false,
        attempt,
        // 完成权：这一次尝试的编号 + 它重试自哪一次（首次为空）
        dispatchId,
        retryOfDispatchId: retryOfDispatchId || undefined,
        elapsedMs: Date.now() - started,
        files,
        verifyOutput,
        text,
        contractPassed,
        contractReport,
        actualOwner,
        failoverNote,
        // 收割结果（隔离模式下有值）：让用户看到"合了哪些文件、有没有冲突"
        harvestSummary: lastHarvest?.summary ?? '',
        harvestConflicts: lastHarvest?.conflicts ?? [],
        changes: lastHarvest?.changes ?? [],
      }
      // ★ 阶段测试任务：读结论标记，判断有没有打回
      if (t.phase === 'test') {
        const pass = parseTestVerdict(String(text ?? ''))
        last.testFailed = !pass
        last.milestone = t.milestone
        last.phase = 'test'
        if (!pass) log(`[orchestrator] ${t.id} 测试打回`)
      }
      lastFilesOk = filesOk
      lastText = text

      // ── 测试关卡（2026-11-20 恢复）──
      // per-task 的测试关卡曾在 2026-11-05 被删掉（改成"一个阶段测一次"），
      // 结果是「待验收」只代表跑完了、不代表测过了：阶段测试任务挂了，工单照样进 verify。
      // 现在回到"每个开发任务交付后先过测试员"，失败就带着测试报告返工。
      // 想关掉：AT_TASK_TEST_GATE=0。
      if (taskOk && t.phase !== 'test' && deps.testGate && process.env.AT_TASK_TEST_GATE !== '0') {
        try {
          const g = await deps.testGate(t, last, attempt)
          const inconclusive = g.inconclusive === true
          gatePassed = inconclusive || g.pass !== false
          last.testFailed = !gatePassed
          last.testInconclusive = inconclusive
          if (inconclusive) {
            // 测试员超时/步数耗尽属于“无法取得结论”，不是代码缺陷。
            // 保留待复核并让下游继续，避免把同一测试预算再烧一遍。
            last.verified = false
            last.verifyUnknown = true
            last.verifyOutput = [last.verifyOutput, String(g.report ?? '')]
              .filter(Boolean)
              .join('\n')
            log(`[orchestrator] ${t.id} 测试关无法判定（转待复核，不触发自动返工）`)
          }
          if (!gatePassed) {
            testFeedback = String(g.report || '（测试员没有给出原因）')
            log(`[orchestrator] ${t.id} 测试关卡未通过（attempt ${attempt}）`)
            // ★ 协作熔断：同一任务被测试关连续打回达到阈值 → 停掉循环，交回负责人。
            //   （maxAttempts 兜的是"单任务反复失败"；这条兜的是"测试员 ↔ 开发 反复拉锯"。）
            if (circuitThreshold > 0) {
              const dec = recordReject(
                rejectCounts,
                { taskId: t.id, by: '测试关', owner: String(last.owner || t.owner), attempt },
                circuitThreshold,
              )
              if (dec.break) {
                circuitBroken = true
                log(`[orchestrator] ${t.id} 熔断：${dec.reason}`)
                try {
                  deps.onCircuitBreak?.({
                    taskId: t.id,
                    owner: String(last.owner || t.owner),
                    by: '测试关',
                    count: dec.count,
                    threshold: dec.threshold,
                    reason: dec.reason,
                    attempt,
                  })
                } catch {
                  /* 熔断事件落库失败不挡流程 */
                }
              }
            }
          } else if (!inconclusive) {
            log(`[orchestrator] ${t.id} 测试关卡通过`)
            // 真的过了 → 清掉累计，避免把上次的账带到下次
            clearCircuit(rejectCounts, t.id)
          }
        } catch (e) {
          // 测试关卡自己炸了不算没通过（可能只是网关抖动），但这单要标出来
          gatePassed = true
          last.verifyOutput =
            `${last.verifyOutput || ''}\n（测试关卡异常：${String((e as Error)?.message ?? e).slice(0, 200)}）`.trim()
          log(`[orchestrator] ${t.id} 测试关卡异常：${String((e as Error)?.message ?? e).slice(0, 160)}`)
        }
      }

      // ── 阶段测试 ──
      // 阶段测试任务（phase='test'）仍然保留：一个阶段再整体测一次，兜住"任务之间拼不起来"。
      // 逐任务的测试关卡 2026-11-20 已恢复（见上面 testGate 那段）。

      // ★ 还要返工的条件：交付没成立，或验收命令**真的**跑失败了（环境问题不算）。
      //   第二次仍然失败就收手，如实记"未通过"，把输出交给收口/全局验证门判断。
      const verifyRework = taskOk && verifyRan && !verifyOk && !verifyUnknown
      if (verifyRework && attempt < maxAttempts) {
        verifyFeedback =
          `（任务卡上的验收命令没有通过，请先修掉再交付）\n` +
          `命令：${verifyCmd}\n输出尾部：\n${verifyOutput.slice(-1500)}`
      }
      if (verifyUnknown && verifyRan) {
        // 验收命令真的跑了，但超时/缺命令/被沙箱拦截：不是代码问题，重试只会再烧一遍。
        log(`[orchestrator] ${t.id} 验收环境失败（timeout/missing/environmental），不再重试`)
        break
      }
      // ★ 协作熔断（P0-1）：测试关连续打回达到阈值 → 本轮到此为止，不再调模型。
      //   记录 blocked + 把原因写进 text，让上层/用户看到"是被熔断的，不是莫名停的"。
      if (circuitBroken) {
        if (last) {
          last.blocked = true
          last.ok = false
          last.text = `${last.text || ''}`.trim()
            ? `${last.text}\n（已熔断：测试关连续打回 ${rejectCounts.get(t.id) ?? 0} 次，交回负责人重规划）`
            : `已熔断：测试关连续打回 ${rejectCounts.get(t.id) ?? 0} 次，交回负责人重规划`
        }
        break
      }
      if (last.ok && gatePassed && !(verifyRework && attempt < maxAttempts)) break
      log(
        `[orchestrator] ${t.id} 第 ${attempt} 次未通过：文件 ${files.length}/${t.deliverable.length}` +
          (touched >= 0 ? `，工作区改动 ${touched} 处` : '') +
          `，验收 ${verified ? 'ok' : verifyUnknown ? '无法判定' : verifyRan ? 'fail' : '未跑'}` +
          (gatePassed ? '' : '，测试打回'),
      )
      // ★ 重试退避（照 CrewVela）：`base·2^(n-1)`，上限 1 小时；0 = 立即重试。
      //   排期先落库（next_retry_at），再等 —— 进程在等待期被杀，恢复时也知道"下一次什么时候"。
      if (attempt < maxAttempts) {
        const delayMs = retryDelayMs(attempt, retryBackoffSeconds)
        if (delayMs > 0) {
          const nextRetryAt = Date.now() + delayMs
          try {
            deps.onTaskRetryScheduled?.(t, attempt, nextRetryAt)
          } catch {
            /* 排期落库失败不挡重试 */
          }
          log(`[orchestrator] ${t.id} 第 ${attempt} 次失败，${Math.round(delayMs / 1000)}s 后重试`)
          await new Promise((r) => setTimeout(r, delayMs))
        }
      }
    }
    } finally {
      stopHeartbeat()
    }

    // ★ 被终止且一次都没跑成 → last 是 null，直接取会崩。
    //   造一个"已停止"的结局，让上层能如实报出"这个任务没做完"。
    const final: TaskOutcome =
      last ??
      ({
        id: t.id,
        title: t.title,
        owner: t.owner,
        ok: false,
        verified: false,
        verifyUnknown: false,
        blocked: true,
        attempt,
        elapsedMs: Date.now() - started,
        files: [],
        text: '已停止',
      } as TaskOutcome)

    // ★ 停止未确认（照 CrewVela 的 stopUnverified）：用户点了停止、任务没跑完，
    //   执行句柄是否真的退出我们无法确认 —— 不自动重试、也不在账本上写"已完成"，
    //   交给服务端落一条显式状态（界面据此冻结"继续"，避免"假装已停"）。
    if (cancelled() && !(final.ok && !final.testFailed)) {
      try {
        deps.onStopUnverified?.(t, attempt, '用户终止：本轮执行句柄未确认退出，不自动重试')
      } catch {
        /* ignore */
      }
    }

    // ★ 换人重派（2026-11-22 引入，2026-11-27 改成**证据门**）
    //
    //   旧判据是 `final.files.length === 0` —— 这只是"交付物清单为空"，
    //   不等于"没干活"：任务本来就没写 deliverable、或者成员用 shell 把文件写到别处，
    //   都会被当成 0 产出而被换掉。新的证据门逐项看：
    //     ① 任务级写账本有记录（write/edit/apply_patch 真写过文件）→ 不许重派
    //     ② 收到 task_complete（成员自报完成）→ 不许重派
    //     ③ 交付物文件存在 → 不许重派
    //     ④ 以上都没有，且 ChangeProbe 说"没有任何变化" → 才允许换人
    //   换人只换一次（requeued 兜住），之后 blocked，不再循环。
    //
    //   注意必须**在 outcomes.set 之前** return —— 否则这个任务会被同时记成
    //   "已结束（blocked）"和"重新排队"，下游判定就乱了。
    if (!cancelled() && !(final.ok && !final.testFailed) && !requeued.has(t.id)) {
      const writes = readWrites(t.id)
      const completed = taskCompleted(t.id)
      const delivered = t.deliverable.some((f) => fileDelivered(taskWs, f))
      const changedNow = writes.length ? writes : await probeChanged(probe)
      const worked = writes.length > 0 || completed || delivered || changedNow.length > 0
      if (!worked) {
        const alt = pickAlternate(t.owner)
        if (alt) {
          const prevOwner = t.owner
          const attemptNo = attempt
          requeued.add(t.id)
          t.owner = alt
          attempt = 0
          last = null
          runningOwners.delete(prevOwner)
          // 隔离区即使没产出也要收掉（换人重跑会新建一个，旧的留着就是垃圾）
          if (iso) {
            try {
              iso.discard()
            } catch {
              /* 清理失败不影响重派 */
            }
            iso = undefined
          }
          if (wt) {
            try {
              await wt.discard({ keep: false })
            } catch {
              /* 清理失败不影响重派 */
            }
            wt = null
          }
          // 次数跟着实际尝试上限走（2026-11-27：默认 3 次，原来写死 2 次）。
          // 2 次时就是需求里那句「GLM 两次无产出，已由 Qwen 接手」；3 次时如实说 3 次。
          const times = attemptNo === 2 ? '两次' : `${attemptNo} 次`
          const reason = `${times}尝试都没有任何产出证据（写账本为空、没有 task_complete、交付物不存在、变更探针无变化）`
          const notice = `${prevOwner} ${times}无产出，已由 ${alt} 接手`
          log(`[orchestrator] ${t.id} ${reason}，换 ${alt} 重派（原 ${prevOwner}）`)
          try {
            deps.onTaskReassign?.({
              taskId: t.id,
              from: prevOwner,
              to: alt,
              reason,
              notice,
              attempt: attemptNo,
            })
          } catch (e) {
            log(`[orchestrator] ${t.id} 换人事件回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
          }
          return execOne(t)
        }
      }
    }

    // ★ 任务级 worktree 合并（Orca 对齐 R2，2026-12-06）
    //
    //   验收已经在树内做完（deliverable / verify / 契约 / 测试关都用了 taskWs），
    //   这里才把产出合回主工作区。合并放在 doneIds.add 之前：
    //   下游任务在下一个调度节拍启动时，主工作区里已经有上游产物。
    //   合并冲突不自动解决：任务标 blocked、worktree 保留，下游按上游未完成跳过。
    if (wt) {
      final.worktreePath = wt.path ?? wt.dir
      final.worktreeBranch = wt.branch ?? ''
      final.worktreeBase = wt.baseRef ?? ''
      if (wt.diff) {
        try {
          const files = await wt.diff()
          final.changes = files.map((f) => ({
            file: f.file,
            status: f.status,
            added: f.added,
            removed: f.removed,
            diff: '',
          }))
        } catch {
          /* 证据面板拿不到 diff 不影响合并 */
        }
      }
      if (final.ok && !final.testFailed) {
        try {
          const m = await wt.merge()
          final.mergeOk = m.ok === true
          final.mergeCommit = m.commit ?? ''
          if (m.ok) {
            final.mergeError = ''
            final.harvestSummary = `worktree ${final.worktreeBranch || final.worktreePath} 已合入主工作区（${m.merged.length} 个文件）`
            log(`[orchestrator] ${t.id} worktree 合并成功：${m.merged.length} 个文件`)
          } else {
            final.ok = false
            final.blocked = true
            final.mergeError = m.error ?? (m.conflicts.length ? '合并冲突' : '合并失败')
            final.harvestConflicts = m.conflicts ?? []
            final.harvestSummary = `worktree 合并失败：${final.mergeError}`
            log(`[orchestrator] ${t.id} worktree 合并失败：${final.mergeError}`)
          }
        } catch (e) {
          final.ok = false
          final.blocked = true
          final.mergeOk = false
          final.mergeError = `合并异常：${String((e as Error)?.message ?? e).slice(0, 200)}`
          final.harvestSummary = `worktree 合并异常：${final.mergeError}`
          log(`[orchestrator] ${t.id} ${final.mergeError}`)
        }
      }
      // 清理：成功合并 → 丢弃；失败/冲突 → 冲突永远保留，其余看调度层开关。
      const keepWt = !final.ok && ((final.harvestConflicts?.length ?? 0) > 0 || deps.keepWorktreeOnFailure === true)
      try {
        await wt.discard({ keep: keepWt })
      } catch (e) {
        log(`[orchestrator] ${t.id} worktree 清理失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      final.worktreeKept = keepWt
      if (!keepWt) {
        final.worktreePath = undefined
        final.worktreeBranch = undefined
        final.worktreeBase = undefined
      }
      wt = null
    }

    outcomes.set(t.id, final)
    running.delete(t.id)
    runningScopes.delete(t.id)
    runningOwners.delete(t.owner)
    if (final.ok && !final.testFailed) {
      // 产物交付成立（且阶段测试没打回）→ 放行下游。
      // 注意：final.ok 现在只判"产物写出来了"，验收没过也照样放行
      //（验收问题会通过 onTaskEnd 如实上报给负责人，不在这里阻断下游）。
      doneIds.add(t.id)
      // ★ addHandoff 不能裸调：它一旦抛错，整个 execOne 会 reject，
      //   而 execOne 是 `void execOne(t)` 起的 —— 抛错就变成**未捕获的 Promise 拒绝**，
      //   在 Node 里默认会让整个进程退出。
      //   一轮工作就这么被"交接记录失败"带崩，代价完全不值。
      try {
        deps.addHandoff?.(final)
      } catch (e) {
        log(`[orchestrator] ${t.id} 交接记录失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      // ★ CLI-first 交接投递（AT_CLI_TEAM=1）：把产物 handoff 投给依赖本任务的下游成员
      //   的文件邮箱 inbox（设计 §5.6「handoff 通过 inbox 投递给下游」）。
      if (process.env.AT_CLI_TEAM === '1') {
        try {
          const body = `上游 ${t.id}（${t.owner}）已交付：${final.files?.join('、') || '产物见工作区'}`
          for (const x of downstreamOf.get(t.id) ?? []) {
            if (!x.owner) continue
            appendInbox(deps.workspace, x.owner, { from: t.owner, to: x.owner, taskId: x.id, type: 'handoff', body })
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 文件邮箱交接投递失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
    } else {
      // 产物没交付，或阶段测试打回 → 下游（下一阶段）跳过
      final.blocked = true
      blocked.add(t.id)
    }
    // ★ onTaskEnd 也要保护：它内部会写库（工单状态、账本）。
    //   写库一失败（最常见是 database is locked）就抛错，
    //   而这里是 `void execOne(t)` —— 未捕获的 Promise 拒绝会让整个 Node 进程退出，
    //   一轮工作当场崩掉，界面上就表现为"按钮停了、活没干完"。
    try {
      deps.onTaskEnd?.(final)
    } catch (e) {
      log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
    // ★ 返工反馈的确认：这一项真的过了（产物齐 + 验收过 + 没被测试打回）
    //   才把欠账标记为已消费；没过就留着，下次开工继续提醒。
    if (final.ok && !final.blocked) {
      try {
        deps.ackFeedback?.(t.id)
      } catch (e) {
        log(`[orchestrator] ${t.id} 反馈确认失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
    // ★ 清理隔离工作区（2026-11-04）
    //   放在 onTaskEnd 之后 —— 收割已经完成，影子目录里的东西没用了。
    //   失败也无所谓：留着最多占点磁盘，不影响下一轮。
    if (iso) {
      try {
        iso.discard()
      } catch (e) {
        log(`[orchestrator] ${t.id} 隔离目录清理失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      iso = undefined
    }
  }

  // 主循环：谁依赖全绿就放谁
  const deadline = deps.deadlineMs ? Date.now() + deps.deadlineMs : 0
  while (queue.length || running.size) {
    // ★ 取消检查（2026-11-05）：用户点过「终止」就不再派任何新任务。
    //   排队里的直接判「已停止」收尾 —— 不能只是"不派了"，
    //   否则它们会一直挂在队列里，上层以为还在跑。
    //
    //   已经在跑的（running 里的）等它自己结束 —— 不能硬砍，
    //   否则文件写到一半。
    if (cancelled() && queue.length) {
      log('[orchestrator] 已被终止，剩余任务不再启动')
      for (const t of queue) {
        markSkipped(t, '已停止，任务未启动')
      }
      queue.length = 0
    }
    // 整轮超时：不再启动新任务，排队里的直接判超时。
    // （已经在跑的等它自己结束 —— 不能硬砍，否则文件写到一半）
    if (deadline && Date.now() > deadline && queue.length) {
      log('[orchestrator] 整轮超时，剩余任务不再启动')
      for (const t of queue) {
        markSkipped(t, '整轮超时，任务未启动')
      }
      queue.length = 0
    }
    let launched = false
    for (let i = 0; i < queue.length && running.size < concurrency; i++) {
      // ★ 取消可能在这一轮派发的中途才被置上（用户点终止），
      //   所以每派一个任务前都要再查一次。
      if (cancelled()) break
      const t = queue[i]
      // 同一成员不能并发调：inproc 引擎按"成员配置集合"算签名，
      // 同一个成员被并发调两次会把引擎踢掉重启，这轮直接白跑。
      // 所以这个成员已经有人在跑时，先跳过它，等前一个跑完再上。
      if (runningOwners.has(t.owner)) continue
      // 文件级依赖看“本轮”证据：旧文件不能让下游提前开工。
      const depReady = (d: string): boolean => {
        if (!d.startsWith('file:')) return doneIds.has(d)
        const rel = normalizeRel(d.slice(5))
        if (!rel) return false
        const sources = fastDepSources.get(rel)
        // 计划里手写的 file: 依赖没有任务来源，沿用“文件存在即就绪”。
        if (!sources?.size) return fileDelivered(deps.workspace, rel)
        for (const source of sources) {
          if (doneIds.has(source)) return true
          try {
            if ((deps.taskWrites?.(source) ?? []).some((p) => normalizeRel(p) === rel)) return true
          } catch {
            /* 账本读不到时继续看上任务完成状态 */
          }
        }
        return false
      }
      const ready = t.deps.every(depReady)
      // 依赖里有 blocked 的，直接判死，别再等（文件级依赖不会 blocked）
      //
      // ★ blocked 现在只表示"产物压根没交付"（文件没写出来 / 模型调用失败）。
      //   验收命令跑不过、测试打回，**都不再算 blocked** ——
      //   它们不阻断下游，因为下游手里有契约，可以继续干。
      //
      //   这是"整轮做一半就停"的第二个根因：
      //   以前 verify 一失败 → ok=false → blocked → 所有下游"上游未完成"跳过。
      //   现在只有真的没东西产出才判死。
      const depBlocked = (d: string): boolean => {
        if (!d.startsWith('file:')) return blocked.has(d)
        const sources = fastDepSources.get(normalizeRel(d.slice(5)))
        return Boolean(sources && [...sources].some((source) => blocked.has(source)))
      }
      const deadDeps = t.deps.filter(depBlocked)
      if (deadDeps.length) {
        queue.splice(i, 1)
        i--
        markSkipped(t, `上游 ${deadDeps.join('、')} 未完成，本任务跳过`)
        continue
      }
      if (!ready) continue
      // ★ 写范围冲突（2026-11-27，照 CrewVela 的串行写）：两个任务都要改同一份文件时，
      //   让先跑的跑完再上 —— 否则后收工的那份会覆盖前一份（或留下半合并状态）。
      //   没有声明产出物的任务不参与排队（保持旧并发行为）。
      //   ★ 2026-12-06：worktree 模式下**不再按写范围串行** —— 每个任务在独立树里写，
      //     同文件并行正是这套隔离要支持的事；冲突交给合并门识别、任务标 blocked。
      if (!deps.worktree && runningScopes.size) {
        const clash = [...runningScopes].find(([id, scope]) => scopesOverlap(t.deliverable, scope))
        if (clash) {
          log(`[orchestrator] ${t.id} 与运行中的 ${clash[0]} 写范围重叠，等它收工再上`)
          continue
        }
      }
      queue.splice(i, 1)
      i--
      launched = true
      runningScopes.set(t.id, [...t.deliverable])
      void execOne(t)
    }
    if (!running.size && !launched) {
      // 没有可启动的（依赖成环或空），把剩下的标死
      for (const t of queue) {
        outcomes.set(t.id, {
          id: t.id,
          title: t.title,
          owner: t.owner,
          ok: false,
          verified: false,
          verifyUnknown: false,
          blocked: true,
          attempt: 0,
          elapsedMs: 0,
          files: [],
          text: '依赖无法满足（可能成环）',
        })
      }
      queue.length = 0
      break
    }
    if (running.size) await new Promise((r) => setTimeout(r, 250))
  }

  // ★ CLI-first 进度板（AT_CLI_TEAM=1）：run.json + board.md 是持久化事实源（设计 §12），
  //   给人看的一页进度，收工时重写一遍。
  if (process.env.AT_CLI_TEAM === '1') {
    try {
      const lines = ['# 进度板', '']
      for (const t of tasks) {
        const o = outcomes.get(t.id)
        const status = o ? (o.blocked ? 'blocked' : o.ok ? 'done' : 'failed') : 'pending'
        lines.push(`- [${status}] ${t.id}（${t.owner}）${t.title}`)
      }
      writeBoard(deps.workspace, lines)
    } catch (e) {
      log(`[orchestrator] 进度板写盘失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }

  return tasks.map((t) => outcomes.get(t.id)).filter(Boolean) as TaskOutcome[]
}

/**
 * 按任务裁剪契约（2026-11-08）
 *
 * 问题：一次成员调用输入 47,981 token，其中大半是整份契约 + 技能。
 * 一个任务只写 1~6 个文件，没必要知道整个项目的接口书。
 *
 * 保守策略：
 *   · 命中的行（文件名 / 任务里出现的英文标识符）整行保留
 *   · 过滤后少于 400 字 → 认为契约是散文式写法，退回原文前 3000 字（不怕多，只怕漏）
 */
export function filterContractForTask(
  contract: string,
  t: { title?: string; ask?: string; deliverable?: string[] },
): string {
  const src = String(contract ?? '').trim()
  if (!src) return ''
  const keys = new Set<string>()
  for (const f of t.deliverable ?? []) {
    const base = String(f).split(/[\\/]/).pop() ?? ''
    const name = base.replace(/\.[a-z0-9]+$/i, '')
    if (name.length >= 3) keys.add(name.toLowerCase())
  }
  for (const w of String(t.title ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) keys.add(w.toLowerCase())
  for (const w of String(t.ask ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) keys.add(w.toLowerCase())
  const kws = Array.from(keys)
  if (!kws.length) return src.slice(0, 3000)
  const kept: string[] = []
  for (const line of src.split(/\r?\n/)) {
    const low = line.toLowerCase()
    if (kws.some((k) => low.includes(k))) kept.push(line)
  }
  const out = kept.join('\n').trim()
  if (out.length < 400) return src.slice(0, 3000)
  return out.slice(0, 6000)
}
