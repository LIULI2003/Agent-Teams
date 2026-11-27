/**
 * 任务 / 运行状态机（照 CrewVela 的 `domain.rs` + `executor.rs`，2026-11-27）
 *
 * 为什么需要它：
 * 工作模式现在只有「done / blocked」两个结果位。于是：
 *   · 产物交付了、但验收命令没过 → 记成 blocked，和「一个字都没写」分不出来；
 *   · 成员提问等回答 → 也记成 blocked，界面以为这活失败了；
 *   · 返工中 / 待复核 / 待审批没有状态，"重派"和"验收"都没有依据。
 *
 * CrewVela 的 `MultiAgentTask` 有 11 个状态（draft → ready → blocked → claimed → running
 * → waiting_approval → in_review → changes_requested → done / failed / cancelled），
 * `AgentRun` 有 10 个；迁移是显式的，不靠"看文件数量"猜。这里照抄它的状态集合与迁移表
 * （Rust 枚举 → TS 联合类型），落到我们的运行账本：
 *   · `work_run_items.state` 记任务状态，`done` 保留为"终态"兼容位；
 *   · 迁移不合法时不硬写 —— `coerceTaskTransition` 保留旧状态，由调用方按旧值收尾。
 *
 * 不抄的部分：CrewVela 把任务状态和 lease 一起塞在 SQLite 的 claim 事务里。我们单进程、
 * 有 dispatchId 栅栏，租约/心跳的落地（P0 的下一块）放到调度器那一层做，不混进纯函数。
 */

export type TaskStatus =
  | 'draft'
  | 'ready'
  | 'blocked'
  | 'claimed'
  | 'running'
  | 'waiting_approval'
  | 'in_review'
  | 'changes_requested'
  | 'done'
  | 'failed'
  | 'cancelled'

/**
 * Run 状态（CrewVela `RunStatus`）。
 *
 * 目前只用于文档对齐与后续调度器落地：我们的 run 是 `work_runs`（一轮）+ `run_checkpoints`
 * （一次尝试），还没有独立的 run 表，所以这里不硬造一个没人用的运行时。
 */
export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'interrupted'

const TASK_STATUS_SET = new Set<string>([
  'draft',
  'ready',
  'blocked',
  'claimed',
  'running',
  'waiting_approval',
  'in_review',
  'changes_requested',
  'done',
  'failed',
  'cancelled',
])

/**
 * 合法迁移表 —— 和 CrewVela 的 `TaskStatus` 迁移一一对应，只补了我们账本需要的一条：
 * `blocked → ready`（续跑 / 恢复后重新排队）。
 *
 * 为什么 `done` / `failed` / `cancelled` 是终态：重派走 `onTaskReassign` 改 owner，
 * 不把已经收尾的任务翻回 running —— 否则账本上会出现"两个不同的结论都叫 running"。
 */
const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  draft: ['ready', 'cancelled'],
  // ready → running 直连：我们的账本没有单独的 claim 事务（派活即开工），
  // CrewVela 的 ready → claimed → running 在这里合并成一步，claim 只作为预留。
  ready: ['claimed', 'running', 'blocked', 'cancelled'],
  claimed: ['running', 'ready', 'cancelled'],
  running: ['waiting_approval', 'in_review', 'changes_requested', 'done', 'failed', 'blocked', 'cancelled'],
  waiting_approval: ['running', 'in_review', 'blocked', 'cancelled'],
  in_review: ['done', 'changes_requested', 'failed', 'cancelled'],
  changes_requested: ['running', 'failed', 'cancelled'],
  blocked: ['ready', 'running', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: [],
}

/** 是不是一个我们认识的任务状态（老库 / 手写 SQL 的脏值要能识别出来）。 */
export function isTaskStatus(value: unknown): value is TaskStatus {
  return TASK_STATUS_SET.has(String(value ?? ''))
}

