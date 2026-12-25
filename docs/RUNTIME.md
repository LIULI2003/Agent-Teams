# AgentTeams 运行时与可靠性

## 启动

```powershell
# 后端
node --expose-internals --experimental-strip-types backend-ts/server.ts

# UI 构建并同步到 Electron
cd ui-react
npm run build:electron

# 正式 zip
# 解压后在程序目录启动 AgentTeams.exe；打包见 scripts/README.md
```

端口：直接跑 `node backend-ts/server.ts` 默认 **47900**（`AT_TS_PORT` 覆盖）；
Electron 外壳从 **47822**（`AGENTTEAMS_PORT`）起找空闲端口，再用 `AT_TS_PORT` 传给后端子进程
（旧文档写的 47991 来自已删除的 C# 便携启动器，2026-11-25 更正）。
数据库路径 `AT_DB`，工作区根目录 `AT_ROOT`。

## 可靠性开关

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `AT_TASK_CONCURRENCY` | 4 | 任务图并发上限 |
| `AT_TASK_SESSION` | `member` | 任务轮用哪条引擎会话：`member`=每个成员一个项目会话（跨任务复用，KV cache 命中）／`run`=每轮一个／`task`=每工单一个（旧行为） |
| `AT_DEP_INFER` | 开 | 依赖按证据推导（D22）：只有声明/文本引用上游产物才保留（降为文件级）；无证据的任务级 deps 拆掉；`0` 回滚 |
| `AT_AUTO_REVIEW` | 开启 | 高危任务自动模型审查；`0` 关闭 |
| `AT_LIVE_WRITE_CHARS` | 1MB | 文件实时预览上限 |
| `AT_MERGE_DELAY_MS` | 0 | 合并前的调试延迟，用于注入 merge 中断 |
| `AT_DISPATCH_DB` | 关 | `1`=任务尝试（dispatch）落 `run_dispatches` 表：同任务旧尝试标 `stale`、outbox 必带 `dispatchId`、迟到结论与迟到心跳被丢弃；默认关（内存栅栏） |
| `AT_DISPATCH_ID` | 空 | **传给成员 CLI** 的本次 dispatch 凭证；CLI 写 outbox 时必须原样带回（`AT_DISPATCH_DB=1` 时缺失/不匹配会判 stale） |
| `AT_AGENT_ADAPTER` | 关 | `1`=走 Agent Adapter 注册表（Tier 1 Claude/Codex/DSH）做版本/能力体检并写 trace；`0`=旧 preset 分支（argv 两边共用，行为不变） |
| `AT_CLI_FALLBACK` | 开 | `0`=CLI 不可用时不回退内置 DSH（不推荐，通常只在排查"到底哪家坏了"时临时关） |
| `AT_WORKTREE` | 关 | `1`=每个任务一个 git worktree（Orca 对齐 R2）：成员在树内写、验收在树内做，成功后合回主工作区；冲突则该任务 blocked、树保留。要求工作区是 git 仓库根，且不能和 `AT_STAGE=1` 同时用 |
| `AT_WORKTREE_KEEP` | 关 | `1`=任务失败时保留 worktree 供排查（合并冲突永远保留，不受此开关影响） |
| `AT_WORKTREE_SHARE` | `node_modules,.cache` | 以 junction/symlink 接进 worktree 的共享目录（逗号分隔；必须是 gitignored 的单层目录） |

> 2026-11-26：任务轮不再默认每单新建 DSH 会话（`task-<id>`）。DSH 自己的用法是
> 同一个 agent 会话连续干，任务边界只是一条新消息 —— 每单新建会把系统提示 / AGENTS.md /
> 项目上下文全部重喂一遍，KV cache 全冷，首 token 慢几十秒。默认切到 `member`；
> 发现上下文串味时用 `AT_TASK_SESSION=task` 退回旧行为。

> 测试关卡使用独立的 `test-gate-<runId>` 会话：同一轮里的多个测试任务复用同一条
> 测试员上下文，不再为 `test-t1`、`test-t2` 分别冷启动；测试提示词会明确当前任务边界，
> 旧测试结论不会被算进新任务。不同轮次仍互相隔离。

