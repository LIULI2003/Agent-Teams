# ADR：DSH plan-mode 与工具级审查的长期策略

- 状态：接受（原生 plan-mode 延后）
- 日期：2026-11-18

## 背景

AgentTeams 已有自己的计划审批、风险门、审批历史、过期拒绝和运行账本。
DSH 原生 `plan-mode` 的 `exit_plan_mode` 依赖 `user-questions` 的 client/remote answerer。
当前嵌入式 host 没有可用的 answerer provider：根 scope 和 agent scope 的
`ctx.on('user-questions/request')` 都不会产生 approval；自动批准曾让模型直接执行计划并写文件。

## 决定

1. **生产流程使用 AgentTeams 自有计划审批**，不把半接入的 DSH plan-mode 暴露给用户。
2. **`planProbe` 仅作诊断**，必须设置 `AT_PLAN_PROBE=1` 才可调用；不接自动执行。
3. **不实现自动批准 answerer**；如果未来接入原生 plan-mode，必须：
   - 实现 host-side `user-questions` provider；
   - 把 plan review 写入统一 `approvals`；
   - 阻塞等待人工决定；
   - 在 `read-only` 工具守卫下运行；
   - 有完整 E2E 后再开启 UI。
4. **工具级审查保持规则守卫**（`AT_TOOL_GUARD=1`），并保留任务级 `reviewTask` 模型审查。
   不引入异步 pre-tool middleware，除非 DSH 提供正式的异步策略接口；同步规则守卫是确定性的，
   不会因模型超时/失败把工具调用挂死。

## 后果

- 与 DSH 原生 `/plan` 语义存在差异：计划审批在 AgentTeams UI 完成，而不是 DSH client 的 plan review。
- 长期可靠性优先于“看起来接了 DSH”；不允许出现未经人工确认就执行计划的路径。
- 原生 plan-mode 作为独立里程碑，需先补 client/remote 交互层和对应测试。

## 护栏

- `planProbe` 默认关闭；
- 无自动 answerer；
- `readOnly` 在工具层强制；
- inproc `maxSteps` 强制；
- 所有计划审批继续走 `approvals` 和风险门。
