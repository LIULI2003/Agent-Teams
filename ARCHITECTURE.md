# Agent Teams 代码结构

> 更新：2026-11-27（按当前代码重算，数字都可复现）
> 口径：不含 `node_modules` / `dist` / `Release` / `vendor` / `engine` / `.run`

---

## 一、一句话现状

**一条 AI 通道（DSH）**、**一个 HTTP 命令入口（`/cmd`）**、**一个测试入口（`verify-all.mjs`）**。

顶层目录各放什么、怎么启动，见根 [README.md](README.md#目录骨架)。

旧的四套通道（own 引擎 / inproc / headless CLI / C# 后端）已全部删除，
只留 `own/dshRuntime.ts` boot `engine/`（DSH 插件容器）。

---

## 二、进程拓扑

```
Electron main (electron/main.js)
 ├─ BrowserWindow（无边框）
 │   └─ electron/ui/index.html  ← ui-react/dist 的构建产物
 │        React 应用（ui-react/src/main.jsx）
 │        └─ window.agentTeams.invoke(cmd, payload)  ← preload 桥
 │
 └─ spawn: node --experimental-strip-types backend-ts/server.ts
      端口：直接跑 `server.ts` 默认 **47900**（`AT_TS_PORT` 可覆盖）；Electron 启动时从
      **47822**（`AGENTTEAMS_PORT`）起找空闲端口，再用 `AT_TS_PORT` 传给子进程
      ├─ HTTP  POST /cmd      RPC 入口（handler 抛错 → { ok:false, error }）
      ├─ WS    /events        会话、步骤、运行状态增量
      ├─ WS    /pty           真终端（node-pty）
      ├─ SQLite Release/data/agentteams.db            主库
      ├─ SQLite Release/data/team/<ws>/<gid>.db       每会话库（messages 等）
      └─ DSH 运行时（own/dshRuntime.ts → engine/）
           └─ 团队工具 own/teamTools.ts（28 个，走本机 /cmd；含 Uiverse / DawnUI 组件搜索/读取）
```

**改了后端代码必须重启 App** —— 后端是 App 启动时拉起的子进程。

---

## 三、后端结构

`server.ts` 仍是入口与编排中心，但业务已按域拆进 `rpc/`、`core/`、`capability/`、`own/`。

| 目录 | 内容 | 规模 |
|---|---|---|
| `backend-ts/server.ts` | 进程启动、DB 初始化、`runMode`（编排主循环）、`callMember`（DSH 单通道调用）、`handlers` 对象（**76 个内联 RPC + 20 个从 rpc/ 展开**） | 11,651 行 |
| `backend-ts/rpc/` | 按域拆出的 RPC 工厂：`createXxxRpc(deps)` | **20 个 / 4,987 行** |
| `backend-ts/core/` | 领域内核（不依赖 server）：调度、账本、工单、DSH 会话状态 | 28 个 / 8,588 行 |
| `backend-ts/capability/` | 能力模块（LSP / 验收 / 环境关 / 合并 / 终端 / 故障分类…） | 26 个文件 |
| `backend-ts/own/` | **适配层**（不是第二个引擎）：DSH boot + LLM 适配 + 团队工具 + MCP | 9 个 TS / 3,521 行 |
| `backend-ts/probe/` | 一次性排查脚本（需要真 key / 真库，不是测试）。语法/import/说明由 `verify-probes` 盯着 | 19 个 / 2,026 行 |

### `own/` 的 9 个 TypeScript 模块（审计最关心的问题：它们不是"第二个引擎"）

审计原话是"own 引擎自己的工具/LLM/压缩/模式（约 2,600 行）基本是 DSH 的二次实现"。
2026-11-25 复核：**引擎（agent 循环 / 工具 / 压缩 / 模式）已全部删除**，剩下的是把 DSH 接到产品上的适配件。

| 模块 | 行数 | 干什么 | 为什么不能删 |
|---|---:|---|---|
| `dshRuntime.ts` | 1,418 | boot `engine/`、跑一轮、流式增量、取消 | 唯一的通道入口 |
| `dshLlmAdapter.ts` | 222 | 把 `streamChat` 接到 DSH 的 LLM 接口 | 模型配置（base_url / key / 型号）存在产品库里，DSH 自带 provider 不认 |
| `llm.ts` | 381 | HTTP + SSE 客户端（`streamChat` / `parseSseLine` / `stripThink`） | **只有一份**，被上面那个适配器用；不是"每条通道各写一套" |
| `teamTools.ts` | 580 | 28 个团队协作工具（board / mail / delegate / recruit / service / terminal / Uiverse / DawnUI） | DSH 不知道"团队"是什么 |
| `mcpPanel.ts` | 183 | MCP 配置面板的一次性连接与工具调用 | 面板不能污染成员运行时 |
| `buildCache.ts` | 95 | 构建/测试结果缓存 | 减少重复验证耗时 |
| `approval.ts` | 47 | DSH 原生审批的产品应答适配 | 产品策略 |
| `toolTypes.ts` | 18 | 工具类型定义 | 类型 |
| `shell.ts` | 384 | 进程树管理（`OwnShell` / `killTree`） | `capability/smoke.ts` 和 `capability/verify.ts` 用它起/杀真实进程 |

### `rpc/` 的 20 个模块

| 模块 | 行数 | 覆盖 |
|---|---:|---|
| `team.ts` | 644 | 团队会话内部编排 |
| `file.ts` | 501 | 文件读写 / 搜索 / 草稿 |
| `interventions.ts` | 411 | 跨团队待处理中心与静默期治理 |
| `thread.ts` | 372 | 会话视图聚合（前端一屏要的全部数据） |
| `members.ts` | 347 | 成员增删改、模型列表、连接测试、成员卡、头像 |
| `tasks.ts` | 294 | 任务依赖、工单改派/保存、验收运行与续跑 |
| `delegate.ts` | 278 | 异步派活（创建 / 查询 / 取消） |
| `runcontrol.ts` | 241 | 手动起轮、任务重跑、人工复核 |
| `tool.ts` | 217 | 工具面板的本地执行器（有路径边界） |
| `run.ts` | 213 | 账本查询、暂停/停止/复位 |
| `board.ts` | 200 | 共享任务板与信箱 |
| `slash.ts` | 192 | 斜杠命令执行与补全 |
| `teams.ts` | 189 | 团队新建 / 修改 |
| `environment.ts` | 175 | 技能 / 插件 / 模块 / MCP 清单 |
| `decisions.ts` | 164 | 审批、成员提问与回答 |
| `usage.ts` | 156 | token 用量统计 |
| `mcp.ts` | 143 | MCP 配置与调用、调用记录 |
| `diagnostics.ts` | 97 | cargo 构建诊断、日志打包 |
| `terminal.ts` | 82 | 成员终端会话 |
| `trace.ts` | 71 | 会话轨迹、检索与导出 |

### 留在 `server.ts` 的三块（有意为之，见 [docs/DECISIONS.md](docs/DECISIONS.md) D12）

| 函数 | 行数 | 为什么留 |
|---|---:|---|
| `send` | 271 | 编排入口，引 23 个顶层名字（含 `handlers` 自引用） |
| `runMode` | 2,337 | 规划→派活→测试关卡→合并→收口全流程的状态都在闭包里 |
| `callMember` | 460 | 单通道 DSH 调用 + 重试 + 记账 |

---

## 四、数据表

- **TS 代码会建的 24 张**：`approvals` `board_cursor` `board_events` `board_msgs` `conv_sessions`
  `delegations` `memory_pool` `messages` `mutation_receipts` `pending_merges` `pending_questions`
  `ralph_runs` `run_checkpoints` `run_dispatches` `run_events` `run_idempotency` `settings`
  `task_feedback` `team_bindings` `team_triggers` `token_usage` `ui_design_briefs`
  `work_run_items` `work_run_meta` `work_runs`
  （`mutation_receipts` 是**用到才建**，当前库里还没有）
- **TS 不建、但库里有的 5 张历史表**：`agents` `groups` `group_agents` `tickets` `memory_cursor`
  （老版本/迁移带过来的，TS 只读写不建表 —— 这也是 `init-db` 必须靠 `schema.sql` 的原因）
- **已清（2026-11-25）**：共删 12 张历史表 —— 先删 9 张 0 行表，再把身份库 3 张表随功能下线
  （`identity_docs` / `identity_chunks` / `workspace_identities`，删前导出 4 张卡 + 6 行工作区身份）。
  库里从 39 → 26 张；2026-11-27 新增 `work_run_meta`、2026-12-06 新增 `run_dispatches`（Orca R3）
  后现为 **29 张**（24 张已建的 TS 表 + 5 张老表）；`schema.sql`、`verify-schema-sql` 与
  `docs/DATA-DICTIONARY.md` 已同步为 29 张。
- `ticket_events` **已迁移完成**（2026-11-25 重启后触发）：31 行并入 `run_events(type='ticket')`，旧表已删。
  `run_events` 在清掉历史孤儿行后现为 361 行。

看板上"谁把活交给了谁"以 **`tickets` 为唯一真相**；`run_events` 是事实日志，
`board_events` 是 `board_wait` 的唤醒游标（不是日志，见 D3）。

---

## 五、前端结构

| 部分 | 内容 |
|---|---|
| `ui-react/src/main.jsx` | 应用外壳与大部分页面逻辑（4,150 行） |
| `ui-react/src/components/` | 32 个顶层组件；另有 `dsh-chat/` 时间线行组件，聊天、计划、UI 设计提案/画布、文件工作台和待处理中心均已拆出 |
| `ui-react/src/lib/` | 15 个模块：工单、交接、实时流、计划表、任务状态、轨迹、UI 库与方案生成等 |
| CSS | 22 个文件共 **28,794 行**（`styles` 最大，`app-skin.css` 之后 import `output.css` 压装饰层），由 `verify-css-integrity.mjs` 与 `verify-css-dead-rules.mjs` 守着 |
| 构建 | `npm run build:electron` = vite build + `electron/sync-ui.js` 同步到 `electron/ui` |

---

## 六、测试与验证

```bash
node backend-ts/verify-all.mjs          # 全部 165 个用例
node backend-ts/verify-all.mjs --fast   # 跳过起真后端的三四个慢用例
node backend-ts/verify-all.mjs --list   # 只列不跑
```

- 假网关统一走 `backend-ts/verify-lib/mock-llm.mjs`（`startMockLlm()`），不要再手写 SSE 拼包；
- 搬代码时**必须**补一份会真正调用它的用例 —— 已有多次教训（见 PROGRESS 里 `spawnSync`、
  `modelOverride`、`handlers` 自引用三个事故）；
- `verify-imports.mjs` 是语法/断链门，但它抓不到运行时错误。

---

## 七、几条硬约定

1. **handler 抛错，`/cmd` 包装**：RPC 出错直接 `throw new Error('中文说明')`，
   由 `handleCmd()` 统一转成 `{ ok: false, error }`；不要自己返回 `{ ok:false }` 混着来。
2. **注入模式**：`createXxxRpc(deps)` 只拿它真正用到的依赖；**没用到的注入要删**
   （teams 那轮就发现过两个"死注入"）。
3. **自引用处理**：需要回头调 `handlers.send` 之类，注入**单个函数**（如 `sendTurn`），
   不要把整个 `handlers` 传进去 —— 前者不会成环，后者会。
4. **改代码不用跨行正则**（D10）：用 TS 编译器 API 取精确 offset，或逐行定位+断言+splice。
5. **删功能要连着删文档/样式/测试**：审计里最贵的债就是"功能删了、注释和 UI 还在"。

<!-- 2026-12-05 实测：server.ts 11,220 行；CSS 24,818 行；用例 135。 -->

<!-- 2026-12-05 全量：全部 157 个用例 -->

<!-- 2026-12-05 最终：server.ts 11,222 行；CSS 24,826 行；用例 136。 -->

<!-- 2026-12-05 最终：全部 157 个用例 -->

<!-- 2026-12-05 交付：server.ts 11,222 行；CSS 24,824 行；用例 136。 -->

<!-- 2026-12-05 交付：全部 157 个用例 -->

<!-- 2026-12-05 计划流式：server.ts 11,236 行；CSS 24,821 行；用例 137。 -->

<!-- 2026-12-05 计划流式：全部 157 个用例 -->

<!-- 2026-12-05 计划预检最小修正：server.ts 11,237 行；CSS 24,821 行；用例 137。 -->

<!-- 2026-12-05 计划卡非接管：server.ts 11,237 行；CSS 24,897 行；用例 137。 -->

<!-- 2026-12-05 规划思维链上屏：server.ts 11,242 行；CSS 24,897 行；用例 137。 -->

<!-- 2026-12-05 真流式：server.ts 11,243 行；CSS 24,897 行；用例 138。 -->

<!-- 2026-12-05 真流式：全部 157 个用例 -->

<!-- 2026-12-06 规划只读工具：server.ts 11,246 行；CSS 24,821 行；用例 138。 -->

<!-- 2026-12-06 成员 CLI 自动保存：server.ts 11,305 行；CSS 24,821 行；用例 139。 -->

<!-- 2026-12-06 成员 CLI 自动保存：全部 157 个用例 -->

<!-- 2026-12-06 CLI-first 文件邮箱：全部 157 个用例 -->

<!-- 2026-12-06 CLI-first 规划：全部 157 个用例 -->

<!-- 2026-12-06 CLI-first 澄清问答：全部 157 个用例 -->

<!-- 2026-12-06 审批卡删除：全部 157 个用例 -->

<!-- 2026-12-06 Prism 试管/颜色桥：server.ts 11,305 行；CSS 24,748 行；!important 3,372；用例 141。 -->

<!-- 2026-12-06 CLI-first 落地 + 回归转绿：server.ts 11,555 行；CSS 24,879 行；!important 3,375；全部 157 个用例。 -->

<!-- 2026-12-06 Orca 对齐 R1（任务级 git worktree + 41 项用例）：全部 157 个用例。 -->

<!-- 2026-12-06 Orca R3（dispatch 账本 + 19 项用例）：全部 157 个用例。 -->

<!-- 2026-12-06 Orca R4（Agent Adapter 注册表 + 29 项用例）：全部 157 个用例。 -->

<!-- 2026-12-06 Orca R6（worktree 合并门 RPC + GC）：全部 157 个用例。 -->

<!-- 2026-12-08 全局外观重做（新增 ui-react/src/app-skin.css：画布灰 + 悬浮卡片阴影档位，浅色/深色各一套令牌，逐面覆盖外壳/侧栏/聊天/输入框/弹层/弹窗/文件工作台/设计工作台/运行面板，不动几何；取代同日早先的 app-flat.css 扁平方案；工作流程面板先按 Orca 重做）：CSS 26,153 行；!important 3,118；全部 157 个用例。同日页签收敛：删「运行」页签（模态运行面板已存在）、「轨迹」搬进聊天区抽屉，工作流程只剩 看板 / 任务图 / 验收；浏览器实测后补了抽屉的整窗规则退让（position/inset/网格/底色）与轨迹面板的深色令牌映射，并把弹窗遮罩抬到聊天头之上。同日侧栏工作区列表重做：会话块改为紧跟它所属的团队行（原来固定排在所有团队行下面，层级是错的）、工作区头加展开箭头、团队行用首字母方片代替「团队」二字、新会话改成等高幽灵行。同日侧栏工作区列表改成扁平行（去掉卡片底色 / 圆角 / 阴影与卡片上的悬停霓虹光晕），悬停时在列表右侧浮一张小卡显示完整标题、所属工作区或路径与时间；输入框上方新增团队栏（团队名 + 成员头像 + 「＋ 添加团队」，复用现有加入团队弹窗）。 -->

<!-- 2026-12-08 AI 输出内容新方案（多 agent 轮次）：`ui-react/src/lib/output-model.js` 纯计算层 + `components/output/` 四组件 + `output.css`；`chatSnapshot.js` 新增 `round` 节点（只多 agent 轮次启用，单 agent 零回归，原始流水留作次级入口）；后端 3 处协同 step 补结构化字段：server.ts 11,576 行；CSS 27,054 行；!important 3,084；全部 157 个用例。 -->

<!-- 2026-12-17 团队实时改版为「执行台账」：面板 = 每人一行（符号 / 成员 / 动作 / 用时，列对齐 + 发丝线分隔）+ 本轮流水（等宽日志带，取 thread.steps 最近 20 条、自动贴底）；去掉头像、chip、圆角卡片、彩色圆点与脉冲动画，状态改单字符符号 ▸ / ! / ✓ / ·，文案去拟人化（「正在干活」→「在跑」、「空闲」→「—」），私聊改成行 hover 浮出的文字链接，点行展开本轮输出；`team-live.css` 整份重写、`verify-team-live-panel.mjs` 判据同步：server.ts 11,576 行；CSS 27,982 行；!important 3,107；用例 149。 -->

<!-- 2026-12-17 团队实时改版为 Orca 视觉语言（用户否掉「执行台账」之后）：成员行 / 分节标题 / 流水行直接复用 flow-board.css 的 .wb-*（扁平、两行密集行、状态色点是行里唯一的颜色、选中行是圆角底色），--wb-* 令牌的作用域扩到 .pane-live（不复制数值）；成员行 = 状态点 + 名字 · 角色 + 用时 ／ 当前动作 + 状态词，点行就地展开本轮输出与最近动作；本轮流水改成 Orca 列表行（色点 + 谁 + 右对齐时间 + 一行标题），超过 20 条给一行说明；两个分节都带折叠箭头；去掉符号列、块状光标、等宽日志带、头像与脉冲动画，私聊改回行 hover 浮出的图标钮；team-live.css 整份重写（CSS 净减 189 行）、verify-team-live-panel.mjs 判据整份重写：server.ts 11,576 行；CSS 27,793 行；!important 3,107；用例 149。 -->
<!-- 2026-12-17 团队实时卡片改成「让位」（先试过绝对定位浮在聊天上面，实测会盖住输入框右端和发送按钮）：.team-rail 改回行内占位 —— flex: none + 固定 320px + 上下右各留 10px，自己在 .stage-main 这一行里占位，聊天列（.stage-chat）自动让出这段宽度，消息和输入框（含发送按钮）都不再被盖住；卡片外观不变（描边 + 圆角 10px + --fx-shadow-lg + --fx-card 底色）；配套：卡片在场时聊天列至少 360px（.stage-main min-width 690px），窗口不够宽时右侧面板 flex-shrink 收一点，只在 ≥1201（卡片真会显示的区间）生效，宽窗口不触发；窗口 ≤1080 整张收掉，右侧面板开着时 ≤1200 整张收掉；verify-team-live-panel.mjs 判据同步（绝对定位 → 行内占位 / 不盖住聊天 / 聊天列底线 / 两条收掉规则）：server.ts 11,576 行；CSS 27,815 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「本轮流水」改成「成员产物」，并去掉面板里所有分隔条：产物 = 写类工具写出的文件 + 成员名下工单声明的交付物 / touchPaths（按路径去重），按成员分组（组头 = 成员名 + 文件数），文件行把目录让给省略号、文件名始终完整；写类工具的判定复用 lib/output-model.js 的 filesOfStep（顺带导出 filesOfStep / arrOf），不另抄一份；分隔条：头部下沿、展开区上沿、产物区上沿全部去掉，组与组之间只留空隙；verify-team-live-panel.mjs 判据同步（流水段 → 产物段 + 不画分隔条 + 旧结构删干净）：server.ts 11,576 行；CSS 27,861 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「成员产物」改成「交付物总结」，并加一节进度：交付物不再按成员分组列文件，而是一条任务一行「做了什么」的总结（句子 = 工单标题），它的文件合进这一行、点开才列（展开区头写文件数 + 负责人），展开后整句换行放出来（原生 title 提示被 main.jsx 全局挪成 data-title，悬停看不全）；没归到任何任务的改动合成一行「其他改动」兜底；总结行 = 单色文档图标 + 单行省略。进度 = 一节清单（照 agent 自己的进度清单）：本轮任务一行一条，已完成画实心勾、其余画空心圆并在行尾写状态词（进行中 / 待验收 / 未完成 / 被阻塞 / 已换人），口径来自 lib/output-model.js 的 buildRound；头部不再画进度条，也不再放「N/M 在跑」胶囊；分节箭头改到最右。verify-team-live-panel.mjs 判据同步（进度清单 / 交付物总结 / 旧成员分组结构与样式删干净）：server.ts 11,576 行；CSS 27,942 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时卡片高度改成跟着内容走：.team-rail 加 align-self: flex-start + max-height: calc(100% - 20px)（内容少就矮，内容多到顶也停在行高以内），.tl-prod 从 flex: 1 1 0 / min-height 96px 改成 flex: 0 1 auto / min-height 0（不再把卡片撑满），各分节自己的 .wb-list 继续滚动；verify-team-live-panel.mjs 判据同步（卡片高度随内容 / 交付物区不撑满）：server.ts 11,576 行；CSS 27,945 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时的工具钮从实时卡头部搬到聊天卡右上角：面板头部只剩「实时」两个字（.pane-live-tool 的结构与样式一起删掉），按钮和「文件 / 浏览器 / 终端 / 任务视图」菜单改由 main.jsx 在 .stage-chat 里渲染（.chat-pane-tool，position: absolute 贴聊天卡右上角，颜色走 --fx-* 令牌）；实时卡整体下移一点（.team-rail 的 margin 从 10px 10px 10px 0 改成 24px 10px 10px 0，max-height 同步从 calc(100% - 20px) 改成 calc(100% - 34px)）；窗口太窄或右侧面板开着放不下三栏时，工具钮跟着实时卡一起收掉；verify-team-live-panel.mjs 判据同步（实时卡头部不再有工具钮 / 聊天卡右上角渲染工具钮 / 工具钮跟着实时卡收掉）：server.ts 11,576 行；CSS 27,979 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时卡改小并做成悬浮卡片：宽度 320 → 280，.team-rail 的 margin 改成上 24 / 其余三边各 20px（给均匀阴影留出扩散空间），max-height 同步改成 calc(100% - 44px)；阴影从 --fx-shadow-lg（带下坠偏移）换成两层 0 偏移的 0 0 14px / 0 0 32px，四周均匀发散；鼠标放上去整张卡上浮 2px、阴影加深（transition: transform / box-shadow 180ms），系统开了「减少动态效果」时不做位移；面板里的 Orca 行跟着收紧一档（.pane-live 字号 12.5 → 12、行高 1.45 → 1.35，头部 30 → 26，成员行 / 分节 / 进度行 / 总结行内边距各收 2px 左右，只调内边距与行高、不动行结构）；聊天列底线从 690 改成 680（卡片 280 + 左右边距 40 + 聊天 360）；verify-team-live-panel.mjs 判据同步（宽度 / 边距 / 均匀阴影 / 悬停上浮 / 行收紧）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 本轮没有任务 / 没有交付物时，进度与交付物两节整节不出现（原来各留一行空态文案「本轮还没有任务」「本轮还没有交付物」）：.tl-prog 只在 round.tasks 非空时渲染，.tl-prod 只在 summaries 非空时渲染，两条空态文案连结构一起删掉；成员区的「这个团队还没有成员」保留；verify-team-live-panel.mjs 判据同步（两节整节不出现 / 空态文案删干净）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->

<!-- 2026-12-18 UI 组件参考源从「只有 Uiverse」扩到「Uiverse + DawnUI 全量 205」：`backend-ts/capability/componentFit.ts` 抽出共用的视觉适配画像（StyleProfile / FIT_RULES / analyzeStyle / styleProfile），Uiverse 与 DawnUI 走同一套指数衰减评分；`backend-ts/capability/dawnui.ts` + `rpc/dawnui.ts` 提供元数据 / 列表 / 搜索 / 读取 / 合集运行时 / 单文件 standalone（作者脚本里字面量 `</script>` 由后端统一转义成 `<\/script`）；快照落 `backend-ts/data/dawnui/`（8 个合集 + lib + LICENSE，固定 commit `adbee904`），由 `scripts/refresh-dawnui-snapshot.mjs` 走 jsDelivr 拉取、`scripts/build-dawnui-snapshot.mjs` 用 `vm` 跑作者的注册表读出真实元数据（不手抄）；设置页 `ui-library-settings.jsx` 改双来源（提供者切换 + 合集维度 + 许可提示条 + 适配度徽标），预览 iframe 用 `sandbox="allow-scripts"` + 严格 CSP（Uiverse 仍 `sandbox=""`）；团队工具加 `dawnui_search` / `dawnui_get`（共 28 个），工具描述与成员提示词都写明**PolyForm Noncommercial 1.0.0 仅非商用**，商业交付须先取得作者许可、许可不清时只参考交互思路自行实现：server.ts 11,578 行；CSS 27,945 行；!important 3,103；全部 157 个用例。 -->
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
<!-- 2026-12-22 轮次结尾不再报耗时、改成给结论：后端删掉收尾那条独立消息 —— server.ts 的 runMetrics() 原来会在负责人收口答复之后**再插一条**「⏱ 耗时：规划(含模型) … · 调度空档(估算) … · 执行模型占用(可并发) … · 验证 … · 收口 … · 总 …」+「⛔ 本轮 N 个任务：X 个有产物，Y 个未完成」，现在整条不插了，**轮次最后一条就是负责人收口时写的结论正文**（"结论：项目未通过收口验收，当前交付不可用"那一条）；分通道耗时没丢，改由新增的 traceMetrics() 只写进 Release/data/run-trace.log（round-metrics 行），排查"慢在哪"照样能看；快速通道那条也从正文里摘掉，只留它自己的结论头（✅/⛔ 快速修复…）。前端删掉 DSH 收尾行 TurnTail（「本轮交互 2 分 28 秒」）：lib/chatSnapshot.js 不再生成 turn-tail 节点，dsh-chat/rows.jsx 去掉组件、dsh-chat/ChatTimeline.jsx 去掉分支，dsh-chat.css / app-skin.css 去掉 .dsh-turn-tail 样式。ui-react/verify-chat-timeline.mjs 判据同步（已结算轮次不再多出 turn-tail；命令回执轮次从"能算出真实耗时"改成断言"结尾不挂收尾行"）101/101 通过；verify-css-integrity / verify-no-orphan-components 通过。server.ts 11,596 行；CSS 28,302 行；!important 3,094；用例 155。 -->
<!-- 2026-12-25 仓库瘦身（用户：「重新梳理整个项目，没用的东西全部删除」）：删 ①engine 一次性迁移脚本 10 个（copy / copy-batch / finish-copy / pull-layers / fix-imports + 5 个 fix-test-*：依赖被 gitignore 的 vendor/，克隆后根本跑不起来）②engine 上游测试 681 个文件 / 11.15 MB（166 个 tests 目录：engine/package.json 无 scripts、engine 根无测试 runner、engine/*/lib 是 gitignored 的构建产物、无人引用 engine/test-support-*、engine/src 无一行 import 自 tests/；engine 自己的两层验证——冒烟与全量导出面——保留，test-support-* 也保留）③docs/archive/ 归档 3 份 / 838 KB（只记录已发生的事）④docs/SELLING.md（标题就写着「别发给客户」的商务手册）⑤已落地的 docs/PLAN-ORCA-ALIGN.md 与 docs/PLAN-OUTPUT-V3.md ⑥ui-react/.tmp-panel-test.mjs 临时文件。追踪文件 2960 → 1994。server.ts 11,651 行；CSS 28,794 行；!important 3,249；用例 164。 -->
