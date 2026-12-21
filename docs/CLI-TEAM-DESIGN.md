# CLI-First 团队执行架构方案

> **状态：v1.0 定稿（2026-12-06）** — 原「待确认」四项已拍板（§16），落地清单见 §17；§2 现状盘点已对照代码库 `backend-ts/` 逐项核对。

> 目标：把「DSH 规划 + DSH 团队工具 + 成员各自 CLI」这套又慢又重的组合，
> 收敛成「轻编排器 + 文件邮箱 + 成员原生 CLI」，去掉大部分硬编码死规则，
> 同时保持可观测、可恢复、可验收。

## 1. 目标与非目标

### 目标

1. 成员用**自己的原生 CLI** 执行任务，不再走 DSH 的工具栈 / 技能目录 / plan mode。
2. 成员之间、成员与负责人之间通过**文件邮箱**交流，不依赖 DSH 团队工具。
3. 编排器只做四件事：派单、启动 CLI、等结果、跑验收。
4. 保留契约 / 验收命令 / 写文件范围 / 超时停止 / UI 日志这几道**硬关卡**。
5. 保留现有 DSH 模式作为回退，用环境开关灰度。

### 非目标

- 不做自由的多智能体聊天（不可复现、不可观测、互相等待）。
- 不做 Figma 式的实时协作。
- 不追求跨 CLI 完全统一的工具审计（只能按文件 + 退出码 + 输出块看）。
- 不在本轮内替换 UI，只在现有面板上复用。

---

## 2. 现状盘点

### 已经有的（可直接复用）

| 能力 | 位置 |
|---|---|
| 成员原生 CLI 执行 | `backend-ts/capability/memberCli.ts`（`runMemberCliTurn`） |
| CLI 预设参数 / 输出解析 | 同上 `memberCliArgs` / `consumeJsonLine` |
| CLI 停止 / 超时 / 步数上限 | 同上 `cancelMemberCliTurn` |
| 任务图编排 / 文件级依赖 / 换人重派 | `backend-ts/core/orchestrator.ts` `runTaskGraph` |
| 任务提示组装（反馈 + 契约过滤 + 不许重构） | 同上 `buildAsk` |
| 验收命令执行 | `backend-ts/capability/verify.ts` / `smoke.ts` |
| 进程树管理 / 日志 | `backend-ts/capability/procrun.ts` |
| 成员配置读写 | `backend-ts/rpc/members.ts` `memberCli` / `memberCliSet` |
| 实时事件 / 面板 | `backend-ts/core/live.ts`、`ui-react` |

### 缺的（CLI-first 要补）

1. **CLI 规划**：现在规划仍走 DSH（大 prompt + 技能 + plan card + 一堆规则）。
2. **文件邮箱**：成员之间现在靠 DSH 的 `ask_coordinator` / `mail_send`，CLI 没有等价物。
3. **CLI 澄清问题**：CLI 非交互，成员想问负责人时没有一个文件协议。
4. **结果收口**：CLI 只返回 stdout，没有「我把交接写哪了」的统一契约。

> 本节记录定稿时的缺口盘点。上述四项已按 §17 落地（2026-12-06）：文件邮箱、派单、outbox 收口、CLI 规划与澄清问答均已接线，验收脚本见 §17。

---

## 3. 核心架构

```
                    ┌─────────────────────────────┐
                    │        编排器（本进程）        │
                    │  plan → dispatch → verify    │
                    │  route / wait / retry / stop │
                    └───────┬──────────────┬───────┘
                            │ 写任务文件     │ 起 CLI
                ┌───────────▼───┐      ┌────▼──────────────┐
                │  文件邮箱      │      │  成员原生 CLI       │
                │ tasks/inbox/  │◄────►│ codex/claude/qwen… │
                │ outbox/board  │ 读写  │ (stdin + 工作目录)  │
                └───────────────┘      └───────────────────┘
```

- **编排器**是本进程里的一段逻辑，不调模型（除规划）。
- **文件邮箱**是工作区下的 `.agentteams/team/`，是唯一的事实源。
- **CLI** 只负责读任务文件、写结果文件、改代码。

