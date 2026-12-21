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
| 6 | 团队工具 2 套且漂移 | ✅ | 只剩 `own/teamTools.ts`，补齐到 **23 个工具**（2026-11-26 加 `recruit_agent` → 24；2026-11-29 加 Uiverse 搜索/读取 → 26；2026-12-18 加 DawnUI 搜索/读取 → **28**）；`mcp-delegate.mjs`(826 行) 删除。**2026-11-25 又发现 MCP 协议本身也写了两遍**（`own/mcpClient.ts` vs `server.ts` 内联 150 行），已合并成一份 |
| 7a | 记忆 2 套 | ✅ | 只剩 `memory_pool`；`agent_memory` / `memoryfeed` 删除，设置页「长期记忆」改读写记忆池 |
| 7b | 身份 4 处 | ✅ | **2026-11-25 删除**：`identity-panel.jsx`(561 行) + `identity_docs/chunks` + `workspace_identities` + 9 个 RPC（identityCards / saveCard / deleteCard / refreshCard / syncFromDesktop + 知识库 kdocs / kDelete / kClear / kIngest）全下线。删前导出 4 张卡 / 6 行工作区身份到 `Release/data/identity-backup-2026-11-25T07-19-48.json`。**核对代码后更正**：面板入口 11-09 就关了，`refreshCard` 写的本来就是 settings，不是 0 行表 |
| 8 | 前端 5 个看板 + 25,354 行 CSS | 🟡 | 数据层已统一（`flowEvents.js` 交接聚合、`lib/tickets.js` 流转表）；CSS **25,355 → 22,506**（含 UI 设计提案与画布；死规则、整条重复、重复声明、被覆盖声明、空规则都已清），并由 `verify-css-integrity.mjs` 与 `verify-css-dead-rules.mjs` 守着。**"视图 5 → 3"经核对没有可删的重复入口**：`TicketBoard` 早在死组件清理时就删了，工单现在只在 MemberBoard 卡片 + 详情弹窗出现；FlowBoard 剩 5 个 tab（看板/动态/任务图/运行/验收）。另外审计说的"291 个 class 在 2 个以上文件重复定义"**口径有误导**：实测 274 个是"同名 class 出现在多个文件"（`.on`/`.mini`/`.chip` 这类修饰类本就该各自定义），按"同选择器 + 同声明"的真重复只有 **1 处**（`.pick-card`），已删 |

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
| `server.ts` 14,347 行 | 🟡 | **11,578 行**；`runMode` 从 2,559 → **2,337**（故障转移 144 行移到 `core/failover.ts`，配 15 条单测） |
| `runMode` 一个函数 2,559 行 | 🟡 | 2,337 行（故障转移已搬出，其余按 D12 留在原地） |
| 87 个 `AT_*` | 🟡 | **56 个**（不含 probe），全部在 [RUNTIME.md](RUNTIME.md) 的自动总表里；回退通道相关的 20+ 个已退役。**2026-11-25 又发现 `AT_STALL_SDK_MS` / `AT_STALL_HEADLESS_MS` / `AT_STALL_INPROC_MS` 是死开关** —— 三个旧通道的卡死阈值还留着查表逻辑，而 DSH 传的通道名不在表里，实际一直落在兜底值上；已合并成一个 `AT_STALL_MS`（默认 120s）并补测试 |
| 231 处 `??` 乱码注释 | ✅ | 实测 **138 行**（审计数偏高）。2026-11-25 全部修完：`??` 当通配符去 git HEAD 找唯一匹配，136 行自动还原、2 行手写；搬进 `rpc/*` 的 12 行也一并还原。新增 `verify-no-mojibake.mjs` 守卫（扫 232 个文件） |
| 3 份 UI 构建产物 | ✅ | `Release/ui` 删除；剩 `ui-react/dist`（构建输出）+ `electron/ui`（运行目录），两份的 assets 由 `verify-ui-sync` 对账，不会再"手工同步忘了" |
| 测试脚本三套 | 🟡 | 一个入口 `verify-all.mjs`：**后端 95 + 前端 16 = 111 用例**，全部走共享假网关；`probe/*.ts` **19 个**（全部在守卫覆盖内），并补了 [probe/README.md](../backend-ts/probe/README.md) 说明用途；`.run` 已清 1,425 个临时文件（见磁盘行） |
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

