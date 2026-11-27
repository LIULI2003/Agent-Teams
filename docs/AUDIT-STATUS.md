# 审计条目 · 处置状态（2026-11-25）

这份表格回答一个问题：**当初那份审计里的每一条，现在是什么状态？**
数字都是实测；"已完成"的细节和证据写在 [PROGRESS.md](../PROGRESS.md) 对应小节里。

图例：✅ 已完成 ｜ 🟡 部分完成 ｜ ⛔ 需要你拍板 ｜ ⚪ 未动

---

## 一、结构性重复

| # | 审计条目 | 状态 | 现在什么样 |
|---|---|---|---|
| 1 | AI 通道 4 套 + C# 旧后端 | ✅ | 只剩 DSH（`own/dshRuntime.ts` + `engine/`）。own 引擎 / inproc / headless / C# 全删；`AT_DSH_RUNTIME` / `AT_OWN_ENGINE` / `AT_ALLOW_HEADLESS` 退役 |
| 1b | DSH 启动配置写 3 遍 | ✅ | 只剩 `bootDshRuntime()` 一份 |
| 1c | `callMember` 一个函数塞 4 条通道 | ✅ | 861 行 → **460 行**，只剩 DSH 单通道；失败重试一次、不降级 |
| 2 | 计划审批 3 套 | ✅ | 只剩 `exit_plan_mode → pending_questions(kind=plan-review) → PlanReviewCard`；旧 JSON 计划卡、`planProbe`、`pending_plans` 全删。**2026-11-25 又清了残留的死 UI**（`ApprovalInbox` 的 plan 分支、运行面板的 `plan-review:*` 评审块 14 条 CSS） |
| 3 | 任务状态 4–6 份 | 🟡 | `board_tasks` / `team_runs` / `team_run_items` / `projects*` / `agent_memory` / `decision_gates` / `pending_plans` 的**代码和库表都已删**（2026-11-25：库 39 → 26 张表，删前自动备份；2026-11-27 新增 `work_run_meta` 后现为 27 张）；`delegations` **不合并**（语义不同），但已关进 `core/delegations.ts` 一个模块 —— 见 [DECISIONS.md](DECISIONS.md) D1 |
| 4 | 事件/日志 3 套 | ✅ | `ticket_events` 并入 `run_events(type='ticket')`（启动自动迁移+删表）；`board_events` **保留**——它是 `board_wait` 的唤醒游标，不是日志（见 board.ts 顶部注释） |
| 5 | 人工决策队列 5 套 | 🟡 | `approvals`(10)/`pending_questions`(2)/`pending_merges`(live) 三套仍在；`pending_plans` 随旧计划卡删除；**`decision_gates` 已整链路删除（2026-11-25）**——它没有任何创建入口，属于空转功能 |
| 6 | 团队工具 2 套且漂移 | ✅ | 只剩 `own/teamTools.ts`，补齐到 **23 个工具**（2026-11-26 加 `recruit_agent` → **24**）；`mcp-delegate.mjs`(826 行) 删除。**2026-11-25 又发现 MCP 协议本身也写了两遍**（`own/mcpClient.ts` vs `server.ts` 内联 150 行），已合并成一份 |
| 7a | 记忆 2 套 | ✅ | 只剩 `memory_pool`；`agent_memory` / `memoryfeed` 删除，设置页「长期记忆」改读写记忆池 |
| 7b | 身份 4 处 | ✅ | **2026-11-25 删除**：`identity-panel.jsx`(561 行) + `identity_docs/chunks` + `workspace_identities` + 9 个 RPC（identityCards / saveCard / deleteCard / refreshCard / syncFromDesktop + 知识库 kdocs / kDelete / kClear / kIngest）全下线。删前导出 4 张卡 / 6 行工作区身份到 `Release/data/identity-backup-2026-11-25T07-19-48.json`。**核对代码后更正**：面板入口 11-09 就关了，`refreshCard` 写的本来就是 settings，不是 0 行表 |
| 8 | 前端 5 个看板 + 25,354 行 CSS | 🟡 | 数据层已统一（`flowEvents.js` 交接聚合、`lib/tickets.js` 流转表）；CSS **25,355 → 21,108**（含身份库 413 行；死规则、整条重复、重复声明、被覆盖声明、空规则都已清），并由 `verify-css-integrity.mjs` 与 `verify-css-dead-rules.mjs` 守着。**"视图 5 → 3"经核对没有可删的重复入口**：`TicketBoard` 早在死组件清理时就删了，工单现在只在 MemberBoard 卡片 + 详情弹窗出现；FlowBoard 剩 5 个 tab（看板/动态/任务图/运行/验收）。另外审计说的"291 个 class 在 2 个以上文件重复定义"**口径有误导**：实测 274 个是"同名 class 出现在多个文件"（`.on`/`.mini`/`.chip` 这类修饰类本就该各自定义），按"同选择器 + 同声明"的真重复只有 **1 处**（`.pick-card`），已删 |

## 二、纯死代码

