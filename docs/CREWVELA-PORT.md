# CrewVela 移植清单（Agent Teams）

> 对照对象：[token-hunter/CrewVela](https://github.com/token-hunter/CrewVela)（Rust / Tauri 多 Agent 工作台，
> MIT，2026-11-25 创建）。目标是**借它的正确性机制**，不是搬它的壳。
> 变更记录在 [PROGRESS.md](../PROGRESS.md)；DSH 方向的对照在 [DSH-PARITY.md](DSH-PARITY.md)。

## 0. 结论先行

CrewVela 真正比我们成熟的是**"一次任务从排队到收口"的状态与证据**：11 个任务状态、Run 租约 + 心跳、
失败重试/退避、跨 Runtime 交叉审查的计划硬校验、以及一个跨项目的"待处理中心"。
它的弱项（Tauri/Rust、8 个 Runtime、CLI 屏幕状态识别、没有 LSP、228MB 含 mascot 资源）我们一概不抄。

我们的栈是 Electron + React + TypeScript 单通道 DSH。所以移植原则是：

1. **只抄语义，不抄实现**：Rust 枚举 → TS 联合类型；SQLite 事务 → 单进程账本 + dispatchId 栅栏。
2. **落在现有账本上**：`work_runs` / `work_run_items` / `run_events`，不另起一套任务表。
3. **每块都要有"红了说明什么"的用例**，否则宁可不做（本仓库的结构防线会拦死导出）。

## 1. 清单与状态

| 优先级 | 抄什么 | CrewVela 的做法 | 我们落成什么 | 状态 |
|---|---|---|---|---|
| P0 | 任务级写账本 | 工具写入按 path+version 记账，不扫盘 | `core/writeLedger.ts` + `core/changeProbe.ts`（git / 写账本 / 哈希清单三策略） | ✅ 已落（2026-11-27） |
| P0 | read_only / worktree / shared_write | 每任务声明工作区模式；shared_write 与非 git worktree 串行写 | 隔离已有（`capability/worktree.ts`）；**写范围重叠串行化已接**（`core/writeScope.ts` + 调度器闸门）；模式字段、read-only 工具层禁写还没接 | 🟡 部分（见 §4） |
| P0 | 11 状态任务机 | `TaskStatus` + 显式迁移；run 10 状态 | `core/taskState.ts` + `work_run_items.state`；`markTask` 迁移守卫；结果 → 状态口径 | ✅ 本轮（见 §2） |
| P0 | Run 租约 + 心跳 + 重试/退避 | claim 60 min；心跳 15s 续 120s；过期租约回收；backoff = 5s·2^min(n,10)，上限 1h；`stopUnverified` 不自动重试 | 心跳/租约列落在 `run_checkpoints`；15s 心跳、120s 租约、过期回收（跳过 stopUnverified）、退避重试、`stop_unverified` 状态已接；**claim 互斥不做**（单进程 + DAG + dispatchId 栅栏已经保证不会重复接盘） | ✅ 本轮（见 §3） |
| P1 | 跨 Runtime Review + Integrator 依赖校验 | 并行实现 ≥2 且跨 ≥2 Runtime 时：必须独立 worktree、每个实现任务有另一 Runtime 的只读 Review 依赖它、必须有 Integrator 依赖全部 Review | `core/planValidation.ts`：Runtime=provider/model；Review=阶段 test 或角色含测试/审查；集成=角色含集成；计划评审时把问题回给模型改稿（不加「审查人」列） | ✅ 本轮（见 §6） |
| P1 | 静默期语义复核 | 项目静默时 `evaluate_quiescence`：正常完成派恰好一次语义复核（fingerprint 去重）、全部失败升级人工、纯通信任务跳过 | `core/governance.ts` + 待处理中心 `semantic_review` 来源：静默结论交给人确认（`已复核` 写 `gov.ack.<gid>` 去重）；不自动再派复核模型 | ✅ 本轮（见 §5） |
| P1 | 审批策略 Ask / Allow / Deny + 全局待处理中心 | 会话级策略；Allow/Deny 由轮询代答；跨项目聚合 approval / input / retry / blocked / semantic review | 三档齐：`ask` 弹卡、`never` fail-closed 拒绝、`allow` 自动批准（仍记 approval/asked→decided 审计）；全局中心后端 4 类来源 + 前端入口已落；snooze/dismiss 与就地处理待做 | ✅ 基本完成（见 §5） |
| P1 | 结构化计划卡 | 每行：任务 / 负责人 / 依赖 / 写入范围 / 验收标准 / 验收命令 / 审查人；底部确认/调整 | 计划评审卡新增「待确认分工 · N 项任务」+ 每行负责人/依赖/写入/验收/审查（审查人自动从 test 行带出），完整 Markdown 折叠保留 | ✅ 本轮（见 §7） |
| P2 | worktree 生命周期 / owner token / 清理保护 | 每个 worktree 有 owner 与清理保护，避免误删别人的 | `worktree.ts` 有 harvest 与清理，无 owner token / 清理保护 | ⏳ 暂缓 |
| P2 | 消息队列 + 回执 + 就绪检测 | 私信有排队、送达回执、就绪检测 | `board_msgs` 只有收件人/已读时间，无回执/就绪语义 | ⏳ 暂缓 |
| — | Tauri/Rust、8 个 Runtime、mascot、整壳 UI、CLI 屏幕识别 | — | **不抄**（栈与产品都不匹配；CLI 屏幕识别天然脆弱） | ❌ |

## 2. 本轮落地：任务状态机

**为什么先做它**：现在只有 `done / blocked` 两个结果位，
"产物交付了但验收没过"和"一个字没写"分不出来；"成员提问等回答"也被记成 blocked；
返工/待复核没有状态，重派与验收缺依据。

**状态集合**（和 `domain.rs` 一一对应）：

```
draft → ready → blocked → claimed → running
     → waiting_approval → in_review → changes_requested
     → done / failed / cancelled
```

- `ready → running` 直连：我们没有单独的 claim 事务（派活即开工），
  `claimed` 只作为预留状态保留，迁移表里两条都认。
- 终态 `done / failed / cancelled` 不可回退；`blocked → ready` 留给"继续/恢复后重新排队"。
- 非法迁移由 `coerceTaskTransition` 保留旧状态：记账不是闸门，迟到的旧 dispatch 不能翻案。

**结果 → 状态**（`taskStatusOfOutcome`）：

| 事实 | 状态 |
|---|---|
| 产物齐 + 验收命令 exit 0 | `done` |
| 产物齐、验收没过 / 跑不了 | `in_review`（待复核，不连坐下游） |
| 等回答（`pending_questions` 未答） | `running`（run 层才是 waiting_input） |
| 等审批（高危审查 / 合并 / 计划） | `waiting_approval`（定义已留，接线随干预中心） |
| 没有任何交付证据 | `blocked`（可重派） |
| 重试耗尽 | `failed` |

**落库**：`work_run_items.state`（默认 `ready`）。`markTask(...)` 多一个目标状态参数并做迁移守卫；
老库启动时 `ALTER TABLE` 补列，`done=1` 的历史行回填 `done`；`loadRun` 对脏值按 `done` 收口。

**验收**：`verify-task-state.mjs`（22 条，纯函数 + 临时 SQLite）。
相邻回归：`verify-resume-server-e2e`、`verify-init-db`、`verify-run-meta`、`verify-task-evidence`、
`verify-decisions-rpc`、`verify-worker-live`、`verify-reassign`。

## 3. 本轮落地：Run 心跳 / 租约回收 / 重试退避 / 停止未确认

CrewVela 的数值（`store.rs:2061` / `executor.rs:2026`）：

- claim 租约 **3600s**（默认 1800，下限 30）；心跳租约 **120s**（30–600 夹取），守护线程 **每 15s** 续一次。
- 过期回收：只收 `starting / running / waiting_input / waiting_approval` 且 `lease_expires_at < now` 的 run，
  **跳过 `stopUnverified`**，失败按重试策略处理。
- 重试：`retry_backoff_seconds · 2^min(attempt-1,10)`，上限 3600s；`next_retry_at` 未到不路由。
- 同一 Agent 同时只跑一个 run（`max_concurrency` 默认 1）；`shared_write` 或"非 git 的 worktree"串行写。

落到我们这边（2026-11-27）：

1. `run_checkpoints` 新增 `lease_expires_at / last_heartbeat_at / next_retry_at / stop_unverified`
   （老库启动自动补列）；`heartbeatCheckpoint` / `scheduleTaskRetry` / `markStopUnverified` /
   `recoverExpiredLeases` 四个函数在 `core/runledger.ts`。
2. 调度器 `execOne`：每次尝试开始立刻心跳一次、此后每 **15s** 续 **120s** 租约（timer 已 unref，
   失败也不打断执行）；尝试上限默认 **3**（`AT_TASK_ATTEMPTS`），失败后退避
   `base·2^(n-1)`（`AT_TASK_RETRY_BACKOFF`，默认 5s，上限 1h），排期先落 `next_retry_at`
   并发 `task_retry_scheduled` 事件，再 sleep。
3. `stopUnverified`：用户终止且任务没跑完 → 落 `stop_unverified=1` + `interrupted`，
   发 `stop_unverified` 事件，**不自动重试**；启动时的租约回收会跳过这类检查点
   （"停止未确认时不假装已停"）。
4. 进程启动：`recoverRunsOnBoot` 除把 `work_runs` 收成 interrupted 外，再跑一次
   `recoverExpiredLeases`，把心跳早已过期的 running 检查点收成 interrupted 并写证据。
5. **不做 claim 互斥**：CrewVela 用租约防多进程重复接盘；我们单进程、DAG 只派一次、
   dispatchId 栅栏保证完成权，租约在这里是"存活证据 + 崩溃回收"，不是互斥锁。
6. 单测：`verify-run-lease.mjs`（20 条：退避数学、心跳续租、过期回收、stopUnverified 跳过、
   重试排期、调度器 3 次尝试 + 2 次排期回调）；`verify-task-evidence` 显式固定 2 次尝试，
   避免"证据门"用例被重试策略拖慢。

## 4. 写范围串行化（已落）→ 模式字段（下一轮）

CrewVela：每个任务声明 `read_only / worktree / shared_write`；`shared_write` 或"非 git 的 worktree"串行化写。

**本轮落了更细的一层**：不按"整个工作区"串行，而是用计划里的「产出文件」当写范围，
只有范围重叠才排队（`core/writeScope.ts` + `orchestrator` 的 `runningScopes` 闸门）：

- 比较规则：Windows 分隔符 / 大小写归一化；完全相同、目录包含、通配符字面前缀都算冲突；
- 没有声明产出物的任务不参与排队（否则整轮退化成串行）；
- 冲突时打日志并留在队列里等，前一个收工后自动再上；
- 为什么不用"shared_write 一律串行"：CrewVela 的 Runtime 各自占目录，串行的代价小；
  我们默认在同一工作区跑，一刀切串行会把 4 个成员的并发收益全吃掉。

下一轮再补：

1. `GraphTask` 增加 `workspaceMode`：测试/审查任务 = `read_only`；实现任务 = `worktree`；
   明确要共享主目录的才 `shared_write`（并记录为什么）。
2. `read_only` 在工具层禁写（sandbox read-only），不是只靠提示词。
3. 非 git 工作区：写任务串行或强制影子目录（CrewVela 的"非 git worktree 串行写"）。
4. 用例：模式推导、read-only 写入被拒、非 git 回退影子目录。

## 5. 干预中心（后端已落，UI 待接）

**已落（2026-11-27）**：`rpc/interventions.ts` 的 `interventionList` 跨团队聚合三类来源
（`approvals` pending / `pending_questions` pending / `pending_merges` pending|blocked），
统一翻译成 CrewVela 的 `kind / severity / recommended_action`：

| kind | 严重度 | 推荐动作 | 我们的来源 |
|---|---|---|---|
| approval_required | high | approve | `approvals` |
| agent_input_required | high | respond | `pending_questions` |
| merge_pending | medium | review | `pending_merges(status=pending)` |
| merge_blocked | high | review | `pending_merges(status=blocked)` |
| retry_exhausted | critical | retry | `work_run_items.state='failed'`（调度器已按 maxAttempts 停手） |
| dependency_blocked | medium | review | `work_run_items` 里 deps 指向同一轮 blocked/failed 的下游任务 |

- 返回 `gid / groupName / source / sourceId / fingerprint / createdAt`，按严重度 + 时间排序，
  `limit` 夹取 1–300；不传 `gid` 就是全团队（切了团队也能看到别处有人在等）。
- 只读聚合：动作仍走现有 `approvalDecide` / `questionAnswer` / `mergeApply`，
  不在中心里重写副作用（重写必然和原实现漂移）。
- 单表缺失（老库）只丢那一路来源，不把中心打挂；没有库返回结构化失败。
- **前端入口已接**（2026-11-27）：`ui-react/src/components/intervention-center.jsx`，
  右下角「待处理 N」常驻（有活才出现），点开列出跨团队条目 + 「打开原团队处理」；
  打开时 4 秒轮询、收起 20 秒。没有就地批准——跳回会话看上下文再决定。
- **审批三档**：`ask`（弹卡/排队）、`allow`（自动批准，不弹卡但仍记
  `approval/asked → approval/decided` 审计）、`never`（fail-closed 拒绝）。
  `allow` 是产品层语义：DSH 只认 ask/never，所以对 DSH 映射成 ask，由 answerer 直接
  返回 `allowed-once`；设置入口在「审批策略」下拉。
- **静默期收口**（2026-11-27）：`core/governance.ts` 的 `evaluateQuiescence` 对
  "最近一轮已停"的团队给结论——全部失败 = critical 待人工、正常完成/待复核 = high
  「待确认收口」、纯通信任务跳过、还有 pending 审批/提问/合并时不重复提醒。
  条目带 `semantic:` 指纹，`已复核` 写 `gov.ack.<gid>` 去重；状态一变指纹变、会再提醒一次。
  **与 CrewVela 的差异**：它自动派一个只读 Review 任务做语义复核；我们交给人确认，
  不额外烧一次模型调用（测试门 + 合并门已是确定性复核），需要自动复核时再加。

**待做**：
1. 就地处理（approve/respond）—— 动作仍要跳回原团队看上下文；
2. snooze / dismiss 只覆盖治理条目（`gov.ack` / `gov.snooze`），审批/提问/合并的暂缓
   需要干预表持久化（CrewVela 的 `ma_interventions`）。

## 6. 计划校验（P1）：已落

CrewVela 的硬规则原文（`plan_validation.rs`）：并行实现任务 ≥2 且跨 ≥2 Runtime 时，
每个实现任务要有另一 Runtime 的只读 Review 依赖它，且必须有 Integrator 依赖全部 Review。
我们按 Agent Teams 的词汇翻译（`core/planValidation.ts`）：

- **Runtime = provider/model**：同一模型的两个成员算同一 Runtime（`runtimeOfOwner`）。
- **Review 任务**：`阶段=test` 或负责人角色含「测试/审查/review/qa/验收」；
  角色从计划「角色」列取，缺省回退成员档案。
- **集成任务**：负责人角色含「集成/整合/integrator」。
- **不校验 Worktree**：隔离由 `AT_ISOLATE` 统一控制，计划层写模式会造出"计划说隔离、
  运行时不隔离"的假承诺；写冲突由 `core/writeScope.ts` 的串行化兜底。
- **不新增「审查人」列**：现有表格的「阶段 + 角色 + 依赖」已经能表达审查图，
  加一列会让规划提示词和解析器同时变复杂，收益是零。

触发后返回可读问题（缺交叉审查 / 缺集成 / 集成漏依赖），由计划评审直接
`Keep planning` 把问题回给模型改稿，不会"批准了才发现没人审查"。
规划提示词（`DSH_PLAN_MODE_POLICY`）也同步写明了这条规则，避免计划被拦才知道。

**验收**：`verify-plan-review.mjs`（10 条：单实现/同模型不触发、跨模型缺审查、缺集成、
集成漏依赖、同模型审查不算交叉、角色回退、phase=test 生效、只有集成不够）；
相邻回归：`verify-plan-markdown`、`verify-dsh-planmode-server`。

## 7. 结构化计划卡（已落）

`ConversationPlanCard` 的价值不在"好看"，在于**批准前能按行核对分工**。我们保留 Markdown
作为唯一事实来源（批准的就是执行的），只在前端加一层结构化视图：

- `ui-react/src/lib/planTable.js`：解析「任务分工」表（列名按包含关系认，顺序无关）；
- `plan-approval-card.jsx`：「待确认分工 · N 项任务」+ 每行任务/负责人/角色/依赖/写入/验收/审查；
  审查人从"阶段=test 且依赖它、负责人不同"的行自动带出；完整计划折叠在「查看完整计划」；
- 不新增后端字段：计划仍是 `pending_questions(kind=plan-review).detail` 里的那份 Markdown。
- **任务视图状态已接**（2026-11-27）：运行面板的任务行从「完成 / 待执行」升级成 11 档
  真实状态（待复核 / 返工中 / 待批准 / 阻塞 / 重试耗尽…），`title` 带原始状态值；
  老数据没有 `state` 时仍按 `done` 两档兜底。

## 8. 证据与边界

- 源码快照：`.run/crewvela-src/`（只下载了要读的文件；`.run/` 不进 git）。
- 语义笔记：`.run/notes/crewvela-governance.md`、`.run/notes/crewvela-ui.md`（临时，未入库）。
- 本仓库不做 1:1 代码搬运：Rust 的 SQLite 事务/线程模型与我们的单进程 Node 调度不同，
  照抄会带进两套并发原语。所有条目以"语义 + 用例"验收，不以"行数像不像"验收。