1. **`!important` 3,109 个**：要不要继续降？跨选择器的竞争只能人工判断，`@layer` 必须等它降下来。

> `decision_gates` 那条已经自己解决了：审计说它"0 行、平时不用"，查下来是**根本没有创建入口**，
> 于 2026-11-25 整链路删除（表 / 3 个 RPC / 运行面板一块 UI / 6 条 CSS）。

## 没做完但已知怎么做的

- `runMode` 继续拆（2,337 行；`handlers` 已从 3,487 行拆到 **1,805 行 / 76 个内联成员**，
  另有 **20 个 `rpc/*` 模块**在展开 —— 按 D12 的判据，剩下的已进入收益递减区间）；
- `.run` 工具链（~15GB）：脚本已就绪（`.run/cleanup.ps1 -IncludeCaches`），删不删你定。

<!-- 2026-12-05 实测：server.ts 11,220 行；CSS 24,818 行；!important 3,372。 -->

<!-- 2026-12-05 最终：server.ts 11,222 行；CSS 24,826 行；!important 3,372。 -->

<!-- 2026-12-05 交付：server.ts 11,222 行；CSS 24,824 行；!important 3,372。 -->

<!-- 2026-12-05 计划流式：server.ts 11,236 行；CSS 24,821 行；!important 3,372。 -->

<!-- 2026-12-05 计划预检最小修正：server.ts 11,237 行；CSS 24,821 行；!important 3,372。 -->

<!-- 2026-12-05 计划卡非接管：server.ts 11,237 行；CSS 24,897 行；!important 3,372。 -->

<!-- 2026-12-05 规划思维链上屏：server.ts 11,242 行；CSS 24,897 行；!important 3,372。 -->

<!-- 2026-12-05 真流式：server.ts 11,243 行；CSS 24,897 行；!important 3,372。 -->

<!-- 2026-12-06 规划只读工具：server.ts 11,246 行；CSS 24,821 行；!important 3,372。 -->

<!-- 2026-12-06 成员 CLI 自动保存：server.ts 11,305 行；CSS 24,821 行；!important 3,372。 -->

<!-- 2026-12-06 Prism 试管/颜色桥：server.ts 11,305 行；CSS 24,748 行；!important 3,372；用例 141。 -->

<!-- 2026-12-06 CLI-first 落地 + 回归转绿：server.ts 11,555 行；CSS 24,879 行；!important 3,375；用例 141。 -->

<!-- 2026-12-08 全局外观重做（新增 ui-react/src/app-skin.css：画布灰 + 悬浮卡片阴影档位，浅色/深色各一套令牌，逐面覆盖外壳/侧栏/聊天/输入框/弹层/弹窗/文件工作台/设计工作台/运行面板，不动几何；取代同日早先的 app-flat.css 扁平方案；工作流程面板先按 Orca 重做）：server.ts 11,555 行；CSS 26,153 行；!important 3,118。同日页签收敛：删「运行」页签（模态运行面板已存在）、「轨迹」搬进聊天区抽屉，工作流程只剩 看板 / 任务图 / 验收；浏览器实测后补了抽屉的整窗规则退让（position/inset/网格/底色）与轨迹面板的深色令牌映射，并把弹窗遮罩抬到聊天头之上。同日侧栏工作区列表重做：会话块改为紧跟它所属的团队行（原来固定排在所有团队行下面，层级是错的）、工作区头加展开箭头、团队行用首字母方片代替「团队」二字、新会话改成等高幽灵行。同日侧栏工作区列表改成扁平行（去掉卡片底色 / 圆角 / 阴影与卡片上的悬停霓虹光晕），悬停时在列表右侧浮一张小卡显示完整标题、所属工作区或路径与时间；输入框上方新增团队栏（团队名 + 成员头像 + 「＋ 添加团队」，复用现有加入团队弹窗）。 -->

