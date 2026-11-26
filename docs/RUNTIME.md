# AgentTeams 运行时与可靠性

## 启动

```powershell
# 后端
node --expose-internals --experimental-strip-types backend-ts/server.ts

# UI 构建并同步到 Electron
cd ui-react
npm run build:electron

# 便携版
cd dist/AgentTeams-portable
start.cmd
```

端口：直接跑 `node backend-ts/server.ts` 默认 **47900**（`AT_TS_PORT` 覆盖）；
Electron 外壳从 **47822**（`AGENTTEAMS_PORT`）起找空闲端口，再用 `AT_TS_PORT` 传给后端子进程
（旧文档写的 47991 来自已删除的 C# 便携启动器，2026-11-25 更正）。
数据库路径 `AT_DB`，工作区根目录 `AT_ROOT`。

## 可靠性开关

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `AT_TASK_CONCURRENCY` | 4 | 任务图并发上限 |
| `AT_AUTO_REVIEW` | 开启 | 高危任务自动模型审查；`0` 关闭 |
| `AT_LIVE_WRITE_CHARS` | 1MB | 文件实时预览上限 |
| `AT_MERGE_DELAY_MS` | 0 | 合并前的调试延迟，用于注入 merge 中断 |

> 2026-11-25 更正：这张表原来还有 `AT_PLAN_AUTO_REVIEW` 和 `AT_TOOL_GUARD` 两行 ——
> **这两个开关在代码里已经不存在了**（随旧计划卡和旧工具网关一起删的）。
> 同时把 `AT_TASK_CONCURRENCY` 的默认值从 2 改成实测的 **4**。

## 风险与审批

- 计划：`reviewPlan` → `approvals.review`；`safe=false` 时批准返回 `plan-risk`，必须 `__acceptRisk=true`。
- 任务：`reviewTask` → `run_checkpoints phase=review`；高危任务命中则进入 `paused` 并创建 `destructive` approval。
- 工具：`tools.guard` 在执行前拒绝真实破坏命令；`echo`/`Write-Output`/`printf` 打印敏感文本不拦截。
- 统一入口：待确认列表、审批历史、计划版本、风险详情、过期拒绝。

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
- 便携 UI 冒烟：`node scripts/e2e-portable-ui.mjs --cdp=9222`（先运行 `node scripts/sync-portable-ui.mjs`）。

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
- **计划审批只有一条链**（2026-11-24）：`exit_plan_mode` → `pending_questions(kind=plan-review)` → 计划评审卡。旧 JSON 计划卡（`pending_plans` + `approvals(kind=plan)` + `reviewPlan`/`planRevise`）与 `planProbe` 诊断按钮已删除，`AT_PLAN_FLOW`/`AT_PLAN_APPROVE`/`AT_PLAN_AUTO_REVIEW`/`AT_PLAN_PROBE`/`AT_PLAN_HUMAN_REVIEW` 一并退役。`AT_PLAN_REVIEW_TIMEOUT_MS` 控制评审等待上限（默认 30 分钟）。
- **2026-11-24：own / inproc / headless 三条回退通道已删除**，`AT_ALLOW_HEADLESS`、`AT_OWN_ENGINE`、`AT_DSH_RUNTIME` 一并退役；`readOnly` 与 `maxSteps` 现在由 DSH 的 sandbox / agent-loop 层强制（工具层摘写工具 + 超预算 cancel 本轮）。
- **记忆只有一池**（2026-11-24）：旧的 `agent_memory` KV 表并入 `memory_pool`；设置页「长期记忆」读写的都是记忆池，`memoryClear` 只清当前组。`AT_CONTEXT_MODE=legacy` 与 `AT_MEMBER_CARD=full` 两条旧提示词分支也删了 —— 静态规则只走 AGENTS.md。
- `blockedAfterRounds` 已按 `blockedKey` + `blockedRounds` 实现：同一阻塞条件连续达到阈值才 blocked，条件变化或有新完成任务会清零；`goal-blocked-test` 通过。
- `run_checkpoints` 除任务开始/结束外，每次 attempt 开始也写入检查点（`onTaskAttempt`），返工两次可在时间线和报告中看到。
- 工具级是规则拦截，还不是工具级模型审查。
- merge 执行中 kill 已有 `AT_MERGE_DELAY_MS` 注入验证。
- 运行面板未覆盖真实 busy 的暂停/停止点击。
- 任务图布局刷新恢复已有 Electron 冒烟断言。

## 全部开关（56 个）

> 从代码里扫出来的全量清单（默认值是自动推断的，抓不到就写 `—`，以代码为准）。
> 常用开关的解释在上一节；这里是"还有哪些能调"。