| 条目 | 状态 | 实际删了什么 |
|---|---|---|
| `capability/router.ts` / `promise.ts` / `memoryfeed.ts` | ✅ | 314 + 98 + 142 行，0 引用 |
| `agentctx` 的 `roleLine`/`assemblePrompt`/`buildMemberPrompt` | ✅ | 142 行（后续又删了 5 个残留导出） |
| `contractForTask` / `LEADER_TOOLS` / `PLAN_TABLE_COLUMNS` | ✅ | 41 / 21 / 4 行 |
| `mdHtml` + `mdRender` RPC | ✅ | 164 行（含 `html` 字段与 deps 注入） |
| 三张空表 + `projects*` + `agent_memory` | ✅ | 代码全删；老库空表保留不动 |
| `MainWindow.xaml.bak-dock` 等 | ✅ | 随整个 `AgentTeams/`（59 文件 / 693MB）删除 |
| **审计没提、复查又找到的** | ✅ | `core/context.ts`(173)、**34 个零调用导出函数**（两轮清扫 25 + 9）、**50 个失效 import**（37 + 13）、`Release/ui`、`Setup/`(933MB)、`core/dsh_home.ts` |

## 三、臃肿

| 条目 | 状态 | 现状 |
|---|---|---|
| `server.ts` 14,347 行 | 🟡 | **10,663 行**；`runMode` 从 2,559 → **2,337**（故障转移 144 行搬到 `core/failover.ts`，配 15 条单测） |
| `runMode` 一个函数 2,559 行 | 🟡 | 2,337 行（故障转移已搬出，其余按 D12 留在原地） |
| 87 个 `AT_*` | 🟡 | **56 个**（不含 probe），全部在 [RUNTIME.md](RUNTIME.md) 的自动总表里；回退通道相关的 20+ 个已退役。**2026-11-25 又发现 `AT_STALL_SDK_MS` / `AT_STALL_HEADLESS_MS` / `AT_STALL_INPROC_MS` 是死开关** —— 三个旧通道的卡死阈值还留着查表逻辑，而 DSH 传的通道名不在表里，实际一直落在兜底值上；已合并成一个 `AT_STALL_MS`（默认 120s）并补测试 |
| 231 处 `??` 乱码注释 | ✅ | 实测 **138 行**（审计数偏高）。2026-11-25 全部修完：`??` 当通配符去 git HEAD 找唯一匹配，136 行自动还原、2 行手写；搬进 `rpc/*` 的 12 行也一并还原。新增 `verify-no-mojibake.mjs` 守卫（扫 232 个文件） |
| 3 份 UI 构建产物 | ✅ | `Release/ui` 删除；剩 `ui-react/dist`（构建输出）+ `electron/ui`（运行目录），两份的 assets 由 `verify-ui-sync` 对账，不会再"手工同步忘了" |
| 测试脚本三套 | 🟡 | 一个入口 `verify-all.mjs`：**后端 91 + 前端 15 = 106 用例**，全部走共享假网关；`probe/*.ts` **19 个**（全部在守卫覆盖内），并补了 [probe/README.md](../backend-ts/probe/README.md) 说明用途；`.run` 已清 1,425 个临时文件（见磁盘行） |
| 文档四套 | ✅ | 一个入口 [docs/README.md](README.md) + **7 份现役**（含根目录 2 份）；`DEVELOPMENT.md`(621KB)、`backend-ts/PROGRESS.md`(4,151 行) 归档 |
| 磁盘 | 🟡 | 删了 ~2.2GB（AgentTeams 693MB + Setup 933MB 一部分 + Release/ui + 旧 exe + `.run` 里 1.18GB 临时文件）；`.run` 现 **15.3GB / 110,768 文件**，已有 [README](../.run/README.md) + [cleanup.ps1](../.run/cleanup.ps1)（三档，默认 dry-run）；`vendor/deepseek-harness` 2.56GB **已于 2026-11-26 删除**，`vendor/node` 87MB 保留（见下）；同日清 `Release/` 旧 C# 产物并瘦身重复 DSH 副本，两处目录体积合计减约 4.5GB |

---

## 拍完的 / 还等你拍板的

> 每项的改动面 / 成本 / 风险 / 验证命令见 [ROADMAP](ROADMAP.md)。

**已拍完（5 件：2026-11-25 四件 + 2026-11-26 一件）**

1. **身份库 → 删除**：561 行 UI + 3 张表 + 5 个 RPC 全下线，数据已导出备份。
2. **视图 5 → 3 → 没有重复入口可删**：`TicketBoard` 已不存在；工单只在看板卡片 + 详情弹窗里出现，FlowBoard 5 个 tab 未动。
3. **沙箱根按工作区 → 暂缓**（按 D14：先靠审批兜底）。
4. **聊天页签只读 → 已做**：聊天轮强制 read-only，不写文件；ask_user / read / web_fetch / todo / present 保留。
5. **`vendor/deepseek-harness` → 删除（2026-11-26）**：2.56GB / 141,745 文件，删前代码 0 引用、打包不拷它；`vendor/node`（87MB）保留 —— LSP 与打包都用它。

**还等你拍板（1 件）**

1. **`!important` 3,303 个**：要不要继续降？跨选择器的竞争只能人工判断，`@layer` 必须等它降下来。

> `decision_gates` 那条已经自己解决了：审计说它"0 行、平时不用"，查下来是**根本没有创建入口**，
> 于 2026-11-25 整链路删除（表 / 3 个 RPC / 运行面板一块 UI / 6 条 CSS）。

## 没做完但已知怎么做的

- `runMode` 继续拆（2,337 行；`handlers` 已从 3,487 行拆到 **1,837 行 / 76 个内联成员**，
  另有 **20 个 `rpc/*` 模块**在展开 —— 按 D12 的判据，剩下的已进入收益递减区间）；
- `.run` 工具链（~15GB）：脚本已就绪（`.run/cleanup.ps1 -IncludeCaches`），删不删你定。