<!-- 2026-12-08 AI 输出内容新方案（多 agent 轮次）：`output-model.js` 纯计算层 + `components/output/` 四组件 + `output.css`；`chatSnapshot.js` 新增 `round` 节点（只多 agent 轮次启用，单 agent 零回归）；后端 3 处协同 step 补结构化字段：server.ts 11,576 行；CSS 27,054 行；!important 3,084。 -->

<!-- 2026-12-08 多 agent 轮次卡重排：轮次头拆成「目标整句 + 状态药丸 + 结果拆分 + 参与人花名册」，任务卡头拆两行（角色 / 工单号 / 状态药丸 / 产物·步骤·耗时，标题整句换行），阻塞原因改用「#工单号 标题」，验收命令进内层块，协同轨默认展开，三段条加占用率；`output.css` 删掉被 qoder-skin 覆盖的死配色并掐掉全局 `button::after` 呼吸光晕：server.ts 11,576 行；CSS 27,869 行；!important 3,109；用例 150。 -->

<!-- 2026-12-08 聊天过程行卡片化：成员实时输出（`worker-streams`）、工具行（`.dsh-tool`）、运行行（`.dsh-running`）、整轮折叠行（`.dsh-turn-process`）统一成任务卡那套「外框 + 圆角 + 轻阴影」；工具行加状态药丸（进行中 / 成功 / 失败），成员卡加角色徽章；配色全部改走 `--ou-*` 令牌并删掉 styles.css / qoder-skin.css 里对应的死值与深色覆盖；掐掉全局 `button::after` 呼吸光晕，并用 `!important` 顶回 `.thread-body > :last-child` 压掉的卡片底内边距：server.ts 11,576 行；CSS 27,869 行；!important 3,109；用例 150。 -->

<!-- 2026-12-08 思考行 / 提问行也卡片化：`.dsh-reasoning` 与 `.dsh-question` 改成与工具行同一套「外框 + 圆角 + 轻阴影」，行内「图标 · 标题 · 摘要 · 成员」，展开内容是内层块（上限 220px）；思考行去掉收起态的 `contain: size` 固定行高与展开态 sticky 头，提问行补 `dsh-question__row/__leading/__title` 钩子，两类都掐掉全局光晕并顶回被压掉的底内边距：server.ts 11,576 行；CSS 27,869 行；!important 3,109；用例 150。 -->

<!-- 2026-12-08 思考行 / 提问行标题与摘要之间补 6px 间距（两者都没有状态药丸的左右内边距，会贴在一起）：server.ts 11,576 行；CSS 27,869 行；!important 3,109；用例 150。 -->

<!-- 2026-12-17 团队实时改版为「执行台账」：面板 = 每人一行（符号 / 成员 / 动作 / 用时，列对齐 + 发丝线分隔）+ 本轮流水（等宽日志带，取 thread.steps 最近 20 条、自动贴底）；去掉头像、chip、圆角卡片、彩色圆点与脉冲动画，状态改单字符符号 ▸ / ! / ✓ / ·，文案去拟人化（「正在干活」→「在跑」、「空闲」→「—」），私聊改成行 hover 浮出的文字链接，点行展开本轮输出；`team-live.css` 整份重写、`verify-team-live-panel.mjs` 判据同步：server.ts 11,576 行；CSS 27,982 行；!important 3,107；用例 149。 -->

