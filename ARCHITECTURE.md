# Agent Teams 代码梳理

> 生成时间：2026-11-22 03:10
> 统计口径：不含 node_modules / dist / Release / vendor / refs / .run
> 总量：**73,307 行**（后端 32,257 / 前端 40,213 / Electron 837）

---

## ★ 2026-11-22 当天晚些的重大变更（本文件下半部分的数据已部分过时）

当天下午到晚上做了一件大事：**把 AI 引擎换成我们自己的**。

- 新增 `backend-ts/own/`（13 个模块 / 3,081 行）：agent 循环、模型网关、五个文件工具、
  持久 shell、上下文压缩、会话历史、规划/只读模式、审批闸门、MCP 客户端。
  详见 [`backend-ts/own/README.md`](backend-ts/own/README.md)。
- 新增 `engine/`（6,006 行）：从 DSH 抄源码进我们仓库的插件容器
  （cordis / schemastery / cosmokit / util-values / timeout / scope），自建构建脚本
  `engine/build.mjs`。
- **产品默认走自有引擎**（`settings.own_engine`，设置页可关）。
  vendor 的 DSH 引擎默认不再启动，只在回退路径上使用。
- 已验证：把 `vendor/deepseek-harness` 目录整个改名后，仍能跑完整任务
  （起前后端 + 登录拿 token + 打接口）。
- 后端拆分早已完成：`core/` 13 / `capability/` 23 / `rpc/` 5 / `probe/` 29，
  `server.ts` 从 15,137 行降到 ~14,000 行。

因此下面关于「引擎调用链」「inproc 通道」的描述要看这一节的最新情况；
凡是提到 `runProfile` / `DSH` / `inproc` 作为**主路径**的地方，现在都已经是**回退路径**。

---

## 一、进程拓扑

```
Electron main (electron/main.js, 705 行)
 ├─ BrowserWindow（无边框，webviewTag 已开）
 │   └─ electron/ui/index.html  ← ui-react/dist 的构建产物
 │        React 应用（main.jsx 13,401 行）
 │        ├─ 窗口控制胶囊（最小化/最大化/关闭）
 │        ├─ 文件 / 团队 切换胶囊
 │        └─ window.agentTeams.invoke(cmd, payload)  ← preload 桥
 │
 └─ spawn: node --experimental-strip-types backend-ts/server.ts
     端口 47900（AT_TS_PORT 可覆盖）
     ├─ HTTP  /cmd    195 个 RPC（唯一命令入口）
     ├─ SSE   /events 运行事件推送
     ├─ WS    /pty    真终端
     ├─ SQLite Release/data/agentteams.db   39 张表（团队/账本/工单/记忆…）
     ├─ SQLite Release/data/team/<ws>/<gid>.db   每会话库（messages/tickets）
     └─ inproc 引擎（同进程 boot harness，5 个 provider）
          └─ 每成员一个 MCP 子进程：backend-ts/mcp-delegate.mjs（19 个工具）
```

**注意**：后端是 App 启动时拉起的子进程。**改后端代码必须重启 App**（今天有 9 天没重启、改动全部没生效的事故）。

---

## 二、后端 60 个 .ts 文件，按职责分四类

### A. 核心骨架（先看这 7 个）

| 文件 | 行数 | 职责 |
|---|---:|---|
| `server.ts` | **15,137** | HTTP 入口 + 195 个 RPC + 大部分业务逻辑 |
| `inproc.ts` | 1,689 | 同进程引擎：boot harness、每成员 agent、MCP 挂载 |
| `orchestrator.ts` | 1,198 | 任务图调度：派单、重试、返工、收口 |
| `board.ts` | 953 | 共享任务板 + 成员信箱 |
| `runledger.ts` | 594 | 工作模式运行账本（谁做了什么、到哪一步） |
| `taskplan.ts` | 238 | 模型给的 JSON → 可执行任务清单 |
| `ticketflow.ts` | 61 | 工单状态机（纯函数，不碰库） |

### B. 能力模块

