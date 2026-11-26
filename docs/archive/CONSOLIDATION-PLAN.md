# 合并与瘦身方案（2026-11-24）

> **已归档（2026-11-25）** —— 这份方案里的 P0–P4 全部做完，P5/P6 做完了能机械证明的部分。
> **现役状态看 [AUDIT-STATUS](../AUDIT-STATUS.md)，剩余待办看 [HANDOFF](../HANDOFF.md)，
> 决策理由看 [DECISIONS](../DECISIONS.md)。** 本文只作历史记录（含当时的行级清单），不再更新。
> 依据：逐条核对源码与 `Release/data/agentteams.db`（38 张表，只读查行数）。
> 数字都是实测；和你的审计不一致的地方单列在 §1.2，**以实测为准**。

## 0. 结论

四套通道里，DSH 已经是默认、也是唯一跑过产品级验收的（`verify-dsh-server-e2e` 7 场景 +
`verify-dsh-planmode-server` 13 项）。继续保留四条，等于每次改行为写四遍。

建议收敛成一套：

| 维度 | 现在 | 目标 |
|---|---|---|
| 运行时 | 5（DSH / own / inproc / headless / C#） | 1：DSH |
| 启动配置 | 3 份（engine.ts / inproc.ts / dshRuntime.ts） | 1 份：`own/dshRuntime.ts` boot |
| 计划审批 | 3 套 | 1 套：`pending_questions(kind=plan-review)` |
| 人工决策队列 | 5 张表 | 1 张：`pending_questions` + `kind` |
| 任务状态 | 6 处存储 | 2 张：`tickets`（唯一真相）+ `work_run_items`（每轮结果） |
| 事件 | 3 张表 + 内存 steps | 1 张：`run_events` + `scope` |
| 团队工具 | 2 套（23 vs 10） | 1 套：`mcp-delegate.mjs` |
| 记忆 | 4 处 | 1 处：`memory_pool` |
| 身份 | 4 处 | 1 处：`.agentctx/` 身份卡 + `AGENTS.md` |
| 前端看板 | 5 个视图各算一遍 | 3 个视图，聚合只在 `flowEvents.js` |
| UI 产物 | 3 份 | 1 份 |

## 1. 事实核对

### 1.1 已核实（与审计一致）

| 项 | 实测 |
|---|---|
| 运行时 | 5 套；`server.ts:7846-7855` 决定默认走 DSH；C# 兜底在 `electron/main.js:117-130` |
| inproc | `core/inproc.ts` 1,875 行 |
| headless | `core/engine.ts` **448** 行（审计写 402） |
| C# 旧后端 | `AgentTeams/` 13,766 行 |
| `server.ts` | 14,347 行 → P0 后 14,306 |
| `runMode()` | 1,713–4,271 = **2,559** 行 |
| `callMember()` | 7,837–8,697 = **861** 行，4 条通道分叉 |
| RPC | `server.ts` 23 个 `case` + `rpc/*.ts` 71 个 handler ≈ 94 |
| 建表 | TS 里 27 条 `CREATE TABLE`；库里实际 **38** 张表 |
| 环境变量 | 后端 77 个 `AT_*`，`server.ts` 里 58 个 |
| 注释丢字 | 注释行含 `??` 的 **128** 行（审计 231） |
| 计划审批 | 3 套：旧 JSON 卡 / DSH plan-review / planProbe（要 `AT_PLAN_PROBE=1` + `AT_PLAN_HUMAN_REVIEW=1`） |
| 决策队列 | `approvals` 44 行、`pending_questions` 2、`decision_gates` 0、`pending_plans` 0、`pending_merges` 0 |
| 任务状态 | `tickets` 19、`work_run_items` 16、`delegations` 3、`board_tasks` 0、`team_run_items` 0、`project_tasks` 0 |
| 事件 | `run_events` 443、`ticket_events` 31、`board_events` 59 |
| 空表 | `projects` 0、`project_memory` 0、`agent_memory` 0、`identity_docs` 0、`identity_chunks` 0、`team_runs` 0、`team_triggers` 0 |
| 记忆/身份 | `memory_pool` 25、`task_feedback` 3、`workspace_identities` 6 |
| 团队工具 | `mcp-delegate.mjs` 827 行 / 23 个工具 vs `own/teamTools.ts` 244 行 / 10 个 |
| 前端 | `main.jsx` 4,968 行；6 个主 CSS **25,355** 行；全部 54 个 CSS 30,084 行 |
| 死样式 | `.dag-*` 83 条规则，JSX 里 **0** 处使用 |
| UI 产物 | `ui-react/dist` 与 `electron/ui` 同为 `index-LNcVAgE1.js`；`Release/ui` 是 `index-kT6F49t_`（stale） |
| .bak | `MainWindow.xaml.bak-dock` 130,533 + `.cs.bak-dock` 64,261 字节 |
| 测试 | `verify-*.mjs` 19 个 2,655 行；`probe/*.ts` 29 个 2,478 行（3 个还引用不存在的 `core/dsh_sdk.ts`） |
| 文档 | `DEVELOPMENT.md` 11,279 行 / 621KB；`backend-ts/PROGRESS.md` 4,151；`PROGRESS.md` 262；`ARCHITECTURE.md` 213；`own/README.md` 371（还在讲"靠摘工具"，还列了已不存在的 `dshClient.ts`） |