---

## 4. 文件协议

工作区根下：

```text
.agentteams/team/
  run.json                  # 本轮元信息：goal、plan、contract、status
  tasks/<taskId>.json       # 派单（不可变；返工时追加 attempt）
  inbox/<member>.jsonl      # 收件箱：每条一行 JSON
  outbox/<taskId>.json      # 结果：status/summary/files/questions
  board.md                  # 给人看的进度板（每步重写）
```

### tasks/<taskId>.json

```json
{
  "taskId": "t2",
  "owner": "GLM",
  "role": "前端",
  "ask": "实现商品列表页…",
  "deliverable": ["frontend/src/views/ProductView.vue"],
  "deps": ["t1"],
  "verify": "npx vue-tsc --noEmit",
  "phase": "dev",
  "attempt": 0,
  "createdAt": "…"
}
```

### inbox/<member>.jsonl

每行一条消息：

```json
{"ts":"…","from":"deepseek","to":"GLM","taskId":"t2","type":"feedback","body":"只修契约不一致…"}
{"ts":"…","from":"GLM","to":"deepseek","taskId":"t2","type":"question","body":"接口是否要软删除？"}
```

消息类型（最小集合）：

| type | 方向 | 含义 |
|---|---|---|
| `task` | 编排器 → 成员 | 派单（也写 tasks/，这里只是通知） |
| `handoff` | 上游成员 → 下游成员 | 交接：产出文件 + 注意事项 |
| `feedback` | 负责人/编排器 → 成员 | 返工原因 |
| `answer` | 负责人 → 成员 | 对 `question` 的回答 |
| `question` | 成员 → 负责人 | 需要人拍板的澄清 |
| `note` | 任意 → 任意 | 备注 |

### outbox/<taskId>.json

成员干完（或想暂停提问）时写：

```json
{
  "taskId": "t2",
  "status": "done" | "blocked" | "question",
  "summary": "一句话",
  "files": ["frontend/src/views/ProductView.vue"],
  "handoff": "给 t3 的交接说明",
  "questions": ["问题1", "问题2"],
  "verify": "自己跑过的命令和输出（可选）"
}
```

`status=question` 时，编排器把它投进负责人 inbox，等待 `answer`，再重启该 CLI。

---

## 5. 执行时序

1. **规划**
   - 优先用**负责人 CLI** 出一份任务清单（Markdown/JSON）；
   - 或者用户直接在 UI 手动给出任务清单（最省、最可预期）。
   - 契约 / 目录 / 验收命令仍进 `run.json`，校验后进 `tasks/*.json`。
2. **派单**
   - 编排器按依赖拓扑，写 `tasks/<id>.json`，向成员 `inbox` 追加 `task`。
3. **执行**
   - 对就绪任务 `spawn` 该成员的 CLI，`cwd=工作区`，prompt 走 stdin；
   - prompt 由现有 `buildAsk` 生成，并加一句「结果必须写 `.agentteams/team/outbox/<taskId>.json`」。
4. **收结果**
   - 进程退出后读 `outbox/<taskId>.json` + 校验产出文件；
   - 没有 outbox 或没有产物 → 视为失败，按现有 `pickAlternate` 换人重派。
5. **验收**
   - 系统执行 `verify`；文件 + 退出码都过才算交付。
6. **交接 / 返工**
   - 下游依赖上游产物文件；`handoff` 通过 inbox 投递给下游。
   - 验收失败 → 负责人 inbox 写 `feedback`，成员重启 CLI 只修反馈。

---

## 6. CLI 适配矩阵

