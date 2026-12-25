# DSH 架构对照表（2026-11-27）

> 用途：拿用户给的那张「Agent 平台架构图 → DSH 源码」对照表，逐行核对**我们这个 app 落在哪**。
> 每行给三件事：**我们现在的落点（可点开的文件）**、**和 DSH 的差异**、**要不要动**。
>
> 读法：✅ 对齐 / 🟡 部分对齐 / ⚠️ 有意不同（DSH 也没有或产品有意取舍）/ ❌ 还没做。
> 只写"现状 + 差异"，不重复 DSH 那边的事实 —— 原表在用户手里，PROGRESS 里有逐轮变更。
>
> 维护规矩（同 [README](README.md)）：**代码变了就改这张表**，状态升级/降级都要留一句为什么。

---

## 一、17 个模块

| # | 图中模块 | 我们的落点 | 状态 | 差异与下一步 |
|---|---|---|---|---|
| 1 | 用户（聊天 / Slack / API） | Electron 窗口 → `ui-react/src/main.jsx`；preload 桥 `electron/preload.js` → `window.agentTeams.invoke`；HTTP `POST /cmd`（`server.ts` 的 `handleCmd`）；WS `/events`、`/pty`（`server.ts` 的 upgrade 分支） | 🟡 | 桌面 / 浏览器直连 / 团队工具三条入口都在；**SDK（stdio JSON-RPC）和 ACP 没暴露** —— `engine/sdk-server`、`engine/acp-acp` 在仓库里但 `own/dshRuntime.ts` 没挂。没有 Slack 适配器（和 DSH 一致）。要外部程序接入时再加一个 host 壳，不要改 `/cmd` 语义 |
| 2 | 智能体网关 | `/cmd` 一个 RPC 入口（`handlers` 对象：`server.ts:7428`，1,834 行 / 173 个 handler，**18 个域已拆到 `backend-ts/rpc/`**）；`/events` 一条 WS 承载 thread / steps / live 三条逻辑流（`core/live.ts`） | ⚠️ | **不是业务网关**：没有鉴权、限流、路由策略（本地单用户产品，和 DSH 的 `api-gateway` 定位一致）。多窗口/外部脚本共用同一个 `/cmd`，靠 `X-AT-Token`（浏览器直连时）区分。**不打算加**；真要远程多租户再单独设计 |
| 3 | 智能体编排器 | 产品编排：`server.ts` 的 `runMode`（`server.ts:1113`）+ `core/orchestrator.ts`（任务状态机）+ `core/runtime.ts`；单轮执行：`own/dshRuntime.ts` 的 `runDshTurn` 挂在 DSH `core-agent` + `core-agent-loop` + `core-session` 上 | ✅ | 架构和 DSH 一致：**没有中心编排服务**，多 agent 靠 DSH `subagent`（默认开）+ `workflow`（`AT_DSH_FEATURES` 可开）+ 产品自己的 goal/round 驱动。团队这种跨轮编排（规划→派活→验收→合并）是产品层，DSH 没有对应包 |
| 4 | 大模型路由器 | `llm-llm`（adapter 注册表）+ `llm-llm-retry`（`dshRuntime.ts:382` 起）+ `llm-token-meter`；每个成员一个 adapter（`own/dshLlmAdapter.ts`，provider 名 `at-<hash>`，模型由 `model.select()` 指定）；`core/failover.ts` 做成员级故障转移 | ⚠️ | **DSH 没有跨模型自动兜底链，我们有**（成员 429/余额不足时换人接着干）。这是产品取舍，与"按质量/延迟自动选模型"无关 —— 那个仍然没有。要接新厂商：走 `capability/providers.ts` 的 34 家目录 + `dshLlmAdapter`，不要在各处写 if |
| 5 | 身份与认证 | 本地优先：无登录；API key 用 DPAPI 加密存库（`core/dpapi.ts`）；**匿名用户 id（2026-11-27，DSH `identity-anonymous-user-id`）：`telemetryRecord` 与 OTLP 资源都带 `anonymous.id`** | ✅ | 和 DSH 一致：**没有 SSO / OAuth 多租户 / RBAC**；匿名 id 只用于 telemetry/feedback 关联（`.anonymous-user-id`，不含个人信息）。DSH 的 `credentials-authorization` / `api-account-controller` 没挂——本地产品用不到，要做云同步时再上 |
| 6 | 智能体注册中心 | "智能体" = `groups`/`agents` 表里的成员 + `core/agentctx.ts`（工作区 `AGENTS.md` 托管段 + `.agentctx/<成员>.md` 身份卡）+ `core/planPolicy.ts`（系统提示分节）+ `skill-skill`（`Release/data/skills`，`dshRuntime.ts:423`）+ **成员人格（`agents.system_prompt` → `product:member-persona`）** + **成员能力预设（`settings.memberPreset.<id>`：工具白名单 + 沙箱，2026-11-27）** | ✅ | 身份/名册/技能/人格/工具/沙箱都能按成员声明，规则是"只能收紧"（工具取交集、沙箱取更严）。**仍不是 DSH 的 preset 文件格式**（没挂 `preset-agent-preset-registry`，会话头 `agentPreset` 为空），但产品语义已对齐：一个成员档案决定提示 + 工具 + 沙箱 |
| 7 | 记忆服务 | 短期：`core-session` 事件 + `compaction-basic`（`dshRuntime.ts:330`）+ `tool-result-pruner` + `spill`（`:386`，12.5k 内联上限）；长期：`session-persistence-jsonl`（`:373`，`Release/data/dsh-sessions`）+ **`session-query` 冷读 + `session-query-sqlite`（FTS5，2026-11-27）**（`core/trajectory.ts`） | ✅ | 和 DSH 一致：**没有向量库/用户画像**，长期记忆就是"可检索的会话存档"。检索现在走 DSH 的 SQLite FTS5 索引（`session-query.sqlite`，按最强匹配事件排序 + snippet），`node:sqlite` 不可用时回退到逐会话扫描 |
| 8 | 权限引擎 | `sandbox-sandbox-policy`（`dshRuntime.ts:352`）：read-only / workspace-write / danger-full-access；`fs-fs-sandbox` + `shell-pwsh-sandbox` 消费 mode；每轮按 `params.permission` 写 session 级 mode（`:1032`）；成员另有工具白名单（`core/toolProfiles.ts`）；**权限档（`capability/permissionPresets.ts`，2026-11-27）：一次写 sandbox + approval 两个设置** | ✅ | 核心语义抄到了：**每次调用解析 sandbox mode**，plan/read-only 一律只读。沙箱栈只在 `AT_DSH_SANDBOX` 非空时挂（部分平台没有 runner 时回退 local provider）。`interaction-permission-presets` 服务没挂（它要求 `ctx.settings` + `ctx.shell.sandboxMode`），但产品的「权限档」用同一套映射（只读/标准/完全/无人值守），见设置页 |
| 9 | 审批队列 | **DSH `interaction-user-approval`（2026-11-27 已挂）**：per-session policy `ask` / `never`，`ctx.approval.request()` 一次性 grant（`allowed-once`），无人答 → `unavailable`（fail-closed）；审计落 session 事件 `approval/asked` → `approval/decided`。产品只当应答方：DSH 原生 `approval/request`（当前主要是工具申请更宽沙箱权限）透传给 `capability/approvals.ts`（落 `approvals` 表 + 推送弹卡）；产品不再用 `tools/pre-execute` 扫命令/正文/路径。成员提问与计划评审照旧 | ✅ | 审批触发规则完全使用 DSH 原生语义；**保留持久化队列表**是产品差异（人不在也能看到待办），审批记录同时进 session 事件（轨迹页可回放 approval 步骤）。`never` 策略用于无人值守：原生请求直接拒绝、不弹卡、不排队。会话设置里可选 ask/never（`approval.<gid>`）。**子 agent 照 DSH 默认 never**（委托会话不能弹卡）：提权请求直接 fail-closed。 |
| 10 | 工具注册中心 | `core-tools` + `core-tool-executor-native`（并行上限 10）+ `core/工具` 的 scope 分层；工具清单：fs / search / pwsh / jobs / todo / present / web / skill / schedule / goal / subagent / workflow / ask_user / lsp；**重复调用守卫**（`capability/repeatGuard.ts`）+ **调用超时**（`capability/toolTimeout.ts`，`tools/execute` 包装），2026-11-27 | ✅ | 定义/Schema/scope/并行与 DSH 一致；`repeat-tool-reminder` / `tool-call-timeout-policy` 这两个包 engine 没有，已按同样语义自写（pre-execute 拒绝 + execute 包装 abort）。没有"单工具调用频率限制"（DSH 也没有） |
| 11 | MCP 网关 | **DSH `mcp-mcp-client`（唯一实现）**：`server.ts` 每轮把 `settings.mcp_servers` 翻成 `mcpServers` 传给 `bootDshRuntime`，boot 时每个 server 挂一个 `mcp-client`（`dshRuntime.ts` 的 mcp 块），工具以 `mcp__<serverName>__<tool>` 注册进 `ctx.tools`；resources 由 `mcp-mcp-resources` 提供。设置面板的列/调工具走 `own/mcpPanel.ts`（一次性 Context）。配置变更 → 下一轮重置运行时生效 | ✅ | 2026-11-27 收敛完成：`own/mcpClient.ts` 已删，"MCP 协议实现 2 份 → 1 份"这次是真的。成员任务轮按 `mcp__*` 前缀放行（以前被 `MEMBER_TOOLS` 滤掉）；只读/计划轮遮住 MCP（外部副作用不受 sandbox 约束）。`serverName` 归一化 + 撞名加序号 |
| 12 | MCP 服务器（GitHub/Jira/DB） | 外部进程/远程服务 | ✅ | 仓库里没有这些 server 的实现，DSH 也只负责连接转发 —— 和图中定位一致 |
| 13 | 代码沙箱 | `sandbox-sandbox-local`（bwrap / landlock-run / Seatbelt / Windows ACL 受限令牌，探测后 fail-closed）+ `ptc-runtime`（模型写的程序）+ `shell-pwsh-sandbox`；另有 `engine/ssh-sandbox-ssh` 未挂 | ⚠️ | 和 DSH 一致：**进程/文件系统级隔离，不是容器 + 时间/资源配额**（图里那种容器沙箱 DSH 本身也没有）。`sandbox-windows-acl` 由 local provider 内部选择，产品没有单独配置项 |
| 14 | 任务队列（Kafka/Temporal） | 进程内 jobs（`jobs-jobs-local`，`:404`）+ 产品 `delegations` 表（异步派活）+ `schedule-schedule`（默认关，`:437`）+ `goal-goal-round-driver`（默认关，`:416`）+ `session-checkpoint-policy`（`:385`） | ✅ | 和 DSH 一致：**没有分布式队列/跨进程 worker**，重启后靠 checkpoint + 产品回收器（`reapStaleDelegations`）收尾。图里 Kafka/Temporal 那一层不存在，也不打算加 |
| 15 | 追踪与可观测性（OTel/Langfuse） | `core/live.ts`（进程内 40ms 合并总线）→ `/events` live 流；`run_events`（产品事实日志）+ `run-panel.jsx` 的回放；`core/trajectory.ts` + `rpc/trace.ts`（DSH session 事件冷读，前端「轨迹」页签）；自写 OTLP/HTTP JSON 导出（`capability/otelTrace.ts`：每 turn 一个 `agent.turn` span）；**`engine/otel`（dsh-otel 0.2.2-alpha.2 已补进仓库）+ `session-telemetry-otel` feedback backend（2026-11-27）** | 🟡 | 回放有两套（run_events 粗粒度 + DSH 会话事件）。OTel 现在是**两层**：turn 级 span（自写，默认关）+ DSH 原生 feedback 会话日志通道（`ctx.otel` 已挂，配 `AT_OTEL_FEEDBACK_URL` 生效）。DSH backend 只上报 canonical feedback（`FEEDBACK_ONLY`），产品还没有 feedback 事件来源；`host-product-telemetry-otel` 未挂，也没有 Langfuse |
| 16 | 评测与安全护栏 | 测试：`verify-all` **152 个用例 / 24 道结构防线** + `verify-lib/mock-llm.mjs` 假网关；安全：DSH 原生审批（`interaction-user-approval`）+ 沙箱（第 8 行）+ 文件观察策略（`fs-fs-observation-policy`，`dshRuntime` 默认挂，`AT_DSH_OBSERVATION=0` 关）+ `web-fetch-http` + **出站代理（`util-http-proxy`）** + **工具调用超时（`tools/execute` 包装）** + 重复调用守卫 | ✅ | 产品级"评测面板"没有（DSH 也没有，只有 `test-support-*` 给 DSH 自己测）；护栏已按 DSH 的接缝补齐：审批 / 沙箱 / 观察策略 / 网络 / 超时 / 重复提醒。剩余只是"评测面板"这类产品化能力 |
| 17 | 审计日志存储 | DSH 会话：每 session 一个目录、不可变 generation、append-only JSONL（zstd），读时 fail-closed（`session-persistence-jsonl`）；产品：`messages` / `run_events` / `approvals` 在 SQLite；轨迹页 = 这份日志的只读视图 + **导出审计副本（2026-11-27，DSH `session-log-export` 的 `formatSessionMarkdown` / `serializeSessionLog`：Markdown + 原始 JSONL → `Release/data/exports/`）** | ✅ | 和 DSH 一致：**没有独立"审计库"、没有集中查询服务**。产品库里的 messages 是给人看的副本，审计口径以 DSH 会话日志为准；导出物是派生文件，随时可再从日志重导 |