> 测试类任务使用独立的工具步数预算（最低 40，最多 56）。续跑账本会保存
> `phase / role / milestone`，避免 `phase=test` 丢失后把测试任务当普通开发任务执行；
> 只产出 Markdown 的 Review 任务不会再被“启动服务冒烟”替代。

> 2026-11-25 更正：这张表原来还有 `AT_PLAN_AUTO_REVIEW` 和 `AT_TOOL_GUARD` 两行 ——
> **这两个开关在代码里已经不存在了**（随旧计划卡和旧工具网关一起删的）。
> 同时把 `AT_TASK_CONCURRENCY` 的默认值从 2 改成实测的 **4**。

## 实时输出（2026-11-26 抄 DSH）

浏览器只连一条 `/events` WebSocket，服务端给它开三条逻辑流：

| 流 | 机制 | 内容 |
|---|---|---|
| `thread` | 1.2s / 变了才推 | 全量会话视图（消息、工单、账本、审批…；带 `pendingPlanQuestion`，刷新后第一帧就能恢复审批卡） |
| `steps` | 800ms / 变了才推 | 最近 60 条工具步骤（tail 截 800 字） |
| `live` | **事件驱动**：回调里 `publishLive` 增量，40ms 合并一帧；打开时 + 每 2s 补一帧 `full:true` 快照 | `streams` / `reasoning` / `thinking`（截尾）、变更的步骤（含后台 job 的 `tail`）、`question`（计划审批）、`workers`（工人卡终态：任务 end blocked/done 后卡片停止转圈并显示「已阻塞/已完成」，2026-11-27） |

> 2026-11-26 第二轮：`live` 从"服务端 150ms 轮询快照、JSON 变了才推"改成**事件订阅** ——
> 和 DSH 客户端一样，`onDelta` / `onTool` / job output 来一条就往总线丢一条增量，
> 首 token 不再被固定节拍拖慢，空闲时也不再空转算快照。`full:true` 帧用于首屏、
> 断线重连和丢帧自愈，前端按"合并补丁 / 整体替换"两种方式处理（`applyLive`）。

四件事因此变得可见：

- **worker 的流式正文**：以前前端把接活成员过滤掉了，GLM/Qwen 只有工具行，正文要等任务结束
  落库才出现 —— 看起来"静默几十秒"。现在接活成员进「成员执行卡」（一行实时预览，点开展开），
  不占聊天气泡。
- **后台命令的日志**：`pwsh` 用 `run_in_background`（或 `timeoutMs` 超时自动转后台）后，
  DSH `jobs` 的 output ring 增量通过 `onToolUpdate` 归位到工具步骤，执行卡显示最后两行。
- **推理流**：`reasoning` 尾部在思考框里做实时预览（原文仍默认收起）。
- **计划审批卡**：审批问题一落库就 `publishQuestion` 推 `question` 帧，
  前端立刻弹「批准 / 继续规划」卡 —— 不再等 `questionList` 的轮询（兜底从 1.2s 放宽到 5s）。

## 计划轮（同会话、不预跑诊断）

- `plan mode` 是**同一个 agent 会话**里的软提示：不再用 `sessionTag: 'plan'` 另开 DSH 会话，
  系统提示 / AGENTS.md / 项目上下文都复用，不会为计划卡多付一次冷启动。
- 报错类需求不再先单独跑一轮只读诊断：诊断折进 plan mode 的探索步骤（`read`/`grep` 定位根因 →
  写进计划）；只有 `auto`（无人值守、走 JSON 计划）才保留独立诊断调用。

## 风险与审批

