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

端口默认 `47991`（便携）或 `AT_TS_PORT`。数据库路径 `AT_DB`，工作区根目录 `AT_ROOT`。

## 可靠性开关

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `AT_TASK_CONCURRENCY` | 2 | 任务图并发上限 |
| `AT_AUTO_REVIEW` | 开启 | 高危任务自动模型审查；`0` 关闭 |
| `AT_PLAN_AUTO_REVIEW` | 开启 | 计划生成后自动风险审查；`0` 关闭 |
| `AT_TOOL_GUARD` | 关闭 | DSH tools 执行前高危命令规则拦截；`1` 开启 |
| `AT_LIVE_WRITE_CHARS` | 1MB | 文件实时预览上限 |
| `AT_ALLOW_HEADLESS` | 关闭 | 显式允许 headless 降级通道 |
| `AT_MERGE_DELAY_MS` | 0 | 合并前的调试延迟，用于注入 merge 中断 |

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

- DSH plan mode 策略可通过 `planProbe` 启动并产出规划文本；`AT_PLAN_HUMAN_REVIEW=1` 时 `exit_plan_mode` 会写入统一 approvals 并阻塞等待人工评审（运行面板「DSH 计划评审」卡），批准后仍在 read-only 下运行。运行面板在存在待批准计划时显示「DSH 评审」按钮，点击发起 planProbe。E2E：`node scripts/e2e-plan-review.mjs --gid <gid> --workspace <dir> --file <path>`。生产规划仍走自有计划门。长期策略见 [ADR-plan-mode.md](ADR-plan-mode.md)。
- `readOnly` 调用已在 inproc 工具层强制（write/edit/shell/exec 等直接拒绝）；E2E：只读轮要求写文件，模型回复“现在这轮是只读模式，写不了文件”，target 不存在。
- `maxSteps` 已在 inproc 工具调用层强制，超过预算会取消本轮。
- `blockedAfterRounds` 已按 `blockedKey` + `blockedRounds` 实现：同一阻塞条件连续达到阈值才 blocked，条件变化或有新完成任务会清零；`goal-blocked-test` 通过。
- `run_checkpoints` 除任务开始/结束外，每次 attempt 开始也写入检查点（`onTaskAttempt`），返工两次可在时间线和报告中看到。
- 工具级是规则拦截，还不是工具级模型审查。
- merge 执行中 kill 已有 `AT_MERGE_DELAY_MS` 注入验证。
- 运行面板未覆盖真实 busy 的暂停/停止点击。
- 任务图布局刷新恢复已有 Electron 冒烟断言。