| CLI | 非交互参数 | 输出格式 | 权限映射 | 已知问题 |
|---|---|---|---|---|
| codex | `exec --json --sandbox X --ask-for-approval never -` | JSON lines | read-only / workspace-write / danger-full-access | Windows 下 command 是 .cmd 需 cmd 包装（已处理） |
| claude | `-p --output-format stream-json --permission-mode X` | stream-json | plan / acceptEdits / bypassPermissions | 需要 `ANTHROPIC_API_KEY` 或已登录 |
| qwen | `--prompt - --output-format stream-json --approval-mode X` | stream-json | plan / auto-edit / yolo | 输出块解析与 claude 共用 |
| dsh | `--profile headless --permission-mode X --approval-policy never -` | 平台相关 | 三档 | 与当前 DSH 引擎不同，是外部 CLI |
| kimi / custom | 用户自定义 | 默认按纯文本（逐行拼接） | 无 | 需要单独调 |

- 现有 `memberCli.ts` 已覆盖 codex/claude/qwen/dsh 的解析，**先只支持 codex 和 claude**，其余按 custom 纯文本兜底。
- `run.json` 记录每个 CLI 的实际版本（`--version` 探针结果），排障时可比对。
- 实测（2026-12-06）：本机 claude 2.1.148 / qwen 0.29.0 / dsh 0.2.2-rc.5 可用，kimi-cli 已弃用，codex 未安装。
- Windows 坑（2026-12-06 已修）：`cliSpawnSpec` 原先只给 `.cmd/.bat` 包 cmd.exe，裸命令名（`claude`/`qwen`）会 `spawn ENOENT`；现改为非 `.exe/.com` 一律走 `cmd.exe` 包装，真实 claude 端到端已跑通（写文件 + outbox + 收口全绿）。

---

## 7. 通信协议（澄清 / 返工 / 停止）

### 澄清问题（CLI 想提问）

1. 成员写 `outbox/<id>.json`，`status=question`；
2. 编排器读到后，把 `question` 追加到负责人 inbox；
3. 负责人的 CLI（或用户）回 `answer` 到成员 inbox；
4. 编排器用 `answer + 原 task` 重启该成员 CLI。

### 返工

- 验收失败 → 负责人 inbox 写 `feedback`；
- 成员 CLI 重启时，prompt 前置「上一轮没过，只修这些」；
- 复用现有 `readFeedback` / `kindLabel`。

### 停止 / 取消

- 复用 `cancelMemberCliTurn`（AbortController + `killTree`）；
- CLI 写了一半的文件不回收，由 git 或 diff 判断；恢复时读 outbox 判断是否要重跑。

---

## 8. 规划怎么简化

优先顺序：

1. **用户手动清单**：最快最可预期，没有模型等待。
2. **负责人 CLI 规划**：prompt 极短（目标 + 成员名单 + 产出格式），输出 JSON 任务表，**不带技能、不带 plan card、不带 OpenAPI 校验**。
3. 契约来源：
   - 已有 `run.json` 里的契约（从上次 or 手工粘贴）；
   - 没有就等第一个后端任务产出后，由验收/冒烟反向校验，不强行让规划模型生成整份 OpenAPI。

这样能删掉：

- plan mode 工具白名单；
- 技能加载规则；
- 自派警告 / 自派硬规则；
- 大段 `DSH_PLAN_MODE_POLICY`。

---

## 9. 保留的硬关卡（不是死规则，是执行安全）

| 关卡 | 形式 | 为什么保留 |
|---|---|---|
| 写文件范围 | 每个任务 `deliverable` + `workspace` cwd | 防止改到项目外 |
| 验收命令 | 系统执行 `verify`，看退出码 + 产出 | 交付要有真证据 |
| 超时 / 停止 | `timeoutMs` + `cancelMemberCliTurn` | 防止挂死 |
| 结果收口 | 必须写 outbox，否则算失败 | 没有结果的 CLI 不能默认成功 |
| 换人重派 | 失败两次换人 | 单成员卡死时兜底 |

---

## 10. 可靠性问题与对策