---

## 二、右上角「核心能力」

| 能力 | 我们的落点 | 状态 | 缺口 |
|---|---|---|---|
| 多步任务规划与执行 | `runMode`（规划→派活→测试关卡→合并→收口）+ `plan-plan-mode` + `todo-tool-todo` + 产品 goal（`capability/auto.ts`）+ `workflow`（`AT_DSH_FEATURES=workflow`） | ✅ | goal / workflow 默认不开，需要显式开关 |
| 工具与 MCP 集成调用 | 第 10、11 行 | ✅ | MCP 已收敛到 DSH 客户端（2026-11-27）；只剩工具超时/重复提醒没做 |
| 短期记忆 + 长期记忆 | 短期：session 事件 + compaction；长期：JSONL 存档 + `session-query-sqlite` FTS5 检索（2026-11-27） | ✅ | 没有向量召回（DSH 也没有）；检索按匹配强度排序、带 snippet，索引损坏自动回退扫描 |
| 人机协同审批 | DSH `interaction-user-approval`（2026-11-27）+ 产品 `approvals` 表 + 成员提问 + 计划评审（第 9 行） | ✅ | ask/never 已做；只有 DSH 原生 request 触发审批，never 下直接 fail-closed（不弹卡不排队） |
| 全流程追踪与回放 | `run-panel.jsx` 的「轨迹」+ FlowBoard「轨迹」页签（DSH 会话事件，可从头回放） | ✅ | 可回放 + 可导出审计副本（Markdown / JSONL）+ 可选 OTLP/JSON 导出（默认关）；不是 DSH 的 per-event telemetry |