| 文件 | 行数 | 职责 |
|---|---:|---|
| `worktree.ts` | 519 | 任务隔离工作区 + 收割合并 |
| `mergegate.ts` | 771 | 整轮暂存区与合并确认 |
| `verify.ts` | 451 | 验证门：能不能构建 / 过测试 |
| `smoke.ts` | 506 | 功能验收 runner（起服务→等端口→打探针→杀） |
| `terminals.ts` | **330** | **成员终端六工具（2026-11-22 新增）** |
| `blame.ts` | 213 | 构建/测试失败 → 定位到具体成员 |
| `lsp.ts` | 608 | LSP 客户端（诊断/补全） |
| `agentctx.ts` | 671 | 成员上下文落盘（AGENTS.md + 身份卡） |
| `context.ts` | 173 | Inline & Spill + 链式召回 |
| `memoryfeed.ts` | 142 | 记忆池增量注入 |
| `approvals.ts` | 284 | 统一人工确认索引 |
| `planapproval.ts` | 272 | 计划审批存储 |
| `auto.ts` | 306 | 自动模式 + 团队目标 |
| `providers.ts` | 506 | 厂商目录（BaseUrl / 模型列表） |
| `fault.ts` | 286 | 网关故障分类 |
| `watchdog.ts` | 211 | 巡检成员调用有没有实质进展 |
| `replan.ts` | 142 | 失败自动重编排 |
| `ralph.ts` | 158 | 轻量 Ralph 运行状态 |
| `promise.ts` | 98 | 判断负责人是"真答复"还是"没派活的托词" |
| `router.ts` | 314 | 会话开始/结束由路由判定 |
| `engine.ts` / `dsh_sdk.ts` / `dsh_home.ts` | 448/490/161 | 引擎桥、常驻通道、home 目录 |
| `dpapi.ts` | 165 | Windows DPAPI 解密 api_key |
| `artifacts.ts` | 131 | 计划落成可读文件 |

### C. 诊断/探针脚本（约 20 个，开发期用，不该在生产目录）

```
gateway-probe / gateway-budget-probe / gateway-compat-probe / gateway-fix-verify
gateway-loop-probe / gateway-quota-share / gateway-thinking-budget
glm-effort-probe / kimi-probe / minimax-probe / minimax-verify / minimax-models
models-endpoint-probe / qwen-budget-cap-check / inproc-probe / dsh-worker-probe
engine-capture / engine-capture2 / engine-check / gate-integration-check
ticketflow-check / _probe_inproc / ico2png / tail-commands
```

### D. 垃圾 / 备份文件（应当删除）

| 文件 | 大小 |
|---|---|
| `server.ts.bak-extract` | 293 KB |
| `server.ts.restored-20261107-145129` | 311 KB |
| `server.ts.empty-144939` | 0 B |
| `PROGRESS.md` | 196 KB |
| `ts-save-test.txt` | 16 B |
| `ui-react/src/.tmp-panel-entry.jsx` | 7,566 行 |

---

## 三、前端 11 个文件

| 文件 | 行数 | 说明 |
|---|---:|---|
| `styles.css` | **25,019** | 全局样式，**纯覆盖式堆叠** |
| `main.jsx` | **13,401** | **60+ 个组件全在这一个文件** |
| `.tmp-panel-entry.jsx` | 7,566 | 临时文件（未清理） |
| `GenBackdrop.jsx` | 320 | 背景流体动效（Canvas） |
| `FilePanel.jsx` | 233 | 独立文件面板 |
| `highlight.js` | 211 | 代码高亮 |
| `bridge.js` | 210 | 前端 ↔ 后端桥 |
| `taskflow.jsx` | 192 | 任务流可视化 |
| `pty.jsx` | 140 | 终端渲染 |
| `flowEvents.js` | 132 | 看板事件 |
| `providers.js` | 70 | 厂商列表 |

`main.jsx` 里的组件按域分（约 60 个）：

