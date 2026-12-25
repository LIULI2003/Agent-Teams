# 文档索引（2026-11-24 收敛后）

以前文档有四套（`DEVELOPMENT.md` 11,279 行、`backend-ts/PROGRESS.md` 4,151 行、
根 `PROGRESS.md`、`ARCHITECTURE.md`），内容互相重叠、数据大量过时。
现在只留**一个入口 + 一套现役文档 + 一个归档目录**。

## 现役（改代码时看这几份）

| 文档 | 内容 | 什么时候看 |
|---|---|---|
| [SUMMARY.md](SUMMARY.md) | **给决策者的一页纸**：花了什么、得到什么、还剩什么 | 要向别人汇报 / 决定还要不要继续 |
| [HANDOFF.md](HANDOFF.md) | **交接说明**：现在什么状态、怎么验证、剩什么、从哪继续 | 第一次接手 / 隔几周回来 |
| [AUDIT-STATUS.md](AUDIT-STATUS.md) | **当初那份审计的逐条处置状态**（✅/🟡/⛔/⚪ + 待拍板清单） | 想确认"还剩什么、为什么没做" |
| [DECISIONS.md](DECISIONS.md) | **决策记录**：哪些看起来该合并/该删的，为什么不那样做 | 想改某块之前先看有没有人论证过 |
| [DATA-DICTIONARY.md](DATA-DICTIONARY.md) | **29 张表的数据字典**：每张表用途、行数、状态、清理建议 | 要判断"哪张表能删"时 |
| [ROADMAP.md](ROADMAP.md) | **后续路线图**：剩余待定项的可执行步骤、成本、风险 | 想决定"接下来做什么" |
| [DEBT.md](DEBT.md) | **技术债登记册**：每条都有触发条件，量化的 4 条由测试盯 | 想加功能 / 觉得某处该重构 |
| [ARCHITECTURE.md](../ARCHITECTURE.md) | 进程拓扑、模块地图、数据表、接口 | 想知道"这块代码在哪、谁调谁" |
| [RUNTIME.md](RUNTIME.md) | 运行开关、审批、恢复、产物 | 部署 / 排查线上行为 |
| [WORK-MODE.md](WORK-MODE.md) | **工作模式协作机制**：角色、六个阶段、七条通道、失败与恢复、事实来源 | 想知道"一轮活怎么派下去、怎么收回来"时 |
| [WORKFLOW-ALIGNMENT.md](WORKFLOW-ALIGNMENT.md) | **DSH / Agent Teams 分层工作流**：会话事实、项目账本、历史追问、长任务控制权与后续设计 | 想调整历史记忆、长期任务或产品编排边界时 |
| [UI-DESIGN.md](UI-DESIGN.md) | **UI 设计提案 / 画布 / UI 库**：用户选方案、设计令牌、Figma 边界与开源库清单 | 动前端设计生成、画布或 UI 库设置时 |
| [UI-DESIGN-V2.md](UI-DESIGN-V2.md) | **设计工作台 2.0 方案**：功能驱动页面、实时浏览器预览、成套 UIUXProMax 数据接入与交付闭环 | 重构设计工作台或调整设计交付流程时 |
| [DSH-PARITY.md](DSH-PARITY.md) | **DSH 架构对照表**：每条能力我们抄到哪一步、边界在哪 | 想再对齐 DSH 之前 |
| [CREWVELA-PORT.md](CREWVELA-PORT.md) | **CrewVela 移植清单**：P0/P1/P2 每项落到哪、为什么不抄壳 | 想继续借多 Agent 调度的正确性机制时 |
| [CLI-TEAM-DESIGN.md](CLI-TEAM-DESIGN.md) | **CLI-first 团队执行架构方案**：文件邮箱协议、里程碑 M1–M3、决策记录与落地清单 | 做 CLI-first 编排 / 文件邮箱 / 成员原生 CLI 之前 |
| [PLAN-ORCA-ALIGN.md](PLAN-ORCA-ALIGN.md) | **Orca 对齐方案**：任务级 worktree、Dispatch 所有权、合并门、Agent 适配器注册表 | 想解决并行文件冲突 / 多 CLI 稳定性时 |
| [PLAN-OUTPUT-V3.md](PLAN-OUTPUT-V3.md) | **多 agent 输出 V3 方案**：轨迹化的轮次块（结论头两行 + 一行一条的任务清单）、状态符号表、P0/P1/P2 分期 | 改多 agent 轮次块的呈现，或接 P1 时 |
| [PLAN-AGENT-COORDINATION.md](PLAN-AGENT-COORDINATION.md) | **企业级 Agent 协作升级方案**：现状盘点 → 业界技术 → P0/P1/P2 分期（熔断 / 黑板版本 / 争点结构化 / 成员协商 / Session / 治理） | 想补协调深度、做企业级治理时 |
| [EDITOR-MONACO.md](EDITOR-MONACO.md) | **Monaco 编辑器迁移**（Phase 0–1）：选型、接线、验证边界 | 动编辑器/语言服务之前 |
| [ADR-plan-mode.md](ADR-plan-mode.md) | 为什么规划轮用 DSH plan mode、旧计划卡为什么删 | 动审批流之前 |
| [PROGRESS.md](../PROGRESS.md) | 变更日志（最新在上） | 想知道"这轮改了什么、为什么" |
| [backend-ts/own/README.md](../backend-ts/own/README.md) | 引擎适配层（`own/`）模块地图 | 动 DSH 接线时 |

## 商务（不跟代码走，别外发）

| 文档 | 内容 |
|---|---|
| [SELLING.md](SELLING.md) | 发单 / 授权 / 定价手册：安装包、签授权、收款流程 |