---

## 三、最近几轮（2026-11-27）动了什么

### 聊天时间线（对齐 DSH 的 ChatView 行）

1. **样式**：`ui-react/src/dsh-chat.css`（普通 CSS，`dsh-` 前缀）逐字搬 DSH 的
   ReasoningRow / ToolRow / TurnProcessNodeView / RunningStatus / ContextInjectionRow /
   MessageItem 数值；补 `--dsw-radius-xs..xl`（DSH theme 里本来就有，产品之前没抄）。
2. **组件**：`ui-react/src/components/dsh-chat/`：`primitives.jsx`（DisclosureRow / TextShimmer）、
   `icons.jsx`（路径逐字抄 DSH artwork）、`rows.jsx`（八种行）、`ChatTimeline.jsx`。
3. **投影器**：`ui-react/src/lib/chatSnapshot.js` 的 `chatSnapshotFromThread(thread)` 把扁平的
   messages / steps / thinking / reasoning / questions 投影成 DSH 节点树，并输出 DSH 契约里的
   `order / nodes / locations / navigation / timeline`；节点带 `anchorSeq + location(turn/step)`。
   `rpc/thread.ts` 的消息额外返回 `seq`（rowid）与 `createdAt`（毫秒 ISO）作为排序锚点（只加字段，不改表）。