/**
 * 从 `from` 能不能走到 `to`。
 *
 * `from` 是空串（老库没有 state 列）时一律放行：那是历史数据，不按新状态机判。
 */
function canTaskTransition(from: unknown, to: unknown): boolean {
  const a = String(from ?? '')
  const b = String(to ?? '')
  if (!a) return true
  if (!isTaskStatus(a) || !isTaskStatus(b)) return false
  return TASK_TRANSITIONS[a].includes(b)
}

/**
 * 迁移守卫：合法就返回 `to`，不合法就留在 `from`。
 *
 * 为什么不抛错：账本是记账，不是闸门。一个任务被标记完之后又收到一条迟到的
 * 完成回调（旧 dispatch 跑完），正确行为是**保留先到的结论**并在事件里留痕，
 * 而不是让整个任务图因为一条记账失败而 reject。
 */
export function coerceTaskTransition(from: unknown, to: TaskStatus): TaskStatus {
  if (canTaskTransition(from, to)) return to
  return isTaskStatus(from) ? from : to
}

/**
 * 一次执行结果对应哪个任务状态。
 *
 * 事实优先于 self-report：`ok` 表示"产物真的有交付"，`verified` 才是"验收命令 exit 0"。
 * 这是 2026-11-27 那轮把两者拆开之后的口径，这里只负责把它翻译成状态。
 */
export interface TaskOutcomeFacts {
  /** 产物/交付是否成立（写账本、task_complete、产物文件、探针变化，任一成立） */
  ok: boolean
  /** 验收命令是否真的跑过且 exit 0 */
  verified: boolean
  /** 产物压根没交付（重试 / 换人 / 交回负责人） */
  blocked?: boolean
  /** 高危审查 / 合并 / 计划等人工审批还没决定 */
  awaitingApproval?: boolean
  /** 成员提了问题在等回答（run 层是 waiting_input；任务本身还没结束） */
  awaitingInput?: boolean
  /** 重试次数已经耗尽（再等也不会自己好） */
  attemptsExhausted?: boolean
}

/**
 * 结果 → 任务状态。
 *
 * 注意 `awaitingInput` 落回 `running`：CrewVela 的 `TaskStatus` 里没有 waiting_input
 * （那是 run 状态），任务确实"还在进行中"，只是卡在等人回答；`blocked` 会误导成失败。
 * 等回答这件事由 `question_waiting` 事件和 pending_questions 表达。
 */
export function taskStatusOfOutcome(facts: TaskOutcomeFacts): TaskStatus {
  if (facts.awaitingApproval) return 'waiting_approval'
  if (facts.awaitingInput) return 'running'
  if (facts.blocked || !facts.ok) return facts.attemptsExhausted ? 'failed' : 'blocked'
  return facts.verified ? 'done' : 'in_review'
}

/** 重试退避上限（CrewVela `retry_backoff_seconds·2^min(n,10)` 的上限是 1 小时）。 */
const RETRY_BACKOFF_CAP_MS = 60 * 60 * 1000

/**
 * 第 `attempt` 次尝试失败后，等多久再重试（毫秒）。
 *
 * 照 CrewVela：`base · 2^(attempt-1)`，指数增长；`attempt` 从 1 开始，
 * 所以第一次重试等 base，第二次等 2·base。上限 1 小时，`base=0` 表示不等待。
 *
 * 为什么不加随机抖动：我们同一轮的任务数很少（个位数），
 * 抖动只会让"第几次重试等多久"变得不可复现；真要错峰，并发上限已经在拦。
 */
export function retryDelayMs(attempt: number, baseSeconds = 5): number {
  const base = Math.max(0, Number(baseSeconds) || 0) * 1000
  const n = Math.max(1, Math.round(Number(attempt) || 1))
  if (base <= 0) return 0
  return Math.min(RETRY_BACKOFF_CAP_MS, base * 2 ** Math.min(n - 1, 10))
}
