# 交接说明（2026-11-27）

这份文件给"第一次接手 / 隔几周回来"的人看：**现在是什么状态、怎么验证、还剩什么、从哪继续**。
详细过程在 [PROGRESS.md](../PROGRESS.md)，决策理由在 [DECISIONS.md](DECISIONS.md)。

---

## 一、一句话

原来那份审计列了 8 类重复 + 1,000 行死代码；**能机械证明安全的都做完了**。
2026-11-25 又落了两个产品决定（身份库删除、聊天页签只读），视图 5→3 经核对**没有重复入口可删**，
沙箱根按 D14 暂缓。真正还等你拍板的只剩 `!important` 一件（`vendor/deepseek-harness` 已于 2026-11-26 删除）。

---

## 二、验证方式（先跑这个）

```bash
# 全新机器（没有 Release/data/agentteams.db）先建库：
node backend-ts/init-db.mjs             # 用 backend-ts/schema.sql 建 27 张空表

node backend-ts/verify-all.mjs          # 107 个用例（后端 91 + 前端 16），约 2 分钟
node backend-ts/verify-all.mjs --fast   # 跳过起真后端的三个，约 2 分钟
node backend-ts/verify-all.mjs --list   # 只列不跑
cd ui-react && npm run build:electron   # 前端构建 + 同步到 electron/ui
```

**一个入口、一份共享假网关**（`verify-lib/mock-llm.mjs`）。新增用例只管往
`backend-ts/verify-*.mjs` 或 `ui-react/verify-*.mjs` 放，runner 自动发现。

### 21 道"结构防线"——失败时先看它守的是什么

这些用例不是测业务逻辑的，是**守住重构成果不倒退**。改完代码如果它们红了，看这一列就知道动到了什么：

| 用例 | 守什么 | 红了通常意味着 |
|---|---|---|
| `verify-imports.mjs` | 语法 + 相对 import 断链（当前扫 202 个文件） | 删文件没改 import、拼错路径 |
| `verify-rpc-wiring.mjs` | `rpc/*.ts` 的工厂**都被 `server.ts` import 且展开**，且没展开不存在的 | 加了模块忘了接线（RPC 静默消失）；或删了模块忘了删 `...spread` |
| `verify-docs-links.mjs` | 现役文档里的相对链接（45 条） | 改/删了文件没更新文档链接 |
| `verify-docs-facts.mjs` | 四个最常被引用的数字（server 行数 / CSS 行数 / `!important` / 用例数） | 代码变了但文档没跟上 —— 它会直接告诉你"改成多少" |
| `verify-no-mojibake.mjs` | 注释里出现 `??` 乱码（扫 232 个文件） | 某个工具/脚本写文件时在毁中文 |
| `verify-vendor-assets.mjs` | `vendor/node/node.exe` 必须在；代码**不许**再引用 `vendor/deepseek-harness`；`engine/node_modules` 的链接目标必须都存在 | 有人整删 `vendor/`（会让 LSP 挂、打包缺文件），或删了别的东西依赖的目录（2026-11-26 删 vendor 时 33 个 junction 悬空，14 个 DSH 用例红） |
| `verify-probes.mjs` | `backend-ts/probe/*.ts` 语法可解析、相对 import 存在、不是空壳、都有头部说明 | 改了导出/删了模块，排查脚本悄悄烂掉 —— 真出事那天才发现它跑不起来 |
| `verify-css-dead-rules.mjs` | CSS 里没有"选择器里的 class 源码全找不到"的规则（**运行时生成的 class 有白名单**） | 删了组件/功能却没删样式；或误把 `hljs-*` 这类运行时类当死代码 |
| `verify-ui-sync.mjs` | `ui-react/dist` 和 `electron/ui` 的 assets 完全一致 | 改了前端、构建了，但界面跑的还是旧包（构建日志却是成功的，最难发现） |
| `verify-schema-sql.mjs` | `backend-ts/schema.sql`（27 张表的结构快照）和真实库对得上 | 有人加了表/列却没重新导出 schema.sql —— 快照开始骗人 |
| `verify-env-docs.mjs` | 代码里读的每个 `AT_*` 开关都在 `docs/RUNTIME.md` 的自动总表里 | 加了开关没写文档（审计抱怨"配置面比功能面还大"的成因） |
| `verify-test-hygiene.mjs` | 用例不许手写假网关、失败必须能被 runner 看见（设 exitCode 或抛错）、不许自我跳过 | 新写的用例悄悄"永远绿"，或又有人手搓一套 SSE 网关 |
| `verify-missing-db.mjs` | 没有数据库时进程不崩、日志说清怎么办、要库的 RPC 返回结构化失败 | 新机器没有种子库 —— 现在至少能看懂日志并知道去拷库 |
| `verify-sql-columns.mjs` | 代码里 `INSERT` / `UPDATE` 写死的列名，在 schema 里都存在 | SQL 字符串写错列名 —— 静态检查看不见，只在运行到那条分支时 `no such column` |
| `verify-dead-exports.mjs` | 没有"导出了但谁都不用"的函数/常量；只有测试用的必须登记为测试缝 | 删了功能没删实现（2026-11-25 清出 7 个死的导出常量） |
| `verify-electron-ipc.mjs` | Electron 的 IPC 三向对账：preload 调的通道 main 有、main 注册的 preload 有、preload 暴露的前端在用 | 删了 UI 用法没删 IPC handler（2026-11-25 抓出 3 个死通道，含 78 行扫盘逻辑） |
| `verify-no-orphan-components.mjs` | 没有"导出了但从没渲染"的组件 | 删了用法没删文件（2026-11-25 就删出过两个：`taskflow.jsx` 192 行、`GenBackdrop.jsx` 320 行） |
| `verify-debt-budget.mjs` | 四项清理成果没长回去（server 行数 / CSS / `!important` / `handlers`） | 代码在缓慢膨胀 —— 见 [DEBT.md](DEBT.md)，要么收敛，要么调预算并说明理由 |
| `verify-css-integrity.mjs` | CSS 结构（花括号/空规则/重复声明）+ **JSX 用到的 class 都还有样式** | 复制粘贴没删旧规则；或删样式删多了（界面会"裸奔"但不报错） |
| `verify-rpc-contract.mjs` | **三类调用方**（前端 `ask`、团队工具 `call`）调到的 RPC 后端都存在（180 个 handler 对 115 + 24 个调用） | 删/改了 handler 但还有人在调它（运行时 404，e2e 抓不到） |
| `verify-watchdog.mjs` | 卡死阈值只有一份（`AT_STALL_MS`，默认 120s），且与通道名无关 | 又有人按"通道"分叉了阈值逻辑 |