4. **边界**：只接管聊天时间线内部行；Agent Teams 的成员执行卡、计划审批卡、文件区、窗口按钮、
   输入框上方活动流全部保留。已结算轮只折叠「最终答案之前」的过程行，答案之后的工具留在原位。
   工具步骤用 `run_events` 的 `chat-tool/start|end` append-only 事件持久化（照 DSH session 事件），
   总体 ReAct 的步（派活 / 交回 / 换人）另走同表的 `chat-loop/step` 事件（payload 带 kind / fullTarget /
   taskId / ticketNo / model），`thread` 读取时与 runtime 合并，重启后历史工具行与总体步仍在；
   reasoning 仍只在内存里留 6 秒。
5. **验收**：`ui-react/verify-chat-timeline.mjs`（L2 投影 + DSH order/location + L1 SSR + 折叠/展开交互共 50 条）；
   `backend-ts/verify-chat-step-ledger.mjs`（append-only 折叠/排序/隔离/中断标记）+ `verify-thread-rpc` 的账本合并用例。
   并排截图 `screenshots/dsh-chat-compare.png`（左 DSH 原始 CSS/DOM，右实装，computed style 九项一致）。

### 会话轨迹

1. **会话轨迹（新）**：`core/trajectory.ts`（纯归一化 + 冷读归档）+ `rpc/trace.ts`（`trajectorySessions` / `trajectoryGet` / `trajectorySearch`）+ `ui-react/src/components/trajectory-tab.jsx`（FlowBoard「轨迹」页签，会话列表 / 回放 / 跨会话搜索）。
2. **冷读走 DSH 自己的 `session-query`**：不重新实现 zstd / 格式版本 / 断轮修复；另开一个只读 cordis Context 按数据根缓存，避免和 `bootDshRuntime` 的"先到先得"抢启动选项。
3. **共享会话根**：`core/dshSessionsRoot.ts` 成为 `AT_DSH_SESSIONS / AT_ROOT` 的唯一解析处，`dshRuntime` 和轨迹冷读共用。
4. **验收**：`backend-ts/verify-trajectory.mjs`（真引擎两轮 + 冷读回放 + 搜索 + 拒绝非法 id）、`ui-react/verify-trajectory-panel.mjs`（SSR 回放截断/详情/列表）。D-2 预算 19,800 → 20,000（新页面样式成本，见 [DEBT](DEBT.md) D-2）。

