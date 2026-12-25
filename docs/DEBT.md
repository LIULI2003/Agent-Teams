# 技术债登记册

> 目的：**别让"以后再说"变成口头传说。**
> 每条都写清三件事：**为什么现在不做**、**什么条件下必须做**、**到时候怎么开始**。
> 量化的那几条由 [`verify-debt-budget.mjs`](../backend-ts/verify-debt-budget.mjs) 自动盯 —— 一旦越线，跑测试就会红。

状态：2026-11-25 整理完后的基线。

---

## 一、有触发条件的债（自动盯）

| # | 债 | 现在 | 触发条件 | 到时候怎么做 |
|---|---|---|---|---|
| D-1 | server.ts 总量 | **11,596 行** | **> 11,700 行**（预算，2026-12-24 再上调 +100：插话功能——steer RPC 整块拆到 rpc/steer.ts，server.ts 只留 callMember 的重跑接线（+51 行）；上一档 11,600，2026-12-06 再上调：Orca R3——dispatch 落库/栅栏/心跳；原预算已被实际基线顶到） | 先按 D12 判据找"≤12 依赖"的域继续拆；没有就先拆 `runMode` 内部阶段 |
| D-2 | CSS 总量 | **28,669 行** | **> 28,800 行**（预算，2026-12-22 再上调 +200：选择团队弹窗改「横向长方形/去分割线/四向光晕/单列行」约 +100 行；上一档 28,600 来自 IDE 体验层，IDE 体验层——Search Everywhere 命令面板 / Git 面板 + 并排 diff / 调试面板 DAP / 文件头 logo 与文件树打磨，`files.css` 净增约 530 行；2026-12-08 再上调：聊天过程行卡片化 + 团队实时面板 `team-live.css`；同日上调：侧栏工作区行改「状态点 + 名字/路径 + 团队数药丸」；同日上调：多 agent 轮次卡 `output.css`、协同工作台 `workbench.css`、全局外观层 `app-skin.css` + 会话轨迹抽屉；2026-12-05 上调：左地图 + 中方向 + 组件抽屉 + 固定确认栏 + 计划流式草稿） | 说明新样式又在净增长：先跑 `verify-css-integrity` 找重复/死规则，再考虑拆文件；新页面优先复用现有类 |
| D-3 | `!important` | **3,094 个** | **> 3,450 个**（预算，2026-11-25 收紧） | 说明又在靠 `!important` 打架：先查是不是 import 顺序问题，再按选择器特异性重排 |
| D-4 | `handlers` 对象 | **1,805 行** | **> 2,100 行**（预算，2026-11-25 收紧） | 说明又有新 RPC 塞进 `server.ts` 了：按域新建 `rpc/xxx.ts`，接线由 `verify-rpc-wiring` 兜底 |

> 预算不是"不许动"，是"**动之前先想一下**"。真要涨，改 `verify-debt-budget.mjs` 里的数字，
> 并在提交说明里写一句为什么 —— 这样至少留下判断痕迹。

---

## 二、等决策的债（不自动盯）

| # | 债 | 现状 | 卡在哪 |
|---|---|---|---|
| D-5 | **身份库** ✅ | **2026-11-25 已删除**：561 行面板 + 3 张表（`identity_docs` / `identity_chunks` / `workspace_identities`）+ 9 个 RPC（identityCards / saveCard / deleteCard / refreshCard / syncFromDesktop / kdocs / kDelete / kClear / kIngest）。4 张卡 + 6 行工作区身份导出到 `Release/data/identity-backup-2026-11-25T07-19-48.json` | **核对后更正**：面板入口 11-09 就关了；`refreshCard`/`syncFromDesktop` 写的本来就是 `settings.identity_cards`，不是 0 行表。真正死的是 `identity_docs/chunks` + 知识库 RPC + 只写不读的 `workspace_identities` |
| D-6 | **视图 5 → 3** ✅ | **2026-11-25 核对：没有 TicketBoard 可删**（它已在死组件清理时删除）；工单只在 MemberBoard 卡片 + 详情弹窗出现 | 已成空操作，不再需要交互决策。FlowBoard 5 个 tab（看板/动态/任务图/运行/验收）保留 |
| D-7 | **`vendor/deepseek-harness/`** ✅ | **2026-11-26 已删**（2.56GB / 141,745 文件）：删前 `verify-vendor-assets` 确认代码 0 引用、打包不拷它，运行时只从 `engine/` 加载；删后 `verify-all --fast` 仍 66/66 | `vendor/node/node.exe`（87MB）**必须保留** —— LSP 和打包都用它。`vendor/` 现在只剩 `node/` + `claw-code-source/` |

## 三、已知但"不修也活着"的债

