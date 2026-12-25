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
node backend-ts/init-db.mjs             # 用 backend-ts/schema.sql 建 29 张空表

node backend-ts/verify-all.mjs          # 152 个用例，约 2 分钟
node backend-ts/verify-all.mjs --fast   # 跳过起真后端的三个，约 2 分钟
node backend-ts/verify-all.mjs --list   # 只列不跑
cd ui-react && npm run build:electron   # 前端构建 + 同步到 electron/ui
```

**一个入口、一份共享假网关**（`verify-lib/mock-llm.mjs`）。新增用例只管往
`backend-ts/verify-*.mjs` 或 `ui-react/verify-*.mjs` 放，runner 自动发现。

### 28 道"结构防线"——失败时先看它守的是什么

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
| `verify-schema-sql.mjs` | `backend-ts/schema.sql`（29 张表的结构快照）和真实库对得上 | 有人加了表/列却没重新导出 schema.sql —— 快照开始骗人 |
| `verify-env-docs.mjs` | 代码里读的每个 `AT_*` 开关都在 `docs/RUNTIME.md` 的自动总表里 | 加了开关没写文档（审计抱怨"配置面比功能面还大"的成因） |
| `verify-test-hygiene.mjs` | 用例不许手写假网关、失败必须能被 runner 看见（设 exitCode 或抛错）、不许自我跳过 | 新写的用例悄悄"永远绿"，或又有人手搓一套 SSE 网关 |
| `verify-missing-db.mjs` | 没有数据库时进程不崩、日志说清怎么办、要库的 RPC 返回结构化失败 | 新机器没有种子库 —— 现在至少能看懂日志并知道去拷库 |
| `verify-sql-columns.mjs` | 代码里 `INSERT` / `UPDATE` 写死的列名，在 schema 里都存在 | SQL 字符串写错列名 —— 静态检查看不见，只在运行到那条分支时 `no such column` |
| `verify-dead-exports.mjs` | 没有"导出了但谁都不用"的函数/常量；只有测试用的必须登记为测试缝 | 删了功能没删实现（2026-11-25 清出 7 个死的导出常量） |
| `verify-electron-ipc.mjs` | Electron 的 IPC 三向对账：preload 调的通道 main 有、main 注册的 preload 有、preload 暴露的前端在用 | 删了 UI 用法没删 IPC handler（2026-11-25 抓出 3 个死通道，含 78 行扫盘逻辑） |
| `verify-no-orphan-components.mjs` | 没有"导出了但从没渲染"的组件 | 删了用法没删文件（2026-11-25 就删出过两个：`taskflow.jsx` 192 行、`GenBackdrop.jsx` 320 行） |
| `verify-debt-budget.mjs` | 四项清理成果没长回去（server 行数 / CSS / `!important` / `handlers`） | 代码在缓慢膨胀 —— 见 [DEBT.md](DEBT.md)，要么收敛，要么调预算并说明理由 |
| `verify-css-integrity.mjs` | CSS 结构（花括号/空规则/重复声明）+ **JSX 用到的 class 都还有样式** | 复制粘贴没删旧规则；或删样式删多了（界面会"裸奔"但不报错） |
| `verify-rpc-contract.mjs` | **三类调用方**（前端 `ask`、团队工具 `call`）调到的 RPC 后端都存在（188 个 handler 对 119 + 28 个调用） | 删/改了 handler 但还有人在调它（运行时 404，e2e 抓不到） |
| `verify-watchdog.mjs` | 卡死阈值只有一份（`AT_STALL_MS`，默认 120s），且与通道名无关 | 又有人按"通道"分叉了阈值逻辑 |
| `verify-editors.mjs` | 外部编辑器白名单（只认绝对路径 .exe、不查 PATH、不走 shell）+ 主进程 IPC 三向对账 | 允许了 shell 垫片、或渲染进程拿到了本机绝对路径 |
| `verify-team-bar.mjs` | 输入框上方的团队栏：名字 + 头像胶囊 + ＋ 图标钮三件套，老的圆角胶囊按钮删干净 | 又把同一个团队入口做成两处，或样式回退成 999px 胶囊 |
| `verify-output-round.mjs` | 多 agent 轮次块的渲染层：结论头两行 + 一行一条的任务清单、问题置顶、符号 + 词、默认收起与展开全部统管、没有花名册头像药丸 | 轮次块又退回成整块大卡片（实测 641px），或失败的任务被埋在下面看不见 |
| `verify-steer-inbox.mjs` | 插话（用户成员正输出时插一句）的三件事：收件箱 `type=steer` + ack 账本的协议、CLI 提示词里"每步读收件箱"的规则、`steer` RPC 的判定分支与打断重定向接线 | 插话又变成"发不出去"（忙时被静默吞掉），或 CLI 成员不再读收件箱、或重定向请求留在那儿下一轮突然生效 |
| `verify-electron-icon.mjs` | 应用图标齐备且接得上：icon.svg / 各尺寸 PNG / icon.ico 都在、ICO 里带着那几档尺寸、main.js 的窗口图标指对了、打包带上 `icon/**` 且 `win.icon` 指对了、标题栏画着那枚标记 | 项目没有自己的图标（任务栏 / Alt-Tab 落回 Electron 默认图标），或打包漏了 `icon/` 文件夹 |
| `verify-package-filters.mjs` | 分发包内容：打包规则不扫进测试缓存 / source map、`engine` 不重复拷 node_modules、`rail/` 与 `icon/` 都在包内、便携版脚本不产坏包（engine / rail / 主进程模块齐）、`--lite` 只砍 Java LS | 打包规则又变成"全收"（256MB 测试缓存进包，用户下载 664MB），或便携版脚本漏拷 `engine/`（后端断链 → 没有 AI 后端） |
| `verify-clone-setup.mjs` | 克隆后能跑：`scripts/setup-from-clone.mjs` 在且覆盖 6 步（Node 版本 / npm install ×4 / `@deepseek-ai/*` 别名 / engine 编译 / 建库 / 前端构建）、`engine/package.json` 的 dependencies 锁死版本且覆盖运行时真要的包、README 写了那条命令 | 克隆下来起后端直接 `Cannot find module ... engine/.../lib/index.js`（`node_modules`、`engine/*/lib`、库、`electron/ui` 都被 gitignore），或 `engine` 依赖清单又被清空（克隆后装不回来） |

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
| `backend-ts/init-db.mjs` | 用 `schema.sql` 建一个空库（29 张表） | 全新机器、库里没数据 |
| `backend-ts/export-schema.mjs` | 从真实库导出 `schema.sql` | 改了表结构之后（`verify-schema-sql` 会提醒） |
| `backend-ts/drop-dead-tables.mjs` | 删"0 行 + 代码 0 引用"的历史表（默认 dry-run） | 清理废弃表 |
| `backend-ts/cleanup-stale-state.mjs` | 清历史脏数据：卡住的状态 + 跨表孤儿行（默认 dry-run，动前备份） | `probe/state-audit.ts` 报红时 |

## 四、做完了什么（数字都是实测）

| 指标 | 审计时 | 现在 |
|---|---|---|
| AI 通道 | 5 套（DSH / own / inproc / headless / C#） | **1 套（DSH）** |
| 计划审批路径 | 3 套 | **1 套** |
| 团队工具 | 2 套（10 vs 23） | **1 套（28 个，含 Uiverse 2 + DawnUI 2）** |
| MCP 协议实现 | 2 份 | **1 份** |
| 计划 JSON 解析 | 2 份 | **1 份** |
| 递归 walk / 忽略目录清单 | 各 2 份 | **各 1 份** |
| `server.ts` | 14,347 行 | **11,651 行** |
| `handlers` 对象 | 3,487 行 | **1,805 行 / 76 个成员**（+ 20 个 `rpc/` 模块展开） |
| `backend-ts` 生产代码 | 45,343 行 | **约 29,500 行**（测试另计） |
| CSS（22 个文件） | 25,355 行 | **28,794 行** |
| `!important` | 4,534 | **3,094** |
| 测试 | 19 个脚本各写一套网关 | **158 个用例 / 1 runner / 1 网关** |
| 文档 | 4 套互相矛盾 | **1 个入口 + 4 份现役 + 2 份归档** |

完整清单见 [AUDIT-STATUS.md](AUDIT-STATUS.md)。

---

## 五、代码现在长什么样

- 入口：`backend-ts/server.ts`（11,578 行）——只留三块大函数：`send` / `runMode` / `callMember`，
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
| 3 | **`!important` 3,103** 继续降？ | 同选择器的竞争已清完（机械可证的那部分） | 剩下的跨选择器竞争只能逐条判断 + 人工看视觉 |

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

<!-- 2026-12-05 实测：server.ts 11,220 行；CSS 24,818 行；!important 3,372；用例 135。 -->

<!-- 2026-12-05 最终：server.ts 11,222 行；CSS 24,826 行；!important 3,372；用例 136。 -->

<!-- 2026-12-05 交付：server.ts 11,222 行；CSS 24,824 行；!important 3,372；用例 136。 -->

<!-- 2026-12-05 计划流式：server.ts 11,236 行；CSS 24,821 行；!important 3,372；用例 137。 -->

<!-- 2026-12-05 计划预检最小修正：server.ts 11,237 行；CSS 24,821 行；!important 3,372；用例 137。 -->

<!-- 2026-12-05 计划卡非接管：server.ts 11,237 行；CSS 24,897 行；!important 3,372；用例 137。 -->

<!-- 2026-12-05 规划思维链上屏：server.ts 11,242 行；CSS 24,897 行；!important 3,372；用例 137。 -->

<!-- 2026-12-05 真流式：server.ts 11,243 行；CSS 24,897 行；!important 3,372；用例 138。 -->

<!-- 2026-12-06 规划只读工具：server.ts 11,246 行；CSS 24,821 行；!important 3,372；用例 138。 -->

<!-- 2026-12-06 成员 CLI 自动保存：server.ts 11,305 行；CSS 24,821 行；!important 3,372；用例 139。 -->

<!-- 2026-12-06 Prism 试管/颜色桥：server.ts 11,305 行；CSS 24,748 行；!important 3,372；用例 141。 -->

<!-- 2026-12-06 CLI-first 落地 + 回归转绿：server.ts 11,555 行；CSS 24,879 行；!important 3,375；用例 141。 -->

<!-- 2026-12-08 全局外观重做（新增 ui-react/src/app-skin.css：画布灰 + 悬浮卡片阴影档位，浅色/深色各一套令牌，逐面覆盖外壳/侧栏/聊天/输入框/弹层/弹窗/文件工作台/设计工作台/运行面板，不动几何；取代同日早先的 app-flat.css 扁平方案；工作流程面板先按 Orca 重做）：server.ts 11,555 行；CSS 26,153 行；!important 3,118；用例 148。同日页签收敛：删「运行」页签（模态运行面板已存在）、「轨迹」搬进聊天区抽屉，工作流程只剩 看板 / 任务图 / 验收；浏览器实测后补了抽屉的整窗规则退让（position/inset/网格/底色）与轨迹面板的深色令牌映射，并把弹窗遮罩抬到聊天头之上。同日侧栏工作区列表重做：会话块改为紧跟它所属的团队行（原来固定排在所有团队行下面，层级是错的）、工作区头加展开箭头、团队行用首字母方片代替「团队」二字、新会话改成等高幽灵行。同日侧栏工作区列表改成扁平行（去掉卡片底色 / 圆角 / 阴影与卡片上的悬停霓虹光晕），悬停时在列表右侧浮一张小卡显示完整标题、所属工作区或路径与时间；输入框上方新增团队栏（团队名 + 成员头像 + 「＋ 添加团队」，复用现有加入团队弹窗）。 -->

<!-- 2026-12-08 AI 输出内容新方案（多 agent 轮次）：新增 `ui-react/src/lib/output-model.js` 纯计算层（多 agent 判定 / 任务归组 / 状态映射 / 三段条并发口径）、`ui-react/src/components/output/` 四个组件（轮次卡 / 产出卡 / 协同轨 / 三段条）、`ui-react/src/output.css`（`--ou-*` 令牌，浅色 + 深色两套）与 `verify-output-model.mjs`；`chatSnapshot.js` 新增 `round` 节点（只多 agent 轮次启用，单 agent 仍走原 DSH 行，原始流水留作次级入口）；后端 3 处协同 step 补结构化字段 `kind/fullTarget/model/taskId/ticketNo`（保留旧 label 兜底）：server.ts 11,576 行；CSS 27,054 行；!important 3,084；用例 149。 -->

<!-- 2026-12-17 团队实时改版为「执行台账」：面板 = 每人一行（符号 / 成员 / 动作 / 用时，列对齐 + 发丝线分隔）+ 本轮流水（等宽日志带，取 thread.steps 最近 20 条、自动贴底）；去掉头像、chip、圆角卡片、彩色圆点与脉冲动画，状态改单字符符号 ▸ / ! / ✓ / ·，文案去拟人化（「正在干活」→「在跑」、「空闲」→「—」），私聊改成行 hover 浮出的文字链接，点行展开本轮输出；`team-live.css` 整份重写、`verify-team-live-panel.mjs` 判据同步：server.ts 11,576 行；CSS 27,982 行；!important 3,107；用例 149。 -->

<!-- 2026-12-17 团队实时改版为 Orca 视觉语言（用户否掉「执行台账」之后）：成员行 / 分节标题 / 流水行直接复用 flow-board.css 的 .wb-*（扁平、两行密集行、状态色点是行里唯一的颜色、选中行是圆角底色），--wb-* 令牌的作用域扩到 .pane-live（不复制数值）；成员行 = 状态点 + 名字 · 角色 + 用时 ／ 当前动作 + 状态词，点行就地展开本轮输出与最近动作；本轮流水改成 Orca 列表行（色点 + 谁 + 右对齐时间 + 一行标题），超过 20 条给一行说明；两个分节都带折叠箭头；去掉符号列、块状光标、等宽日志带、头像与脉冲动画，私聊改回行 hover 浮出的图标钮；team-live.css 整份重写（CSS 净减 189 行）、verify-team-live-panel.mjs 判据整份重写：server.ts 11,576 行；CSS 27,793 行；!important 3,107；用例 149。 -->
<!-- 2026-12-17 团队实时卡片改成「让位」（先试过绝对定位浮在聊天上面，实测会盖住输入框右端和发送按钮）：.team-rail 改回行内占位 —— flex: none + 固定 320px + 上下右各留 10px，自己在 .stage-main 这一行里占位，聊天列（.stage-chat）自动让出这段宽度，消息和输入框（含发送按钮）都不再被盖住；卡片外观不变（描边 + 圆角 10px + --fx-shadow-lg + --fx-card 底色）；配套：卡片在场时聊天列至少 360px（.stage-main min-width 690px），窗口不够宽时右侧面板 flex-shrink 收一点，只在 ≥1201（卡片真会显示的区间）生效，宽窗口不触发；窗口 ≤1080 整张收掉，右侧面板开着时 ≤1200 整张收掉；verify-team-live-panel.mjs 判据同步（绝对定位 → 行内占位 / 不盖住聊天 / 聊天列底线 / 两条收掉规则）：server.ts 11,576 行；CSS 27,815 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「本轮流水」改成「成员产物」，并去掉面板里所有分隔条：产物 = 写类工具写出的文件 + 成员名下工单声明的交付物 / touchPaths（按路径去重），按成员分组（组头 = 成员名 + 文件数），文件行把目录让给省略号、文件名始终完整；写类工具的判定复用 lib/output-model.js 的 filesOfStep（顺带导出 filesOfStep / arrOf），不另抄一份；分隔条：头部下沿、展开区上沿、产物区上沿全部去掉，组与组之间只留空隙；verify-team-live-panel.mjs 判据同步（流水段 → 产物段 + 不画分隔条 + 旧结构删干净）：server.ts 11,576 行；CSS 27,861 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「成员产物」改成「交付物总结」，并加一节进度：交付物不再按成员分组列文件，而是一条任务一行「做了什么」的总结（句子 = 工单标题），它的文件合进这一行、点开才列（展开区头写文件数 + 负责人），展开后整句换行放出来（原生 title 提示被 main.jsx 全局挪成 data-title，悬停看不全）；没归到任何任务的改动合成一行「其他改动」兜底；总结行 = 单色文档图标 + 单行省略。进度 = 一节清单（照 agent 自己的进度清单）：本轮任务一行一条，已完成画实心勾、其余画空心圆并在行尾写状态词（进行中 / 待验收 / 未完成 / 被阻塞 / 已换人），口径来自 lib/output-model.js 的 buildRound；头部不再画进度条，也不再放「N/M 在跑」胶囊；分节箭头改到最右。verify-team-live-panel.mjs 判据同步（进度清单 / 交付物总结 / 旧成员分组结构与样式删干净）：server.ts 11,576 行；CSS 27,942 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时卡片高度改成跟着内容走：.team-rail 加 align-self: flex-start + max-height: calc(100% - 20px)（内容少就矮，内容多到顶也停在行高以内），.tl-prod 从 flex: 1 1 0 / min-height 96px 改成 flex: 0 1 auto / min-height 0（不再把卡片撑满），各分节自己的 .wb-list 继续滚动；verify-team-live-panel.mjs 判据同步（卡片高度随内容 / 交付物区不撑满）：server.ts 11,576 行；CSS 27,945 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时的工具钮从实时卡头部搬到聊天卡右上角：面板头部只剩「实时」两个字（.pane-live-tool 的结构与样式一起删掉），按钮和「文件 / 浏览器 / 终端 / 任务视图」菜单改由 main.jsx 在 .stage-chat 里渲染（.chat-pane-tool，position: absolute 贴聊天卡右上角，颜色走 --fx-* 令牌）；实时卡整体下移一点（.team-rail 的 margin 从 10px 10px 10px 0 改成 24px 10px 10px 0，max-height 同步从 calc(100% - 20px) 改成 calc(100% - 34px)）；窗口太窄或右侧面板开着放不下三栏时，工具钮跟着实时卡一起收掉；verify-team-live-panel.mjs 判据同步（实时卡头部不再有工具钮 / 聊天卡右上角渲染工具钮 / 工具钮跟着实时卡收掉）：server.ts 11,576 行；CSS 27,979 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时卡改小并做成悬浮卡片：宽度 320 → 280，.team-rail 的 margin 改成上 24 / 其余三边各 20px（给均匀阴影留出扩散空间），max-height 同步改成 calc(100% - 44px)；阴影从 --fx-shadow-lg（带下坠偏移）换成两层 0 偏移的 0 0 14px / 0 0 32px，四周均匀发散；鼠标放上去整张卡上浮 2px、阴影加深（transition: transform / box-shadow 180ms），系统开了「减少动态效果」时不做位移；面板里的 Orca 行跟着收紧一档（.pane-live 字号 12.5 → 12、行高 1.45 → 1.35，头部 30 → 26，成员行 / 分节 / 进度行 / 总结行内边距各收 2px 左右，只调内边距与行高、不动行结构）；聊天列底线从 690 改成 680（卡片 280 + 左右边距 40 + 聊天 360）；verify-team-live-panel.mjs 判据同步（宽度 / 边距 / 均匀阴影 / 悬停上浮 / 行收紧）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 本轮没有任务 / 没有交付物时，进度与交付物两节整节不出现（原来各留一行空态文案「本轮还没有任务」「本轮还没有交付物」）：.tl-prog 只在 round.tasks 非空时渲染，.tl-prod 只在 summaries 非空时渲染，两条空态文案连结构一起删掉；成员区的「这个团队还没有成员」保留；verify-team-live-panel.mjs 判据同步（两节整节不出现 / 空态文案删干净）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->

<!-- 2026-12-18 UI 组件参考源扩到两个（Uiverse / DawnUI 全量 205）：共用适配度画像 `backend-ts/capability/componentFit.ts`；DawnUI 能力模块 `backend-ts/capability/dawnui.ts` + `backend-ts/rpc/dawnui.ts`；快照落 `backend-ts/data/dawnui/`（8 合集 + lib + LICENSE，固定 commit `adbee904`，用 `vm` 跑作者注册表取真实元数据，脚本 `scripts/refresh-dawnui-snapshot.mjs` + `scripts/build-dawnui-snapshot.mjs`）；设置页 `ui-react/src/components/ui-library-settings.jsx` 改双来源（提供者切换 + 合集维度 + 许可提示条 + 适配度徽标），预览 iframe 用 `sandbox="allow-scripts"` + 严格 CSP（Uiverse 仍 `sandbox=""`）；团队工具加 `dawnui_search` / `dawnui_get`（共 28 个），工具描述与成员提示词写明 **PolyForm Noncommercial 1.0.0 仅非商用**、商业交付须先取得作者许可、许可不清时只参考交互思路自行实现：server.ts 11,578 行；CSS 27,945 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 团队实时的工具钮从聊天卡右上角搬到窗口标题栏右侧（窗口控制键左边、和「团队」同一排）：按钮和「文件 / 浏览器 / 终端 / 任务视图」菜单改由 main.jsx 在 .win-ctrl 里渲染（.bar-pane-tool，30×30 + 8px 圆角 + 透明底，颜色走标题栏的 --subtle / --accent-soft），菜单弹层 .pane-tools-pop 不变（仍挂 document.body）；聊天卡右上角那个 .chat-pane-tool 的结构与样式连同两条「跟着实时卡一起收掉」的媒体查询一起删掉，标题栏常驻；图标换成 2×2 方格，避免和标题栏左侧的侧栏开关撞脸；verify-team-live-panel.mjs 判据同步（标题栏右侧渲染工具钮 / 聊天卡上不再有工具钮 / 标题栏口径样式 / 标题栏常驻）：server.ts 11,578 行；CSS 28,456 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 多 agent 轮次卡改成悬浮卡并收窄：整块（头 + 花名册 + 任务卡 + 并发条 + 协同轨）限宽 680px 左对齐（.ou-round 加 max-width: 680px，卡片间距 8px → 14px 给阴影留出扩散空隙）；每张任务卡从「只有 1px 描边的平块」改成悬浮卡（--ou-radius 8px → 10px，加两层 0 偏移的均匀阴影 --ou-shadow，鼠标放上去只加深成 --ou-shadow-hover、不做位移，transition 只过渡 box-shadow）；阴影令牌按 output.css 的规矩放进 qoder-skin.css 的 body / body[data-ds-dark-theme] 两套（深色用更黑的值）；实测轮次块 680px、卡片 10px 圆角、悬停阴影加深且 transform 为 none、深色下令牌换成 rgba(0,0,0,…)：server.ts 11,578 行；CSS 27,944 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 执行过程流水整合：过程块整块按工具种类各合一行（合并行放在该种类首次出现的位置，组名写「种类 N 次」，多 agent 时追加成员名）；失败 / 正在跑的行不并进摘要、留在原位单独一行；只有一步的种类不套合并行；思考组合并行带最后一条的首句；成功行不再写「已运行」；CLI 步骤的「CLI · 」前缀剥掉、工具名走 constants.js 的 TOOL_LABEL，标题仍是原始工具名或同组混了两种标题时组名退回种类名词；合并行点开还是原来的逐行明细，什么都不丢。只改前端投影与行组件，不动 server.ts：server.ts 11,578 行；CSS 27,957 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 团队实时面板改成真实时：成员状态改由 live 步骤流判定（`ok === null` 就是还在跑，40ms 一帧），不再等 1.2 秒一次的巡检快照；在跑 / 阻塞的秒表都自己走（阻塞从"被判阻塞"起算，不再显示上一步的耗时）；完成态不把 DSH 的思考正文当动作行；进度区状态词按状态上色 + 写负责人 + 分节带"已交活 / 总任务"计数；交付物行尾直接写文件数；`steps` 流改成按稳定 key 合并（`lib/liveStreams.js` 新增 `stepKey`），不再整体替换 steps（进度清单不会再突然少掉老任务）；verify-team-live-panel.mjs 补 6 条实时回归：server.ts 11,578 行；CSS 27,934 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 多 agent 轮次块的任务从「悬浮卡」改成「扁平一行」：去掉描边 / 圆角 / 底色 / 阴影，任务之间只留 1px 分隔线；头压成一行（头像 · 名字 · 角色 · #工单号 · 状态 · 标题单行省略、悬停看全 · 产物/步/耗时 · 箭头）；产物清单从一行一个改成横排一行；验收行去掉内层框；块间距 14px → 10px。结构上删掉 ou-card__main / ou-card__row 两层包裹，样式同步删掉。--ou-shadow / --ou-shadow-hover 两个令牌随之不再被引用，先留在 qoder-skin.css 未删。实测单任务行高 47–67px（头行 28px），5 个任务的轮次块整块 641px、宽 680px，控制台 0 警告：server.ts 11,578 行；CSS 27,970 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 工具入口按参考图重做：工具钮从窗口标题栏搬回聊天卡片右上角（窗口控制键下方，标题栏不再有 .bar-pane-tool）；点开不再是下拉菜单，而是右侧一整页，文件 / 浏览器 / 终端 / 任务视图在页顶做页签（.pane-tabs / .pane-tab）；终端从「文件区下方的 dock」升格成整页页签（stagePane === "terminal" + DockTerminal fill），文件页里的 dock 终端按钮保持原样。同轮补外部编辑器选择器，走 Electron 主进程 IPC：electron/editors.js（白名单 + 登记表，只认绝对路径 .exe、不查 PATH、不走 shell）、main.js 的 editor:list / editor:open / editor:choose、preload 桥；用户挑的 .exe 记在主进程 userData/editors.json，渲染进程只拿得到 id；新增 electron/verify-editors.mjs（11 条判据）与 ui-react/src/components/editor-picker.jsx（.ed-pick 胶囊 + .ed-menu）；verify-team-live-panel.mjs 判据改写成聊天卡口径。浏览器实测：工具簇在聊天卡右上角、四个页签齐全、终端整页铺满、编辑器下拉可选并能打开工作区根目录、控制台 0 警告：server.ts 11,578 行；CSS 27,934 行；!important 3,103；用例 150。 -->
<!-- 2026-12-21 团队栏改造 + 文档数字守卫改严：输入框正上方新增一行「团队名 + 头像胶囊 + ＋ 图标钮」（.team-bar / .team-bar-lead / .team-bar-name / .team-bar-avas / .team-bar-ava / .team-bar-more / .team-bar-add）；原来输入框内下排那个 999px 圆角胶囊按钮（.team-chip）连结构带样式一起删掉，composer 的 teamBtn 属性也删了。名字和头像胶囊点开还是原来那个团队弹层（成员 / 模式 / 自检 / 轨迹 / 清空），＋ 图标钮单独走「添加团队」入口（有工作区走 pickGroup，没有就开团队面板）；新增 ui-react/verify-team-bar.mjs（31 条：结构 / 三件套 / 头像最多 3 个加 "+N" / ＋ 钮接线 / 老结构删干净 / 弹层仍开得起来 / 样式走令牌且不再是 999px 胶囊）。同轮 verify-docs-facts.mjs 判据改严：原来只做整篇子串包含（表格行写旧值、记录行写新值也照样放行），现在按每份文档选权威行 —— 有表格行就看那一行（CSS 行必须恰好一个加粗的「**N 行**」且等于实测，server.ts 行必须含实测值），没有表格行的看最后一条记录行；改严后当场抓出四份文档的 server.ts 表格行还写着 10,795 行（实测 11,578），已一并改正。verify-docs-links.mjs 补扫 electron/ 目录（否则真实存在的 electron/verify-editors.mjs 被误报成幽灵脚本），并修好那条一直没匹配上的「N 道防线」正则；HANDOFF 防线表补 verify-editors.mjs / verify-team-bar.mjs 两行（21 → 23 道）。浏览器实测：团队栏与输入框同宽 717px、贴在输入框正上方、3 个头像加 "+1"、点名字弹层出「自检 / 工作 / 轨迹 / 清空 / ＋ 添加团队」、点 ＋ 打开「选择要放进这个工作区的团队」面板、控制台 0 警告：server.ts 11,578 行；CSS 27,955 行；!important 3,103；用例 151。 -->
<!-- 2026-12-21 团队实时面板的第二节从「交付物」改名为「产出」：进度与产出两节都按任务列一遍，标题重样会让人以为看重了（用户定的是保持两节、只把标题分开，不合并）；team-live-panel.jsx 的分节标题、aria-label（收起产出 / 展开产出）与注释同步，team-live.css 头部注释同步；verify-team-live-panel.mjs 判据同步并补 3 条（分节标题依次是 成员 / 进度 / 产出、三个标题互不重样、标题里不再出现「交付物」）。浏览器实测实时面板三节标题为 成员 4 / 进度 0/5 / 产出 14 个文件，控制台 0 警告：server.ts 11,578 行；CSS 27,955 行；!important 3,103；用例 151。 -->
<!-- 2026-12-21 多 agent 轮次块改成「轨迹化」（V3，轨迹化方案）：参照 Orca 的 Agents feed / worktree checkpoint 信息模型与 ReAct 的轨迹可审计思路，轮次块从「角色卡 + 花名册 + 状态药丸」改成「结论头两行 + 一行一条的任务清单」——轮次头收敛成目标整句 + 状态（符号 + 词：running ▸ / done ✓ / pending · / failed ! / blocked ! / reassigned ↻）+「展开全部 / 收起全部」统管整轮；任务行按问题置顶（failed / blocked → reassigned → running → 其余），默认收起，点开才给失败原因、交回全文、产物清单与验收命令；删掉花名册、头像、角色徽章与状态药丸；交回内容变成 checkpoint 摘要（交回优先、摘要取预览、全文整段保留）放在行上与展开体里。lib/output-model.js 新增 STATE_SYMBOL、summarizeTask 增 last；components/output/RoundCard.jsx 与 DeliverableCard.jsx 重写；output.css 净减 26 行（删花名册 / 头像 / 药丸样式）；不改数据层归组口径，不动 server.ts。新增 ui-react/verify-output-round.mjs（渲染层 36 条），HANDOFF 防线表补这一行（23 → 24 道）；verify-output-model.mjs 补 checkpoint 判据、verify-chat-timeline.mjs 的 5 条旧判据改写成 V3 口径。浏览器实测：轮次块 641px → 274px（这轮 5 个任务；方案草图的 3 个任务约 194px），展开全部 428px、单行展开 313px；问题置顶 / 符号 + 词 / 无花名册无头像无药丸 / 展开体给失败原因与产物清单都对，控制台 0 警告：server.ts 11,578 行；CSS 28,456 行；!important 3,094；用例 152。 -->
<!-- 2026-12-21 多 agent 轮次块 V3 的 checkpoint 摘要修细（同日第二手）：浏览器实测发现行上那句 checkpoint 是空的 —— 根因是后端把工具参数截断到 160 字，CLI 步骤的 target 是**半截 JSON**，严格 JSON.parse 必然失败，路径取不出来。output-model.js 的 pickTarget 改成两档：默认宽松（解析不了就按已知字段名正则捞一个出来），strict（产物清单用，宁可少列一条也不把半截 JSON 当路径写进去）；摘要落点从「最后一个工具步」改成「最后一个**动手**的工具步」—— 思考步（cli:<模型>:thinking）不算做了什么，跳过它才落得到真正改过的那个文件上；CLI 工具名走末段（cli:qwen:edit → 改文件），人话表仍是 constants.js 那一份。顺带把「剥 CLI · 前缀 + 查 TOOL_LABEL」这段从 dsh-chat/rows.jsx 抽到 constants.js 的 stepHumanLabel，两边共用同一套话术（一条事实只写一处）。浏览器实测（Agent shop 那轮 5 个任务）：checkpoint 显示「改文件：D:\Agent shop\web\styles.css」，展开全部 5 行、阻塞行给出「被 #1 …、#2 … 阻塞」、产物清单正常、控制台 0 警告。verify-output-model.mjs 补 9 条判据（CLI 半截 JSON 捞路径 / 末段走 STEP_ACT / 产物清单严格版 / 思考步跳过 / 只有思考步没有摘要等）。server.ts 11,578 行；CSS 28,456 行；!important 3,094；用例 152。 -->
<!-- 2026-12-21 多 agent 输出的唯一叙事改成「一个总体 ReAct 统管所有 CLI」（同日第三手）：各家 CLI 自己的 ReAct 轨迹（thinking / tool_use / tool_result）**不再接进这个聊天窗口** —— 单窗口混多条 ReAct 会出六处不一致（Observation 有无、thinking 吃不吃步数预算、同一动作四种名、目标格式不同、并发交错、同一段话出现两次）。产品只向 CLI 归一三样：做了什么（剥 cli:<模型>: 前缀查 STEP_ACT / TOOL_LABEL）、动到哪（pickTarget 宽松 / strict 两档）、成没成（ok + 失败原因）。交回只认**总体循环自己**的记录，优先级 = delegate_result 步 → 账本任务项 ledger.output（含成员原话，按 ticketId 挂回工单）→ 兜底最后一个工具步；行上那句取成员原话，跳过账本 output 第一行合成的「｜产物 N 个」摘要行。后端 core/chatStepLedger.ts 新增 recordChatLoopStep：派活 / 交回 / 换人这类总体 ReAct 的步也落 append-only 账本（run_events 的 chat-loop/step，payload 带 kind / fullTarget / taskId / ticketNo / model），进程重启也不丢；server.ts 的 pushAssignStep / pushDispatchStep / 换人步补 gid 参数与 startedAt。前端 output-model.js 加 memberLine() / observationOf()，summarizeTask 增第 4 参 ledgerTask、buildRound 增 ledger 参数（chatSnapshot.js 传 thread.ledger），DeliverableCard 的行上 note 改成「失败原因优先、否则详情」并在展开体给 Observation 全文。浏览器实测（Agent shop 那轮 5 个任务）：3 行有交回（Qwen = 「交回：✅ 完成：登录与 token 持久化（localStorage）、商品列表/搜索与 admin 增删改…」、kimi = 「交回：上游 file:server/index.js… 未完成，本任务跳过」、GLM = 「交回：代码看起来完整；契约测试失败可能因服务未启动…」），2 行（没开工的替代任务）无交回；展开体给交回全文 + 产物清单 + 失败原因，收起 274px / 展开 803px，控制台 0 警告。verify-chat-step-ledger.mjs 补 5 条（总体 ReAct 的步也落账本 / 交回原文留得住 / 挂得回任务 / 与工具步互不干扰 / server 接线），verify-output-model.mjs 补 ②c 段 5 条（账本按 ticketId 挂回工单 / 账本收口当交回 / 摘要取成员原话 / delegate_result 优先 / 没有交回才退回工具步）。server.ts 11,596 行；CSS 28,456 行；!important 3,094；用例 152。 -->
<!-- 2026-12-25 仓库瘦身（用户：「重新梳理整个项目，没用的东西全部删除」）：删 ①engine 一次性迁移脚本 10 个（copy / copy-batch / finish-copy / pull-layers / fix-imports + 5 个 fix-test-*：依赖被 gitignore 的 vendor/，克隆后根本跑不起来）②engine 上游测试 681 个文件 / 11.15 MB（166 个 tests 目录：engine/package.json 无 scripts、engine 根无测试 runner、engine/*/lib 是 gitignored 的构建产物、无人引用 engine/test-support-*、engine/src 无一行 import 自 tests/；engine 自己的两层验证——冒烟与全量导出面——保留，test-support-* 也保留）③docs/archive/ 归档 3 份 / 838 KB（只记录已发生的事）④docs/SELLING.md（标题就写着「别发给客户」的商务手册）⑤已落地的 docs/PLAN-ORCA-ALIGN.md 与 docs/PLAN-OUTPUT-V3.md ⑥ui-react/.tmp-panel-test.mjs 临时文件。追踪文件 2960 → 1994。server.ts 11,651 行；CSS 28,794 行；!important 3,249；用例 164。 -->