1. **并发写同一文件**：任务之间靠 `file:` 依赖串行；同成员不并发（复用现有 `serializeSameOwner`）。
2. **邮箱并发写**：inbox 是「追加写」；本进程内由编排器串行写，CLI 只写自己的 outbox，不写别人 inbox，避免锁。
3. **进程崩溃**：`run.json` 记状态，恢复时按任务状态和 outbox 决定重跑/跳过。
4. **CLI 没写 outbox**：判失败；重跑一次；仍失败就换人。
5. **CLI 输出格式漂移**：探针 `--version` 存版本；解析失败时把 stdout 全量当文本保留到日志，不当作成功。
6. **超时**：默认 30 分钟，`AT_CLI_TURN_TIMEOUT_MS` 覆盖。
7. **Windows 进程树**：`killTree` 已覆盖；.cmd/.bat 走 `cliSpawnSpec`。
8. **成本**：CLI 自己记账，编排器只记墙钟；无法拿到 usage 的 CLI 标注 `estimated`。
9. **密钥**：CLI 用自己的登录态，产品不代理密钥；探针只跑 `--version`。

---

## 11. 安全与权限

- CLI 的 `permission` 三档映射到各自 CLI 的 sandbox/approval 参数（见第 6 节）。
- `danger-full-access` 只在用户显式允许时使用；默认 `workspace-write`。
- 文件邮箱路径固定为工作区下 `.agentteams/team/`，禁止 CLI 写外面（靠 cwd + deliverable 校验兜底，不保证 100%）。
- 审批：**产品层审批卡已删除（2026-12-06）** —— 危险命令交 CLI 自己的 approval 模式；DSH 回退路径也直接放行，不再弹「计划评审 / 待确认」卡。

---

## 12. 可观测性

- 复用 `live.ts` 推 `steps` / `streams`：
  - CLI 步骤 = `cli:<preset>:<tool>`；
  - 正文流 = `streams.<member>`；
  - 规划草稿流式上屏已于 2026-12-08 随「正在生成计划」草稿卡一并移除。
- `run.json` + `board.md` 是持久化事实源。
- `procrun.ts` 记录 pid / 日志路径，面板可读。

---

## 13. 迁移与灰度

- 新开关 `AT_CLI_TEAM=1`：启用 CLI-first；否则走现有 DSH 流程。
- 逐成员灰度：`memberCli.mode` 已支持单成员切 CLI；先让执行成员切，规划仍 DSH，观察一轮，再切规划。
- 保留 `DSH_PLAN_MODE_POLICY` 代码不删，只在 CLI-first 路径不读它，方便回退。

---

## 14. 里程碑与验收标准

### M1：CLI 执行 + 文件邮箱（最小闭环）

- 手动任务清单（3 个任务）→ codex/claude 各自跑 → outbox 收口 → 验收命令。
- 验收：`verify-cli-team-mailbox.mjs` 用假 CLI 脚本验证派单/收结果/返工。
### M2：CLI 规划 + 澄清

- 负责人 CLI 出 JSON 任务表；成员 CLI 写 `status=question`，编排器转给负责人，答案回传重启。
- 验收：`verify-cli-team-plan.mjs`（CLI 规划）+ `verify-cli-team-question.mjs`（澄清问答，均已建 2026-12-06）。
- 进度：M2 全链路已接线 —— 澄清问答（question → 转负责人 → answer → 重启带答案）+ CLI 规划（`planWithCli` 接进 server.ts 规划入口，旁路 DSH plan mode）。

### M3：灰度 + UI

- `AT_CLI_TEAM=1` 一键切换；面板显示 CLI 步骤和邮箱消息。
- 验收：产品级 e2e 用临时工作区跑通一个 3 任务商城。
- 进度：M3 全部完成 —— `AT_CLI_TEAM=1` 开关 + CLI 步骤（live.ts）+ board.md + `mailboxList` RPC + `MailboxView` 面板（面板显示邮箱消息）+ 产品级 e2e（`backend-ts/e2e-cli-team.mjs` 真实 claude 3 任务商城 3/3 交付）。

---

## 15. 风险清单