- **聊天**：`StreamBubble` `Composer` `ThinkingBox` `ThinkingBubbles` `LiveSteps`（新）
- **看板**：`FlowBoard` `MemberBoard` `TaskGraph` `AcceptanceTab` `FeedTab` `TicketBoard` `WorkerCards` `StepTimeline`
- **文件/代码**：`FilesPane` `CodePane` `TreeRows` `FileGlyph` `FpIcon`
- **终端**：`TerminalPanel` `DockTerminal`
- **浏览器**：`WebBrowser`（新）
- **面板**：`SettingsPanel` `TeamPanel` `IdentityPanel` `OverviewCard` `RunPanel` `ApprovalInbox`
- **其它**：`ModelCheck` `ModePicker` `ZoomLayer` `DialParticles` `MiniDock` `ConfirmHost` `PromptHost`

---

## 四、一条消息的完整路径

```
用户输入
 → Composer.onSend
 → RPC "send" → server.ts
 → buildContext（agentctx + memoryfeed + artifacts + 已读文件）
 → inproc 引擎：每个成员一次调用（MCP 挂着 19 个工具）
 → 工具调用（board_publish / ticket / file / delegate / terminal）
 → 每次调用落 run_events → 前端 SSE /events + 3 秒轮询 pull
 → 负责人收口 → work_runs 账本
 → verify gate（能不能构建）→ merge gate（合并暂存区）
 → 前端刷新：聊天气泡 / 看板 / 文件树 / 运行面板
```

---

## 五、数据模型：39 张表分域

| 域 | 表 |
|---|---|
| 团队 | `groups` `group_agents` `agents` `team_bindings` `team_triggers` `team_runs` `team_run_items` |
| 会话 | `conv_sessions` `messages`（分会话库）|
| 运行 | `work_runs` `work_run_items` `run_events` `run_checkpoints` `run_idempotency` |
| 任务板 | `board_tasks` `board_msgs` `board_events` `board_cursor` |
| 工单 | `tickets` `ticket_events` `task_feedback` |
| 计划/审批 | `pending_plans` `approvals` `pending_questions` |
| 项目 | `projects` `project_tasks` `project_memory` |
| 记忆 | `memory_pool` `memory_cursor` `agent_memory` `identity_chunks` `identity_docs` |
| 其它 | `settings` `token_usage` `ralph_runs` `pending_merges` `workspace_identities` |

---

## 六、问题清单（按严重度）

1. **`server.ts` 15,137 行装 195 个 RPC**
   改团队生命周期时一次误删整支团队，就是因为它把 `unbindTeam` / `deleteGroup` / `removeTeamFromWorkspace` 三个语义相近的实现散在不同位置。

2. **`styles.css` 25,019 行纯覆盖**
   同一个属性被写了十几遍，`!important` 到处是。今天"分隔条拖不动/线跑到代码区中间/文件树透字"三个 bug 全部源于此：新规则压旧规则，旧规则又突然生效。

3. **`main.jsx` 13,401 行 60+ 组件**
   没有文件边界。一个 `useState` 声明顺序错（`feedbackByTask` 引用了后面才声明的 `feedback`）就整页白屏。

4. **生产目录混着 20 个探针脚本 + 5 个备份文件**

5. **语义重复**：`unbindTeam`（已删）/ `removeTeamFromWorkspace` / `deleteGroup` 三者概念重叠，界面入口也有两个 ✕。

6. **死代码**：`stagePane !== "board"` 条件里还有一段 `stagePane === "board"` 的分支，永不执行。

---

## 七、建议的拆分（不改行为，纯搬家）

| 步骤 | 收益 |
|---|---|
| 1. `backend-ts/` 分 `core/` `capability/` `probe/` | 生产目录只剩 core + capability |
| 2. `server.ts` 按域拆 `rpc/team.ts` `rpc/run.ts` `rpc/file.ts` `rpc/terminal.ts` `rpc/board.ts` | 每个 RPC 文件 1~3k 行，改一处不必全局搜 |
| 3. `styles.css` 按面板拆 `chat.css` `files.css` `browser.css` `flow.css` `plan.css` | 覆盖链变短，`!important` 能清掉一半 |
| 4. `main.jsx` 按域拆组件文件 | 单文件回到 2k 行以内，白屏风险大幅下降 |
| 5. 删 5 个备份文件 + `.tmp-panel-entry.jsx` | 少 600 KB 噪音 |
| 6. 统一"移除团队"语义：只留 `removeTeamFromWorkspace` 一个实现 + 一个入口 | 消除今天改错两次的根源 |