> 血泪教训：`verify-imports` 只查语法和 import 路径，**查不到运行时错误**。
> 本系列改动里出过三次这类事故（`spawnSync`、`modelOverride`、`handlers` 自引用），
> 全靠"搬完立刻写一个会真正调用它的用例"才抓住。**搬代码必须配用例**。
>
> 另外：`verify-dsh-planmode-server` 偶发 `ECONNRESET`（环境性，和复制主库时的并发写有关），
> 单独重跑一次通常就过；不要给它加自动重试，那会连真 bug 一起放过。

---

## 三、维护脚本（都不是测试，按需手动跑）

| 脚本 | 干什么 | 什么时候跑 |
|---|---|---|
| `backend-ts/init-db.mjs` | 用 `schema.sql` 建一个空库（27 张表） | 全新机器、库里没数据 |
| `backend-ts/export-schema.mjs` | 从真实库导出 `schema.sql` | 改了表结构之后（`verify-schema-sql` 会提醒） |
| `backend-ts/drop-dead-tables.mjs` | 删"0 行 + 代码 0 引用"的历史表（默认 dry-run） | 清理废弃表 |
| `backend-ts/cleanup-stale-state.mjs` | 清历史脏数据：卡住的状态 + 跨表孤儿行（默认 dry-run，动前备份） | `probe/state-audit.ts` 报红时 |

## 四、做完了什么（数字都是实测）

| 指标 | 审计时 | 现在 |
|---|---|---|
| AI 通道 | 5 套（DSH / own / inproc / headless / C#） | **1 套（DSH）** |
| 计划审批路径 | 3 套 | **1 套** |
| 团队工具 | 2 套（10 vs 23） | **1 套（24 个）** |
| MCP 协议实现 | 2 份 | **1 份** |
| 计划 JSON 解析 | 2 份 | **1 份** |
| 递归 walk / 忽略目录清单 | 各 2 份 | **各 1 份** |
| `server.ts` | 14,347 行 | **10,690 行** |
| `handlers` 对象 | 3,487 行 | **1,837 行 / 76 个成员**（+ 20 个 `rpc/` 模块展开） |
| `backend-ts` 生产代码 | 45,343 行 | **约 29,500 行**（测试另计） |
| CSS（八个主文件） | 25,355 行 | **21,166 行** |
| `!important` | 4,534 | **3,305** |
| 测试 | 19 个脚本各写一套网关 | **107 个用例 / 1 runner / 1 网关** |
| 文档 | 4 套互相矛盾 | **1 个入口 + 4 份现役 + 2 份归档** |