| 风险 | 影响 | 对策 |
|---|---|---|
| CLI 未安装 / 未登录 | 任务直接失败 | 派单前 `--version` 探针，失败给明确提示 |
| 输出格式不同 | 解析失败 | 只支持 codex/claude 先行，其余纯文本兜底 |
| 成员自由发挥改范围 | 产物污染 | 保留 deliverable + 契约过滤 + 「不许重构」约束 |
| 邮箱污染 / 竞态 | 交接丢失 | 编排器单写；CLI 只写自己 outbox |
| 无 usage 记录 | 成本不可见 | 标注 estimated，必要时要求 CLI 输出 usage |
| 规划太随意 | 任务不可执行 | 手动清单优先；CLI 规划只输出固定 JSON schema |
| 回退 | 新链路有 bug | feature flag + DSH 模式保留 |

---

## 16. 决策记录（定稿）

原「待确认」四项已拍板如下，作为 v1.0 的确定性结论；灰度期如遇新证据可再改，但改动须更新本节并留日期。

| # | 问题 | 决策 | 理由 |
|---|---|---|---|
| 1 | 先 M1 还是直接 M2 | **先 M1** | 先用「手动清单 + 文件邮箱」跑通「派单 → 执行 → outbox 收口 → 验收」最小闭环，再叠加新的规划面；M2 的 CLI 规划依赖 M1 的 outbox/handoff 稳定，属增量。符合 §13「逐成员灰度」原则。 |
| 2 | 规划来源默认值 | **默认「用户手动清单」**；负责人 CLI 规划为 opt-in（feature flag） | §8 已把手动清单排第一：无模型等待、无 JSON schema 漂移、最可预期。负责人 CLI 出清单留到 M2 再开。 |
| 3 | CLI 支持范围 | **M1 只做 `codex + claude`**，custom 纯文本兜底；dsh/qwen/kimi 后置 | `memberCli.ts` 已内置这两家的参数与 JSON-line / stream-json 解析（`memberCliArgs` / `consumeJsonLine`），先收窄输出格式漂移面。 |
| 4 | 澄清问题 | **M1 不引入问答，失败就换人**；`status=question` 协议留到 M2 | 问答需要「负责人回答 + 重启 CLI」的往返等待态，属 M2 范围；outbox schema 已预留 `question`/`questions` 字段，向前兼容。 |

### 16.1 已核对（现状盘点与代码库对照）

§2 引用的文件/函数均已在本仓库确认存在，仅两处路径表述需更精确：

- `buildAsk`（第 609 行）/ `pickAlternate`（第 600 行）/ `readFeedback`（deps 字段）/ `kindLabel` 均在 `backend-ts/core/orchestrator.ts` ✔
- `runTaskGraph` 在 `backend-ts/core/orchestrator.ts`（第 446 行）✔
- `serializeSameOwner` 在 `backend-ts/core/taskplan.ts`（第 256 行），§2 把它归到 orchestrator 不准确 ✔
- `runMemberCliTurn` / `memberCliArgs` / `cancelMemberCliTurn` / `cliSpawnSpec` / `consumeJsonLine` 在 `backend-ts/capability/memberCli.ts` ✔
- `killTree` 在 `backend-ts/own/shell.ts`（第 158 行），`procrun.ts` / `memberCli.ts` / `verify.ts` 均 import 它；§2 写「procrun.ts 进程树管理」指运行面，树杀实现具体在 own/shell ✔
- `memberCli` / `memberCliSet` 在 `backend-ts/rpc/members.ts` ✔
- 现有信箱：`backend-ts/core/board.ts`（共享任务板 + 信箱，`mail_send`/`mail_read` → `board_msgs`）。CLI-first 要替换的是「成员侧经 DSH 团队工具收发」，文件邮箱协议见 §4。
- `AT_CLI_TEAM` 已在代码里落地（2026-12-06）：`server.ts`（规划入口 + outbox 收口）与 `core/orchestrator.ts`（派单 / 返工 attempt / 问答重启 / handoff / board）读取该开关，`docs/RUNTIME.md` 已登记；设计 §17 的 M1 清单全部完成。

---

## 17. 落地清单（M1 先行）

按 §14 的 M1 范围拆成实现任务（落在 `backend-ts/`），**已全部完成（2026-12-06）**：