### 1.2 与审计不一致的 5 处

1. **`mdHtml` 不是死代码。** 它定义在 `server.ts:662`，在 `server.ts:8979` 用来拼会话历史的
   `html` 字段，并在 `server.ts:11729` 注入 `rpc/file.ts` 的 deps。真正没调用方的是 `mdRender`
   RPC；前端 JSX 里也 grep 不到 `.html` 读取。要删得把 `mdRender` + `html` 字段 + `rpc/file.ts`
   的 `mdHtml` dep 一起删，不能只删函数。
2. **`toolProfiles.ts` 不能整删。** `MEMBER_TOOLS` 在 `server.ts:8047` 用着；只有 `LEADER_TOOLS`
   是 0 引用（且混进 `delegate` / `delegate_result` 这种 UI 步骤名）——已删。
3. **`core/engine.ts` 是 448 行**，不是 402。
4. **"5 个看板"其实是 1 个容器 + 4 个视图。** `FlowBoard` 已经用 tab 内嵌 `MemberBoard` /
   `TaskGraph`，`RunPanel` 也由 `FlowBoard` 渲染。真正重复的是**聚合逻辑**（每个视图各算一遍
   lane / edge / steps），不是页面本身。
5. **`tickets` 表不在 TS 的 27 条 `CREATE TABLE` 里**（库里有 38 张表，`tickets` 24 列）。说明它
   来自旧库/seed。删表或改结构前，先补一条建表/迁移来源，否则新装机会少表。
6. `.run` 439 个脚本 / 77,745 行**未复核**（递归扫 12 万文件太慢，本次跳过）。

## 2. 分期执行

每期独立可回滚（一个 commit 或一个 `git revert`），验收脚本沿用现有 `verify-*`。

### ✅ P0 纯死代码（本次已完成，-762 行）

- 删文件：`capability/router.ts` 314、`capability/promise.ts` 98、`capability/memoryfeed.ts` 142
- 删符号：`server.ts` 的 `contractForTask` 41（与 `orchestrator.filterContractForTask` 重复）、
  `agentctx.ts` 的 `roleLine` + `assemblePrompt` + `MemberPromptInput` + `buildMemberPrompt` 142、
  `toolProfiles.ts` 的 `LEADER_TOOLS` 21、`planPolicy.ts` 的 `PLAN_TABLE_COLUMNS` 4