## 归档（只读，别再往里写）

- [archive/DEVELOPMENT.md](archive/DEVELOPMENT.md) —— 2026-11 之前的开发长文，
  包含大量已被删除的通道（own 引擎 / inproc / headless / C# 后端）与失效数据。
- [archive/backend-ts-PROGRESS.md](archive/backend-ts-PROGRESS.md) —— DSH 接入阶段的
  逐日进度（1,600+ 行），结论已并入根 `PROGRESS.md`。
- [archive/CONSOLIDATION-PLAN.md](archive/CONSOLIDATION-PLAN.md) —— 2026-11-24 的去重分期方案
  （P0–P4 已完成、P5/P6 做完能机械证明的部分），含当时的行级清单；
  现役状态在 [AUDIT-STATUS.md](AUDIT-STATUS.md)，剩余待办在 [HANDOFF.md](HANDOFF.md)。

## 怎么跑验证

```bash
node backend-ts/verify-all.mjs            # 全跑：= 164 个（含真后端慢用例，约 2 分钟）
node backend-ts/verify-all.mjs --fast     # 跳过起真后端的三个（161 个，约 1 分钟）
node backend-ts/verify-all.mjs planmode   # 只跑文件名含它的（前后端一起过滤）
node backend-ts/verify-all.mjs --list     # 只列不跑
```

- 用例分两处，**一个入口全跑**：`backend-ts/verify-*.mjs`（129）和 `ui-react/verify-*.mjs`（34）；
- 其中 **27 道是"结构防线"**（不是测业务逻辑，是守住重构成果不倒退），清单和"红了意味着什么"在
  [HANDOFF.md](HANDOFF.md) 第二节；
- 新写用例请用 `backend-ts/verify-lib/mock-llm.mjs` 的 `startMockLlm()` 起假网关，
  别再复制一遍 SSE 拼包代码（`verify-test-hygiene` 会拦）；
- 退出码 2 表示缺前置条件（比如没有 `Release/data/agentteams.db`），runner 按"跳过"算。

## 写文档的规矩

1. **一份事实只写一处**：模块地图进 ARCHITECTURE，开关进 RUNTIME，决策进 DECISIONS，
   变更进 PROGRESS；别在四处各写一遍。
2. **带数字就要能被验证**：写行数/表行数之前先量一次（`node -e` 或 sqlite）。
   四份"现状文档"的关键数字由 `verify-docs-facts.mjs` 盯着，改了代码不更新会红。
3. **删功能时顺手删文档**：旧通道删了，提到它的段落要么删、要么移进 `archive/`。
4. **分清"历史"和"现状"，用不同策略**（2026-11-25 补）：

   | 类型 | 有哪些 | 怎么维护 |
   |---|---|---|
   | **现状**：描述"现在是什么样" | HANDOFF / ARCHITECTURE / SUMMARY / RUNTIME / DEBT / ROADMAP | **必须有守卫**，否则一定烂。数字交给 `verify-docs-facts`，链接交给 `verify-docs-links`，开关交给 `verify-env-docs` |
   | **历史**：记录"当时发生了什么" | PROGRESS / DECISIONS / `archive/` | **标注时间点就行，不追着改**。把旧数字刷成新值反而会自相矛盾（"降到 1,840"却被改成"2,016"） |

   判断标准：读这句话的人需要的是"现在按它做"还是"知道当时怎么想"。
5. **写不了"何时该改"的文档，就别写**：一条建议若没有触发条件（阈值、事件），
   它只是愿望，会变成下一个腐烂源 —— 需要的话登记进 [DEBT.md](DEBT.md) 并给出触发条件。

<!-- 2026-12-05 全量：= 157 个 -->

<!-- 2026-12-05 最终：= 157 个 -->

<!-- 2026-12-05 交付：= 157 个 -->

<!-- 2026-12-05 计划流式：= 157 个 -->

<!-- 2026-12-05 真流式：= 157 个 -->

<!-- 2026-12-06 成员 CLI 自动保存：= 157 个 -->

<!-- 2026-12-06 CLI-first 文件邮箱：= 157 个 -->

<!-- 2026-12-06 CLI-first 规划：= 157 个 -->

<!-- 2026-12-06 CLI-first 澄清问答：= 157 个 -->

<!-- 2026-12-06 审批卡删除：= 157 个 -->

<!-- 2026-12-06 Orca 对齐 R1（任务级 worktree + 41 项用例）：= 157 个 -->

<!-- 2026-12-06 Orca R3（dispatch 账本 + 19 项用例）：= 157 个 -->

<!-- 2026-12-06 Orca R4（Agent Adapter 注册表 + 29 项用例）：= 157 个 -->

<!-- 2026-12-06 Orca R6（worktree 合并门 RPC + GC）：= 157 个 -->

<!-- 2026-12-18 Uiverse 组件参考源 + DawnUI 全量 205 组件快照（含非商用许可守卫）：= 157 个 -->
<!-- 2026-12-21 多 agent 输出 V3 轨迹化：轮次块改成「结论头两行 + 一行一条的任务清单」，新增 ui-react/verify-output-round.mjs（渲染层 36 条），HANDOFF 防线表 23 → 24 道：= 157 个 -->
<!-- 2026-12-21 多 agent 输出统一到「一个总体 ReAct 统管所有 CLI」：各家 CLI 自己的 ReAct 轨迹不再接进聊天窗口，交回只认总体循环自己的记录（delegate_result 步 → 账本任务项 → 兜底工具步），总体循环的步也落 append-only 账本：= 157 个 -->