- 计划：`reviewPlan` → `approvals.review`；`safe=false` 时批准返回 `plan-risk`，必须 `__acceptRisk=true`。
- 任务：`reviewTask` → `run_checkpoints phase=review`；高危任务命中则进入 `paused` 并创建 `destructive` approval。
- 工具：`tools.guard` 在执行前拒绝真实破坏命令；`echo`/`Write-Output`/`printf` 打印敏感文本不拦截。
- **文件观察策略**（2026-11-27，DSH `fs-fs-observation-policy`）：覆盖**已存在**文件前必须先 `read`
  （否则 `file has not been read`）；read 之后文件被外部改过，写入返回 `changed since it was read`，
  要重新读再写。新建文件不受影响。`AT_DSH_OBSERVATION=0` 可整体关闭。
  观察状态**不跨轮**（每轮 agent 会话重建），所以每个覆盖动作都在同一轮里"先读后写"。
- **审批策略**（2026-11-27，DSH `interaction-user-approval`）：会话设置里选「需要时问我 / 从不询问」
  （`approval.<gid>` = `ask` / `never`）。是否发起审批完全由 DSH 的原生 `approval/request`
  决定（当前主要是工具申请更宽沙箱权限）；产品不再扫描命令或文件内容判断“危险动作”。
  ask：原生请求落 `approvals` 表 + 推送弹卡，等前端决定；never：原生请求直接 `rejected`
  （不弹卡、不排队）。两种模式的审计都记在会话事件
  `approval/asked` → `approval/decided`（轨迹页可回放）；一次性 grant（`allowed-once`），
  没人回答就 `unavailable`（fail-closed）。**子 agent 默认 `never`**（DSH 委托会话不能弹卡）：
  子 agent 的提权请求直接拒绝，不问父轮应答器。
- **权限档**（2026-11-27，DSH `interaction-permission-presets` 的产品版）：设置页的「权限档」
  一次写 sandbox + approval 两个设置 —— 只读 / 标准 / 完全 / 无人值守（完全 + never）；
  单改下面两个旋钮也能用，反推对不上任何档位时显示「自定义」。
- **成员能力预设**（2026-11-27，DSH `preset-agent-preset` 的产品版）：成员编辑框里的
  「沙箱 / 工具白名单」存 `settings.memberPreset.<id>`；规则是**只能收紧**——沙箱取更严，
  工具与角色白名单取交集，坏 JSON 当没有。成员人格仍来自 `agents.system_prompt`。
- **重复工具调用守卫**（2026-11-27，等价 DSH `repeat-tool-reminder`，engine 这一版没有该包）：
  同一工具 + 同一参数前 N 次放行（`AT_REPEAT_TOOL_LIMIT`，默认 3；0 关闭），第 N+1 次在
  `tools/pre-execute` 直接拒绝并提示换参数/换工具/汇报；`job_output` / `job_list` 豁免；
  读工具按文件归一化，换 `offset` / `limit` 反复读同一文件也算重复；计数**每轮重置**，不会跨轮误杀。
- **工具调用超时**（2026-11-27，等价 DSH `tool-call-timeout-policy`，engine 这一版没有该包）：
  用 `tools/execute` 包装给每次执行一个预算（`AT_TOOL_TIMEOUT_MS`，默认 600000ms；0 关闭；
  取整轮动态读）。超时 abort 工具信号并抛结构化错误，提示改用 `run_in_background`。
  工具定义自己声明的 `timeoutMs` 优先；`ask_user_question` / `exit_plan_mode` / `job_output` /
  `job_list` / `subagent*` / `workflow` 豁免（它们"慢"是正常语义）。
- **出站 HTTP 代理**（2026-11-27，DSH `util-http-proxy`）：boot 时读 `HTTP_PROXY` / `HTTPS_PROXY` /
  `NO_PROXY`（大小写都认），装成 undici 的全局 dispatcher；走 fetch 的能力（`web_fetch`、
  MCP streamable-http）生效。没有这些变量时策略为 none，行为不变。
  自研的 LLM HTTP 客户端（`own/llm.ts`）不走这个 dispatcher —— 要代理模型请求请把 base_url 配成可达地址。
- 统一入口：待确认列表、审批历史、计划版本、风险详情、过期拒绝。

## MCP（2026-11-27）