- 验证：`node:module` 类型剥离 108 个文件 0 语法错误；相对 import 只剩 3 个删前就坏的（`probe/*`）；
  产品级 e2e `verify-dsh-planmode-server.mjs` **13/13 通过**
- 注意：`PROGRESS.md` 里还有 `roleLine` / `buildMemberPrompt` 的历史记录，属变更日志，未改

### ✅ P1 审批合流（2026-11-24 已完成）

只剩一条链：`exit_plan_mode` → `pending_questions(kind=plan-review)` → `PlanReviewCard`。

已删：

| 目标 | 位置 | 行数 |
|---|---|---:|
| planProbe + planReviewCapability | `server.ts`（RPC）、`run-panel.jsx`（能力查询 + 「DSH 评审」按钮）、`scripts/e2e-plan-review.mjs` | ~70 |
| 旧计划卡门 | `server.ts` 的保存/批准/拒绝/风险审查（`savePendingPlan` → `createApproval('plan')` → `reviewPlan` → 聊天里的 `__approvePlan` 分支） | 80 |
| `pendingPlan` RPC + thread 字段 | `server.ts` | 25 |
| `reviewPlan` / `planRevise` | `server.ts` | 141 |
| `capability/planapproval.ts` | 整个文件 | 273 |
| `PlanApprovalCard` + `PlanEditDialog` + `approvePendingPlan` + 两处挂载 | `plan-approval-card.jsx`、`main.jsx` | ~120 |

`server.ts` 13,692 → **13,354**；UI 从 4,968 → 4,870 行，构建通过。

**没动的一处**：`ApprovalInbox`（审批面板）里还留着 `kind='plan'` 的历史展示分支。
它属于「5 套决策队列合并」（P3）的范围，而且现在没有新计划写入，
那条分支永远不会渲染 —— 等 P3 统一 `pending_questions` 时一起删。

验收：`verify-dsh-planmode-server.mjs` **13/13**、`verify-dsh-server-e2e.mjs` **16/16**、
`verify-imports.mjs` 87 文件 0 错。

### ✅ P2 通道收敛（2026-11-24 已完成，方案 A：单通道）

已落地：

- 删通道：`core/inproc.ts` 1,875、`core/engine.ts` 448、
  `own/{engine,agent,tools,pshell,compact,modes,history}.ts` ≈ 1,600；
  C# 旧后端 `AgentTeams/`（59 个 git 文件 / 13,766 行 / 693MB 含 obj+bin）整个删除
- `server.ts` 的 `callMember` 从 4 条分支（861 行）改成单通道：DSH 一次 boot，
  失败重试一次，不成功如实报错，不再降级；`server.ts` 14,347 → **13,712**
- DSH 事件面补齐到旧通道同档：新增 `onToolCall`（工具开始：steps/计步/实时目标）、
  `onLiveWrite`（写文件参数增量 → 代码区实时预览）、`cancelDshTurn`（「停止」真能停）
- 退役开关：`AT_DSH_RUNTIME`、`AT_OWN_ENGINE`、`AT_ALLOW_HEADLESS`；
  设置页 `own_engine` 字段保留但如实返回"已移除"
- 连带清理：`electron/main.js` 的 C# 兜底、`electron/package.json` 的 C#/vendor 打包项、
  `scripts/package-portable.mjs` 的 vendor 拷贝、`.github/workflows/ci.yml` 的 dotnet 流水线
- 验收：`verify-imports.mjs` 88 文件 0 语法错误 0 断链；
  `verify-dsh-planmode-server.mjs` **13/13**；`verify-dsh-server-e2e.mjs` **16/16**
  （含只读权限、团队工具落 tickets、5 成员并发、ask_user）



**vendor/ 没删**：endor/deepseek-harness（2.56GB，DSH monorepo 原样拷贝）在 inproc 删除后已无任何运行时引用，打包也不再复制（electron/package.json / package-portable.mjs 已去掉）。但它同时是 engine/ 的上游源码（engine/build.mjs 注释写明不依赖 vendor），删掉不可恢复且被 .gitignore 忽略，所以保留在原地；要腾磁盘可以直接删，不影响构建与运行。
**方案 B（两通道）已不需要**，本节省略。若要回退，`git revert` + 重新装回 vendor。