### 文件观察策略（第 16 行的 P0 已完成）

1. **接入**：`dshRuntime` 在 fs/shell 之后 mount `fs-fs-observation-policy`（默认开，`AT_DSH_OBSERVATION=0` 关）：read-before-write + 版本 CAS，语义照抄 DSH。
2. **抓出并修掉一个真 bug**：`onLiveWrite` 会预建 0 字节文件给文件树看，策略接上后这个空文件让所有 `write` 命中"未读覆写"→ 每个成员新建文件都失败。预建已删除，预览仍由 `r.liveWrite` 提供。
3. **契约同步**：`core/orchestrator.ts` 任务契约 + 快速通道文案新增「改已存在的文件前先读」。
4. **边界**：观察状态挂在 Session 对象上，`runDshTurn` 每轮 dispose → **跨轮不共享**（覆盖前每轮都要重读）。不影响防覆盖，CAS 继续兜"读完又被改"。
5. **验收**：`verify-dsh-observation.mjs` 16 条（含 workspace-write 沙箱栈路径）；`verify-all dsh` 17/17（含两个真后端 e2e）。

### MCP 收敛（第 11 行的 P0 已完成）

1. **删掉第二份协议实现**：`own/mcpClient.ts`（273 行手写 JSON-RPC）已删；面板动作改走 `own/mcpPanel.ts` —— 起一个一次性 cordis Context（systemPrompt + tools + mcp-client），列工具 / 调工具 / 销毁。
2. **成员轮走 DSH**：`server.ts` 每轮把 `settings.mcp_servers` 翻成 `mcpServers` 传给 boot；`dshRuntime` 在 servers 非空时自动启用 mcp 能力组（不必再传 `features:['mcp']`）。
3. **修两个真实缺口**：① MCP 工具以前走 extraTools + `MEMBER_TOOLS` 白名单，成员任务轮全被滤掉；② 以前默认关（要环境变量才注入）。现在成员轮按 `mcp__*` 前缀放行，默认生效。
4. **安全边界**：只读 / 计划轮遮住 MCP（外部副作用不受 sandbox 约束）；`allowTools` 名单按"实际挂载的工具"过滤，避免 features 关闭某组时 `restrict` 抛 unknown tool。
5. **热更新**：配置签名变化 → 下一轮起轮前 `resetDshRuntime()` 再 boot，**不用重启 App**；serverName 归一化 + 撞名加序号。
6. **验收**：`verify-dsh-mcp.mjs` 17 条（工具注册 / 调用 / 资源 / 成员白名单 / 只读遮住 / 计划遮住）；`verify-dsh-server-e2e.mjs` 新增 `dsh-mcp` 与 `dsh-mcp-reload` 两个真后端场景（含"保存配置后下一轮生效"）。