完整清单见 [AUDIT-STATUS.md](AUDIT-STATUS.md)。

---

## 五、代码现在长什么样

- 入口：`backend-ts/server.ts`（10,690 行）——只留三块大函数：`send` / `runMode` / `callMember`，
  为什么留写在 [DECISIONS.md](DECISIONS.md) D12；
- 业务：`backend-ts/rpc/` **20 个模块**，每个都是 `createXxxRpc(deps)` 工厂；
- 领域内核：`core/`（28 个）、能力：`capability/`（25 个）、DSH 相关：`own/`（9 个 TS）；
- 结构地图与数据表清单见 [ARCHITECTURE.md](../ARCHITECTURE.md)（本轮按实测重写）。

---

## 六、决策状态：5 件已定 / 1 件等你

> 每项的**改动面 / 成本 / 风险 / 命令**在 [ROADMAP](ROADMAP.md)；这里只列标题，避免两处各写一遍细节。

**已定的 4 件（2026-11-25）**

| # | 事项 | 结果 |
|---|---|---|
| 1 | **身份库** | **删除**：561 行 UI + 3 张表 + 9 个 RPC 全下线；4 张卡 / 6 行工作区身份导出到 `Release/data/identity-backup-2026-11-25T07-19-48.json` |
| 2 | **视图 5 → 3** | **没有重复入口可删**：`TicketBoard` 已不存在；工单只在 MemberBoard 卡片 + 详情弹窗出现。FlowBoard 5 个 tab 未动 |
| 5 | **沙箱根按工作区** | **暂缓**（按 D14）：继续用 `process.cwd()` + 审批路径判定 |
| 6 | **聊天页签只读** | **已做**：聊天轮 read-only，不写文件；ask_user / read / web_fetch / todo / present 保留，要写脚本请切工作区 |
| 4 | **`vendor/deepseek-harness`** | **删除（2026-11-26）**：2.56GB / 141,745 文件的上游旧副本，删前代码 0 引用、打包不拷它；`vendor/node`（87MB）保留 —— LSP 与打包都用它 |

**还等你拍板的 1 件**

| # | 事项 | 现状 | 影响面 |
|---|---|---|---|
| 3 | **`!important` 3,305** 继续降？ | 同选择器的竞争已清完（机械可证的那部分） | 剩下的跨选择器竞争只能逐条判断 + 人工看视觉 |

另外两个"随时可做但不紧急"：

- `runMode` 2,337 行继续拆（D12 说不划算，除非有人要改它的某一段）；
- `.run` 里 ~15GB 打包工具链（`cleanup.ps1 -IncludeCaches` 一键清，删了要重下）。

---

## 七、从哪继续

1. 想改**某个功能** → 先在 [ARCHITECTURE.md](../ARCHITECTURE.md) 找模块，再看该模块顶部的注释
   （每个拆分出来的模块都写了"它为什么存在、依赖什么"）；
2. 想改**行为** → 先看 [DECISIONS.md](DECISIONS.md) 有没有人论证过"为什么不那样做"；
3. 加了功能/删了功能 → 同步改对应的 `verify-*.mjs` 和文档，**一条事实只写一处**
   （规矩在 [README.md](README.md)）；
4. 要动 `server.ts` 里那三个大函数 → 先读 D12 的判据，别硬拆。

---

## 八、已知的坑（不要重复踩）

| 坑 | 症状 | 规矩 |
|---|---|---|
| 跨行正则改代码 | 正则贪婪吞掉几百行 | D10：用 TS 编译器 API 取 offset，或逐行定位+断言+splice |
| 给"常量"注入可变状态 | `TypeError: Assignment to constant` | 模块级 `let` 要传 getter/setter（`modelOverride` 那次） |
| 传整个 `handlers` 处理自引用 | 循环依赖 | 注入单个函数（`sendTurn`），依赖保持单向 |
| 只跑语法检查就以为没事 | 运行时才炸 | 搬完必须写会真正调用它的用例 |
| 把 `.ps1` 写成无 BOM 的 UTF-8 | Windows PowerShell 5.1 读成乱码 | 脚本存 UTF-8 **带 BOM** |