<!-- BEGIN:env-table（自动生成，别手改） -->
| 开关 | 默认 | 定义处 | 引用 |
|---|---|---|---:|
| `AT_AGENTS_MAX_BYTES` | — | `own\dshRuntime.ts:352` | 4 |
| `AT_AUTO_JUDGE` | — | `server.ts:9058` | 3 |
| `AT_AUTO_MERGE` | 设为 '1' | `server.ts:317` | 2 |
| `AT_AUTO_REVIEW` | 不等于 '0' | `server.ts:2759` | 1 |
| `AT_CONTEXT_MODE` | — | `server.ts:4419` | 1 |
| `AT_CONTRACT_CHARS` | 12000 | `server.ts:974` | 1 |
| `AT_CONV_DIR` | — | `server.ts:5724` | 1 |
| `AT_DB` | — | `server.ts:177` | 3 |
| `AT_DEFAULT_PERM` | — | `server.ts:151` | 2 |
| `AT_DELEGATE_MAX_DEPTH` | — | `rpc\delegate.ts:140` | 2 |
| `AT_DIAG_STEPS` | 8 | `server.ts:1470` | 1 |
| `AT_DSH_ASK_TIMEOUT_MS` | — | `server.ts:5092` | 1 |
| `AT_DSH_FEATURES` | — | `own\dshRuntime.ts:11` | 4 |
| `AT_DSH_SANDBOX` | '' | `own\dshRuntime.ts:305` | 2 |
| `AT_DSH_SESSIONS` | '' | `own\dshRuntime.ts:107` | 2 |
| `AT_FAST_DEPS` | — | `core\orchestrator.ts:420` | 2 |
| `AT_ISOLATE` | — | `server.ts:2006` | 4 |
| `AT_LIVE_WRITE_CHARS` | 1024 | `server.ts:6776` | 1 |
| `AT_MAX_STEPS` | 18 | `server.ts:2145` | 1 |
| `AT_MAX_TASKS` | — | `server.ts:1327` | 3 |
| `AT_MEMBER_CARD` | — | `server.ts:4419` | 1 |
| `AT_MERGE_DELAY_MS` | 0 | `server.ts:7438` | 1 |
| `AT_MOCK` | — | `rpc\environment.ts:168` | 2 |
| `AT_OUTPUT_BUDGET` | — | `server.ts:3603` | 2 |
| `AT_OWN_APPROVAL` | — | `server.ts:6240` | 2 |
| `AT_OWN_MCP` | — | `server.ts:6295` | 2 |
| `AT_PING_TIMEOUT_MS` | 20000 | `server.ts:5551` | 1 |
| `AT_PLAN_OUTPUT_BUDGET` | Math.max(maxTokens, 32768 | `server.ts:1424` | 1 |
| `AT_PLAN_REVIEW_TIMEOUT_MS` | — | `server.ts:5092` | 1 |
| `AT_PLAN_THINKING` | 'low' | `server.ts:1437` | 1 |
| `AT_RAG_URL` | 'http://127.0.0.1:47830' | `capability\tail-commands.ts:52` | 1 |
| `AT_RALPH_MAX_ROUNDS` | 8 | `server.ts:7766` | 1 |
| `AT_RALPH_STEPS` | 24 | `server.ts:9217` | 1 |
| `AT_RALPH_TEAM` | '1' | `server.ts:9216` | 1 |
| `AT_RALPH_THINKING` | 'off' | `server.ts:9176` | 1 |
| `AT_REASONING_TAIL` | 8000 | `server.ts:3585` | 1 |
| `AT_REPLAN` | 不等于 '0' | `server.ts:2900` | 1 |
| `AT_REPLAN_MAX` | — | `server.ts:2896` | 2 |
| `AT_REPLAN_TASKS` | 3 | `server.ts:2910` | 1 |
| `AT_ROOT` | — | `capability\lsp.ts:19` | 12 |
| `AT_ROUND_VERIFY_TIMEOUT_MS` | 15 | `rpc\tasks.ts:229` | 3 |
| `AT_RUN_INPUT_BUDGET` | 400000 | `server.ts:3644` | 1 |
| `AT_STAGE` | — | `server.ts:2005` | 3 |
| `AT_STALL_MS` | — | `capability\watchdog.ts:49` | 2 |
| `AT_TASK_CONCURRENCY` | 4 | `server.ts:2087` | 2 |
| `AT_TASK_DEADLINE_MS` | 45 | `server.ts:2083` | 1 |
| `AT_TASK_INPUT_BUDGET` | 200000 | `server.ts:3645` | 1 |
| `AT_TASK_MAX_FAILURES` | 3 | `rpc\runcontrol.ts:110` | 1 |
| `AT_TASK_TEST_GATE` | — | `core\orchestrator.ts:217` | 3 |
| `AT_TASK_THINKING` | — | `server.ts:6497` | 2 |
| `AT_TASK_VERIFY_TIMEOUT_MS` | 5 | `core\orchestrator.ts:927` | 1 |
| `AT_TEST_MODE` | — | `core\orchestrator.ts:786` | 2 |
| `AT_TS_PORT` | 47900 | `server.ts:92` | 1 |
| `AT_VERIFY_CMD` | '' | `capability\verify.ts:380` | 2 |
| `AT_WATCH_MS` | 3000 | `server.ts:10147` | 1 |
| `AT_WORK_OUTPUT_BUDGET` | — | `server.ts:3604` | 2 |
<!-- END:env-table -->