- 配置：设置页「MCP 服务器」写 `settings.mcp_servers`（JSON 数组：`name/command/args/env/cwd/timeoutMs`）。
- 成员轮：`server.ts` 每轮把配置翻成 DSH `mcp-client` 的 `mcpServers`（boot 时挂载），
  工具名是 `mcp__<归一化 serverName>__<工具名>`。**配置签名变化 → 下一轮起轮前重置运行时并重新 boot**（不用重启 App）。
- 可见性：负责人/普通轮全量；**成员任务轮**（`MEMBER_TOOLS` 白名单）也放行 `mcp__*`；
  **只读 / 计划轮遮住**（MCP 的外部副作用不受 sandbox 约束，不能当只读工具用）。
- 面板：`rpc/mcp.ts` 的 `mcpTools` / `mcpCall` 走 `own/mcpPanel.ts` —— 起一次性
  cordis Context（systemPrompt + tools + mcp-client），连一次、用完销毁。
- `serverName` 归一化成 `[A-Za-z0-9_-]{1,32}`：中文名会变成 `mcp`，多个撞名自动加 `_2` 后缀。

## 追踪导出（OTLP，2026-11-27）

- 配 `AT_OTEL_ENDPOINT`（如 `http://127.0.0.1:4318`）后，每个 turn 导出一个
  OTLP/HTTP **JSON** span（`agent.turn`），session 事件作为 span events（每轮最多 300 个）；
  属性含 `session.id` / `session.cwd` / `agent.name` / `llm.model`。
- 默认**关闭**；导出异步、5s 超时，失败只告警，不阻塞任务；`AT_OTEL_SERVICE` /
  `AT_OTEL_HEADERS`（JSON）可选。资源属性带 `anonymous.id`（DSH 匿名用户 id 口径，
  只用于关联，不含个人信息）。
- 为什么自写：`engine/` 缺 `dsh-otel` 服务包，`session-telemetry-otel` 无法挂载。
  这是最小兼容版（turn 级 span），不是完整的 per-event telemetry；collector 用标准
  OTLP/HTTP JSON 接收即可（Jaeger/Tempo/OTel Collector 都支持）。
- **反馈会话日志（2026-11-27，抄 DSH `otel` + `session-telemetry-otel`）**：
  `engine/otel` 已补进仓库并在 boot 挂成 `ctx.otel`；配 `AT_OTEL_FEEDBACK_URL`
  （或由 `AT_OTEL_ENDPOINT` 推导 `/v1/logs`）时挂 feedback backend，走
  `createSessionLogReporter` → OTLP/HTTP logs。注意 DSH 的 backend **只上报 canonical
  feedback 提交**（`FEEDBACK_ONLY`，`emit()` 是 no-op）；产品目前还没有 feedback 事件来源，
  所以这条链路是"接好待用"。

## 长期记忆检索（2026-11-27）

- 轨迹页的「搜历史会话」走 DSH 的 `session-query-sqlite`（SQLite FTS5）：
  索引文件 `Release/data/dsh-sessions/session-query.sqlite`，按最强匹配事件给会话排序，
  返回带上下文的 snippet；不再是逐会话扫事件。
- `node:sqlite` 不可用 / 索引损坏 / 被占用时自动回退到逐会话扫描（语义一致，只是慢）。
- 索引是**派生缓存**：删掉会自动重建，不影响会话日志本身。
- **审计导出**：轨迹页「导出」用 DSH `session-log-export` 的纯函数生成
  `<sessionId>-<时间>.md`（按轮次）与 `.jsonl`（原始事件），写到 `Release/data/exports/`；
  导出物是派生文件，可随时重导。

## 运行恢复

```text
execute → verify → merge → done|interrupted|paused
```

- `run_checkpoints` 记录 execute/verify/merge 级检查点。
- 崩溃重启后 `reconcileRunCheckpoints` / `recoverRunCheckpoints` / `resumeFromLedger` / `resumeVerify`。
- pending merge 跨重启保留，`phase=merge`。
- 合并幂等：重复 `mergeApply` 同一 mergeId 返回 `already=true`。
- `run_events` 追加式时间线，可在运行面板回放、暂停、拖拽。