### 审批策略（第 9 行的 P1 已完成）

1. **挂 DSH `interaction-user-approval`**：`dshRuntime.boot` mount，service 名 `approval`；per-session policy `ask` / `never`，`approval.request()` 一次性 grant、无人答 fail-closed、审计落 `approval/asked` → `approval/decided`。
2. **产品 UI 当 answerer**：DSH 原生 `approval/request` 才进入 `capability/approvals.ts`（落表 + 推送弹卡）；产品不额外扫描命令、正文或路径。
3. **never 模式**：会话设置可选「从不询问」；需要审批的动作直接 `rejected`，**不弹卡、不排队**，适合无人值守。
4. **轨迹页可回放审批**：`core/trajectory.ts` 归一化 `approval/policy`、`approval/asked`、`approval/decided` 为「审批」步骤（显示一次性批准 / 已拒绝 / 耗时），统计条加「审批 N」。
5. **验收**：`verify-approval-policy.mjs` 26 条（never 不弹卡、asked/decided 审计、ask 批准/拒绝、危险正文不触发、原生提权才触发、策略切换落事件）；`verify-trajectory` 增 5 条审批归一化断言；UI 面板用例增审批步骤渲染断言。

### 重复调用守卫 + 长期记忆 FTS + 出站代理 + 工具超时 + 审计导出（五条 P2 已完成）

1. **重复工具调用守卫**：`capability/repeatGuard.ts` —— 同一工具+同一参数前 N 次放行（`AT_REPEAT_TOOL_LIMIT`，默认 3），第 N+1 次在 `tools/pre-execute` 直接 deny；`job_output/job_list` 豁免；每轮重置。
2. **长期记忆 FTS**：`core/trajectory.ts` 的归档 Context 改挂 `session-query-sqlite`（FTS5），`searchTrajectory` 走 `searchSessions`（按最强匹配事件排序 + snippet），`node:sqlite` 不可用/索引坏时回退逐会话扫描。
3. **出站 HTTP 代理**：`dshRuntime.boot` 调 `installProxyFromEnvironment`（env adapter）装 undici 全局 dispatcher，读 `HTTP(S)_PROXY` / `NO_PROXY`；`web_fetch` 等走 fetch 的能力生效，没有变量时行为不变。
4. **工具调用超时**：`capability/toolTimeout.ts` + `tools/execute` 包装 —— `AT_TOOL_TIMEOUT_MS`（默认 600s，0 关）内没结束就 abort 并抛结构化错误；等人/等子任务/轮询 job 的工具豁免；工具声明的 `timeoutMs` 优先。
5. **审计导出**：`core/trajectory.ts` 的 `exportTrajectory` 用 DSH `session-log-export` 的纯函数生成 Markdown（按轮次）+ JSONL（原始事件），写到 `Release/data/exports/`；轨迹页加「导出」按钮。

### OTLP 追踪导出（P1 的降级实现，2026-11-27）

`engine/` 缺 `dsh-otel` 服务包，`session-telemetry-otel` 无法挂载；用 `capability/otelTrace.ts`
自写无依赖的 OTLP/HTTP JSON：配 `AT_OTEL_ENDPOINT` 后每个 turn 导出一个 `agent.turn` span
（session 事件作 span events，默认关、异步、5s 超时、失败只告警）。这是 turn 级最小版，
不是 DSH 的 per-event telemetry；`verify-otel-export.mjs` 用假 collector 钉住。