### P3 状态与事件合表（3–5 天，含迁移）

**已完成一部分（2026-11-24）**：

- `board_tasks` 停止创建（`core/board.ts` 的建表 + 索引删掉）—— 它只建表/删行、从没写过；
  `purgeTeamData` 里对 `board_tasks` / `team_runs` / `team_run_items` 的删除语句一并删掉
- `mcp-delegate.mjs` 这一份"工具账本"也没了（见 P4）

**刻意没动的两块**（不是纯死代码，是产品功能）：

| 目标 | 为什么不删 |
|---|---|
| `projects` / `project_tasks` / `project_memory` | 后端有一整套"项目模板"流程（`runMode` 里的项目分支 + `projectCreate` 等 RPC），0 行只是没人用；删掉要连功能一起删 |
| `identity_docs` / `identity_chunks` | `identity-panel.jsx`（583 行）仍在用；归 P5 的"删身份面板"一起处理 |

**已完成（2026-11-24）**：

- 记忆合一：`agent_memory` 并入 `memory_pool` —— `memories` / `memoryAdd` / `memoryClear`
  改读写记忆池（`memoryClear` 从"清全表"改为"只清当前组"），会话库不再建表，
  `purgeTeamData` 与诊断计数同步改掉。E2E 加了三条断言。
- 项目模式整个删掉（`server.ts` −399）：`runProjectAsync`（231 行）、`projectTasks` +
  模板读取（47）、`pickMemberFor`（32，本来 0 调用）、`projectStatus`/`projectStart`/`projectRun`
  三个 RPC（65）、`purgeTeamData` 的项目层（16）、`thread.project` 字段、以及
  `backend-ts/data/project-template.json`。理由：`projects` / `project_tasks` 两张表只写不读，
  前端 0 入口（UI 里唯一的 `project*` 是"项目技能"，另一套东西，保留）。

**已完成的第二块（2026-11-24）**：`ticket_events` 并入 `run_events`。

- 写入：三处 `INSERT INTO ticket_events` 改成 `recordTicketEvent()` →
  `run_events(type='ticket', task_id=<工单 id>, payload={from,to,by})`；
- 读取：工单列表的流转历史改读 `run_events`；
- 迁移：启动时把老库 `ticket_events` 一次性搬进 `run_events`，搬完 `DROP TABLE`（幂等）；
- 顺带修了个隐患：`ticket_events` 这张表 **TS 从来没建过**，新机器/新库派活那一步会直接炸，
  现在写在 TS 自己会建的 `run_events` 上。

**`board_events` 保留**，理由和 audit 的假设不同：它不是"日志"，是 `board_wait` 的
**唤醒游标**（`lastEventId` + 进程内 EventEmitter）。合进 `run_events` 会把
"事件日志"和"等待队列"两种语义混在一起，所以这张表留着，注释里写清定位。

剩下：

- `tickets` 为唯一真相；`work_run_items` 只存每轮结果；`delegations` 折进 `tickets.parent_id`
- 停写并删表：`board_tasks`、`team_runs`、`team_run_items`、`projects`、`project_tasks`、
  `project_memory`、`agent_memory`（全部 0 行）
- 决策队列：`pending_questions` 加 `kind`（plan-review / approval / gate / merge），
  停写 `approvals`、`decision_gates`、`pending_plans`、`pending_merges`；一个 `questionList` /
  `questionAnswer` 走完
- 事件：`run_events` 加 `scope`（ticket / board / run），先**双写**一个月，再停写
  `ticket_events` / `board_events`，最后删表删 RPC