## 产物

- `.agentteams/<runId>/PRD.md`、`ARCH.md`、`API.md`、`TASKS.json`、`PROGRESS.md`。
- `REPORT.md`：任务表（含输出摘要）、检查点、改动、事件、审批。
- 运行面板「导出报告」可下载同一份 Markdown。

## UI

- TaskGraph：拖动、撤销、布局持久化、连线、应用为依赖、环检测、按成员/阶段折叠。
- 任务证据：任务图、工单弹窗、运行面板三处可看 checkpoints/diff/verify/时间线。
- 运行面板：暂停/继续/重试/验证/合并/风险放行/导出报告。
- 任务图节点 → 工单证据；连线 → 应用依赖；拖动 → 撤销；按成员/按阶段折叠。
- 运行面板：重试、回放、暂停/继续、进度拖拽。
- 安装包 UI 冒烟：用真实 Electron 窗口开放 CDP 后运行
  `node scripts/e2e-portable-ui.mjs --cdp=9222`；脚本名来自旧目录结构，连接方式仍是 CDP。

## 交互与许可证

- Agent 运行面板、TaskGraph 交互均为本仓库原创实现；Agent Zero / SuperAGI 只参考“运行管理”的 UX 组织方式，不复制其代码。
- 节点画布参考 Dify / Langflow 的交互习惯（缩放、拖动、连线、折叠），不复制其代码或资源。
- 新增第三方代码必须确认 license 并在提交说明中记录来源。

## 自检

```powershell
node scripts/check-server-boot.mjs
node scripts/check-backend-imports.mjs
```

## 已知缺口

