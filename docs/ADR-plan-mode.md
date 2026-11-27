# ADR：工作模式规划轮 = DSH plan mode

- 状态：接受（2026-11-24 起，交互式工作模式的规划轮已切到 DSH plan mode）
- 日期：2026-11-18（初版）／2026-11-24（改为生产规划流程）

## 背景

AgentTeams 原来的工作模式规划轮是产品自研：负责人只输出 **任务 JSON + contract**，
先落 `pending_plans` 等用户点计划卡批准，再派任务图。2026-11-24 为了省时间，
规划轮又被改成 **0 工具 + 1 次请求**（`PLAN_TOOLS=[]`）。

对照 DSH 源码（`engine/plan-plan-mode`，即 `packages/plan/plan-mode`）：

| | DSH plan mode | 我们的旧规划轮 |
|---|---|---|
| 输出 | Markdown 计划 | 任务 JSON + contract |
| 工具 | 全部保留 | `PLAN_TOOLS=[]`（0 工具） |
| 审批 | `Approve` / `Keep planning`（`exit_plan_mode` 内嵌提问） | 计划卡批准（`pending_plans`） |
| 步数 | 模型自己决定，无固定 | 0 工具、1 次请求 |

结论：规划轮抄 DSH 的做法 —— 让负责人**在 plan mode 里探索、写 Markdown 计划、当场审批**，
而不是先掐掉工具再逼它一次吐出 JSON。

## 决定

1. **DSH 路径的规划轮走原生 plan mode**（`dshRuntime` 挂 `plan-plan-mode` 插件）：
   - 会话落 `plan/mode`，system prompt 注入 `plan:policy`（`DSH_PLAN_MODE_POLICY`）；
   - **不摘工具**：read/write/edit/glob/grep/pwsh 全部保留，安全由 sandbox（plan 轮固定
     `read-only`）+ 工具审批闸门负责；有外部副作用的 extraTools（board/mail/delegate）
     在规划轮不注册；
   - **不设固定步数**：`maxSteps` 不传给规划轮，模型自己决定探索几轮；
   - 规划轮**复用负责人的主会话**（2026-11-26 改）：DSH 的 plan mode 是同一 agent 会话里的
     软提示，`sessionTag='plan'` 另开会话会让系统提示 / AGENTS.md / 项目上下文全部重喂一遍、
     KV cache 全冷；探索轨迹留在同一会话里，执行轮反而能接着用（任务边界靠消息分隔）。
     报错类需求也不再先单独跑一轮只读诊断 —— 诊断折进 plan mode 的探索步骤。
2. **审批 = DSH 的 Approve / Keep planning**：
   - 模型调 `exit_plan_mode(plan)` 提交整份 Markdown；
   - `user-questions/request` 带 `intent.kind='plan-review'`，产品落
     `pending_questions(kind='plan-review', detail=Markdown)`；
   - 前端 composer 计划评审卡（`PlanReviewCard`）展示 Markdown 与两个按钮：
     `Approve` / `Keep planning`（可附反馈）；
   - `Keep planning` 的反馈作为工具错误回给模型，模型改完再提交（同一轮，可多轮）；
   - `Approve` 后 plan mode 退出，**同一轮**继续。
3. **Markdown 计划 → 任务图**：批准后由 `core/planMarkdown.ts` 解析计划里的固定小节
   （`## 目标` / `## 任务分工` 表 / `## 验收标准` / `## 约定`），得到原 `plan` 结构，
   直接跑任务图。用户批准的那份 Markdown 就是执行依据（不会再让模型吐第二份 JSON）。
4. **旧 JSON 计划卡已删除（2026-11-24）**：`pending_plans` + `PlanApprovalCard` +
   `PlanEditDialog` + `planRevise` / `reviewPlan` / `planProbe` 全部下线。
   现在只有一条审批链：`exit_plan_mode` → `pending_questions(kind=plan-review)` → `PlanReviewCard`。
   `auto` 无人值守轮不出计划卡：它本来就不做计划审批（`planApprovedInTurn` 之外直接派活）。

## 环境变量

```
AT_PLAN_REVIEW_TIMEOUT_MS   计划评审等待上限（默认 1800000 = 30 分钟）
AT_PLAN_OUTPUT_BUDGET       规划轮输出预算（默认 max(maxTokens, 32768)）
AT_PLAN_THINKING            规划轮思考档位（默认 low）
```

`AT_PLAN_FLOW` / `AT_PLAN_APPROVE` / `AT_PLAN_AUTO_REVIEW` / `AT_PLAN_PROBE` /
`AT_PLAN_HUMAN_REVIEW` 随旧计划卡一起退役。

## 证据

- `backend-ts/verify-dsh-planmode.mjs`（运行时，假网关）：
  system prompt 有 `plan:policy`、工具列表含 read/write/pwsh/exit_plan_mode、
  `intent=plan-review` + `Approve/Keep planning` 选项、Keep planning 反馈回模型后
  能再提交、Approve 后 `plan/mode` true→false。
- `backend-ts/verify-dsh-planmode-server.mjs`（产品级，真起 `server.ts`）：
  work 组发需求 → `pending_questions(kind=plan-review)` 出现 → `questionAnswer=Approve`
  → 解析 Markdown 任务表 → 派活并完成 → `pending_plans` 为空（没落旧计划卡）。
- `backend-ts/verify-plan-markdown.mjs`：目标/任务表/依赖/阶段/约定解析，
  列顺序无关、里程碑可选、无任务表时 tasks 为空。
- `ui-react/verify-plan-review-card.mjs`（cwd=ui-react）：计划评审卡 SSR 渲染出 Markdown
  标题、表格、两个按钮和反馈框。
- 旧回归：`verify-dsh-runtime` / `verify-dsh-askuser` / `verify-dsh-server-e2e` 全过。
  （`verify-dsh-parity` 随 own 引擎一起删除。）

## 后果

- 规划轮不再"一次请求出 JSON"：模型会先读代码、再写 Markdown，步数由模型决定。
- 审批发生在规划轮内部（用户点卡片 → 当轮解冻继续），不需要用户再发一句"开始"。
- Markdown 任务表是唯一的"批准即执行"依据；表头格式由 `DSH_PLAN_MODE_POLICY` 固定，
  解析器按列名认列（顺序可变）。
- 旧的 `pending_plans` / 计划卡 UI 仍然存在，只服务 JSON 流和 auto 轮。

## 护栏

- 规划轮 sandbox 固定 `read-only`；写工具存在但写不进去。
- 规划轮不注册 board/mail/delegate 等有外部副作用的工具。
- 计划评审是一等提问：`pending_questions` 有 `kind/detail`，超时/取消会落
  `timeout` / `cancelled`，不会永远挂着一张卡。
- 旧 JSON 流程与它的计划卡已删除，没有回退开关；要回退用 git revert。
- 任务图、验收门、合并确认、重编排等原有闭环不改。