- 验收：只查 `tickets` + `run_events` 就能还原"谁把活交给谁"；前端 `flowEvents.js` 只读这两处
- 风险：`approvals` 44 行是真实历史，迁移脚本要带上 `status`/`answer`/时间戳

### ✅ P4 团队工具单一来源（2026-11-24 已完成，方向与初稿相反）

查下来发现：**`mcp-delegate.mjs` 才是死的那一份** —— 唯一 spawn 它的进程是 `core/inproc.ts`，
通道收敛（P2）之后没有任何地方再拉起这个 stdio MCP server。

所以做法反过来：把它的 23 个工具逐个搬进 `own/teamTools.ts`（从 10 → 23），再删掉那个 826 行的
MCP server。工具面从此只有一份，而且能力不再漂移：

| 补进来的 13 个 | 走的 RPC |
|---|---|
| `get_delegation_status` / `cancel_delegation` | `delegateStatus` / `delegateCancel` |
| `board_wait` | `boardWait` |
| `run_smoke` | `smokeRun`（结论压成 steps/probes 摘要） |
| `start_service` / `service_status` / `stop_service` | `fileRun` / `runStatus` / `fileStop` |
| `terminal_open` / `terminal_send` / `terminal_read` / `terminal_signal` / `terminal_close` / `terminal_list` | `terminal*` |

验收：`verify-dsh-team-tools.mjs` 断言"工具面 23 个"且 13 个新工具都出现在模型请求里，
外加原有 board_publish 全链路（模型 → DSH scoped 工具 → `/cmd` → 回模型）—— **全过**。

**一个待决策**：成员任务轮仍按 `MEMBER_TOOLS` 白名单过滤（10 项），所以 terminal / service
这几个新工具目前只有负责人轮看得到。要不要给成员开 terminal，是"能力 vs tool schema 体积"
的取舍，没在这次里改。

### P5 前端与 CSS（3–5 天）

**已完成（2026-11-25，数据层）**：

- 交接聚合收进 `flowEvents.js`（`buildHandoffRows` / `handoffPairs`）；
- 工单状态流转表收进 `lib/tickets.js`：看板不再手写一份，和详情弹窗同源；
  `pickMember()` 也从组件搬到 lib（纯函数不该住在组件里）；
- 三个 UI 单测：`verify-flow-events` 9 条、`verify-ticket-actions` 10 条、
  `verify-plan-review-card` 7 条。

**已完成（CSS，2026-11-24/25）**：死规则、整条重复、重复声明都清了 ——
`.dag-*` 69 条/227 行、类名 0 引用的 209 条/685 行、跨文件同体重复 60 条/173 行、
同上下文重复声明 788 条、被覆盖声明 1,642 条、空规则 437 条；六个主文件 25,355 → **21,751**，
`!important` 4,534 → 3,610；新增 `ui-react/verify-css-integrity.mjs`（7 文件 × 6 项）。

剩下：

- 视图收敛 5 → 3：要合并 `flow-board` 的 tab 与 `ticket-board` 的列表入口 ——
  这是产品交互调整，需要你先确认"工单列表放哪"；
- CSS：**311 组同名不同体的覆盖规则 + 3,610 个 `!important`** 还没动 ——
  `!important` 在 `@layer` 之间是反序的，必须先把 `!important` 降到接近 0 才能安全分层；
- 删 `identity-panel.jsx` 583 行 + `identity_docs/chunks` RPC（等确认）
- 验收：build + 浅色/深色/窄屏三张截图对比 + 三个 UI 单测（已有）

### P6 消肿（5–10 天）

**已完成一部分（2026-11-24）**：

- `mdHtml` + `mdRender` 删掉（`server.ts` −159、`rpc/file.ts` −5）。
  证据：`mdRender` RPC 没有任何客户端调用；`server.ts` 用它生成的 `html` 字段，
  前端 JSX 里 grep 不到 `.html` 读取。删的时候连带 `html:` 字段和 `deps.mdHtml` 注入一起清。
