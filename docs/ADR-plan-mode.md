# ADR：DSH plan-mode 与工具级审查的长期策略

- 状态：接受（host-side plan review provider 已实现；生产规划仍走自有计划门）
- 日期：2026-11-18

## 背景

AgentTeams 已有自己的计划审批、风险门、审批历史、过期拒绝和运行账本。
DSH 原生 `plan-mode` 的 `exit_plan_mode` 依赖 `user-questions` answerer。
根 scope 的 `ctx.on('user-questions/request')` 可以收到请求，但必须传入真实 `gid`，
否则无法创建 approval；自动批准曾让模型直接执行计划并写文件。

## 决定

1. **host-side plan review provider 已实现**：
   - `AT_PLAN_HUMAN_REVIEW=1` 时注册 answerer；
   - plan review 写入统一 `approvals`（kind=destructive，refId=`plan-review:*`）；
   - 阻塞等待人工批准 / 拒绝；
   - 在 `read-only` 工具守卫下运行，批准后也不能写文件；
   - 运行面板显示计划评审卡，可「批准计划 / 继续规划」。
2. **不实现自动批准 answerer**；`planProbe` 仍默认关闭（`AT_PLAN_PROBE=1` 才启用）。
3. **生产规划仍使用 AgentTeams 自有计划审批**：DSH 原生 plan review 目前是评审通道，
   还不替代任务 JSON 规划；原生 `/plan` 的完整执行语义作为独立里程碑。
4. **工具级审查保持规则守卫**（`AT_TOOL_GUARD=1`），并保留任务级 `reviewTask` 模型审查。
   不引入异步 pre-tool middleware，除非 DSH 提供正式的异步策略接口。

## E2E 证据

- 后端：`planProbe` → `exit_plan_mode` → approvals(`plan-review:*`) pending；批准后 model 尝试 `write`，被 read-only guard 拒绝，目标文件不存在。
- 后端 E2E：`node scripts/e2e-plan-review.mjs ...` 输出 `PLAN-REVIEW-E2E PASS (approved, read-only file absent)`。
- UI：便携 Electron 打开待批准计划 → 运行面板 → 「DSH 评审」→ 计划评审卡出现 → 「批准计划」→ 卡消失，目标文件不存在。

## 后果

- DSH plan review 可以进入 AgentTeams 的 approvals 和运行面板，不再依赖自动放行。
- 原生 plan-mode 的规划文本还没有接入任务图规划解析；生产路径仍是自有计划门。
- 工具审查是确定性的规则守卫，不依赖模型超时/可用性。

## 护栏

- `planProbe` 默认关闭；
- 无自动 answerer；
- `readOnly` 在工具层强制（按真实 agent session id）；
- inproc `maxSteps` 强制；
- 所有计划审批继续走 `approvals` 和风险门；
- 运行面板计划评审卡是唯一人工入口。