- 工作模式规划轮（2026-11-24，DSH 引擎默认、有人在场的交互轮）已改走 DSH 原生 plan mode：负责人进入 `plan/mode`，**工具全部保留**（sandbox 只读兜底）、**步数由模型决定**，用 `exit_plan_mode` 提交 **Markdown 计划**；前端 composer 弹出计划评审卡（`Approve / Keep planning`），批准后同一轮解析 Markdown 任务表直接派活，不再落 `pending_plans` 旧计划卡。E2E：`backend-ts/verify-dsh-planmode.mjs`（运行时：工具保留 + Keep planning 改稿再提交）、`backend-ts/verify-dsh-planmode-server.mjs`（产品级：问题落库 → Approve → 派活）、`backend-ts/verify-plan-markdown.mjs`（Markdown 任务表解析）。
- 计划有效性只比较**项目内容**（源码/配置/文档/锁文件）；数据库、日志、缓存、`AGENTS.md`、`.agentctx`、`.agentteams` 等运行产物不参与，避免后台写入让用户的 Approve 被误判过期。指纹按工作区独立计算，旧版裸 hash 保持兼容；用例：`backend-ts/verify-plan-review-workspace.mjs`。
- **计划审批只有一条链**（2026-11-24）：`exit_plan_mode` → `pending_questions(kind=plan-review)` → 计划评审卡。旧 JSON 计划卡（`pending_plans` + `approvals(kind=plan)` + `reviewPlan`/`planRevise`）与 `planProbe` 诊断按钮已删除，`AT_PLAN_FLOW`/`AT_PLAN_APPROVE`/`AT_PLAN_AUTO_REVIEW`/`AT_PLAN_PROBE`/`AT_PLAN_HUMAN_REVIEW` 一并退役。`AT_PLAN_REVIEW_TIMEOUT_MS` 控制评审等待上限（默认 30 分钟）；`AT_PLAN_TURN_TIMEOUT_MS` 控制规划轮本身（默认 60 秒，只思考不产出时取消并如实报错，不自动重试）。
- **UI 设计闸只有一条链**（2026-11-28）：计划拆分后识别真实前端开发任务 → 首个前端任务调模型前创建 `pending_questions(kind=ui-design)` → 前端选择整套 Kit → 答案注入该轮所有前端任务。首条用户消息不触发；纯后端/测试任务不触发；`AT_UI_DESIGN_TIMEOUT_MS` 控制等待上限（默认 30 分钟）。
- **设计台默认关闭**（2026-12-06）：设计台当前不可用（方向空等 120s、简报乱码、卡片错位），`createUiDesignGate` 默认 `enabled=false`；设 `AT_UI_DESIGN=1` 才恢复。关闭时前端任务直接开工，不再被 UI 预检拦住。
- **任务预算按规模变化**（2026-11-28）：工具步数不再固定 18 步，而是 `max(AT_MAX_STEPS, 16 + 产物数×2)`，封顶 32；短小的单产品需求最多拆 4 个实质任务，避免重复 Review/构建把墙钟时间拖长。
- **模型请求有三级超时看门狗**（2026-11-30）：`AT_DSH_FIRST_EVENT_MS`（默认 90s）防止网关建连后完全无响应；`AT_DSH_FIRST_OUTPUT_MS`（默认 120s）防止只输出隐藏思考却迟迟没有正文或工具调用；`AT_DSH_IDLE_MS`（默认 90s）防止流式输出中断后永久等待。等用户回答和工具正在执行时会暂停看门狗。超时或用户停止都会直接 abort 底层 HTTP 请求，并进入成员故障转移。底层首字节/静默超时由 `AT_LLM_FIRST_BYTE_TIMEOUT_MS`（默认 90s）兜底。用例：`backend-ts/verify-dsh-timeouts.mjs`。
- **2026-11-24：own / inproc / headless 三条回退通道已删除**，`AT_ALLOW_HEADLESS`、`AT_OWN_ENGINE`、`AT_DSH_RUNTIME` 一并退役；`readOnly` 与 `maxSteps` 现在由 DSH 的 sandbox / agent-loop 层强制（工具层摘写工具 + 超预算 cancel 本轮）。
- **记忆只有一池**（2026-11-24）：旧的 `agent_memory` KV 表并入 `memory_pool`；设置页「长期记忆」读写的都是记忆池，`memoryClear` 只清当前组。`AT_CONTEXT_MODE=legacy` 与 `AT_MEMBER_CARD=full` 两条旧提示词分支也删了 —— 静态规则只走 AGENTS.md。
- `blockedAfterRounds` 已按 `blockedKey` + `blockedRounds` 实现：同一阻塞条件连续达到阈值才 blocked，条件变化或有新完成任务会清零；`goal-blocked-test` 通过。
- `run_checkpoints` 除任务开始/结束外，每次 attempt 开始也写入检查点（`onTaskAttempt`），返工两次可在时间线和报告中看到。
- 工具级是规则拦截，还不是工具级模型审查。
- merge 执行中 kill 已有 `AT_MERGE_DELAY_MS` 注入验证。
- 运行面板未覆盖真实 busy 的暂停/停止点击。
- 任务图布局刷新恢复已有 Electron 冒烟断言。

## 全部开关（76 个）

> 从代码里扫出来的全量清单（默认值是自动推断的，抓不到就写 `—`，以代码为准）。
> 常用开关的解释在上一节；这里是"还有哪些能调"。