6. **验收**：`verify-repeat-guard.mjs` 10 条；`verify-trajectory` 增 FTS/导出断言；`verify-http-proxy.mjs` 5 条；`verify-tool-timeout.mjs` 10 条；UI 面板用例增导出按钮/路径断言。

---

## 四、下一步优先级（按"收益 / 成本"排）

| 优先级 | 事项 | 落点 | 验收方式 |
|---|---|---|---|
| ~~P0~~ ✅ | ~~挂 `fs-fs-observation-policy`~~ | 2026-11-27 已完成，见上 | `verify-dsh-observation.mjs` + `verify-all dsh` |
| ~~P0~~ ✅ | ~~MCP 收敛到 DSH 客户端~~ | 2026-11-27 已完成：删 `own/mcpClient.ts`，面板 `mcpPanel.ts`，成员轮 boot 挂载，配置热更新 | `verify-dsh-mcp.mjs` + e2e `dsh-mcp` / `dsh-mcp-reload` |
| P1 | OTel 上报 | **engine/ 缺 `dsh-otel` 服务包**（bundle-base 依赖里有，仓库没拷）。2026-11-27 已用自写 `capability/otelTrace.ts` 覆盖 turn 级 OTLP/JSON（默认关）；完整 per-event telemetry 仍需补包 | 本地起 OTLP collector 断言收到 span（`verify-otel-export.mjs` 已用假 collector 钉住） |
| ~~P1~~ ✅ | ~~审批 per-session never~~ | 2026-11-27 已完成：mount `interaction-user-approval`，会话设置 ask/never，审计进 session 事件 | `verify-approval-policy.mjs`（26 条） |
| ~~P2~~ ✅ | ~~成员 preset 化~~ | 2026-11-27 已完成（产品版）：人格进提示词，工具白名单 + 沙箱存 `settings.memberPreset.<id>`，只能收紧；DSH preset 文件格式/`agentPreset` 头仍未用 | `verify-member-persona.mjs`（7 条）+ `verify-member-preset.mjs`（17 条） |
| ~~P2~~ ✅ | ~~长期记忆 FTS~~ | 2026-11-27 已完成：归档挂 `session-query-sqlite`（FTS5），搜索走 `searchSessions`，失败回退扫描 | `verify-trajectory` 断言 FTS 后端 + 索引文件 + 搜索命中 |
| ~~P2~~ ✅ | ~~审计导出~~ | 2026-11-27 已完成：`exportTrajectory` 用 DSH `session-log-export` 生成 Markdown + JSONL 到 `Release/data/exports/`；轨迹页「导出」 | `verify-trajectory` 导出断言 + UI 面板导出断言 |
| ~~P2~~ ✅ | ~~工具调用超时策略~~ | 2026-11-27 已完成：`tools/execute` 包装 + abort + 结构化错误；`AT_TOOL_TIMEOUT_MS`，豁免等人工具 | `verify-tool-timeout.mjs`（10 条：超时中止 / 关闭 / 豁免 / 声明优先） |
| ~~P2~~ ✅ | ~~`util-http-proxy`~~ | 2026-11-27 已完成：boot 时 `installProxyFromEnvironment`（env adapter），undici 全局 dispatcher；web_fetch 走代理 | `verify-http-proxy.mjs`（本地假代理） |

> 第 1、2 行（用户入口 / 网关）**不建议加**：本地优先产品，加鉴权/多租户只会把复杂度挪进 `/cmd`，和 DSH 的取舍也不一致。

---

## 五、怎么复算

```bash
node backend-ts/verify-all.mjs --list | wc -l          # 用例数（95）
grep -c "^export function\|^export const" backend-ts/core/trajectory.ts
node -e "const fs=require('fs');let n=0;for(const f of fs.readdirSync('ui-react/src').filter(x=>x.endsWith('.css')))n+=fs.readFileSync('ui-react/src/'+f,'utf8').split('\n').length-1;console.log(n)"  # CSS 行数
```

`dshRuntime.ts` 的挂载点行号会随代码移动 —— 表里写的是"函数/插件名 + 大致行号"，改之前以 `grep` 为准。