- `withIdentity` 的 `AT_CONTEXT_MODE=legacy` / `AT_MEMBER_CARD=full` 两条旧分支删掉（85 → 31 行），  两个环境变量退役；静态规则只走 AGENTS.md，函数里只拼动态上下文（记忆池/信箱/团队规则）。
- **死代码复查（2026-11-25）**：删 `core/context.ts`（173 行，headless 孤儿）+ **25 个零调用导出函数**
  （`agentctx` 5 个旧提示词残留、`mergegate` 4 个、`providers` 3 个、`watchdog` 2 个等）+
  **37 个失效 import**。全仓库未用 import 现在 **0 个**。

剩下：

- `server.ts` 按域拆：**已起步（2026-11-25）** —— 故障转移 144 行搬进 `core/failover.ts`
  （`createFailover()`，配 15 条单测）；委派账本进 `core/delegations.ts`；
  `handlers` 已拆出 `rpc/{usage,environment,diagnostics}.ts`。`server.ts` 14,347 → **11,731**。
  下一步（按克隆检测结果排序）：
  1. 合并 `capability/verify.ts` 的 `SKIP_DIRS` 与 `capability/worktree.ts` 的 `HEAVY_DIRS`（两份忽略目录）；
  ~~2. 合并两个递归 walk~~ ✅ 2026-11-25 已完成（`core/walk.ts`）；
  ~~3. `core/orchestrator.ts` 里 3 处 `TaskOutcome` 构造~~ ✅ 2026-11-25 已完成（`markSkipped()`）；
  4. `handlers` 剩余 ~3,100 行继续按域搬（下一组：MCP 管理面 / `tool` 分发）。
- 回退路径删完后，`AT_STAGE`、`AT_ISOLATE`、`AT_OWN_MCP`、`AT_ALLOW_HEADLESS`、`AT_PLAN_PROBE`、
  `AT_PLAN_HUMAN_REVIEW`、`AT_MEMBER_CARD`、`AT_CONTEXT_MODE=legacy` 一起退役
- 修 128 行注释里的 `??`（多数是丢了一个汉字，可从上下文补）
- 测试：**已完成（2026-11-24/25）** —— `backend-ts/verify-all.mjs` 统一入口
  （发现 + 超时 + 结果表，`--fast` 跑 17 个快用例），`verify-lib/mock-llm.mjs` 共享假网关；
  **14 个带网关的脚本全部迁完**（含两个产品级 e2e），`verify-*.mjs` 里 0 处手写
  `createServer` 假网关、0 处手拼 SSE。
- 文档：**已完成（2026-11-24）** —— 新增 [docs/README.md](README.md) 作为唯一入口；
  `DEVELOPMENT.md`（621KB）与 `backend-ts/PROGRESS.md`（4,151 行）移到 `docs/archive/`
  并加了"已归档"横幅；现役只剩 ARCHITECTURE / RUNTIME / ADR / 本方案 / PROGRESS 五份。
  `own/README.md` 按现状重写（"摘工具"那节已经和 DSH plan mode 矛盾）

## 3. 需要你拍板

| # | 决策 | 选项 | 推荐 |
|---|---|---|---|
| 1 | 通道 | A 单通道 / B 两通道 / C 先冻结不删 | **A**：验收已经覆盖，兜底交给版本回滚 |
| 2 | 空表 | 立刻 `DROP` / 先停写下版本删 | **先停写 + 备份**，P3 里带迁移脚本 |
| 3 | 审批交互 | 只有计划进 `pending_questions` / 危险操作也进 | **都进**：一套卡片、一套 RPC |
| 4 | 前端视图 | 5 → 3 能否接受 | **能**：`flow-board` 本来就是容器 |

## 4. 先做哪一期

默认顺序 P1 → P2 → P3 → P4 → P5 → P6。P1 不依赖你的决策，可以先动；
P2 需要你选 A/B；P3 之后每期都要一次真机回归。