<!-- 2026-12-17 团队实时改版为 Orca 视觉语言（用户否掉「执行台账」之后）：成员行 / 分节标题 / 流水行直接复用 flow-board.css 的 .wb-*（扁平、两行密集行、状态色点是行里唯一的颜色、选中行是圆角底色），--wb-* 令牌的作用域扩到 .pane-live（不复制数值）；成员行 = 状态点 + 名字 · 角色 + 用时 ／ 当前动作 + 状态词，点行就地展开本轮输出与最近动作；本轮流水改成 Orca 列表行（色点 + 谁 + 右对齐时间 + 一行标题），超过 20 条给一行说明；两个分节都带折叠箭头；去掉符号列、块状光标、等宽日志带、头像与脉冲动画，私聊改回行 hover 浮出的图标钮；team-live.css 整份重写（CSS 净减 189 行）、verify-team-live-panel.mjs 判据整份重写：server.ts 11,576 行；CSS 27,793 行；!important 3,107；用例 149。 -->
<!-- 2026-12-17 团队实时卡片改成「让位」（先试过绝对定位浮在聊天上面，实测会盖住输入框右端和发送按钮）：.team-rail 改回行内占位 —— flex: none + 固定 320px + 上下右各留 10px，自己在 .stage-main 这一行里占位，聊天列（.stage-chat）自动让出这段宽度，消息和输入框（含发送按钮）都不再被盖住；卡片外观不变（描边 + 圆角 10px + --fx-shadow-lg + --fx-card 底色）；配套：卡片在场时聊天列至少 360px（.stage-main min-width 690px），窗口不够宽时右侧面板 flex-shrink 收一点，只在 ≥1201（卡片真会显示的区间）生效，宽窗口不触发；窗口 ≤1080 整张收掉，右侧面板开着时 ≤1200 整张收掉；verify-team-live-panel.mjs 判据同步（绝对定位 → 行内占位 / 不盖住聊天 / 聊天列底线 / 两条收掉规则）：server.ts 11,576 行；CSS 27,815 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「本轮流水」改成「成员产物」，并去掉面板里所有分隔条：产物 = 写类工具写出的文件 + 成员名下工单声明的交付物 / touchPaths（按路径去重），按成员分组（组头 = 成员名 + 文件数），文件行把目录让给省略号、文件名始终完整；写类工具的判定复用 lib/output-model.js 的 filesOfStep（顺带导出 filesOfStep / arrOf），不另抄一份；分隔条：头部下沿、展开区上沿、产物区上沿全部去掉，组与组之间只留空隙；verify-team-live-panel.mjs 判据同步（流水段 → 产物段 + 不画分隔条 + 旧结构删干净）：server.ts 11,576 行；CSS 27,861 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时下半截从「成员产物」改成「交付物总结」，并加一节进度：交付物不再按成员分组列文件，而是一条任务一行「做了什么」的总结（句子 = 工单标题），它的文件合进这一行、点开才列（展开区头写文件数 + 负责人），展开后整句换行放出来（原生 title 提示被 main.jsx 全局挪成 data-title，悬停看不全）；没归到任何任务的改动合成一行「其他改动」兜底；总结行 = 单色文档图标 + 单行省略。进度 = 一节清单（照 agent 自己的进度清单）：本轮任务一行一条，已完成画实心勾、其余画空心圆并在行尾写状态词（进行中 / 待验收 / 未完成 / 被阻塞 / 已换人），口径来自 lib/output-model.js 的 buildRound；头部不再画进度条，也不再放「N/M 在跑」胶囊；分节箭头改到最右。verify-team-live-panel.mjs 判据同步（进度清单 / 交付物总结 / 旧成员分组结构与样式删干净）：server.ts 11,576 行；CSS 27,942 行；!important 3,109；用例 149。 -->
<!-- 2026-12-17 团队实时卡片高度改成跟着内容走：.team-rail 加 align-self: flex-start + max-height: calc(100% - 20px)（内容少就矮，内容多到顶也停在行高以内），.tl-prod 从 flex: 1 1 0 / min-height 96px 改成 flex: 0 1 auto / min-height 0（不再把卡片撑满），各分节自己的 .wb-list 继续滚动；verify-team-live-panel.mjs 判据同步（卡片高度随内容 / 交付物区不撑满）：server.ts 11,576 行；CSS 27,945 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时的工具钮从实时卡头部搬到聊天卡右上角：面板头部只剩「实时」两个字（.pane-live-tool 的结构与样式一起删掉），按钮和「文件 / 浏览器 / 终端 / 任务视图」菜单改由 main.jsx 在 .stage-chat 里渲染（.chat-pane-tool，position: absolute 贴聊天卡右上角，颜色走 --fx-* 令牌）；实时卡整体下移一点（.team-rail 的 margin 从 10px 10px 10px 0 改成 24px 10px 10px 0，max-height 同步从 calc(100% - 20px) 改成 calc(100% - 34px)）；窗口太窄或右侧面板开着放不下三栏时，工具钮跟着实时卡一起收掉；verify-team-live-panel.mjs 判据同步（实时卡头部不再有工具钮 / 聊天卡右上角渲染工具钮 / 工具钮跟着实时卡收掉）：server.ts 11,576 行；CSS 27,979 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 团队实时卡改小并做成悬浮卡片：宽度 320 → 280，.team-rail 的 margin 改成上 24 / 其余三边各 20px（给均匀阴影留出扩散空间），max-height 同步改成 calc(100% - 44px)；阴影从 --fx-shadow-lg（带下坠偏移）换成两层 0 偏移的 0 0 14px / 0 0 32px，四周均匀发散；鼠标放上去整张卡上浮 2px、阴影加深（transition: transform / box-shadow 180ms），系统开了「减少动态效果」时不做位移；面板里的 Orca 行跟着收紧一档（.pane-live 字号 12.5 → 12、行高 1.45 → 1.35，头部 30 → 26，成员行 / 分节 / 进度行 / 总结行内边距各收 2px 左右，只调内边距与行高、不动行结构）；聊天列底线从 690 改成 680（卡片 280 + 左右边距 40 + 聊天 360）；verify-team-live-panel.mjs 判据同步（宽度 / 边距 / 均匀阴影 / 悬停上浮 / 行收紧）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->
<!-- 2026-12-18 本轮没有任务 / 没有交付物时，进度与交付物两节整节不出现（原来各留一行空态文案「本轮还没有任务」「本轮还没有交付物」）：.tl-prog 只在 round.tasks 非空时渲染，.tl-prod 只在 summaries 非空时渲染，两条空态文案连结构一起删掉；成员区的「这个团队还没有成员」保留；verify-team-live-panel.mjs 判据同步（两节整节不出现 / 空态文案删干净）：server.ts 11,576 行；CSS 27,998 行；!important 3,109；用例 149。 -->