<!-- BEGIN:env-table（自动生成，别手改） -->
| 开关 | 默认 | 定义处 | 引用 |
|---|---|---|---:|
| `AT_AGENTS_MAX_BYTES` | — | `own\dshRuntime.ts:352` | 4 |
| `AT_AGENT_ADAPTER` | — | `server.ts` / `capability\agentAdapters\index.ts` | 5 |
| `AT_AUTO_JUDGE` | — | `server.ts:9058` | 3 |
| `AT_AUTO_MERGE` | 设为 '1' | `server.ts:317` | 2 |
| `AT_AUTO_REVIEW` | 不等于 '0' | `server.ts:2759` | 1 |
| `AT_BUILD_CACHE_TTL_MS` | 300000 | `own/buildCache.ts` | 1 |
| `AT_CIRCUIT_BREAK` | — | `core\circuitBreak.ts:90` | 1 |
| `AT_CLI_TEAM` | — | `core\orchestrator.ts` / `server.ts` | 4 |
| `AT_CLI_FALLBACK` | — | `server.ts` / `capability\agentAdapters\index.ts` | 3 |
| `AT_CONTRACT_CHARS` | 12000 | `server.ts:974` | 1 |
| `AT_CONV_DIR` | — | `server.ts:5724` | 1 |
| `AT_DB` | — | `server.ts:177` | 3 |
| `AT_DEFAULT_PERM` | — | `server.ts:151` | 2 |
| `AT_DELEGATE_MAX_DEPTH` | — | `rpc\delegate.ts:140` | 2 |
| `AT_DIAG_STEPS` | 8 | `server.ts:1470` | 1 |
| `AT_DISPATCH_DB` | — | `server.ts` | 4 |
| `AT_DISPATCH_ID` | — | `capability\memberCli.ts` | 1 |
| `AT_DSH_ASK_TIMEOUT_MS` | — | `server.ts:5092` | 1 |
| `AT_DSH_FEATURES` | — | `own\dshRuntime.ts:11` | 4 |
| `AT_DSH_FIRST_EVENT_MS` | 90000 | `own\dshRuntime.ts:805` | 1 |
| `AT_DSH_FIRST_OUTPUT_MS` | 120000 | `own\dshRuntime.ts:809` | 1 |
| `AT_DSH_IDLE_MS` | 90000 | `own\dshRuntime.ts:813` | 1 |
| `AT_DSH_OBSERVATION` | `1` | `own\dshRuntime.ts:366` | 1 |
| `AT_DSH_PREWARM` | `1` | `server.ts:6872` | 1 |
| `AT_DSH_SANDBOX` | '' | `own\dshRuntime.ts:305` | 2 |
| `AT_DSH_SESSIONS` | '' | `own\dshRuntime.ts:107` | 2 |
| `AT_FAST_DEPS` | — | `core\orchestrator.ts:420` | 2 |
| `AT_ISOLATE` | — | `server.ts:2006` | 4 |
| `AT_LIVE_WRITE_CHARS` | 1024 | `server.ts:6776` | 1 |
| `AT_LLM_FIRST_BYTE_TIMEOUT_MS` | 90000 | `own\dshLlmAdapter.ts:168` | 1 |
| `AT_MAX_STEPS` | 18 | `server.ts:2145` | 1 |
| `AT_MAX_TASKS` | — | `server.ts:1327` | 3 |
| `AT_MEMBER_NAME` | — | `capability\memberCli.ts:481` | 1 |
| `AT_MERGE_DELAY_MS` | 0 | `server.ts:7438` | 1 |
| `AT_MOCK` | — | `rpc\environment.ts:168` | 2 |
| `AT_OTEL_ENDPOINT` | — | `capability\otelTrace.ts:31` | 1 |
| `AT_OTEL_FEEDBACK_URL` | — | `own\dshRuntime.ts:127` | 1 |
| `AT_OTEL_HEADERS` | — | `capability\otelTrace.ts:40` | 1 |
| `AT_OTEL_SERVICE` | 'agent-teams' | `capability\otelTrace.ts:35` | 1 |
| `AT_OUTPUT_BUDGET` | — | `server.ts:3603` | 2 |
| `AT_OWN_APPROVAL` | — | `server.ts:6240` | 2 |
| `AT_DEP_INFER` | 不等于 '0' | `core\orchestrator.ts` | 1 |
| `AT_PING_TIMEOUT_MS` | 20000 | `server.ts:5551` | 1 |
| `AT_PLAN_OUTPUT_BUDGET` | Math.max(maxTokens, 32768 | `server.ts:1424` | 1 |
| `AT_PLAN_REVIEW_TIMEOUT_MS` | — | `server.ts:5092` | 1 |
| `AT_PLAN_TURN_TIMEOUT_MS` | 60000 | `server.ts` | 1 |
| `AT_PLAN_THINKING` | 'low' | `server.ts:1437` | 1 |
| `AT_RAG_URL` | 'http://127.0.0.1:47830' | `capability\tail-commands.ts:52` | 1 |
| `AT_RALPH_MAX_ROUNDS` | 8 | `server.ts:7766` | 1 |
| `AT_RALPH_STEPS` | 24 | `server.ts:9217` | 1 |
| `AT_RALPH_TEAM` | '1' | `server.ts:9216` | 1 |
| `AT_RALPH_THINKING` | 'off' | `server.ts:9176` | 1 |
| `AT_REASONING_TAIL` | 8000 | `server.ts:3585` | 1 |
| `AT_REPEAT_TOOL_LIMIT` | 3 | `capability\repeatGuard.ts:108` | 1 |
| `AT_REPLAN` | 不等于 '0' | `server.ts:2900` | 1 |
| `AT_REPLAN_MAX` | — | `server.ts:2896` | 2 |
| `AT_REPLAN_TASKS` | 3 | `server.ts:2910` | 1 |
| `AT_REVIEW_REWORK_MAX` | 1 | `server.ts:3636` | 2 |
| `AT_ROOT` | — | `capability\lsp.ts:19` | 12 |
| `AT_RUN_ID` | — | `capability\memberCli.ts:483` | 1 |
| `AT_ROUND_VERIFY_TIMEOUT_MS` | 15 | `rpc\tasks.ts:229` | 3 |
| `AT_RUN_INPUT_BUDGET` | 400000 | `server.ts:3644` | 1 |
| `AT_STAGE` | — | `server.ts:2005` | 3 |
| `AT_STALL_MS` | — | `capability\watchdog.ts:49` | 2 |
| `AT_TASK_CONCURRENCY` | 4 | `server.ts:2087` | 2 |
| `AT_TASK_DEADLINE_MS` | 45 | `server.ts:2083` | 1 |
| `AT_TASK_INPUT_BUDGET` | 200000 | `server.ts:3645` | 1 |
| `AT_TASK_MAX_FAILURES` | 3 | `rpc\runcontrol.ts:110` | 1 |
| `AT_TASK_ATTEMPTS` | 2 | `server.ts:2266` | 1 |
| `AT_TASK_ID` | — | `capability\memberCli.ts:482` | 1 |
| `AT_TASK_RETRY_BACKOFF` | 5 | `server.ts:2267` | 1 |
| `AT_TASK_SESSION` | 'member' | `core\live.ts:99` | 1 |
| `AT_TASK_TEST_GATE` | — | `core\orchestrator.ts:217` | 3 |
| `AT_TASK_THINKING` | — | `server.ts:6497` | 2 |
| `AT_TASK_VERIFY_TIMEOUT_MS` | 5 | `core\orchestrator.ts:927` | 1 |
| `AT_TEST_STEPS` | 12 | `core\testGatePolicy.ts` | 1 |
| `AT_TEST_TIMEOUT_MS` | 480000 | `core\testGatePolicy.ts` | 1 |
| `AT_TOOL_TIMEOUT_MS` | 600000 | `capability\toolTimeout.ts:45` | 1 |
| `AT_UI_DESIGN` | — | `core\uiDesignGate.ts` | 1 |
| `AT_UI_DESIGN_MODEL_TIMEOUT_MS` | 90000 | `server.ts` | 1 |
| `AT_UI_DESIGN_TIMEOUT_MS` | — | `server.ts:5580` | 1 |
| `AT_UI_PREVIEW_START_MS` | 45000 | `rpc\uiPreview.ts` | 1 |
| `AT_TEST_MODE` | — | `core\orchestrator.ts:786` | 2 |
| `AT_TS_PORT` | 47900 | `server.ts:92` | 1 |
| `AT_VERIFY_CMD` | '' | `capability\verify.ts:380` | 2 |
| `AT_WATCH_MS` | 3000 | `server.ts:10147` | 1 |
| `AT_WORKTREE` | — | `server.ts` | 3 |
| `AT_WORKTREE_KEEP` | — | `server.ts` | 1 |
| `AT_WORKTREE_SHARE` | node_modules,.cache | `server.ts` | 1 |
| `AT_WORK_OUTPUT_BUDGET` | — | `server.ts:3604` | 2 |
<!-- END:env-table -->