| # | 债 | 影响 | 为什么放着 |
|---|---|---|---|
| D-8 | 库里 0 行历史表 | 占空间、看着乱 | ✅ **已清 2026-11-25**：共删 12 张（9 张 0 行表 + 身份库 3 张），库从 39 → 26 张表；2026-11-27 新增 `work_run_meta` 后现为 **29 张表**。脚本 `drop-dead-tables.mjs`（默认 dry-run、删前备份）。`ticket_events` 的 31 行**已自动迁移**进 `run_events` 并删表 |
| D-9 | **全新克隆没有库** ✅ | `Release/` 和 `*.db` 被 `.gitignore` 忽略 | **已解决（工具级）**：`node backend-ts/init-db.mjs` 用 `backend-ts/schema.sql`（29 张表）建结构完备的空库；后端在它上面能正常启动并服务（`verify-init-db.mjs` 端到端验证：`db=ok`、无 `no such table`、`agents`/`overview` RPC 成功）。剩下"要不要连示例数据一起发"是次要产品问题 |
| D-10 | 20 个 JSX class 没有样式（`taskflow` 那批已随组件删除） | 其余是语义钩子，本来就没样式 | 属设计债，不是回归；已在 `verify-css-integrity` 里登记为允许名单，且名单只许变短 |
| D-11 | 64 个后端 handler 前端从不调用 | 多数是团队成员工具走的 `/cmd`（正常） | 需要逐个确认是否还有外部调用方，收益低 |
| D-11b | **48 个用例各自重复定义 `check()`**（逐字相同的 3 行 × 46 份，约 480 行） | 只是重复，不影响正确性（`verify-test-hygiene` 已保证"失败能被看见"） | 抽成 `verify-lib/assert.mjs` 要动 48 个文件的尾部（退出码写法各不相同），风险大于收益；等哪天要统一测试输出格式时一起做 |
| D-12 | `probe/*.ts` 19 个脚本要真 key 或真库才能跑（`live-rpc-check.ts` 只需后端在跑；`data-integrity.ts` / `chat-health.ts` 只需库） | 不是测试，是排障工具 | 已写 `probe/README.md` 说明用途 |
| D-13 | `.run` 里约 15GB 打包工具链 | 占磁盘、备份慢 | `cleanup.ps1 -IncludeCaches` 一键清；删了要重下 |
| D-14 | 两个慢 e2e 偶发 `ECONNRESET` | 重跑即过（环境性，和复制主库的并发写有关） | 不加自动重试，避免连真 bug 一起放过 |
| D-15 | `runMode` 2,337 行 | 改中期流程要读懂一大段 | [DECISIONS D12](DECISIONS.md)：依赖 20+，硬拆会把复杂度挪进参数 |
| D-16 | **删除路径靠手写 DELETE，没有数据库外键** | 删团队 / 删成员 / 删工单各有一串手写清理语句；2026-11-25 连着发现漏清（`run_events` / 工单事件），都由 `verify-purge-team` 守住；`workspace_identities` 已随身份库删除，不再需要清 | 要给 SQLite 加外键得重建表（`ON DELETE CASCADE` 需要 `PRAGMA foreign_keys=ON` + 迁移老库），风险高于收益；现有清理已补，新表加进来时记得同步语句 |
| D-17 | **`run_events` 没有保留期** | 事实日志一直涨：2026-11-25 清理孤儿后实测 361 行 / 库 0.91MB / 约 30 行每天；按此速率十年约 10 万行 | 现在远没到需要清理的量。**触发条件：库 > 50MB 或 `run_events` > 50k 行** → 跑 `node backend-ts/cleanup-stale-state.mjs --apply --prune-events 90`（工具已就绪，默认不动） |

## 四、已经还掉的（留档，避免重复讨论）

| 债 | 结果 |
|---|---|
| 5 套执行通道 | 收敛成 1 套（DSH） |
| 3 套计划审批 / 5 套决策队列 | 各留 1 / 3 套，空转的删掉 |
| 2 份团队工具、2 份 MCP 协议、2 份 walk、2 份忽略目录、2 份计划解析 | 各合并成 1 份 |
| 34 个零调用导出 + 50 个失效 import | 全删（含级联） |
| 150 行 `??` 乱码注释 | 从 git 还原 + 加守卫 |
| 卡死阈值按通道分三档（合并后失效） | 合并成 `AT_STALL_MS` 一份 |
| `write_file` 缺路径边界 | 已补 |

## 五、这份文档怎么维护

1. **别往里堆想法** —— 只有"确认是债、但暂时不做"的才进来；
2. 每条必须有**触发条件**（量化或明确事件），没有触发条件的不要写（那叫"愿望"）；
3. 还掉一条就搬到第四节，**不要直接删** —— 省得下次有人重新提出同一个方案；
4. 量化项和 `verify-debt-budget.mjs` 里的预算必须一致（数字守卫会核对）。