<!-- 2026-12-18 UI 组件参考源扩到两个（Uiverse / DawnUI 全量 205）：共用适配度画像 `capability/componentFit.ts`，DawnUI 能力模块 `capability/dawnui.ts` + `rpc/dawnui.ts`，快照落 `backend-ts/data/dawnui/`（8 合集 + lib + LICENSE，固定 commit `adbee904`，用 `vm` 跑作者注册表取真实元数据）；设置页改双来源 + 许可提示条 + 适配度徽标，预览 iframe 用 `sandbox="allow-scripts"` + 严格 CSP；团队工具加 `dawnui_search` / `dawnui_get`（共 28 个），工具描述与成员提示词写明 **PolyForm Noncommercial 1.0.0 仅非商用**，商业交付须先取得作者许可：server.ts 11,578 行；CSS 27,945 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 团队实时的工具钮从聊天卡右上角搬到窗口标题栏右侧（窗口控制键左边、和「团队」同一排）：按钮和「文件 / 浏览器 / 终端 / 任务视图」菜单改由 main.jsx 在 .win-ctrl 里渲染（.bar-pane-tool，30×30 + 8px 圆角 + 透明底，颜色走标题栏的 --subtle / --accent-soft），菜单弹层 .pane-tools-pop 不变（仍挂 document.body）；聊天卡右上角那个 .chat-pane-tool 的结构与样式连同两条「跟着实时卡一起收掉」的媒体查询一起删掉，标题栏常驻；图标换成 2×2 方格，避免和标题栏左侧的侧栏开关撞脸；verify-team-live-panel.mjs 判据同步（标题栏右侧渲染工具钮 / 聊天卡上不再有工具钮 / 标题栏口径样式 / 标题栏常驻）：server.ts 11,578 行；CSS 27,929 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 多 agent 轮次卡改成悬浮卡并收窄：整块（头 + 花名册 + 任务卡 + 并发条 + 协同轨）限宽 680px 左对齐（.ou-round 加 max-width: 680px，卡片间距 8px → 14px 给阴影留出扩散空隙）；每张任务卡从「只有 1px 描边的平块」改成悬浮卡（--ou-radius 8px → 10px，加两层 0 偏移的均匀阴影 --ou-shadow，鼠标放上去只加深成 --ou-shadow-hover、不做位移，transition 只过渡 box-shadow）；阴影令牌按 output.css 的规矩放进 qoder-skin.css 的 body / body[data-ds-dark-theme] 两套（深色用更黑的值）；实测轮次块 680px、卡片 10px 圆角、悬停阴影加深且 transform 为 none、深色下令牌换成 rgba(0,0,0,…)：server.ts 11,578 行；CSS 27,944 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 执行过程流水整合：过程块整块按工具种类各合一行（合并行放在该种类首次出现的位置，组名写「种类 N 次」，多 agent 时追加成员名）；失败 / 正在跑的行不并进摘要、留在原位单独一行；只有一步的种类不套合并行；思考组合并行带最后一条的首句；成功行不再写「已运行」；CLI 步骤的「CLI · 」前缀剥掉、工具名走 constants.js 的 TOOL_LABEL，标题仍是原始工具名或同组混了两种标题时组名退回种类名词；合并行点开还是原来的逐行明细，什么都不丢。只改前端投影与行组件，不动 server.ts：server.ts 11,578 行；CSS 27,957 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 团队实时面板改成真实时：成员状态改由 live 步骤流判定（`ok === null` 就是还在跑，40ms 一帧），不再等 1.2 秒一次的巡检快照；在跑 / 阻塞的秒表都自己走（阻塞从"被判阻塞"起算，不再显示上一步的耗时）；完成态不把 DSH 的思考正文当动作行；进度区状态词按状态上色 + 写负责人 + 分节带"已交活 / 总任务"计数；交付物行尾直接写文件数；`steps` 流改成按稳定 key 合并（`lib/liveStreams.js` 新增 `stepKey`），不再整体替换 steps（进度清单不会再突然少掉老任务）；verify-team-live-panel.mjs 补 6 条实时回归：server.ts 11,578 行；CSS 27,934 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 多 agent 轮次块的任务从「悬浮卡」改成「扁平一行」：去掉描边 / 圆角 / 底色 / 阴影，任务之间只留 1px 分隔线；头压成一行（头像 · 名字 · 角色 · #工单号 · 状态 · 标题单行省略、悬停看全 · 产物/步/耗时 · 箭头）；产物清单从一行一个改成横排一行；验收行去掉内层框；块间距 14px → 10px。结构上删掉 ou-card__main / ou-card__row 两层包裹，样式同步删掉。--ou-shadow / --ou-shadow-hover 两个令牌随之不再被引用，先留在 qoder-skin.css 未删。实测单任务行高 47–67px（头行 28px），5 个任务的轮次块整块 641px、宽 680px，控制台 0 警告：server.ts 11,578 行；CSS 27,970 行；!important 3,103；用例 150。 -->
<!-- 2026-12-19 工具入口按参考图重做：工具钮从窗口标题栏搬回聊天卡片右上角（窗口控制键下方，标题栏不再有 .bar-pane-tool）；点开不再是下拉菜单，而是右侧一整页，文件 / 浏览器 / 终端 / 任务视图在页顶做页签（.pane-tabs / .pane-tab）；终端从「文件区下方的 dock」升格成整页页签（stagePane === "terminal" + DockTerminal fill），文件页里的 dock 终端按钮保持原样。同轮补外部编辑器选择器，走 Electron 主进程 IPC：electron/editors.js（白名单 + 登记表，只认绝对路径 .exe、不查 PATH、不走 shell）、main.js 的 editor:list / editor:open / editor:choose、preload 桥；用户挑的 .exe 记在主进程 userData/editors.json，渲染进程只拿得到 id；新增 electron/verify-editors.mjs（11 条判据）与 ui-react/src/components/editor-picker.jsx（.ed-pick 胶囊 + .ed-menu）；verify-team-live-panel.mjs 判据改写成聊天卡口径。浏览器实测：工具簇在聊天卡右上角、四个页签齐全、终端整页铺满、编辑器下拉可选并能打开工作区根目录、控制台 0 警告：server.ts 11,578 行；CSS 27,934 行；!important 3,103；用例 150。 -->
<!-- 2026-12-21 团队栏改造 + 文档数字守卫改严：输入框正上方新增一行「团队名 + 头像胶囊 + ＋ 图标钮」（.team-bar / .team-bar-lead / .team-bar-name / .team-bar-avas / .team-bar-ava / .team-bar-more / .team-bar-add）；原来输入框内下排那个 999px 圆角胶囊按钮（.team-chip）连结构带样式一起删掉，composer 的 teamBtn 属性也删了。名字和头像胶囊点开还是原来那个团队弹层（成员 / 模式 / 自检 / 轨迹 / 清空），＋ 图标钮单独走「添加团队」入口（有工作区走 pickGroup，没有就开团队面板）；新增 ui-react/verify-team-bar.mjs（31 条：结构 / 三件套 / 头像最多 3 个加 "+N" / ＋ 钮接线 / 老结构删干净 / 弹层仍开得起来 / 样式走令牌且不再是 999px 胶囊）。同轮 verify-docs-facts.mjs 判据改严：原来只做整篇子串包含（表格行写旧值、记录行写新值也照样放行），现在按每份文档选权威行 —— 有表格行就看那一行（CSS 行必须恰好一个加粗的「**N 行**」且等于实测，server.ts 行必须含实测值），没有表格行的看最后一条记录行；改严后当场抓出四份文档的 server.ts 表格行还写着 10,795 行（实测 11,578），已一并改正。verify-docs-links.mjs 补扫 electron/ 目录（否则真实存在的 electron/verify-editors.mjs 被误报成幽灵脚本），并修好那条一直没匹配上的「N 道防线」正则；HANDOFF 防线表补 verify-editors.mjs / verify-team-bar.mjs 两行（21 → 23 道）。浏览器实测：团队栏与输入框同宽 717px、贴在输入框正上方、3 个头像加 "+1"、点名字弹层出「自检 / 工作 / 轨迹 / 清空 / ＋ 添加团队」、点 ＋ 打开「选择要放进这个工作区的团队」面板、控制台 0 警告：server.ts 11,578 行；CSS 27,955 行；!important 3,103；用例 151。 -->
<!-- 2026-12-21 团队实时面板的第二节从「交付物」改名为「产出」：进度与产出两节都按任务列一遍，标题重样会让人以为看重了（用户定的是保持两节、只把标题分开，不合并）；team-live-panel.jsx 的分节标题、aria-label（收起产出 / 展开产出）与注释同步，team-live.css 头部注释同步；verify-team-live-panel.mjs 判据同步并补 3 条（分节标题依次是 成员 / 进度 / 产出、三个标题互不重样、标题里不再出现「交付物」）。浏览器实测实时面板三节标题为 成员 4 / 进度 0/5 / 产出 14 个文件，控制台 0 警告：server.ts 11,578 行；CSS 27,955 行；!important 3,103；用例 151。 -->