- [x] 1. 文件邮箱模块 `backend-ts/core/mailbox.ts`：实现 §4 的 `.agentteams/team/{run.json, tasks/, inbox/, outbox/, board.md}` 读写；inbox/outbox 单写由本模块统一收口。
- [x] 2. 派单改造：`orchestrator.ts` 按拓扑写 `tasks/<id>.json`，向成员 `inbox/<member>.jsonl` 追加 `task` 消息（`AT_CLI_TEAM=1` 时）。
- [x] 3. 结果收口：`server.ts` CLI 路径在 `runMemberCliTurn` 退出后读 `outbox/<taskId>.json` + 校验 `deliverable` 文件；无 outbox / 无产物判失败（换人重派由编排器现有 `pickAlternate` 兜底）。
- [x] 4. prompt 追加「结果必须写 `.agentteams/team/outbox/<taskId>.json`」（`buildAsk` 尾部，`AT_CLI_TEAM=1` 时）。
- [x] 5. 开关 `AT_CLI_TEAM=1`（env 读取）；关闭则回现有 DSH 流程（`DSH_PLAN_MODE_POLICY` 代码保留未删）。
- [x] 6. 验收脚本 `backend-ts/verify-cli-team-mailbox.mjs`：26 项全绿（派单 → 收结果 → 返工 → 没写 outbox 判失败 → question → board → 编排器派单/交接接线 → mailboxList RPC / MailboxView 挂载）。
- [x] 7. UI 日志：复用 `live.ts`，CLI 步骤 = `cli:<preset>:<tool>`，正文流 = `streams.<member>`（走现有 `onStepStart/onStepEnd → publishLive`）。

**M1 完成判据（已达成）**：`verify-cli-team-mailbox.mjs` 全绿（26/26）；真实 claude 端到端已跑通（写 `hello.txt` + outbox + 收口 `ok`，5.9s，usage 正常捕获）。codex 本机未安装，待装后补验。

**M1 之外的实测/修复（2026-12-06）**：

- Windows `cliSpawnSpec` 裸命令名 `spawn ENOENT` 已修：非 `.exe/.com` 一律 `cmd.exe` 包装。
- `handoff → 下游 inbox` 投递（§5.6）已接：`orchestrator.ts` 用 `downstreamOf` 反向表在依赖降级成 `file:` 后仍能找对下游。

---

## 18. 验收记录（2026-12-06，本机）

| 验收 | 命令 | 结果 |
|---|---|---|
| 文件邮箱 / 收口 / 返工 / RPC / 面板 | `node backend-ts/verify-cli-team-mailbox.mjs` | 26/26 通过 |
| CLI 规划（JSON 任务表） | `node backend-ts/verify-cli-team-plan.mjs` | 14/14 通过 |
| 澄清问答（question → answer → 重启） | `node backend-ts/verify-cli-team-question.mjs` | 6/6 通过 |
| 全量快速回归 | `node backend-ts/verify-all.mjs --fast` | 138 通过 / 0 失败 / 3 跳过（需真后端/库）—— 2026-12-06 03:29 快照；此后 UI 配色工作在并行进行，整体数字会随其变动 |

补充：§12 的「规划草稿 = 负责人 CLI 的 stdout」曾接上 live 流式显示，2026-12-08 已随草稿卡整体移除；现在 CLI 规划只在结束后解析 JSON 任务表。

仍未覆盖（留待有环境时补）：

- **codex 实机**：本机未安装 codex，`memberCli.ts` 的 codex 参数与 JSON-lines 解析只有单测/静态校验，没有真实端到端。
- **崩溃恢复**：§10.3 的「按 run.json + outbox 决定重跑/跳过」目前只做了单任务 outbox 重判，没有整轮 resume 入口（续跑仍走既有 run_ledger）。`run.json` 已补生命周期：CLI 规划写 goal/plan，任务图开跑前写 goal/plan/contract + `status=running`，跑完推进 `tasks-done` / `tasks-partial`。

