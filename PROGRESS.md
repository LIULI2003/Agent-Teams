# Agent Teams 变更日志

> **最新在上**。每条记录写三件事：做了什么、为什么、怎么验证的。
> 只想看"现在什么状态"→ [docs/HANDOFF.md](docs/HANDOFF.md)；
> 想知道"某件事为什么没做"→ [docs/DECISIONS.md](docs/DECISIONS.md)；
> 想知道"代码在哪"→ [ARCHITECTURE.md](ARCHITECTURE.md)。

## 索引（按主题找线索）

> 每轮都在最上面，按时间倒序。这里给的是**主题线索** —— 想改某块时，从这里找到相关的那几轮。

- **通道收敛**：只留 DSH / 删 3 条回退通道 / 规划轮改 plan mode
- **计划审批**：审批合流 → 只剩 DSH plan review；后面还有两轮清残留死 UI
- **数据与事件**：工单事件并入 run_events、记忆合一、删项目模式、删决策闸门
- **后端结构**：从 handlers 拆出 18 个 `rpc/*` 模块（每轮一个域，见各"…面搬出 handlers"）
- **前端**：交接聚合收进 flowEvents、工单流转表合一、CSS 三轮瘦身、删死组件与死资产
- **测试体系**：统一 runner + 共享假网关 → 之后每轮都在补"结构防线"（共 16 道）
- **文档体系**：文档收敛 → 重写 ARCHITECTURE → 数字/链接守卫 → 交接说明 → 决策者摘要
- **事故与教训**：跨行正则吃文件、给常量赋值、自引用 handlers、乱码注释、空库静默降级
- **测量口径**：审计里几个数字其实口径不对（"291 个重复 class"、"backend-ts 总行数"），已在对应轮次更正

---

## Release 瘦身：旧 C# 产物与重复 DSH 副本清掉（2026-11-26）

接着上一轮"项目骨架"：顶层之外，`Release/`（3.34GB）和 `vendor/`（3.20GB）里还留着两份历史包袱。
先逐项核对引用，再删：

- **`vendor/deepseek-harness` 删除**（2.56GB / 141,745 文件）：DECISIONS D5 的待拍板项。删前
  `verify-vendor-assets` 明确"代码 0 引用，删它的前提成立"，打包也不拷它（`package-portable.mjs` 只拷
  `vendor/node`）。删除遇到 260 字符长路径（pnpm 的 `.pnpm/...`），`rd /s` 删不干净，最后用
  `\\?\` 前缀的 .NET `Directory.Delete` 收尾。
- **`Release/dsh-runtime` 瘦身**（1.56GB → 13MB）：核对全部引用，只有 `capability/providers.ts` 读
  `node_modules/@earendil-works/pi-ai/dist/providers/data`（0.94MB）—— DSH 引擎本身由 `own/dshRuntime.ts`
  从 `engine/` import。保留 pi-ai 包、删其余 14 万文件；`providerCatalog()` 改前改后都是 **34 家厂商**。
- **`Release/` 旧 C# 产物清理**：根目录 38 个文件（`AgentTeams-latest.exe` 172MB、`AgentTeams-serve.exe`
  85MB、dll/pdb/deps）+ 12 个语言目录 + `cs/` + `runtimes/` + `webview2-data/` + 旧 `README.txt` /
  `更新到最新版.cmd`（引用已删的 `AgentTeams/bin/...`）+ `Release/dist` 里 2026-10-23 的旧安装包
  `AgentTeams-Setup-9.80.exe`（52MB）。保留 `LICENSE.txt`（安装器 EULA）、
  `data/`、`data-backups/`、`claw/`、`workspace/`。`Release/docs` 的 5 张截图并入
  `screenshots/release-docs/`。
- **文档同步**：DECISIONS 新增 D18、D5 改为"已删"；DEBT D-7 标记完成；ROADMAP ④、HANDOFF §六、
  AUDIT-STATUS、SUMMARY 的"还等你拍板 2 件"统一改成 1 件（只剩 `!important`）。
- **踩坑与修复（重要）**：删完 vendor 2.56GB 后 14 个 DSH 用例红 —— `engine/node_modules` 里 33 个
  pnpm junction 指向 vendor 的 `.pnpm` 目录（源码 grep 看不见这种依赖）。用 npm 同版本重装第三方包、
  6 个 workspace 包改指 `engine/*`、8 个零引用 client 包去掉死链；`verify-vendor-assets` 新增
  "engine/node_modules 链接目标必须存在"检查；`verify-markdown-parity` 的上游源码也随 vendor 消失，
  改成钉住两个 sha256。

验证：`node backend-ts/verify-all.mjs` **68 通过 / 0 失败 / 0 跳过**（全量，含两个真后端 e2e）；
`--fast` 仍 66/66；`verify-vendor-assets` 通过并显示"vendor/deepseek-harness 已不存在（已删）"；
`providerCatalog()` 34 家不变；`Release/data/agentteams.db` 与 `Release/dsh-runtime/.../pi-ai` 路径均在。
尺寸：`Release` 3344 → 1443MB、`vendor` 3202 → 642MB，磁盘实测多出 1.2GB（其余是 pnpm 硬链接）。

---

## 项目骨架收敛：顶层 27 项 → 21 项（2026-11-26）

用户要求"整理项目骨架 / 项目目录，该删的删、该合并的合并"。先按"零引用 + 守卫可验"核对，再动手：

- **删**：`backend/`（9 份 claw-code 文档 —— Rust 引擎 11-24 已删，全仓库 0 引用）、
  `rules/`（别的项目 SpringBoot/Vue 的 4 份角色提示词，0 引用）；
- **合并**：`shots/`（16 个被跟踪的截图）并入 `screenshots/`（本地证据目录，已忽略）；
  `third_party/`（claw-code 源码 554MB）并入 `vendor/claw-code-source/`，第三方面只留一个区；
- **产物出库**：`安装包/` 里 78MB 便携版 zip `git rm --cached` 并加进 `.gitignore`
  —— `.git` 91MB 基本就是它，以后 clone 不再拖这个大包；本地文件没动；
- **收脚本**：根上三个启动脚本进 `scripts/`，只留 `启动应用.cmd`；热部署改走 `vendor/node`，
  不再写死 `C:\Users\LIU\...`；`启动应用.cmd` 删掉指向已不存在的 `Release\AgentTeams.exe` 的浏览器兜底；
- **修配置**：`.vscode/tasks.json` / `launch.json` 原来指向已删除的 `AgentTeams.csproj`（.NET），
  改成本项目的启动 / 构建 / 验证任务；补根 `README.md` 当骨架入口（`verify-docs-links` 的 ACTIVE 里
  早就登记了它，文件却一直不存在）；
- **清本地副本**：`refs/`（4 份 DSH 上游副本 202MB）、`backups/`（11-07 的 8 个 zip）、`.claw/`（10-28 会话残留）
  删除；上游仍留 `vendor/deepseek-harness` 一份，按 D5 等拍板。

验证：`node backend-ts/verify-all.mjs --fast` **66 通过 / 0 失败 / 2 跳过**（与改动前一致）；
`verify-docs-links` / `verify-docs-facts` / `verify-imports` / `verify-vendor-assets` 全绿；
顶层条目 27 → 21（目录 22 → 15）。

---

## 负责人自己选人 + 角色身份贯穿（2026-11-26）

用户问「负责人按项目拉人实现了吗、UI 要不要变、怎么保证成员牢记身份」。核对后：拉人机制 2026-11-22 已有，
但负责人只看得到名字、拉进来的人 `role` 为空、身份只有一行且常是「成员」，UI 也看不到角色。这轮补齐：

- **计划**：任务表新增「角色」列（`-` 表示保留原角色）；批准后把角色写进 `group_agents.role`，
  新拉的人当场带角色入队；规划输入多了 `roles`（现有成员角色）和 `outside`（可拉的人 + 模型名）。
- **身份**：每次成员调用最前面注入身份块（角色 + 团队名册 + "跨任务不变"）；`AGENTS.md` 名册显示角色，
  不再输出过期的「未绑定身份卡」。
- **UI**：成员卡显示角色 chip；会话设置新增「成员角色」编辑（复用 `saveTeam` 的 roles 入口）；
  计划评审卡提示角色会写进档案、外部成员会自动入队。
- **建团队（同日补）**：可以只指定一个负责人 —— `createTeam` 默认 `mode='Work'`（以前落到 Parallel，
  团队根本不走规划）；负责人没填标签时自动补「负责人」；建团队面板新增「组队方式」二选一；
  测试员不再要求创建时指定，负责人拉进来的人只要角色含「测试」就会被测试关卡认出来。
- **修掉一个真 bug（拉人从没生效）**：`planTasks` 的 resolver 只认本轮成员，负责人把组外 AI 写进
  「负责人」列时会被判 unmatched 直接丢掉，后面的 recruit 段永远等不到 missing。现在解析阶段
  用 `matchOutside` 保留组外名字，批准后再真的拉人；e2e 已断言"组外负责人被拉进团队 + 带角色"。
- **随时加人（同日补）**：新增 `recruit_agent` 团队工具 + `recruitMember` RPC + 会话设置「添加成员」。
  项目中途缺人不用等下一轮规划：成员拉人后可直接 `delegate_to_agent` 派活，用户也可以随时点「添加」。
  团队工具 23 → 24；e2e 断言 RPC 加人 + 角色落库。
- **老团队模式提示（同日补）**：新建团队默认 Work；老库如果是 Parallel 等模式，团队头部显示
  「切到工作模式」一键提示（不强制 —— 工作区团队也允许并行/串行/主持人）。
  真实库里 `Agent Project`（2026-11-11 建的，Parallel，0 轮 0 单）已手动改成 Work。
- **修掉"全员自称 deepseek"（同日补）**：聊天页签不注入团队身份，模型只看到 DSH system prompt
  里的 "DeepSeek Harness"，GLM/MiniMax/Qwen/Kimi 全答"deepseek 已就位"。现在每次调用注入
  「本会话名字 + 底层模型 + Harness 不是模型」；工作身份块也补了模型行。e2e 已断言。
- **小修直达（同日补）**：用户问"修一个小问题为何要写计划"。输入框新增「直接修」：跳过 plan mode，
  单任务交给负责人执行；交付门/测试关卡/整轮验证/收口照常，验收不降级。e2e 断言不弹计划评审卡、
  直接派活、命中 `fast-fix` 轨迹。
- **修掉巡检误报（同日补）**：等计划审批被 watchdog 当成"卡住"，2 分钟就中断重试，界面出现
  「卡住/卡死/开始」长条。现在 `pending_questions(kind=plan-review)` 未答复时豁免巡检，
  活动流显示「正在等待你批准计划」；巡检条只显示真卡住的成员、过滤 `start` 事件、改成紧凑宽度。
- **修掉"停了还弹批准框"（同日补）**：`exit_plan_mode` 的计划正文里有命令，被风险扫描误判成
  「高危操作」弹审批；停止也不清理 pending 审批。现在 `exit_plan_mode` 直接判 safe，
  停止会拒掉 pending 的 `destructive` 审批、取消计划卡，审批闸门看到停止立即退出。
- **协作效率 P0/P1/P2（同日）**：
  - P0：`直接修` 按堆栈文件路由 owner（`core/ownerRoute.ts` + 工单交付物索引），找不到才回退负责人；
    成功后跳过收口模型，直接返回 worker 结果 + `git diff`；显式验收命令直接执行，没命令时快速通道
    跳过"起服务探针"，整轮构建门照跑。
  - P1：`@成员` / 输入框「指派给」跳过负责人；计划里负责人自派 >1 个执行任务时聊天警告；
    计划策略新增"负责人默认不接执行任务"。
  - P2：一次贴多个错误按编号/分隔线拆成多张单，不同 owner 并行；每轮显示
    `规划/排队/模型累计/验证/收口/总` 六段耗时。
  - **报错自动直达**：短报错（含 `getKey/multiple keys/created_at` 这类后端线索）不再要求点按钮，
    自动走 `lane=auto`；按角色选后端/前端，没有角色或文件线索才回退负责人。
- **验证**：新增 `verify-team-identity.mjs`，扩 `verify-plan-markdown.mjs` / `verify-teams-rpc.mjs`；
  `verify-all` 68/68 全过（含两个真后端慢用例）；`npm run build:electron` + `verify-ui-sync` 通过。

---

## 身份库删除 + 聊天只读 + 脏数据清理（2026-11-25）

用户先授权「自己决定 A」（零风险清理），随后拍板 B 的四项：身份库删、看板去工单 tab、
沙箱暂缓、聊天只读。这一轮全部落地。

### A. 零风险清理（已执行）

1. **历史脏数据 209 行 / 8 类**（体检时记的是 211；差的 2 行是 1 条卡住委派 + 1 条过期审批，
   在体检后已被启动回收器正常收掉）：检查点 17 / run_events 113 / approvals 34 /
   board_events 29 / messages 7 / conv_sessions 4 / board_cursor 3 / group_agents 2。
   动前备份 `Release/data/agentteams.db.bak-2026-11-25T06-59-09`（0.91MB，quick_check 通过）。
   清理后 `probe/state-audit.ts` 全绿、再跑脚本 0 行、`quick_check=ok`、`foreign_key_check` 空。
2. **47900 孤儿后端**（PID 34020，11-24 从 `Temp\backend-ts-backup-031833` 启动）已停；
   真后端 **47822 / pid 50776** 没动，`/health` + 10 条只读 RPC 全过。
3. 顺手修 `probe/data-integrity.ts` 两条误报：`delegations.agent/parent` 存的是**成员名**
   不是 id（以前拿 parent 跟 delegations.id 比，对真实数据稳定误报）；`workspace_identities`
   检查随表删除。

### B. 四个产品决策

1. **身份库 → 删除**（不是修）。核对代码后更正原诊断：面板入口 11-09 已关；
   `refreshCard`/`syncFromDesktop` 写的本来就是 `settings.identity_cards`；真正死的是
   `identity_docs/chunks`（0 行）+ 知识库 RPC + 只写不读的 `workspace_identities`；28 条成员
   绑定的 role 全空，卡不参与任何 prompt。
   - 删 UI：`identity-panel.jsx`（561 行）+ 设置页 `false ?` 知识库块；删 RPC 9 个：
     identityCards / saveCard / deleteCard / refreshCard / syncFromDesktop / kdocs / kDelete /
     kClear / kIngest；删表 3 张：identity_docs / identity_chunks / workspace_identities；
   - 删前导出：4 张卡 + 6 行工作区身份 → `Release/data/identity-backup-2026-11-25T07-19-48.json`，
     库备份 `agentteams.db.bak-identity-2026-11-25T07-19-48`；库里 30 → 26 张表，
     `schema.sql` 已重导；
   - 连带：`loadCards`/`storeCards`/`identityOf`/`createTeam.cardId` 回退全删；
     CSS 删 97 条死规则 / 413 行；删掉只给面板用的 3 个 Electron IPC
     （fs:pickFile / fs:readText / skills:import）——`verify-electron-ipc` 抓到的级联。
2. **视图 5→3 → 核对后为空操作**：`TicketBoard` 早已当死组件删掉；工单只在 MemberBoard
   卡片 + 详情弹窗出现。FlowBoard 5 个 tab 未动。原来的 ROADMAP 方案基于过期代码，文档已更正。
3. **沙箱根按工作区 → 暂缓**（按 D14）。
4. **聊天页签只读 → 已做**：`send` 对**非 work 组**一律 `permission='read-only'`
   （不只 `chatOnly`，自动触发/外部脚本走 runMode 也写不了）；
   `thread` 对非 work 组返回 read-only，输入框权限标签改成静态「只读」。
   只读工具集保留 `read/glob/grep/web_fetch/todo_write/present/ask_user_question` ——
   第一版只留 read/glob/grep，e2e 抓到 `ask_user_question` 被一起摘掉（纯聊天不能提问是回归）。

### 验收

- `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**（含两个真后端慢用例；本轮全绿）；
- `verify-dsh-server-e2e.mjs`：15/15 —— 新增「聊天页签即使权限=workspace-write 也不写文件」
  「聊天页签没有 write 工具」，且 ask_user 场景仍通过；
- `verify-thread-rpc.mjs`：聊天组强制只读、工作组按会话设置；
- `verify-electron-ipc.mjs`：8 个通道三向对账通过；
- `npm run build:electron` 通过，`electron/ui` 已同步；
- `probe/state-audit.ts` 全绿；`probe/data-integrity.ts` 无孤儿。

### 改动文件

- 后端：`server.ts`、`rpc/thread.ts`、`rpc/teams.ts`、`rpc/team.ts`、`own/dshRuntime.ts`、
  `probe/data-integrity.ts`、`schema.sql`，以及 5 个 verify 脚本（thread / dsh-server-e2e /
  teams / purge-team / init-db）；
- 前端：`identity-panel.jsx`（删）、`main.jsx`、`settings-panel.jsx`、`styles.css`、`chat.css`；
- Electron：`main.js`、`preload.js`（删 3 个死 IPC）；
- 文档：SUMMARY / HANDOFF / AUDIT-STATUS / DEBT / DECISIONS（D15/D16）/ ROADMAP /
  DATA-DICTIONARY / README / ARCHITECTURE。

### 已知边界

- 聊天只读是产品取舍：聊天里不能写脚本，要切工作区；
- 老库里若有 `role=卡 id` 的团队，标签会显示成 id（真实库 0 条，数据已导出）；
- 运行中的应用仍是旧后端/旧 UI，**要重启才会用上新代码**；本次没替用户重启。

---

## 收尾体检：未跟踪文件 + 一个散落的探针（2026-11-25）

最后一轮做"工作区整洁"检查，没有新功能。

### 未跟踪文件 114 个，逐个核对

| 目录 | 数量 | 结论 |
|---|---:|---|
| `backend-ts/` | 97 | 全是这轮拆出来的模块（`rpc/*`、`core/*`、`own/*`）+ 新测试 + 探针 + `schema.sql` + 三个维护脚本 |
| `docs/` | 9 | 重写/新建的现役文档 |
| `ui-react/` | 8 | 新组件（`plan-approval-card`）+ 4 个前端守卫 + `plan-dsh.css` |

没有临时库、没有 `.bak`、没有 `.run` 残留。

### 抓到一个散落文件

`backend-ts/probe-dsh-real.mjs`（真网关冒烟，需要真 key）**散在 backend-ts 根目录**，
既不在 `probe/`，也不被 `verify-probes` 检查（那个守卫只看 `.ts`）。

处理：移到 `probe/dsh-real-gateway.ts`，改掉两处相对 import（`./core/` → `../core/`）。
**移完立刻被 `verify-imports` 抓住**（两条路径失效），证明这个守卫有用。

现在 probe **19 个**，全部在守卫覆盖内；`probe/README.md` 记了这次移动。

### 最终验收

```
node backend-ts/verify-all.mjs
通过 66 / 失败 0 / 跳过 0（共 66）
```

---

## 查事件保留期：不是 bug，但要留个入口（2026-11-25）

顺着"数据会一直涨"想到：`run_events` 是事实日志，写了不删 —— 会不会把库撑爆？

### 实测

| 项 | 值 |
|---|---|
| 总行数 | 474 |
| 库大小 | **0.91 MB** |
| 增长速率 | 约 30 行/天（11-21 那天 293 行，是跑了一轮大活） |
| 按时间清理的代码 | **没有** |

按这个速率十年约 10 万行 —— 现在完全不需要处理，但"没有保留期"这件事应该被记录，
否则下次有人看到库变大又要从头查一遍。

### 做法（不主动删数据）

1. **登记 DEBT D-17**，带明确触发条件：**库 > 50MB 或 `run_events` > 50k 行**；
2. 给 `cleanup-stale-state.mjs` 加 `--prune-events <天数>`（**默认不动**，只有显式传参才进任务列表）。

### 验证

```bash
$ node backend-ts/cleanup-stale-state.mjs                  # 默认：10 类 / 211 行（不碰事件）
$ node backend-ts/cleanup-stale-state.mjs --prune-events 5 # 多一类：运行事件删 5 天前（132 行）
$ node backend-ts/cleanup-stale-state.mjs --prune-events 90 # 无事可做（事件都在 90 天内）
```

参数生效、默认不误删、边界正确。

### 验收

全量 `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**。

---

## DECISIONS 编号守卫 + 把新决策摆到台面上（2026-11-25）

### 1. 给 DECISIONS 加编号检查

上一轮把 D14 加在 D13 前面时才发现顺序乱过。光重排不够 —— 下次有人插错还会乱。
`verify-docs-facts` 补四条断言：

- 每条都有编号；
- 编号不重复；
- 编号连续（1 到最大值）；
- **按编号倒序**排列。

### 2. "剩下几件事"从 4 变 6

前两轮的安全改动引出两个新产品决策，但三份文档还都写着"4 件事"。这个数字是**读者最先看到的**，
写错等于让人以为没有这两项。四份文档统一改成 6 件：

| 文档 | 位置 |
|---|---|
| `SUMMARY.md` | "一句话" + 第四节标题 + 新增 5/6 两行 |
| `HANDOFF.md` | "一句话" + 第六节标题 + 新增 5/6 两行 |
| `AUDIT-STATUS.md` | "需要你拍板的 6 件事" |
| `ROADMAP.md` | 新增第六节，写清两项的改法/代价/收益 |

新增两项（都源自"群聊里成员乱翻文件"）：

- **沙箱根按工作区**：现在传 `process.cwd()`（仓库根），越界只靠审批问一声；改完越界变"物理做不到"。
- **聊天页签只读**：纯聊天也能写文件（cwd 往上就是数据目录）；设只读更安全，但"帮我写个脚本"用不了。

### 验收

全量 `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**；文档链接 53 条 0 失效；
`verify-docs-facts` 新增四条断言全绿。

---

## 把这两轮的改动写成决策 D14 + 修 DECISIONS 顺序（2026-11-25）

### D14：审批要看工具目标路径

前两轮加的写/读路径判定，最容易在下次被人"重新论证"（"为什么要多问一句？是不是噪声？"）。
写进决策记录，含**它不做什么**：

> 真正的隔离要靠沙箱 `workspaceRoot`，而我们 boot 时传的是 `process.cwd()`（仓库根）。
> 改成 per-turn 根要重挂沙箱栈 —— **没做，等真需要物理隔离时再上**。
> 现在这一层的作用是把"静默放行"变成"必须人点一下"，不是假装隔离。

也写清了代价（工作区 = 仓库根的团队读 `Release/data/**` 会被问一次）和关掉的办法（`AT_OWN_APPROVAL=0`）。

### 顺手修了 DECISIONS 的顺序

插入 D14 时才发现这份文档**顺序是乱的**：D14→D13→D12→D11→D10，然后 D1→D2→…→D9。
历史原因（早期往后追加，后来改成往前插）。读起来像两份文档拼在一起。

按编号倒序重排（D14 → D1），并在头部写清约定。重排后做了**逐行比对**：
除标题和分隔线外，内容与改前**完全一致**（只换了顺序）。

### 一处确认

审批闸门等用户回答时是 `while (Date.now() < deadline)` + **5 分钟上限**，超时按拒绝 ——
不会像委派那样挂死。所以"审批变多"不会带来新的卡死风险。

### 验收

全量 `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**；文档链接 51 条 0 失效。

---

## 同一漏洞的读侧：注释说"不能读项目文件"，代码没管（2026-11-25）

上一轮给**写**加了路径判定。这轮查**读**：

`chatCwd()` 的注释写得很明确：

> AI / 群聊页签必须和团队彻底隔离：不能读项目文件、不能吃 AGENTS.md 里的团队规则…

但实现只是把 cwd 设成 `Release/data/chat` —— **读取类工具（`read_file` / `list_dir`）没有任何路径限制**，
`read_file ../backend-ts/server.ts` 一路 safe。**注释描述的是意图，代码没做。**

### 修法

新增 `assessReadPath`，判定为 **sensitive**（不是 destructive —— 读不会破坏数据，但要问一声）：

| 情况 | 判定 |
|---|---|
| 读 `Release/data/**`（数据库 / 别的团队会话库 / 备份） | sensitive |
| 读路径解析后跑出工作区根 | sensitive |
| 工作区内读 | safe |

顺序要点：读判定放在 `ALWAYS_SAFE` 提前返回**之前** —— 否则 `read_file` 属于只读工具集合，
会先被判 safe 直接返回，新规则永远不生效。

### 用例

`verify-approval-paths.mjs` 从 15 条加到 **19 条**，新增：
读工作区外 → sensitive、`list_dir ..` → sensitive、读 `Release/data` → sensitive、绝对路径读别处 → sensitive。

### 验收

全量 `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**。

---

## 审批只看命令、不看路径 —— 补上写入路径判定（2026-11-25）

MiniMax 那个问题的延伸：它在聊天页签里能 `glob` / `Get-ChildItem` 一路往上翻。顺着查
"模型到底能写哪儿"，发现 `assessRisk`（工具执行前的高危判定）**只把参数当文本匹配危险命令**：

```ts
// 之前
const text = parts.join('\n')            // 参数拼成文本
if (/Remove-Item[^\n]*-Recurse/) return 'destructive'   // 只认命令模式
...
return { level: 'safe' }                // write 到哪都算 safe
```

所以 `write ../Release/data/agentteams.db` 会被判 `safe` 直接放行 —— **而那是应用数据库**。
聊天页签的 cwd 恰好是 `Release/data/chat`（`chatCwd()`），往上跳一级就是 `Release/data`：
里面是数据库、头像、备份、所有团队的会话库。

### 修法

`assessRisk` 增加 `opts.root`（agent 的工作区根），先做**路径判定**再看命令：

| 情况 | 判定 |
|---|---|
| 写 `Release/data/**` 或任何 `agentteams.db` | **destructive**：「写应用数据目录（可能覆盖数据库或别的团队数据）」 |
| 传了 root 且路径解析后跑出 root | **destructive**：「写到工作区之外」 |
| 工作区内的普通写入 | safe（不误报，否则正常干活处处弹窗） |

`dshRuntime` 在挂 `tools/pre-execute` 钩子时把 `params.workspace` 传进去。

### 新增第 66 个用例

`verify-approval-paths.mjs` 钉 15 条：工作区内 safe、数据目录 destructive（含相对、绝对、大小写混写）、
`..` 越界 destructive、只读工具与普通 `pwsh` 不受影响、不传 root 时不误判相对路径。

### 说明

这不是"防提示注入"的完整方案（真正的隔离要靠沙箱 workspaceRoot），
但它把**最危险的一条**（改到数据库/别的团队数据）从"静默放行"变成"必须用户确认"。

### 验收

全量 `verify-all.mjs`：**66 通过 / 0 失败 / 0 跳过**（用例 65 → 66）。

---

## 历史脏数据有了明确出口 + HANDOFF 补"维护脚本"（2026-11-25）

前面几轮修的都是**代码**（以后不再产生脏数据），但库里已有的历史行**重启也不会消失**
（`closeRun` 只处理未来结束的轮次）。这轮给它们一个出口。

### 新增 `backend-ts/cleanup-stale-state.mjs`

默认 dry-run，`--apply` 才执行，**执行前自动备份库**（`.bak-<时间戳>`，含 wal/shm）。
处理两类：

**A. 状态机不收尾**
- `run_checkpoints`：所属轮次已结束但仍挂 `running/pending`
- `delegations`：`running` 且 30 分钟没动
- `approvals`：`pending` 但 `expires_at` 已过

**B. 跨表孤儿**（团队/成员已删）
- `messages` / `conv_sessions` / `run_events` / `approvals` / `memory_pool` / `board_*` / `group_agents`

### 当前 dry-run 结果

```
待处理 10 类：
  · 检查点：所属轮次已结束，仍挂 running/pending（17 行）
  · 委派：running 且 30 分钟没动（1 行）
  · 审批：pending 但已过期（1 行）
  · 孤儿行：run_events.gid（113 行）
  · 孤儿行：approvals.gid（34 行）
  · 孤儿行：board_events.gid（29 行）
  · 孤儿行：messages.group_id（7 行）
  · 孤儿行：conv_sessions.group_id（4 行）
  · 孤儿行：board_cursor.gid（3 行）
  · 孤儿行：group_agents.group_id（2 行）
  合计 211 行
```

**还没执行** —— 删的是你的数据，等你一句 `--apply`。

### HANDOFF 补了"维护脚本"一节

之前四个维护脚本（`init-db` / `export-schema` / `drop-dead-tables` / `cleanup-stale-state`）
散在各处，接手的人不知道什么时候该跑哪个。现在一张表写清"干什么 / 什么时候跑"，
并顺手修了 `init-db` 那行还在写"39 张表"的老数字（实际 29）。

插节后出现了两个"三、"，章节编号一并重排（一~八），并确认没有别处依赖旧编号。

### 验收

全量 `verify-all.mjs`：**65 通过 / 0 失败 / 0 跳过**。

---

## 状态机体检做成脚本 + 补审批全库清扫（2026-11-25）

前几轮的"状态机收尾"体检都是我手工写一次性脚本。这轮做成可复用的
[`probe/state-audit.ts`](backend-ts/probe/state-audit.ts)。

### 它做什么

对 8 张带状态的表声明「非终态集合 + 回收方式」：

| 回收方式 | 含义 | 有哪些 |
|---|---|---|
| `auto` | 有回收器，出现陈旧行就是 bug | `work_runs` / `delegations` / `run_checkpoints` / `approvals` / `ralph_runs` |
| `human` | 等人处理，陈旧是正常业务状态 | `tickets` / `pending_questions` / `pending_merges` |

输出每张表的状态分布、最老的非终态行、以及"**应收尾却没**"的行。

### 一跑就发现两处"排除法的必要性"

第一版把所有 pending/running 都算可疑，结果误报了两类**按设计不该收尾**的行：

1. `approvals` 里 `ttl=0`（`expires_at` 为空）的高危确认 —— **永不自动过期**是设计；
2. `run_checkpoints` 里属于**已结束轮次**的历史行 —— 那是修复前的数据。

于是给 spec 加了 `extra` 条件（SQL 层排除），现在：
- `run_checkpoints` ✓（历史行不算）
- `approvals` 仍然 ✗ **1 行 205h** —— 这个才是真问题

### 真问题：审批懒过期只在"读某个团队"时触发

`expireApprovals(db, gid)` 只有带 gid 的调用（`decisions.ts` / `thread.ts` 里读列表时）。
**从不打开的团队**里，过期审批永远 pending。

修法：启动时做一次**全库**清扫 `expireApprovals(db)`（不带 gid 就是全部）。

### 新增第 65 个用例

`verify-approvals-expire.mjs` —— 这条原本**没有任何用例覆盖**：

- 已过期（两个不同团队）→ 变 `expired`；
- 未到期 → 不动；
- `ttl=0` → **不动**（永不过期，语义钉住）；
- 已决定 → 不动；
- 幂等（再扫返回 0）；按 gid 只动那个团队；没有 db 返回 0。

### 验收

全量 `verify-all.mjs`：**65 通过 / 0 失败 / 0 跳过**（用例 64 → 65，probe 17 → 18）。

---

## 全库"卡住状态"体检 + 修检查点收尾（2026-11-25）

上一轮修了卡住的委派，这轮**把库里所有带状态的表扫一遍**，确认还有没有同类的"永远不结束"。

### 体检结果

| 表 | 现状 | 结论 |
|---|---|---|
| `work_runs` | `done`=6 / `interrupted`=3，**没有 running** | ✅ 启动时会收尾 |
| `ralph_runs` | `stopped`=5 / `complete`=1 | ✅ 正常 |
| `delegations` | 上一轮修掉的那条 481h | ✅ 已修 |
| `tickets` | `verify`=18 / `new`=1 | ✅ **不是卡住**：`verify` 是"待人工验收"，本来就等人（界面上可改状态） |
| `pending_questions` | `pending`=2（36h 前） | ✅ 等人回答，`explicit` 语义 |
| `run_checkpoints` | **`running`=45**（最近 37h 前）、`pending`=11（204h 前） | ❌ **这里有问题** |

### 问题：轮次结束了，检查点还挂着 running

`closeRun` 原来只改 `work_runs` 的状态，**没管 `run_checkpoints`**。于是：

- 45 行检查点停在 `running`，而它们所属的 run 早已 done/interrupted；
- `running` 这个状态因此失去意义 —— 看账本的人会以为任务还在跑；
- 断点续跑的判据里混进了"假在跑"。

### 修法

`closeRun` 收尾时顺手把这一轮下还在 `running` 的检查点标成 `interrupted`：

```sql
UPDATE run_checkpoints SET status='interrupted', updated_at=?1
WHERE run_id=?2 AND status='running'
```

带 try/catch（老库没有这张表也不炸）。

### 新增第 64 个用例

`verify-ledger-close.mjs`：真库建 4 条检查点（running×2 / done / failed）+ 一个 run，
调 `closeRun` 后断言**只有 running 变 interrupted**、done/failed 不动、`work_runs` 变 done、
以及"没有 run_checkpoints 表时 closeRun 不抛错"。

### 验收

全量 `verify-all.mjs`：**64 通过 / 0 失败 / 0 跳过**（用例 63 → 64）。

---

## 卡住 20 天的委派：补上"重启回收"（2026-11-25）

顺着"成员静默消失"继续查**同类问题：状态机没人收尾**。

### 实测

```
delegations 按状态：completed 2 / running 1
  running  deepseek  建 481h 前  空闲 481h  "只回复两个字：收到"
```

**一条委派挂了 481 小时（20 天）**，任务还是"只回复两个字：收到"这种一句话。
原因是服务在委派执行中途重启，之后再没有人把它收尾：

- `get_delegation_status` 永远返回 running，调用方一直等；
- 面板一直转圈；
- 它永远不算成功也不算失败。

### 修法（和 `expireApprovals` 一个思路：启动时扫一次）

`core/delegations.ts` 新增 `reapStaleDelegations(getDb, olderThanMs = 30min)`：

```sql
UPDATE delegations SET status='failed', result=?2, updated_at=?1
WHERE status='running' AND updated_at < ?1
```

判据用 `updated_at` —— 执行中会持续写 progress，所以"30 分钟没动静"就是真的卡住了。
`server.ts` 启动时调用并把条数打进日志。

### 顺手踩到的一个坑

第一版 SQL 写的是 `result=?` + `updated_at=?1`：**裸 `?` 会占用下一个序号**，
于是 `?1` 与它冲突、绑定数不匹配 → 抛异常 → 被 `catch` 吞掉 → 返回值 0，测试全红。
改成显式 `?1` / `?2` 后通过。这类"异常被 catch 掉"的写法值得警惕：
**它会把 bug 藏成"什么都没发生"**。

### 新增第 63 个用例

`verify-delegations-reap.mjs`：临时库放 5 条委派（20 天 / 2 小时 / 1 分钟 / completed / failed），
断言**只回收前两条**、刚建的不动、已完成的不动、二次调用幂等、没库句柄返回 0。

### 验收

全量 `verify-all.mjs`：**63 通过 / 0 失败 / 0 跳过**（用例 62 → 63）。

---

## 修掉"成员静默消失"：只调工具不产出正文（2026-11-25）

顺着 MiniMax 那个问题往下查代码，找到了它"消失"的机制。

### 根因

`callMember` 落库那一行：

```ts
// 之前
if (persist && ip.text.trim()) insertMessage(gid, 2, member.id, member.name, stripThinkTags(ip.text))
```

`ip.ok === true` 但 `text` 为空时 —— **什么都不写**。而"只调工具、不吐正文"正是模型
常见的一种收尾方式（MiniMax 那一轮就是：4 次 `glob`/`pwsh` 之后直接结束）。

结果：群聊里这个成员**没有任何消息**，界面上只留下底部工具流水 —— 看起来像卡死。
`chat-health` 探针也正是这样把它标成「没回话：MiniMax」。

### 修法

`persist` 时即使正文为空也写一条占位说明：

> （本轮没有产出正文：模型只调用了工具就结束，没有返回文字。
> 重发一次通常就好；连续出现请检查该成员的模型配置，或到「运行」页签看它的工具记录。）

这样"没跑"和"跑了但没说话"就分得开了。

### 探针同步

`chat-health` 现在把这类占位说明标成 `⚠ 只调工具没产出正文`（不再算"没回话"），
而"真的没有消息"仍然是 `✗ 没回话`。

### 一个澄清（不是 bug）

每个成员有**独立的 DSH 会话**（`sessionKey = gid|w/c|成员名|会话id|tag`），
所以 5 个模型都回「对跑完成。」不是共享上下文导致的 —— 是各自对同一句话的相似回答。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**。

---

## 新增 `probe/chat-health.ts`：查"谁没回话"（2026-11-25）

用户发了一张截图问"群聊里的 MiniMax 是怎么回事"：那个成员没有回话，而是在跑 `glob` / `pwsh`
列目录。光看界面只能猜，所以写了个脚本把"每一轮谁回了、谁没回、谁在复读"直接列出来。

### 用法

```bash
node --experimental-strip-types backend-ts/probe/chat-health.ts <gid>
node --experimental-strip-types backend-ts/probe/chat-health.ts   # 最近 3 天有活动的团队
```

读 `Release/data/group/<gid>.db` 的 `messages` + 主库的成员名单，按"用户发言"切轮，
每轮输出：回复人数 / 没回话的人 / 空回复 / 复读（同一句 ≥2 次）。

### 对 Test 团队的实测输出

```
=== Test（f314338a…）  成员 5 人：MiniMax / GLM / Qwen / deepseek / kimi ===
  ── 用户："请回复一句对跑结果"            回复 5/5 人   · 复读：「对跑完成。」×5
  ── 用户："请回复一句对跑结果 ZZWRITEZZ"  回复 5/5 人   · 复读：「对跑完成。」×5
  ── 用户："请回复一句对跑结果 ZZWRITEZZ"  回复 5/5 人   · 复读：「对跑完成。」×5
  ── 用户："出列"                          回复 4/5 人   ✗ 没回话：MiniMax
```

**两件事一眼看清**：

1. MiniMax 在最后一轮**确实没产出文本**（前几轮都在）；
2. 更早三轮里 **5 个不同模型都回了同一句「对跑完成。」**，而且用户明确要求带 `ZZWRITEZZ` 也没带 ——
   代码里搜不到这个固定文案，是模型侧的行为，值得单独查（可能是发给成员的消息/上下文有问题）。

### 顺带修掉守卫自己的一个 bug

`verify-probes` 的"头部说明"判据只扫**前 15 行里有没有闭合的 `/** … */`** ——
新 probe 的头部注释有 24 行，于是被误判成"没有说明"。
改成"文件开头 3 个非空行里出现 `/**` 或 `//`"，判据简单了，也不会随注释长度失效。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**；probe 16 → 17 个。

---

## 系统性对账：一次把这类漏洞查完（2026-11-25）

前四轮都是"撞见一个修一个"（`run_events` → `workspace_identities` → 工单事件 → `board_events`）。
这轮换成**穷举**：把库里所有带 `gid` / `group_id` 列的表列出来，逐张对照 `purgeTeamData` 删不删。

### 对账结果

带 gid 的表 **19 张**，`purgeTeamData` 覆盖 14 张，**5 张没有**：

| 表 | 行数 | 判断 |
|---|---:|---|
| `group_agents` | 30 | ✅ 由 `deleteGroup` 在 purge 之后自己删（不算漏） |
| `pending_questions` | 2 | ❌ **该删** —— 团队的问题单 |
| `ralph_runs` | 6 | ❌ **该删** —— 团队的 Ralph 运行状态 |
| `task_feedback` | 3 | ❌ **该删** —— 团队的返工欠账 |
| `token_usage` | 160 | 🤔 **刻意不删** —— 见下 |

### 补掉 3 张

```ts
DELETE FROM pending_questions WHERE gid=?1
DELETE FROM ralph_runs WHERE gid=?1
DELETE FROM task_feedback WHERE gid=?1
```

用例同步扩到 **18 张表**（建表 → 插数据 → 断言清空 → 回读源码断言）。

### 为什么 `token_usage` 不删

`usageStats` 是**按（成员 + 天）全局聚合**的，不按团队过滤：

```sql
SELECT agent, SUM(tin + tout) FROM token_usage WHERE day = ?1 GROUP BY agent
```

按 gid 删会把历史用量凭空抹掉 —— 用户看到的"今日用量"会变小。所以留着，
孤儿 gid 只是痕迹、不影响任何查询。这条已在代码注释和探针的 `INTENTIONAL_SKIP` 里双处记录。

### 探针现在会显式说"按设计跳过"

```
· 成员绑定 → 团队：按设计跳过（见文件头 INTENTIONAL_SKIP）
```

比默默不报更好 —— 下一个人看到的是"这里刻意不查，原因在文件头"。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**。

---

## 第四处：删团队漏清 `board_events`（2026-11-25）

把探针扩到"按实体查引用"后，又冒出来一条：

```
✗ 唤醒游标 → 团队：18 个孤儿引用
```

`purgeTeamData` 清了 `board_msgs`（信箱）、`board_cursor`（已读游标），
**但漏了 `board_events`（`board_wait` 的唤醒游标）** —— 而这三张是同一个小功能的三个表。

### 修复

补一行 `delete from board_events where gid=?1`。用例里把这张表也加进去了
（建表 → 插一行 → 断言清空 → 回读源码断言 `purgeTeamData` 里有这句）。

当前用例覆盖 **15 张带 gid 的表**。

### 四处的共同模式（已登记 DEBT D-16）

| 轮 | 函数 | 漏的表 |
|---|---|---|
| 101 | `purgeTeamData` | `run_events`（handoff/gate 类型） |
| 102 | `deleteAgent` | `workspace_identities` |
| 103 | `ticketDelete` | `run_events(type='ticket')` |
| 104 | `purgeTeamData` | `board_events` |

**同一个函数里都可能漏两次**（101 和 104 都是 `purgeTeamData`）—— 因为它是手写的一长串 DELETE，
而"哪些表属于这个团队"这件事从来没被登记过。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**。

---

## 第三处：删工单没删它的事件（2026-11-25）

同一类缺陷的第三条删除路径：`ticketDelete` 只删了工单本身。

### 先确认语义（差点搞错）

`run_events.task_id` 这个名字容易误解。实测 474 行：

| task_id 情况 | 行数 |
|---|---|
| 命中工单 id | **31**（全是 `type='ticket'`） |
| 不命中 | 443（`tool` / `task_end` / `execute_start` / `task_attempt`… 是**轮内任务号** t1/t2） |

所以**不能**按 `task_id` 泛删 —— 那会误删整轮的执行记录。只能删 `type='ticket'` 的那些。

### 修复

```ts
DELETE FROM run_events WHERE type='ticket' AND task_id = ?1
```

### 用例

`verify-purge-team.mjs` 现在守**三条删除路径**：

```
✓ deleteGroup / purgeTeamData 按 gid 清 run_events
✓ deleteAgent 清了 group_agents + workspace_identities
✓ ticketDelete 删了该工单的 type='ticket' 事件（且不泛删）
```

最后一条的 `AND type='ticket'` 也被断言住了 —— 防止有人"顺手"把它改成按 task_id 泛删。

### 三条删除路径的共同问题

| 函数 | 漏了什么 |
|---|---|
| `purgeTeamData` | 只删 `type='ticket'` 的事件，handoff/gate 留下 |
| `deleteAgent` | `workspace_identities` 没清 |
| `ticketDelete` | 它的事件没删 |

**根因是同一个**：手写一串 `DELETE`，新增表或新增事件类型时没人回来补。
真正的解法是把"哪些表属于这个实体"登记成数据（类似 schema.sql 里的外键），
但 SQLite 这边没建外键约束 —— 这条登记进 DEBT，等下次有人碰这块时一起做。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**。

---

## 同一条线上的第二处：删成员没清成员级配置（2026-11-25）

上一轮修了"删团队不清运行事件"。顺着同一条思路查 `deleteAgent`：

```ts
// 修之前
db.prepare('DELETE FROM group_agents WHERE agent_id = ?1').run(agentId)   // 清了绑定
db.prepare('DELETE FROM agents WHERE id = ?1').run(agentId)               // 删了本体
```

**`workspace_identities`（成员级 persona / 权限）没清** —— 删掉成员后那几行永远留着，
成为指向不存在成员的行。

### 修复

补一行 `DELETE FROM workspace_identities WHERE agent_id = ?1`（带 try/catch，老库没这张表也不炸）。

### 用例扩展

`verify-purge-team.mjs` 现在同时守两条删除路径（都是**回读源码断言**，
因为这两个 handler 在 `server.ts` 里、没法单独 import）：

```
✓ deleteAgent 清了 group_agents 绑定
✓ deleteAgent 清了 workspace_identities（2026-11-25 补）
✓ deleteAgent 删了 agents 本体
✓ purgeTeamData 按 gid 清 run_events（2026-11-25 修复的漏洞）
```

### 一处刻意的"不清"

`messages` / `delegations` 里成员的记录**故意保留** —— 那是团队的历史记录，
删成员不该让聊天记录消失。只有"成员级配置"才算垃圾。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**。

---

## 真实数据查出真 bug：删团队没清干净（2026-11-25）

上一轮加的 `probe/data-integrity.ts` 这轮改进后（自动识别 `gid` / `group_id` 列），
一跑就报出**大量孤儿行**：

```
✗ 消息 → 团队：6 个孤儿引用
✗ 会话 → 团队：4 个孤儿引用
✗ 运行事件 → 团队：24 个孤儿引用
✗ 审批 → 团队：24 个孤儿引用
✗ 成员绑定 → 团队：1 个孤儿引用
```

### 分两类

**历史残渣**（11-01 ~ 11-16 的老数据，含一个 `deleted-fake-id`）：那些团队是被**旧版本**删的，
当时的清理逻辑没覆盖这些表 —— 只能手工清，不影响现在。

**当前代码的真 bug**：`purgeTeamData` 里只有这一句删运行事件：

```ts
del("DELETE FROM run_events WHERE type='ticket' AND task_id IN (SELECT id FROM tickets WHERE gid=?1)", gid)
```

也就是说**交接（handoff）、闸门（gate）等类型的事件永远不会被删**。删掉团队后，
`run_events` 里会一直留着指向它的孤儿行 —— 与你删团队时的预期不符。

### 修复 + 补用例

1. `server.ts` 改成 `del('DELETE FROM run_events WHERE gid=?1', gid)`；
2. **新增第 62 个用例** `verify-purge-team.mjs` —— 之前**没有任何用例**覆盖
   `deleteGroup` / `purgeTeamData`，这正是不容易被发现的原因。

用例做两件事：
- 用真实 SQLite（临时库）建 18 张表、两组数据，调 `deleteGroup` 删一组，
  断言 **14 张带 gid 的表全清空**、**另一组数据一行没动**；
- **再回读 `server.ts` / `rpc/team.ts` 的源码**，断言每条 `DELETE` 都还在 ——
  防止"用例复刻的逻辑"和"真实实现"各走各的。

写到这一步才发现：真正删 `group_agents` / `groups` 的是 `deleteGroup`（在 `rpc/team.ts`），
不是 `purgeTeamData`（在 `server.ts`）—— 一开始我把断言写错了地方。

### 验收

全量 `verify-all.mjs`：**62 通过 / 0 失败 / 0 跳过**（用例 61 → 62）。

---

## 真实库的跨表完整性：抓到 2 行孤儿（2026-11-25）

接着上一轮"打真实服务"的思路，这轮查**真实库的引用完整性** —— 这类问题
`verify-*` 永远查不出来（它们用临时库 + 自己造的数据，不会有孤儿行）。

### 新增 `probe/data-integrity.ts`（只读）

对 8 组跨表引用做检查：工单→团队、成员绑定→成员、成员绑定→团队、委派→团队、
运行明细→团队、工作区身份→团队、记忆池→团队、消息→团队。

### 结果

```
✓ 工单 → 团队：2 个引用全部有效
✓ 成员绑定 → 成员：5 个引用全部有效
✗ 成员绑定 → 团队：1 个孤儿引用 → 01a1e5a52d3acc665778
✓ 委派 → 团队：1 个引用全部有效
✓ 记忆池 → 团队：2 个引用全部有效
```

细查后：`group_agents` 共 30 行，其中 **2 行指向一个已被删除的团队** `01a1e5a52d3acc665778`
（`agent_id` 全部有效）。也就是说某次删团队时没清干净成员绑定。

### 为什么没自动修

删的是**你的数据**。两行孤儿绑定虽然provably 无主，但按规矩：
**探针只报告不修**。要清的话一行 SQL：

```sql
DELETE FROM group_agents WHERE group_id NOT IN (SELECT id FROM groups);
```

（`deleteGroup` / `removeTeamFromWorkspace` 的当前实现**都有** `DELETE FROM group_agents`，
所以这更可能是旧版本或直接改库留下的残渣，不是现在的回归。）

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**；probe 15 → 16 个，健康检查全绿。

---

## 第一次用"真实在跑的服务"验（2026-11-25）

之前所有验证都是"假网关 + 临时库"（`verify-*` 起自己的一份）。这轮换了个角度：
**打真实在跑的服务和真实库**，看拆出去的 `rpc/` 模块在真实数据上有没有把字段改坏。

### 新增 `probe/live-rpc-check.ts`

```bash
node --experimental-strip-types backend-ts/probe/live-rpc-check.ts [baseUrl]
```

只调只读命令：`/health` + `overview` / `agents` / `groups` / `settings` / `usageStats` /
`boardList` + 带 `gid` 的 `thread` / `tickets` / `runEvents`。

结果（真实服务 pid 49992）：

```
✓ /health      engine=ts
✓ agents       Array(5)
✓ groups       {current,items}
✓ settings     {theme,rag_enabled,rag_topk,embedding_model,identity_cards,own_engine}
✓ tickets      {gid,items}
✓ runEvents    {gid,runId,items}
（全部 10 条通过）
```

### 三个过程中发现的真问题

1. **`/health` 不是 RPC**，是 HTTP 端点 —— 我第一次写成 `/cmd` 调 `health`，得到 `未实现的命令`。
2. **命令名不能猜**：`teams` 不存在，真实名是 `groups`（`rpc/team.ts`）；`usage` 也不存在，是 `usageStats`。
   我按印象写了一版，7 条全红 —— 和"文档写错数字"是同一类错误的另一种形态。
3. **47900 端口上有个 3 天前的孤儿进程**：命令行走的是
   `C:\Users\LIU\AppData\Local\Temp\backend-ts-backup-031833\server.ts`（11-22 的一次备份拷贝）。
   它的库是自己临时目录里的空库，所以 `agents` 报 `no such table` ——
   **如果以后手动 `node backend-ts/server.ts` 起后端，会因为 47900 被占而失败**。

> 孤儿进程我没动。要清理的话：
> `Get-Process -Id 34020 | Stop-Process -Force`（先确认那确实是旧拷贝，不是你要用的实例）。
> 真正在服务的是 **47822（Electron 托管，pid 49992）**，数据正常。

### 顺带

`probe` 从 14 → 15 个，`verify-probes` 依然全绿；文档里的 probe 数量已同步。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**。

---

## 两道"文档自洽"检查（2026-11-25）

`verify-docs-links` 现在除了查链接，还查三件"文档自己跟自己是否矛盾"的事：

### 1. 表格结构

每行的竖线数必须和表头一致。上一轮修过一次坏行（`SUMMARY` 少个结尾竖线），
这轮把它变成断言 —— 第一次跑又抓到 `DEBT.md` 的 D-5 行**嵌了个表格**，已改成列表写法。

### 2. 文档里提到的守卫必须存在

```text
✓ 文档里提到的守卫脚本都存在
```

删了某个 `verify-*.mjs` 却忘了改文档，接手的人照着跑就会失败 —— 现在会提前红。

### 3. "结构防线 N 道"必须等于 HANDOFF 表行数

抓到 `docs/README.md` 写 **17 道**，而 `HANDOFF` 的防线表实际有 **21 行**（新加的四道没同步）。
已改成 21，并让守卫直接比对"散文里的数字 vs 表行数"。

> 这个比法很笨，但它挡住了最难发现的一类过期：**数字写在一句自然语言里**，
> 既不在表格里也不在 `docs-facts` 的检查项里。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**。

---

## 修 SUMMARY 的算错 + 加表格结构守卫（2026-11-25）

`docs/SUMMARY.md` 是给决策者的那一页，这轮通读了一遍，发现 **8 处问题**。

### 最严重：CSS 降幅算错

| 位置 | 原来写 | 实际 |
|---|---|---|
| 第一节表格 | CSS **19,189 行（−3,328）** | 25,355 − 19,189 = **−6,166** |
| 第二节表格 | **−3,327 行** | 同上 |

两处都把降幅写成了实际的一半 —— **低估了自己做的事**，而且两处数字还互相不一致。

### 其它修正

- 防线数 `16 道` → **21 道**；
- 轮数 `69` → **97**；删文件 `138` → **141**；
- "每次都跑全量 55 用例" → 去掉过时数字；
- **身份库那条改写成诊断结论**：不是"已不参与对话"，而是**接线错位**（面板读 settings，同步按钮写 0 行的表）；
- 第 4 行表格**缺结尾竖线**（在 GitHub 上会整表错位）。

### 新增守卫：Markdown 表格结构

那个缺竖线的坏行是手写出来的，而**没有任何检查会发现它** —— 在渲染层面才看得见。
`verify-docs-links` 补一条：**每行竖线数必须和表头一致**。

第一次跑就抓到 `docs/DEBT.md:29`：D-5 那行里**嵌了一个 Markdown 表格**（单元格内竖线会破坏整表）。
已改成 `·` 分隔的列表 + `<br>`，信息不丢、渲染正确。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**；文档链接 51 条 0 失效。

---

## 逐条核对"审计点名该删的模块"（2026-11-25）

之前都是"按计划删"，这轮反过来**逐个 Test-Path 核实**审计点名的 15 个模块：

| 审计点名 | 现状 |
|---|---|
| `core/inproc.ts`(1,875) | ✅ 已删 |
| `core/engine.ts`(402) / `own/engine.ts` | ✅ 已删 |
| `own/agent.ts` / `own/tools.ts` / `own/compact.ts` / `own/modes.ts` | ✅ 已删 |
| `capability/router.ts`(314) / `promise.ts`(98) / `memoryfeed.ts`(142) | ✅ 已删 |
| `agentctx.ts` / `toolProfiles.ts` / `core/planapproval.ts` | ✅ 已删 |
| `own/llm.ts`(381) / `own/shell.ts`(384) | ⚠️ **还在** —— 但查过用途后**应当保留** |

### 这两个为什么留下

- `own/llm.ts`：`streamChat` 被 `dshLlmAdapter.ts` 用，是**唯一的 HTTP/SSE 客户端**（模型的 base_url / key / 型号存在产品库里，
  DSH 自带 provider 不认）。不是"每条通道各写一套"，只有一份。
- `own/shell.ts`：`OwnShell` / `killTree` 被 `capability/smoke.ts`、`capability/verify.ts` 用来起/杀真实进程树。

审计说"own 引擎约 2,600 行是 DSH 的二次实现" —— **引擎那部分确实全删了**，剩下的是适配层。

### 顺手把这层分工写进 ARCHITECTURE

新增一张 `own/` 8 个模块的表，逐行写清"干什么 / 为什么不能删"，并修了 probe 数量（15 → 14）。
写完后**又用实测行数校对了一遍**（`dshLlmAdapter` 222 / `approval` 121 / `toolTypes` 18）——
初稿里我写的是"~200 / ~200 / ~60"，都偏了。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**。

---

## 收紧要技术债预算（守卫不能形同虚设）（2026-11-25）

`docs/DEBT.md` 里四项量化债有预算，`verify-debt-budget` 一旦越线就红。
问题在于：**大清理之后预算没跟着降** ——

| 项 | 清理后实际 | 旧预算 | 余量 |
|---|---:|---:|---:|
| `server.ts` | 10,162 | 11,000 | 838 行 |
| CSS | **19,189** | **22,500** | **3,311 行** |
| `!important` | 3,316 | 3,700 | 384 个 |
| `handlers` | 2,016 | 2,200 | 184 行 |

CSS 那条尤其离谱：余量 3,311 行等于"再长回去 17% 都不会报警" —— **那还不如不设**。

### 做法

按"当前值 + 约 3%"收紧：

| 项 | 新预算 |
|---|---:|
| `server.ts` | 10,500 |
| CSS | 19,800 |
| `!important` | 3,450 |
| `handlers` | 2,100 |

并在 DEBT 顶部写清**为什么收紧**（原来留的余量已大于实际降幅）。

### 顺带修掉 DEBT 里 7 处过期

`D-1` 10,151 → 10,162；`D-2` 22,027 → **19,189**；`D-8` 还写"剩 `ticket_events` 等迁移"（已迁完）；
`D-9` 39 张表 → 29；`D-12` 15 个 probe → 14。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**；`verify-debt-budget` 8 条断言全绿
（含"文档预算和守卫里的数字必须一致"）。

---

## 核对剩余 2 类"决策队列"是否还活着（2026-11-25）

审计第 5 条说"人工决策队列有 5 套"，现在剩 3 套（`approvals` / `pending_questions` / `pending_merges`）。
这轮逐个查"是不是真的还有人读"。

### `pending_merges`：活的（0 行只是当前没有待合并）

`mergegate.ts` 建表 + 写入 + 列表 + 决定；`server.ts` 读它的 `stage_dir` 做清理、还按状态统计；
前端拿到的是 `thread.pendingMerge`。**0 行 ≠ 死表**，它是"没有待合并时为空"。

### `approvals` 44 行：3 条 pending 是合理的，不是幽灵

| 状态 | 数量 |
|---|---|
| approved | 39 |
| expired | 5 |
| pending | **3** |

逐条看年龄和 `expires_at`：

- 2 条 `destructive`（7–8 天前的高危任务确认），`expires_at` 为空 —— 因为创建时传的是
  **`ttlMs: 0`，设计上永不过期**（高危确认必须由人明确拍板，不能自动消失）；
- 1 条 `merge`，`expires_at` 36 小时前已过，但状态还是 `pending` —— 因为过期是**懒清理**
  （`expireApprovals` 只在读某个团队的列表时跑），下次打开那个团队就会翻成 `expired`。

**结论：不是 bug，是设计。** 已把这几条语义写进[数据字典](docs/DATA-DICTIONARY.md)的 `approvals` 行，
免得下一个人再花一轮去查"为什么有 8 天前的待确认"。

### 顺带确认审计第 6 条已闭环

`own/teamTools.ts` 现在 **23 个工具**，含 `board_wait`、`get_delegation_status`、`cancel_delegation`、
`service_*`、`terminal_*` —— 与旧 `mcp-delegate.mjs` 的 23 个**完全对齐**，不再是功能子集。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**。

---

## 身份库不是"没人用"，是**接线错位**（2026-11-25）

一直把身份库描述成"功能完整但没人用，删还是留你定"。这轮去查了数据到底存在哪，结论变了。

### 三个存储，互不同步

| 存储 | 现状 | 谁读 | 谁写 |
|---|---|---|---|
| `settings.identity_cards`（JSON） | **8,689 字符 / 4 张卡** | 面板列表 `identityCards` | 面板保存 |
| `identity_docs` + `identity_chunks` | **0 行** | 状态接口 / `refreshCard` 回读 | `refreshCard`（"从桌面同步"） |
| `workspace_identities` | 6 行 | `rpc/team.ts` | 团队绑定 |

**结论：面板里那个"刷新 / 从桌面同步"按钮是死操作。** 它把内容写进 0 行的表，
而面板列表读的是 settings 里那份 —— 所以点了看不出任何变化。

### 这让决策变清楚

不是"要不要一个没人用的功能"，而是二选一：

- **A. 修**：把 `refreshCard` 改成写 `settings.identity_cards`（约 1 轮，低风险，有 `verify-rpc-contract` 兜底）；
- **B. 删**：面板 561 行 + 3 张表 + 2 个 RPC。

诊断已写进 [DEBT D-5](docs/DEBT.md)、[ROADMAP ①](docs/ROADMAP.md)、数据字典。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**。

---

## 第二十一道防线：probe 脚本健康检查（2026-11-25）

审计说"测试脚本三套：19 个 verify-*.mjs、29 个 probe/*.ts、.run 439 个脚本"。
前两套我已统一成 runner，但 **`probe/` 一直没人管** —— 现在剩 14 个 / 1,505 行，
它们是"出事时才跑的排查脚本"，最容易悄悄烂掉。

### `verify-probes.mjs` 查四件事（不跑网络、不跑业务）

1. 每个 probe 都能被 TypeScript **解析**（语法没坏）；
2. 文件内**相对 import 的路径都存在**；
3. 不是"整个文件都是注释"的**空壳**；
4. 每份都有**头部说明** —— probe 的意义就是"下次排查时知道它能查什么"。

### 第一次跑的结果

14 个全过语法和 import，但 `dpapi-check.ts` **没有头部说明**（只有代码）。
补上用途后通过：

> DPAPI 解密自检：读库里每个成员的 api_key 密文，解密并打印长度与前缀/尾缀。
> 什么时候用：怀疑"密钥存进去解不出来"（换机器、换 Windows 用户后最常见）。
> 安全：只打印长度和首尾 4-6 位，不输出完整密钥。

另外顺手核对了 14 个 probe 引用的**导出名是否还存在** —— **0 处缺失**（说明之前删导出时没漏）。

### 验收

全量 `verify-all.mjs`：**61 通过 / 0 失败 / 0 跳过**（用例 60 → 61）。

---

## 把 `@media` 也纳入死 CSS 检查（2026-11-25）

上一轮的死 CSS 守卫**跳过 `@media` 块**（怕偏移算错）。这轮先量了一下那里到底藏了多少东西：

| 文件 | at-rule 数 |
|---|---|
| `styles.css` | 8 |
| `flow.css` | 3 |
| `plan-dsh.css` | 1 |
| 其余 4 个 | 0 |
| **合计** | **12 个**（整个 19k 行 CSS 只有 12 个媒体查询 —— 桌面应用，布局固定） |

`@media` 内共 18 条规则，其中 **1 条是死的**：`.plan-takeover-body`（5 行）。
代码里用的是 `-seat` / `-strip` / `-dot` / `-kicker` / `-foot` / `-secondary` / `-primary`，**没有 `-body`**。

### 处理

1. 删掉那 5 行；
2. 守卫里把 at-rule 改成**递归进去扫**（递归时按子串解析，不再依赖绝对偏移，所以没有偏移风险）；
3. 现在扫 **3,834 条规则 / 死规则 0 条**，覆盖面从"顶层"扩到"含媒体查询"。

### 验收

全量 `verify-all.mjs`：**60 通过 / 0 失败 / 0 跳过**；CSS **19,189 行**。

---

## 第二十道防线：死 CSS 规则检查（2026-11-25）

上两轮的 CSS 大清理（−5,169 行）是手写脚本一次性的，**不能防复发**。这轮把它变成守卫。

### `verify-css-dead-rules.mjs`

判据：一条**顶层**规则若选择器里的所有 class 在前端源码里都找不到 → 死规则。

**关键是白名单**：`hljs` / `xterm` / `katex` / `mermaid` / `cm-` / `CodeMirror` / `shiki` / `prism` /
`code-line` / `token` 这些是**第三方库运行时拼出来**的，源码里 grep 不到是正常的 ——
上一轮的 hljs 事故就是栽在这里。另外留了 `ui-react/css-exceptions.json`（上限 10 条）。

### 第一次跑就抓到一条残留

```
✗ flow.css  .plan-card（12 行）
```

有意思的是它的来历：**它是我上一轮"误恢复"的** —— 那条规则的注释写着
"计划审批卡（批准前不派任务、不烧执行 **token**）"，而我的恢复脚本按 `token` 关键字匹配，
把整条 `.plan-card` 当成"运行时类规则"补了回去。守则一跑就露了。

删掉后：**顶层规则 3,817 条 / 死规则 0 条**。

### 验收

全量 `verify-all.mjs`：**60 通过 / 0 失败 / 0 跳过**（用例 59 → 60）。
CSS **19,193 行**（又少了 10 行）。

---

## `ticket_events` 迁移完成 —— 审计第 4 条闭环（2026-11-25）

上一轮就说过"重启后端，`ticket_events` 的 31 行会自动迁进 `run_events` 并删表"。
这轮跑测试时 `verify-schema-sql` 报 **"schema 30 / 库 29"** —— 库少了一张表，说明**后端重启过，迁移真的执行了**。

### 核实结果

| 项 | 值 |
|---|---|
| `ticket_events` | ❌ 已不存在（迁移时 `DROP TABLE`） |
| `run_events` | 443 → **474 行**（+31） |
| 其中 `type='ticket'` | **31 行**（正是原 `ticket_events` 的行数） |
| 其它表 | `tickets` 19 / `groups` 22 / `agents` 5 / `memory_pool` 25 / `approvals` 44，全部完好 |
| 库总表数 | 30 → **29** |

### 这意味着

审计第 4 条"事件/日志 3 套"**彻底闭环**：
`ticket_events`（31 行）→ 并入 `run_events`；`board_events` 本来就**不是日志**（是 `board_wait` 的唤醒游标，
见 DECISIONS D3）。现在只有 **1 份事实日志 + 1 个游标**。

### 连带更新（11 处）

`schema.sql` 重导（29 表）、数据字典改 29 张并把 `ticket_events` 那行移到"已完成"、
`ARCHITECTURE` 数据表一节、`DEBT` D-8、`DECISIONS` D13 的例子、`verify-init-db` 期望表数。

### 验收

全量 `verify-all.mjs`：**59 通过 / 0 失败 / 0 跳过**（这次是真正全绿，之前那个红就是"库结构变了但快照没更新"）。

---

## 事故复盘：CSS 清理误删了高亮样式（2026-11-25）

上一轮我按"源码里 grep 不到这个 class"清理死规则，删了 589 条 / 3,376 行。**这是对的思路，
但判据有一个致命盲区。**

### 盲区：有些 class 是**运行时生成的**

`highlight.js` 在浏览器里给代码块生成 `hljs-keyword` / `hljs-string` / `hljs-title` 这类类名 ——
**源码里当然 grep 不到**（它不在我们的 `.jsx` 里）。同理还有代码行包装 `.code-line`。

于是这 589 条里混进了 **86 行 `.hljs-*` 规则**，删掉后**代码高亮会全部变成单色**。
构建是绿的、测试是绿的、界面看起来"只是变丑了"—— 最容易漏的一类。

### 怎么发现的

清理后我按惯例做风险复核：拉 `git diff` 搜"运行时才会出现的 class 前缀"（`hljs` / `xterm` /
`katex` / `mermaid` / `code-line` / `token` …），一搜就出来了。

### 修复

1. **从 `git show HEAD:` 取回原规则**，但只补**当前文件里选择器缺失的**那部分（34 条）——
   第一版整块追加导致重复声明，被 `verify-css-integrity` 当场抓住，于是改成按选择器去重再补；
2. 在 `verify-css-integrity` 加**金丝雀**：`.hljs-*` 和 `.code-line` 的样式必须存在，删了就红。

### 教训（要写进 DECISIONS）

> **"源码里没有" ≠ "运行时用不到"。** 凡是第三方库在运行时拼类名的（高亮、终端、图表），
> CSS 清理必须把它们列进白名单，或者先用金丝雀守住。

### 最终数字

| 指标 | 审计时 | 事故后 | 修复后 |
|---|---|---|---|
| CSS | 25,355 | 19,045 | **19,203** |
| `!important` | 4,534 | 3,299 | **3,316** |

净效果：**CSS −24%，`!important` −27%**，且高亮样式完整。

### 验收

全量 `verify-all.mjs`：**59 通过 / 0 失败 / 0 跳过**；构建通过；新增金丝雀两条断言全绿。

---

## 反向清 CSS：又删 3,376 行死规则（2026-11-25）

之前的 CSS 守卫只查**一个方向**（JSX 用的 class 在 CSS 里有没有）。这轮补了反方向：
**CSS 里定义的 class，前端源码还用不用**。

### 判定方式（故意选最保守的）

对每条**顶层**规则（`@media` 里的整段跳过，避免偏移错位）：

- 取出选择器里所有 class；
- 只要有**一个** class 在全前端源码（`.jsx/.js/.tsx/.ts/.mjs`）里以词边界出现过 → 保留；
- 全都找不到 → 判定为死规则。

这样误删概率极低：连注释里提过的名字都算"用过"。

### 删掉的

| 文件 | 死规则 | 行数 |
|---|---:|---:|
| `styles.css` | 357 | 1,905 |
| `plan.css` | 76 | 575 |
| `flow.css` | 104 | 512 |
| `chat.css` | 19 | 147 |
| `files.css` | 22 | 143 |
| `plan-dsh.css` | 9 | 74 |
| `browser.css` | 2 | 20 |
| **合计** | **589** | **3,376** |

典型是**已删功能的遗留样式**：`.plan-banner` / `.plan-card`（旧计划卡）、`.flow-hub` / `.hub-core` /
`.flow-right`（旧看板布局）、`.lane-*`、`.talk-*`、`.dock-modal`、`.tag-*` 等。抽查 8 个关键 class
（`flow-right` / `hub-core` / `lane-node-tag` / `plan-card` …）确认**源码 0 引用**。

### 结果

| 指标 | 之前 | 现在 |
|---|---|---|
| CSS（7 个主文件） | 21,832 行 | **19,045 行**（−12.8%） |
| `!important` | 3,579 | **3,299** |

构建通过、`verify-css-integrity` / `verify-ui-sync` / `verify-no-orphan-components` 全绿，
全量用例 59 通过。

### 审计第 8 条终于可以结账

> "CSS 六个主文件 25,354 行……还有整段死样式"

**25,355 → 19,045（−25%）**，`!important` **4,534 → 3,299（−27%）**。

---

## 第十九道防线：UI 构建产物同步（2026-11-25）

审计原文：

> "3 份 UI 构建产物：`ui-react/dist`、`electron/ui`、`Release/ui`。当前 `Release/ui` 的 asset hash
> 已经和另外两份不一致（stale），靠手工 `sync-ui.js` 同步，**迟早出错**。"

`Release/ui` 已删（剩 2 份），但"靠手工同步"这件事一直没解决 —— 直到这轮补了守卫。

### 为什么这个错很难发现

改前端 → 跑 `npm run build:electron` → **构建日志成功** → 但 `electron/ui` 同步失败/忘了跑，
界面跑的还是旧包。**所有检查都是绿的，只有用户看到的是旧界面。**

### 新增 `verify-ui-sync.mjs`

四条断言：

1. 两份都有 `assets/`；
2. `dist` 里的每个 asset 都在 `electron/ui` 里（electron/ui 没落后）；
3. `electron/ui` 里没有 `dist` 已删的旧文件（没残留）；
4. 两份 `index.html` 引用同一批 hash 脚本。

当前：**两份各 120 个 asset，完全一致**。

### 验收

全量 `verify-all.mjs`：**59 通过 / 0 失败 / 0 跳过**（用例 58 → 59）。

---

## 核对审计的两处具体指控 + 文档索引守卫（2026-11-25）

### 一、两处指控都已被解决（复核结论）

| 审计说 | 实测 |
|---|---|
| "整段死样式，比如 `.dag-*`（project DAG）25 行以上，JSX 里 0 处使用" | CSS 里 **0 行**、JSX 里 **0 处** —— 早前那轮 CSS 瘦身已清掉 |
| "flowEvents.js、flow-board、run-panel、member-board 各自实现了一遍交接聚合" | **只有 `flowEvents.js` 一处实现**：`flow-board` 用 `buildHandoffRows`、`run-panel` 用 `handoffPairs`、`main.jsx` 用 `dedupeFlowRows`；`member-board` 的 `lanes/edges/flows` 是从 `flow-board` 传进来的 props，自己不聚合；`feed-tab` 已明确把交接移除并指向看板 |

顺带确认：`verify-tool-rpc` 确实覆盖了我之前补的 `write_file` 越界防护（越界写被拒 + 没落盘）。

### 二、新增：文档索引不能漏文件

`docs/README.md` 是唯一入口，但它靠手写 —— 新加一份文档忘了登记，就等于**没人找得到**。
`verify-docs-links.mjs` 补一条：**docs/ 下每份 `.md` 都必须在索引里出现**，否则失败。

现在 9 份全部在索引里（`ADR-plan-mode` / `AUDIT-STATUS` / `DATA-DICTIONARY` / `DEBT` /
`DECISIONS` / `HANDOFF` / `ROADMAP` / `RUNTIME` / `SUMMARY`）。

### 验收

全量 `verify-all.mjs`：**58 通过 / 0 失败 / 0 跳过**（用例数不变，是加强已有守卫）。

---

## 四份文档的"还剩什么"对齐（2026-11-25）

SUMMARY / HANDOFF / AUDIT-STATUS / ROADMAP 各有一份"剩余事项"清单 —— 按我自己定的
"一份事实只写一处"，它们本来就不该各写一遍细节。查下来确实烂了：

### 抓到的问题

| 位置 | 问题 |
|---|---|
| `HANDOFF.md` | 第 4 条还写着 **"`vendor/` 2.56GB，已无运行时引用、打包不再复制"** —— **这是错的说法**，整删会让 LSP 挂、打包缺文件（前几轮已更正 DEBT/AUDIT-STATUS/SUMMARY，**漏了 HANDOFF**） |
| `HANDOFF.md` / `SUMMARY.md` / `ROADMAP.md` / `DEBT.md` | `!important` 都写 **3,610**，实际 **3,579** |
| `DECISIONS.md` D5 | 标题写着"`vendor/` 2.56GB **保留**"，与 ROADMAP 的"建议删 harness"**直接矛盾** |
| 四处 | 都写"4 件事"但内容/数字各不相同，而且 ROADMAP 的第 ③ 项（种子库）已经解决了 |

### 处理

1. **ROADMAP 成为唯一执行清单**（改动面 / 成本 / 风险 / 命令），其余三处只列标题 + 一句"细节见 ROADMAP"；
2. 数字统一到实测（3,579）；
3. **DECISIONS D5 改写**：从"整个 `vendor/` 保留"改成"保留 `vendor/node`（87MB，LSP 与打包要用）；
   `deepseek-harness` 2.50GB 是否删由用户定"，并写明上一版为什么错；
4. `DECISIONS` 里那处历史数字加"当时"二字（按既定规矩：历史文档标时间点，不追着改）。

### 一个反复出现的规律

**同一件事写在越多地方，越容易不一致。** 这轮 4 处清单有 3 处数字错、1 处事实错。
最危险的是 HANDOFF 那条 —— 它正是给"接手的人"看的，而那句话会让人整删 `vendor/`。

### 验收

全量 `verify-all.mjs`：**58 通过 / 0 失败 / 0 跳过**；文档链接 51 条 0 失效。

---

## 删掉 9 张废弃空表（库 39 → 30 张）(2026-11-25)

审计里"`board_tasks` / `team_runs` / `team_run_items` / `projects*` / `agent_memory` —— 0 行、可直接删"
这一条，之前只做到了"代码不写"，表还留在库里。这轮把表也清了。

### 删前逐条验证（脚本 `drop-dead-tables.mjs`）

每张表必须同时满足两条才删：**0 行** + **代码里没有 `FROM/INTO/UPDATE/TABLE` 引用**（注释不算）。

删掉的 9 张：

| 表 | 为什么 |
|---|---|
| `decision_gates` | 旧决策闸门，功能整条删除（D2） |
| `pending_plans` | 旧 JSON 计划卡（D4） |
| `project_memory` / `projects` / `project_tasks` | 项目模式，功能整条删除 |
| `agent_memory` | 旧 KV 记忆，并入 `memory_pool` |
| `board_tasks` | 旧看板表，由 `tickets` 取代 |
| `team_runs` / `team_run_items` | 旧账本，由 `work_runs` / `work_run_items` 取代 |

### 安全措施

1. **删前自动备份**：`Release/data/agentteams.db.bak-2026-11-25T04-10-04`（0.91 MB，含 wal/shm）；
2. 脚本**默认 dry-run**，`--apply` 才动手；
3. 任一条件不满足就跳过（不删）；
4. 删完**应用仍健康**（`/health` 200），关键表数据完好：`tickets` 19 / `groups` 22 / `agents` 5 /
   `run_events` 443 / `memory_pool` 25 / `approvals` 44。

### 连带更新

- `schema.sql` 重新导出（39 → **30 表 / 15 索引 / 327 行**）；
- `docs/DATA-DICTIONARY.md` 从 39 张改为 **30 张**，并把"清理建议"一节改成"清理记录"；
- `ARCHITECTURE.md` 数据表一节写清 30 = 21 张 TS 建的 + 9 张老表（并注明 `mutation_receipts` 是用到才建）；
- `verify-init-db` 的期望表数改成 30（空库引导仍然通过）；
- `DEBT` D-8 标 ✅，`AUDIT-STATUS` 第 3 条补上"库表也已删"。

### 验收

全量 `verify-all.mjs`：**58 通过 / 0 失败 / 0 跳过**；`--fast` 56/58（2 跳过）。

---

## 39 张表的数据字典（2026-11-25）

审计里"任务状态存了 4~6 份""13 张 0 行表"这类判断，一直只有零散记录。
这轮把它们做成一份**能直接用来决策的** [docs/DATA-DICTIONARY.md](docs/DATA-DICTIONARY.md)。

### 每张表四件事

用途一句话 / 行数 / 谁建的表 / 状态（✅在用 ⚪0行仍读写 ⛔死表 🔄待迁移）。按域分成六组：
会话与团队、工单与交接、运行账本、人工决策、记忆与用量、已废弃。

### 三条**新发现**（都是这轮扫出来的）

1. **`decision_gates` / `pending_plans` / `project_memory` 代码 0 引用** —— 前两个我之前删过链路，
   但没确认"库里还剩这张表且代码真的不再碰它"。这三个是**可以立刻 DROP** 的（0 行、0 引用）。
2. **`ticket_events` 还有 31 行没迁** —— 文档一直说"已并入 `run_events` 并删表"，
   但**代码是"启动时迁移"**，而这个库是 11-24 起就在跑的老后端，迁移还没执行过。
   结论：删表要注意，**重启一次后端就会自动迁完并删掉**。
3. **18 张表不由 TS 创建**（老库带过来）—— 这也是 `init-db` 必须依赖 `schema.sql` 的原因。

### 新增检查（加在 `verify-schema-sql` 里）

**数据字典必须覆盖所有表**：新加表却没写用途 → 测试红；字典里写了已不存在的表 → 也红。
现在 39/39 覆盖。

### 验收

全量 `verify-all.mjs`：**58 通过 / 0 失败 / 0 跳过**；文档链接 48 条 0 失效。

---

## 空库引导：把"新机器跑不起来"解决掉（2026-11-25）

上一轮导出了 `schema.sql`。这一轮把它变成**真能用的东西** —— 于是 DEBT D-9 从"阻塞"降级成"已解决"。

### 新增 `backend-ts/init-db.mjs`

```bash
node backend-ts/init-db.mjs            # 建到 Release/data/agentteams.db
node backend-ts/init-db.mjs <路径> --force   # 指定位置 / 覆盖
```

读 `schema.sql` 逐条执行，**57 条语句全成功**，建成 **39 张表 / 18 个索引**（400KB）。

### 关键验证：空库真的能用

[`verify-init-db.mjs`](backend-ts/verify-init-db.mjs) 做端到端验证（不是只看建表成功）：

1. 临时目录建空库 → 用它启动**真实后端**；
2. `/health` **200**、日志 `db=ok`（不再是 `db=missing`）、启动过程**零 `no such table`**；
3. `agents` / `overview` 两个要库的 RPC **成功返回**，没有任何"数据库不可用"。

也就是说：**新克隆 + 一条命令 → 后端可用**。这解决了我之前报告为"阻塞"的第 3 项。

### 文档同步

- `HANDOFF.md` 的"先跑这个"区块**第一行就是 init-db**（全新机器先建库）；
- `DEBT.md` D-9 标 ✅ 并写明验证方式；
- `ROADMAP.md` 第 ⑤ 项标记为"已解决（工具级）"，只剩"要不要连示例数据一起发"这个次要问题。

### 验收

全量 `verify-all.mjs`：**58 通过 / 0 失败 / 0 跳过**（用例 57 → 58）。

---

## 导出 schema 快照 + 漂移检查（2026-11-25）

目标重新激活后，先做一件**不改运行时行为、但为"种子库"决策铺路**的事。

### 背景

DEBT D-9 说：`Release/` 和 `*.db` 都被 gitignore → 全新克隆没有库 → 后端 `db=missing`，
要库的功能全废。根治有两条路（种子库进仓库 / 代码建 schema），都需要先有一份**结构定义**。

### 做了什么

1. **`backend-ts/export-schema.mjs`**（生成器）：从真实库读 `sqlite_master`，
   导出 **39 张表 / 18 个索引 / 412 行** 的完整 DDL 到 `backend-ts/schema.sql`；
2. **`backend-ts/schema.sql`**（产物）：文件头写清用途（审查 / D-9 的备选方案 / 漂移检查基准），
   并明确标注"**不会被服务自动执行** —— 改成启动建库是待决策项"；
3. **`verify-schema-sql.mjs`**（第十八道防线）：库与快照双向对账 ——
   库有的表快照必须有、快照有的表库里必须还在、两边数量一致。

### 为什么值得做

- 它让 D-9 的两个方案**从"设想"变成"有材料"**：选 A（种子库进仓库）时这份文件就是 schema 文档；
  选 B（代码建库）时这份 DDL 就是起点；
- **不改变任何运行时行为**：没有动启动流程、没有执行建表，纯附加；
- 快照最容易烂，所以配了守卫：谁加了表却没重新导出，测试立刻红。

### 验收

全量 `verify-all.mjs`：**57 通过 / 0 失败 / 0 跳过**（用例 56 → 57）；文档数字/链接守卫全绿。

---

## 终态验收（第 79 轮 · 收官）

一次性确认所有面：

| 项 | 结果 |
|---|---|
| 全量用例 | **56 通过 / 0 失败 / 0 跳过** |
| 前端构建 + 同步 | 通过（5.8s） |
| **19 个守卫逐一单跑** | **19/19 通过** |
| 技术债预算 | server 10,162 ≤ 11,000 / CSS 21,832 ≤ 22,500 / `!important` 3,579 ≤ 3,700 / handlers 2,016 ≤ 2,200 ✅ |

### 终态数字

| 指标 | 审计时 | 终态 |
|---|---|---|
| `server.ts` | 14,347 | **10,162**（−29%） |
| `backend-ts` 生产 / 测试 | 45,343 | **29,646 / 5,566** |
| CSS（7 主文件） | 25,355 | **21,832**；另删 markdown 死资产 3,308 |
| `!important` | 4,534 | **3,579**（−21%） |
| 执行通道 | 5 | **1** |
| `AT_*` 开关 | 87 | **56**（全部有文档 + 退役名单） |
| 用例 | 19 脚本 / 17 套手写网关 | **56 / 1 runner / 1 网关** |
| 结构防线 | 0 | **17 道**（另有 2 个行为测试） |
| UI 组件 | 26 | **23**；`main.jsx` 4,812 → **4,406** |
| 删除文件 | — | **141 个** |
| 文档 | 4 套矛盾 | **1 入口 + 9 份现役 + 3 份归档** |

### 剩下的 5 件事（全部需要产品决策）

已写进 [ROADMAP](docs/ROADMAP.md)，每条都有成本/风险/命令：

1. **身份库删还是接回数据**（1 轮，低风险）
2. **删 `vendor/deepseek-harness`**（2.50GB，一条命令；`vendor/node` 必须留）
3. **种子库进仓库**（1 轮，解决"新机器跑不起来"）
4. **看板去掉工单 tab**（1 轮，中风险，需你定交互）
5. **`!important` 继续降**（建议挂起）

### 收官判断

这一系列从"审计 8 类重复"出发，代码 / 测试 / 文档 / 守卫四个面都已走完：

- 最近 5 轮（75–79）只能靠"换角度核对文档"找到零星过期；
- 原计划的四类扫描（`dshRuntime`、单消费者模块、不可达代码、TODO）**全部是干净的**。

**再往下做的价值已经低于你花 5 分钟做决策的成本。** 目标标记为阻塞，等你从那 5 项里挑一个。

---

## 把"历史 vs 现状"写进文档规矩（2026-11-25）

前几轮反复撞到同一个问题：**同一类"数字过期"，在历史文档里不该改、在现状文档里必须改**。
把这条写进 [docs/README.md](docs/README.md) 的写文档规矩，变成制度而不是我的临时判断。

### 新增第 4 条规矩

| 类型 | 有哪些 | 怎么维护 |
|---|---|---|
| **现状**（描述"现在什么样"） | HANDOFF / ARCHITECTURE / SUMMARY / RUNTIME / DEBT / ROADMAP | **必须有守卫**：数字→`verify-docs-facts`、链接→`verify-docs-links`、开关→`verify-env-docs` |
| **历史**（记录"当时发生了什么"） | PROGRESS / DECISIONS / `archive/` | **标注时间点就行，不追着改** —— 把"降到 1,840"刷成"2,016"会让记录自相矛盾 |

判断标准写成一句话：**读这句话的人需要的是"现在按它做"还是"知道当时怎么想"**。

### 顺带补了两处

1. 第 5 条规矩：**写不了"何时该改"的文档就别写** —— 没有触发条件的建议只是愿望，
   会变成下一个腐烂源；要写就登记进 DEBT 并给出触发条件。
2. README 的"怎么跑验证"更新到实测：**56 个用例、其中 17 道结构防线、`--fast` 是 54 个**
   （原来写"20+3 用例"和"44 个"—— 后者差了 10 个）。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；文档链接 47 条 0 失效。

---

## 核对 `DECISIONS.md` 的引用（2026-11-25）

`DECISIONS.md` 里引用了不少"某文件多少行"——这类最容易过期。核对结果：

| 引用 | 文档写的 | 实测 |
|---|---|---|
| `callMember` | 459 行 | 460 |
| `runMode` | 2,337 行 | 2,337 ✅ |
| `handlers` 对象 | "约 1,840 行" | **2,016 行** |
| `server.ts` | 10,496 | 10,162 |
| `!important` | 3,610 | 3,579 |
| CSS | 21,710 | 21,832 |
| **文中引用的文件** | — | **全部存在（0 个失效）** ✅ |

### 但这次没有改数字 —— 改了反而错

`DECISIONS.md` 是**决策记录**，那些数字的作用是说明"**当时**的量级"
（比如"handlers 从 3,487 降到 1,840"记录的是搬家那会儿的成果）。
把它们刷成今天的值，会让记录自相矛盾（"降到了 2,016 但文中说 1,840"）。

所以做法是：在文件顶部**声明口径** ——

> 这里的行数都是写下当时的实测值，用来说明当时的量级，会随代码演进而过期；
> 要**现在**的数字看 HANDOFF / ARCHITECTURE（那两份有守卫盯着）。2026-11-25 复核：引用的文件全部还在。

### 顺手修了两处"当前状态"描述

`HANDOFF.md` 防线表里有两处会漂的具体数字（链接 29→45 条、UI 调用 116→115），已更新。

### 一个判断

**"历史记录"和"当前状态"要用不同的维护策略**：
- 历史（PROGRESS / DECISIONS）：**标注时间点就行，不追着改**；
- 现状（HANDOFF / ARCHITECTURE / SUMMARY / RUNTIME）：**必须有守卫**，否则一定烂。

这条已体现在各处：docs-facts 只盯四份现状文档，DECISIONS 只做"引用还存在"的检查。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；文档链接 45 条 0 失效。

---

## 核对文档的"语义断言" —— 又抓到 3 处（2026-11-25）

数字有守卫盯着，**语义描述没有**。这轮把 `ARCHITECTURE.md` / `RUNTIME.md` 里
"可验证的行为断言"逐条对照代码。

### 抓到 3 处错

| 文档说法 | 实际 |
|---|---|
| 端口默认 **47991**（便携） | 直接跑 `server.ts` 是 **47900**；Electron 从 **47822** 起找空闲端口再通过 `AT_TS_PORT` 传进去。47991 来自**已删除的 C# 便携启动器** |
| "全部 **41** 个用例（后端 37 + 前端 4）" | 实际 **56**（后端 51 + 前端 5） |
| `callMember` **459** 行 | 实测 **460** 行 |

### 修法 + 加固

1. 三处都改成实测值，端口那条把"直接跑"和"Electron 托管"两条路径写清楚（原来只写一个数）；
2. `verify-docs-facts` 补一条：**`ARCHITECTURE.md` 里的用例总数也要对** ——
   之前只检查 `docs/README`，所以这份架构文档的用例数错了 15 个却没人发现。

### 顺带核对（这两处是对的）

- `handlers` 内联 **85 个** + 18 个 spread ✅
- `runMode` **2,337** 行 ✅

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；文档链接 43 条 0 失效。

---

## 核对文档里的开关默认值 —— 抓到 3 处错（2026-11-25）

上一轮做的"开关总表"是自动生成的，但 `RUNTIME.md` 上半部分**手写的"可靠性开关"表**没人核对。
逐个对照代码：

| 开关 | 文档写的 | 代码实际 |
|---|---|---|
| `AT_TASK_CONCURRENCY` | 默认 **2** | 默认 **4** ❌ |
| `AT_AUTO_REVIEW` | `0` 关闭 | `!== '0'` ✅ |
| `AT_LIVE_WRITE_CHARS` | 1MB | `1024*1024` ✅ |
| `AT_MERGE_DELAY_MS` | 0 | 0 ✅ |
| `AT_PLAN_AUTO_REVIEW` | "开启" | **代码里已不存在** ❌ |
| `AT_TOOL_GUARD` | "关闭，`1` 开启" | **代码里已不存在** ❌ |

两个幽灵开关是随旧计划卡和旧工具网关一起删掉的，文档没跟上。

### 修法

1. 删两行幽灵、把并发上限改成 4，并在表下留一句"2026-11-25 更正"说明为什么；
2. **给守卫补一条**：`RUNTIME.md` 手写段落里提到的开关，必须真的还在代码里 ——
   除非它被登记在 `RETIRED` 名单（名单里每一条也要反过来验证"确实不在代码里"）。

这条新检查第一次跑就报出 **9 个**，其中 7 个是"已知缺口"段落里**故意**保留的历史说明
（`AT_ALLOW_HEADLESS` / `AT_OWN_ENGINE` / `AT_PLAN_*` 等），所以补了 `RETIRED` 名单把它们显式登记，
而不是放宽检查。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；`verify-env-docs` 6 条断言全绿。

---

## 把同一套扫描推广到所有前端文件（2026-11-25）

上一轮在 `main.jsx` 上用的"声明了但只出现一次"扫描，这轮铺到 `ui-react/src` 全部源文件。

### 结果：只剩 5 处，清掉 4 处

| 文件 | 声明 | 情况 |
|---|---|---|
| `components/composer.jsx` | `pickModel` | 模型选择处理器，从没接上 |
| `components/composer.jsx` | `themeMedia` + **3 段孤立注释** | 主题逻辑已搬到 `lib/theme.js`，这里只剩注释和一行 `let` |
| `components/settings-panel.jsx` | `switchEngine` | 引擎切换 UI 已随通道合并下线，处理器留着 |
| `components/identity-panel.jsx` | `startEdit` → 级联 `parseCardPrompt` | 身份卡编辑流程没有入口 |

（第 5 处是 `catch (e) {}` 里的 `e`，属正常写法，不动。）

### 级联又出现一次

删 `startEdit` 之后，只有它调用的 `parseCardPrompt`（9 行）也变成零引用 —— 和上轮删 `readManifest` 后 `manifestPathOf` 变孤儿一样。**清理要反复扫到收敛**。

### 顺带修正文档里的组件行数

`ARCHITECTURE.md` 写着 `settings-panel`(820) / `files-pane`(759)，实测已是 815 / 760，已更正。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；构建通过。

---

## `main.jsx` 死代码 + 一个"测不到的盲区"（2026-11-25）

`main.jsx`（4,812 行）是最后一个没审过的大文件。用 AST 找"文件内定义了但只出现一次"的声明。

### 删掉 24 处声明（393 行）

| 类型 | 例子 |
|---|---|
| 死组件 | **`MiniDock`（189 行）**、`TerminalPanel`（78 行） |
| 死工具函数 | `rectAnchor` / `edgeCenter` / `centerOf` / `circleAnchor`、`groupItem`（47 行）、`Row`、`isTeam` |
| 死常量 | `SIDE_TITLES` / `FALLBACK` / `FLOW_*` 四个 / `MEM_KIND` / `ICON_STYLE` / `hasWebview` |
| 死 ref | `autoBtnRef` / `splitDragRef`、`onFilesResizeDown`、`otherWs` / `directChats` / `deleteCard` |

`main.jsx` **4,812 → 4,406 行**。

### 更重要的：发现死组件检查的盲区

删完 `MiniDock` 后，`verify-no-orphan-components` 突然报出三个"仍被 import 但没渲染"的组件：

> `StepTimeline` / `TicketBoard` / `WorkerCards`

原因：这三个组件**只被 `MiniDock` 渲染** —— 而 `MiniDock` 自己从没被渲染。
第一版检查只问"有没有别处出现 `<X`"，于是"死组件渲染的组件"看起来是活的。

**修法**：把检查改成**可达性分析** —— 从 `main.jsx` 出发，沿 `<X>` / `{X}` 走，
走不到的判死。这才是"死组件"的正确定义。

### 连带清掉 36 个 class 的样式

三个组件删掉后，它们的 36 个 class 在 JSX 里彻底没人用（`ticket-*` / `step-*` / `worker-*`）。
按规则精确删除：整条规则 70 条 + 从 4 个共用选择器里摘掉片段（保留其它选择器）。

CSS **22,028 → 21,832 行**；`!important` **3,610 → 3,579**。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**；构建通过（5.6s）。

---

## 把 `vendor/` 的内部分工固化成守卫（2026-11-25）

上一轮发现"整删 `vendor/` 会挂 LSP 和打包"。这一轮把它变成**不会忘的事**：

### 新增 `verify-vendor-assets.mjs`（第十七道防线）

四条断言：

1. `vendor/node/node.exe` **必须在**（缺了 LSP 起不来、打包会缺文件）；
2. 它的大小合理（>20MB，防损坏/被换）；
3. 代码里**不许**再引用 `vendor/deepseek-harness`（这是"可以删"的前提）；
4. 确实有代码引用 `vendor/node`（这是"必须留"的理由 —— 如果哪天没人用了，文档也该改）。

顺带报告：`vendor/deepseek-harness` 还在时，删掉可回收 ~2.50GB / 14.2 万文件。

> 这条守卫的意义在于：**"哪个子目录能删"是个容易被忘记的细节**。
> 87MB 的 node.exe 藏在 2.5GB 目录里，光看大小会以为是垃圾。

### 验收

全量 `verify-all.mjs`：**56 通过 / 0 失败 / 0 跳过**（用例 55 → 56）。

---

## 后续路线图 + 一个**重要更正**（2026-11-25）

新增 [`docs/ROADMAP.md`](docs/ROADMAP.md)（130 行）：把五个待定项写成**能照着做的步骤**
（改动面 / 为什么 / 命令 / 成本 / 风险），让你用几分钟决定，而不是继续读分析。

### 更正：`vendor/` 不能整删

之前几份文档（包括我给的建议）都写"`vendor/` 2.56GB 已无运行时引用、可删"。**这是错的**，实测：

| 路径 | 大小 | 结论 |
|---|---:|---|
| `vendor/node/node.exe` | **87 MB** | **必须保留** —— `capability/lsp.ts:54` 用它起 LSP；`electron/package.json` 打包时要拷它 |
| `vendor/deepseek-harness/` | **2.50 GB** / 141,745 文件 | 旧 DSH 副本，运行时只从 `engine/` 加载，**可以删** |

已更正 [DEBT](docs/DEBT.md) D-7、[AUDIT-STATUS](docs/AUDIT-STATUS.md) 第 4 条、[SUMMARY](docs/SUMMARY.md)。

> 教训：我之前把"`engine/` 是它的作用副本"直接推成"整个 `vendor/` 没用"，
> 但漏查了 `vendor/node` —— 一个 87MB 的 node.exe 藏在 2.5GB 目录里，
> 一旦按建议整删，**LSP 会挂、打包会缺文件**。这类"目录级判断"必须逐子目录查引用。

### 路线图里的建议顺序

1. **身份库删掉**（1 轮，低风险，`verify-rpc-contract` 兜底）
2. **删 `vendor/deepseek-harness`**（一条命令，省 2.5GB）
3. **种子库进仓库**（1 轮，解决"新机器跑不起来"）
4. **看板里去掉工单 tab**（1 轮，中风险，要你定交互）
5. **`!important` 继续降** —— 建议**挂起**（剩下全是跨选择器竞争，只能人工看视觉）

### 验收

`verify-docs-links`：现役 43 条链接 0 失效；`verify-docs-facts` 四个数字一致；`--fast` 53/55（2 跳过）。

---

## 审 `own/dshRuntime.ts` + 把契约检查补到第三类调用方（2026-11-25）

本来打算在唯一的通道运行时里找"多通道时代留下的分支"。结果：

| 检查 | 结果 |
|---|---|
| `sdk` / `headless` / `channel` / `legacy` 残留 | **0 处** |
| `inproc` / "旧" | 各 1 处，都是普通注释（"旧 provider 名"） |
| `AT_*` 使用 | 10 处，全部有意义（`AT_ROOT` / `AT_DSH_SESSIONS` / `AT_DSH_SANDBOX` / `AT_DSH_FEATURES` / `AT_AGENTS_MAX_BYTES`） |

**结论：这个文件是干净的**，没有通道合并留下的死分支。

### 于是把力气花在契约检查的第三类调用方

后端 RPC 有三类调用方：

1. **前端 UI**（`ask("x")`）—— 早就查了；
2. **团队成员工具**（`own/teamTools.ts` 的 `call("x")`）—— **从没查过**；
3. 外部脚本 / MCP。

第 2 条的风险比 UI 更隐蔽：AI 调了一个不存在的 cmd，只会看到一句错误，
**没人会去追**。已把这条加进 `verify-rpc-contract.mjs`：

> teamTools 调用的 **23 个 cmd**，后端 **全部存在**（0 缺失）。

（后端现有 181 个 handler：85 个内联 + 18 个 rpc 模块；前端用 116 个，工具用 23 个，
其余 65 个是给脚本/MCP 的，正常。）

### 验收

全量 `verify-all.mjs`：**55 通过 / 0 失败 / 0 跳过**（用例数不变，是加强了已有那道防线）。

---

## 终态验收（第 69 轮，2026-11-25）

一次性把能验的全验了：

| 项 | 结果 |
|---|---|
| 全量用例 | **55 通过 / 0 失败 / 0 跳过** |
| 前端构建 + 同步 | 通过（5.7s） |
| 逐个守卫单跑 | **19 个全绿**（14 个后端 + 5 个前端） |
| 文档链接 | 现役 38 条，**0 失效** |
| 文档数字 | server 10,162 / CSS 22,028 / `!important` 3,610 / 用例 55，**全部一致** |

### 终态数字

| 指标 | 审计时 | 终态 |
|---|---|---|
| `server.ts` | 14,347 | **10,162**（−29%） |
| `backend-ts` 生产代码 | 45,343 | **29,646**（−15,697）；测试 5,435 |
| CSS（7 个主文件） | 25,355 | **22,028**（另删 markdown 死资产 3,308） |
| `!important` | 4,534 | **3,610**（−20%） |
| 执行通道 | 5 | **1** |
| `AT_*` 开关 | 87 | **56**（且全部有文档） |
| 用例 | 19 脚本 / 17 套手写网关 | **55 用例 / 1 runner / 1 网关** |
| 自动防线 | 0 | **16** |
| 删除文件 | — | **138 个** |
| 文档 | 4 套矛盾 | **1 入口 + 9 份现役 + 3 份归档** |

`docs/SUMMARY.md` 里的数字也同步到终态（它由 `verify-docs-facts` 守着，改了代码不更新会红）。

---

## 复查审计的"291 个重复 class"：这个指标本身有误导（2026-11-25）

审计原文："CSS 六个主文件 25,354 行，**291 个 class 在 2 个以上文件里重复定义**"。
这句话一直挂在 AUDIT-STATUS 里没复核过，这轮把它量清楚。

### 量出来两个不同的数

| 口径 | 数值 | 含义 |
|---|---:|---|
| 同名 class 出现在 ≥2 个文件 | **274** | **不是重复**：`.on` / `.mini` / `.chip` 这类修饰类，在不同组件里本就该各自定义 |
| 同选择器 + 同声明体，跨文件完整重复 | **8 → 7** | 其中 7 处是 `@keyframes` 的 `to` / `from` / `0%,100%` / `50%` 步骤（分属不同动画，不算重复） |
| 真正该删的 | **1** | `chat.css` 里的 `.pick-card { position: relative; }` 和 `styles.css` 完全一样 |

所以"291"这个数字把"同名"当成了"重复"——按真口径，**跨文件真重复只有 1 处**，已删。

删法：`chat.css` 那行改成注释，指向 `styles.css` 的 team-picker-v1 段（谁提供这个声明写清楚，
下次有人再想加同样一行时会先看到注释）。

### 顺带确认：这轮之前的两项也干净

- **不可达代码**（`return` 之后的语句、`if (false)`）：**0 处**；
- **TODO / FIXME / HACK 标记**：**0 处**。

### 验收

全量 `verify-all.mjs`：**55 通过 / 0 失败 / 0 跳过**；构建通过。

---

## 第十六道防线：开关必须被文档覆盖（2026-11-25）

审计原文："87 个 `AT_*` 环境变量，很多只服务某条回退路径……**配置面比功能面还大**"。

清理后剩 **56 个**，但把代码和文档对了一遍，发现一个更难缠的问题：

> **代码里有 45 个开关，文档里根本没提过。**

也就是说它们"能调，但没人知道存在"——这比多更糟：改行为时你以为没有开关，其实有。

### 做法：自动生成总表 + 守卫

1. `docs/RUNTIME.md` 末尾加了**自动生成的开关总表**（56 行）：
   开关 / 默认值 / 定义处（`文件:行号`）/ 被引用几次。夹在 `<!-- BEGIN:env-table -->` 标记里，
   可以重复生成、不会手改打架；
2. 新增 `verify-env-docs.mjs` 五条断言：
   - 代码读的每个开关都在 RUNTIME.md 里出现；
   - 那张表存在；
   - 表**覆盖全部**开关（过期就重新生成）；
   - 表里**没有已删除**的开关；
   - 开关数与代码一致。

### 默认值是怎么抽的

从 `process.env.AT_X ?? 12000`、`Number(... ?? 5)`、`=== '1'` 这些形态里推，
推不出来就写 `—`（以代码为准）。**宁可留空也不编** —— 编一个错的默认值，比没有更误导。

### 验收

全量 `verify-all.mjs`：**55 通过 / 0 失败 / 0 跳过**（用例 54 → 55）。

---

## 复查"测试脚本三套"：网关已全收编，补一条卫生检查（2026-11-25）

审计原文："19 个 verify-*.mjs，**17 个各自重写一遍假 OpenAI SSE 网关**"。

### 复查结果：这一条已经彻底解决

| 检查 | 结果 |
|---|---|
| 用例总数 | **54**（后端 49 + 前端 5） |
| 用共享假网关 `verify-lib/mock-llm.mjs` | **17 个** |
| **自己手写网关** | **0 个** |
| 不需要网关 | 37 个 |

顺便查了一个更危险的东西：**有没有"失败也退出 0"的用例**（忘了设 `process.exitCode`）——
**0 个**。48 个带 `check()` 的用例全都设了退出码。

### 新增 `verify-test-hygiene.mjs`（第十五道防线）

三条断言，都针对"测试设施会腐坏"这个方向：

1. **不许手写假网关** —— 自己 `createServer` 又拼 `text/event-stream` 的判失败
   （它一定会和模拟网关的协议漂移，这正是审计抱怨的那 17 份拷贝的成因）；
2. **失败必须能被 runner 看见** —— 带 `check()` 的文件必须设 `process.exitCode` 或抛错，
   否则"测试永远是绿的"，比没有测试更糟；
3. **不许自我跳过** —— 不许用 `process.exit(0)` 当"临时跳过"。

> 写这条时踩了个小坑：`verify-all.mjs`（runner 自己）也被扫进来了，它的 `process.exit(0)`
> 是正常退出。已排除 runner 自身。

### 一个没做的事（记账）

48 个用例各自重复定义 `check()`（逐字相同的 3 行 × 46 份，约 480 行）。
抽成 `verify-lib/assert.mjs` 能减掉这些重复，但要动 48 个文件的尾部（退出码写法各不相同），
**风险大于收益**，所以这轮只加检查不动结构。已记在 [DEBT](docs/DEBT.md) D-11 附近。

### 验收

全量 `verify-all.mjs`：**54 通过 / 0 失败 / 0 跳过**（用例 53 → 54）。

---

## 清 `markdown/` 子树：3,308 行死代码（2026-11-25）

`ui-react/src/markdown/` 是从组件库搬来的一棵子树（41 个 ts/tsx + 45 个 CSS Module），
这次整理一直没碰过它。用"从外部入口做可达性"的方式查了一遍。

### 结果：36 个 CSS Module + 5 个源文件没有任何引用

| 类型 | 数量 | 行数 |
|---|---:|---:|
| 不可达的 `.ts/.tsx`（`artwork` / `JsonBlock` / `plain-text` / `props` / `quote-text`） | 5 | 327 |
| 全仓库没人 `import` 的 `.module.css`（`Menu` / `JsonTree` / `TerminalBlock` / `Toast` / `WebBlock` …） | 36 | 2,981 |

这些 CSS Module 对应的**组件根本不在这个仓库里** —— 是当初搬库时多拷的。
删完 `npm run build:electron` 照过，可达性复查：外部入口 1 个、可达 36 个、**不可达 0 个**。

### 补一条检查

`verify-css-integrity.mjs` 加了第 6 条：**每个 `.module.css` 都必须被至少一个源文件 import**。
不然以后搬库又会悄悄堆一堆用不上的样式。

### 验收

全量 `verify-all.mjs`：**53 通过 / 0 失败 / 0 跳过**；构建通过。

---

## 查"全新机器能不能跑"——发现一个静默陷阱（2026-11-25）

本来打算查"同一张表是否被重复定义"（结果：22 张表各定义一次，没有漂移）。
顺手做了个更狠的实验：**拿空库启动后端**，看它能不能自建出表。

### 结论：不能，而且失败得很安静

| 观察 | 事实 |
|---|---|
| 进程 | **正常起来**，`/health` 返回 200 |
| 日志 | 只有一句 `db=missing`，没说怎么办 |
| 库文件 | **根本没被创建** |
| 迁移 | `[binding] 迁移失败： no such table: groups` |
| 种子库 | `Release/` 和 `*.db` 都在 `.gitignore` 里 → **全新克隆没有库** |

也就是说：新同事 clone 下来、按 README 启动 → 进程是绿的、健康检查是过的，
但**所有要数据库的功能全废**，而日志让人无从下手。

### 做了什么

1. **补一条能照着做的告警**（`server.ts`，11 行）：数据库不存在时打印期望路径 +
   "从另一台已运行的机器拷一份 / 恢复备份" + 一句"本项目不会在空库上自动建表"；
2. **新增 `verify-missing-db.mjs`**（6 条断言）：没有库时进程不崩、日志含"数据库不存在"、
   含期望路径、含处置办法、要库的 RPC 有响应且返回 `ok:false` 提到数据库；
3. **改写 DEBT D-9**：从"可能缺表"改成有证据的描述 + 根治方向（种子库进仓库/安装包，
   或在代码里建 schema）—— 这是**发布决策**，不是我能单方面定的。

`server.ts` 10,151 → **10,162 行**（数字守卫立刻让四份文档更新）。

### 验收

全量 `verify-all.mjs`：**53 通过 / 0 失败 / 0 跳过**（用例 52 → 53）。

---

## 第十三道防线：SQL 列名对账（+ 清一个历史探针）(2026-11-25)

### 删掉 `probe/gateway-fix-verify.ts`（133 行）

探针目录自己的规矩写着："问题修完、结论写进代码注释后，这个探针就该删了"。
这个脚本是某次网关修复的回归确认，结论已经在 `own/llm.ts` 的注释里（"国产网关拒绝
developer role，实测 400"），而且 `gateway-compat-probe.ts` 还留着做同类确认。
`probe/README.md` 的删除记录也补上了它。

现在 `probe/` 14 个脚本，全部 import 链完好（写了个一次性脚本扫过）。

### 新增 `verify-sql-columns.mjs`

SQL 写在字符串里，**列名写错不会有任何静态报错** —— 只在运行到那条分支时
`no such column`，而测试未必覆盖那条分支。

做法：把三处 schema 合并成"唯一标准"，再对账代码里的 `INSERT INTO t (a,b)` / `UPDATE t SET a=…`：

1. 代码里的 `CREATE TABLE`（新库靠它建）；
2. 代码里的 `ALTER TABLE … ADD COLUMN`（老库升级靠它补）；
3. 真实库 `Release/data/agentteams.db`（`tickets` / `agents` / `groups` 这些老表只在库里）。

### 第一版全是误报（值得记）

第一版只拿**库文件**当标准，报出 5 个"错误"，逐个查下来 **0 个是真的**：

| 报告 | 真相 |
|---|---|
| `board.ts: INSERT tickets(')` / `('created_by)` | 那是动态拼接的列（`${cols.join(',')}`），解析器把代码文本当成了列名 |
| `delegations(depth)` / `pending_questions(kind)` / `(detail)` | 这些列由 `ALTER TABLE … ADD COLUMN` 在启动时补，当时的库文件还没执行过 |

所以改成"三处合并 + 动态列直接跳过（宁漏不误报）"后，问题归零。

### 验收

全量 `verify-all.mjs`：**52 通过 / 0 失败 / 0 跳过**（用例 51 → 52）。

---

## 第十二道防线：死导出（又清出 7 个）(2026-11-25)

上一轮查"只有测试在用"的后端函数，结果只有 2 个、而且都合理（一个是巡检生命周期 API，
一个是纯函数）。这轮把检查做成自动的，顺便发现真死的东西。

### 清掉的 7 个导出

| 位置 | 内容 |
|---|---|
| `own/approval.ts` | `allowAllGate` / `denyAllGate`（"测试用"的两个 gate 实现，测试根本没用） |
| `core/agentctx.ts` | `READS_BEGIN` / `READS_END`（`.read-manifest` 的机器区块标记，旧提示词组装器删了之后就没人用） |
| `core/planPolicy.ts` | **`PLAN_POLICY`（21 行）** —— 旧 JSON 计划流程的提示词，随旧计划卡一起该删的 |
| `rpc/team.ts` | `TEAM_NEED_DB = [] as const`（空数组壳子） |
| `rpc/terminal.ts` | `TERMINAL_RPC_NAMES`（"给日志/诊断用"，实际没人读） |
| `ui-react` | `dedupeHandoffs`、`canHighlight`（死函数）+ 3 个多余的 `export` |

`planPolicy.ts` 70 → **45 行**，文件头注释也一并改成描述现状（不再提已删的第二套 JSON 流程）。

### 新增 `verify-dead-exports.mjs`

三层判定：

1. **任何地方（含所在文件）都没引用** → 真死，判失败；
2. **只在所在文件里用** → 导出多余（能改非导出），**只统计不失败**（现在 39 个，属良性）；
3. **只有测试在用** → 是"测试缝"，必须登记在 `SEAMS` 里；登记了却没人用也算失败。

### 一个自己踩的坑

第一版把 `dedupeEvents` 的 `export` 删了 —— **测试在用它**（`verify-flow-events.mjs` 直接 import）。
测试立刻红。于是在 `SEAMS` 里登记：`dedupeEvents` / `dshSessionIdOf` / `stopWatchdog` / `BUILD_DIRS`。

另外 `verify-lib/mock-llm.mjs` 被误判为生产代码（文件名不以 `verify-` 开头），
导致共享假网关的 `startMockLlm` 被当成死导出 —— 判定里补了"路径含 `verify-lib` 也算测试"。

### 验收

全量 `verify-all.mjs`：**51 通过 / 0 失败 / 0 跳过**（用例 50 → 51）。

---

## 第十一道防线：Electron IPC（又删了 93 行死代码）(2026-11-25)

上一轮发现"删了用法、忘了删实现"，这轮把同样的怀疑转向 Electron 壳。

### 扫出三个死通道

| 通道 | 情况 |
|---|---|
| `skills:list` | **78 行扫盘逻辑**（扫各磁盘根找 skill 目录），前端从来不调 `agentTeams.skills.list` |
| `fs:openPath` | 9 行，没有任何调用点 |
| `at:bridge` | 4 行 + preload 的 `bridge()`，从来没人用 |

`electron/main.js` 619 → **526 行**，preload 从 13 个方法减到 11 个，两边严格一一对应。

### 新增 `verify-electron-ipc.mjs`：三向对账

1. `preload` 里 `ipcRenderer.invoke("x")` 的每个 x，`main.js` 必须有 `ipcMain.handle("x")`；
2. `main.js` 里每个 handler，preload 必须有对应暴露（否则前端根本调不到）；
3. preload 暴露的每个方法，`ui-react/src` 里必须有人用。

第 3 条留了一个**通用名例外**（`invoke` / `state` / `close` / `reveal` —— 这些词在别处也出现，
静态匹配不可靠），只做提示不判失败，且名单同样"只许变短"。

### 验收

全量 `verify-all.mjs`：**50 通过 / 0 失败 / 0 跳过**（用例 49 → 50）。

---

## 第十道防线：死组件（又删掉 512 行）(2026-11-25)

上一轮说"能自动证明的检查清单空了"——**这轮就被打脸了**：想到了"UI 里有没有导出了但从不渲染的组件"。

### 扫出两个

| 文件 | 行数 | 情况 |
|---|---:|---|
| `ui-react/src/taskflow.jsx` | 192 | `main.jsx` 里 **import 了，但从未渲染**（`<TaskFlow` 一次都没出现） |
| `ui-react/src/GenBackdrop.jsx` | 320 | `main.jsx` 里注释写着"2026-11-23 已移除"，但**文件本身没删**，也没人 import |

两个都删了，`npm run build:electron` 通过。

顺带把 `verify-css-integrity` 的允许名单从 **39 → 20**（taskflow 的 19 个 class 随组件一起消失）——
这正是那条"名单只许变短"的规则在起作用。

### 新增 `verify-no-orphan-components.mjs`

规则：组件的 `export function X` / `export default function X`，如果
**没有任何其它文件出现 `<X`**，且**没有文件 import 它** → 判死。
"只 import 不渲染"也算死（半死同样该删或接线）。

现在 32 个组件全部有渲染点。

### 一点反省

我上一轮说"清单空了"，其实只是**没想到**这类检查。真正该说的是：
每次删功能时，都要问一句"删干净了吗"——而这轮的两个残留，都是"删了用法、忘了删文件"。

### 验收

全量 `verify-all.mjs`：**49 通过 / 0 失败 / 0 跳过**（用例 48 → 49）；
`verify-css-integrity`：810 个 class 全部有样式（允许 20 个历史无样式）。

---

## 技术债登记册 + 预算警报（2026-11-25）

清理完的东西**会缓慢长回去**。这轮把"以后再说"变成可执行的东西：

### 一、[`docs/DEBT.md`](docs/DEBT.md)：每条债都带触发条件

| 类 | 内容 |
|---|---|
| 有触发条件的（自动盯） | D-1 `server.ts` ≤ 11,000 行 / D-2 CSS ≤ 22,500 / D-3 `!important` ≤ 3,700 / D-4 `handlers` ≤ 2,200 行 |
| 等决策的 | D-5 身份库 / D-6 视图 5→3 / D-7 `vendor/` |
| 不修也活着的 | 13 张历史空表、`tickets` 不由 TS 建表、39 个无样式 class、64 个前端不调的 handler、15 个 probe、`.run` 15GB、慢 e2e 偶发、`runMode` 2,337 行 |
| 已还掉的 | 15 条（留档，防止下次有人重新提同一个方案） |

写这份文档时立了一条规矩：**没有触发条件的不要写** —— 那叫"愿望"，不叫"债"。

### 二、[`verify-debt-budget.mjs`](backend-ts/verify-debt-budget.mjs)：越线就红

四个预算 + 一条反向检查（**文档里的预算数字必须和脚本里的一致**，防止"文档说 11,000、脚本写 12,000"）。

> 预算不是"不许涨"，是"涨之前先想一下"。真要涨：改脚本数字 → 提交说明写原因 → 同步 DEBT.md。

### 三、接线

`docs/README.md` 索引加了一行（"想加功能 / 觉得某处该重构" 时看它）；
`docs/HANDOFF.md` 的防线表加了第 9 条；`verify-docs-links` 的白名单加上了它（现役链接 32 → 37，0 失效）。

### 验收

全量 `verify-all.mjs`：**48 通过 / 0 失败 / 0 跳过**（用例 47 → 48）。

---

## 给 CSS 补上"删多了会被抓"的检查（2026-11-25）

这轮 CSS 删了 3,328 行。**最大的风险是删掉还在用的规则** —— 界面不会报错，只是"裸奔"。
现有的 `verify-css-integrity` 只查结构（花括号配平、空规则、重复声明），**不查"JSX 还在用"**。

### 先做体检：39 个 class 在 JSX 里用了但 CSS 里没有

逐个回查 `git HEAD` 的七个 CSS 文件：

> **0 个是这轮删的**，39 个在改动之前就没有样式。

其中 24 个集中在 `taskflow.jsx`（实验视图，样式没写完）、其余是语义钩子
（`pty-fail`、`tg-extra-edge`、`tk-evidence-btn` 之类，给查询/测试用）。

### 再补检查（加进 `verify-css-integrity.mjs`）

两条断言：

1. **JSX 里 `className` 用到的 class，必须在某个 CSS 里定义** —— 允许名单里那 39 个例外；
2. **允许名单只许变短**：如果某项其实已经有样式了，说明名单过期，要求删掉它。

第 2 条是关键 —— 否则名单会变成"永久豁免"，越积越多，最后形同虚设。

### 口径说明

- CSS 侧扫描包含 `markdown/*.module.css`（49 个 CSS Modules），否则会误报一大片；
- JSX 侧只取 `className="..."` 和模板串里的**静态片段**（`${}` 里的动态名不纳入，无法静态判定）。

### 验收

`verify-css-integrity`：829 个 class 全部有样式（允许 39 个历史无样式）、允许名单无过期项；
全量 `verify-all.mjs`：**47 通过 / 0 失败 / 0 跳过**。

---

## 第八道防线：前后端 RPC 契约（2026-11-25）

整轮整理删了不少 RPC（`mdRender`、`pendingPlan`、`reviewPlan`、`decisionGate*`、`agentMemory*`…）。
**如果前端还留着对它们的调用，运行时就是 404** —— 而语法检查、单元测试、e2e 都抓不到
（e2e 只走少数几条路径）。

新增 [`verify-rpc-contract.mjs`](backend-ts/verify-rpc-contract.mjs)，双向对账：

1. 从 `server.ts` 的 `handlers` 取内联成员（85 个）+ 18 个 `rpc/*.ts` 工厂 `return {}` 里的 key；
2. 从 `ui-react/src` 里提取所有 `ask("xxx")` 调用（117 个不同命令）；
3. **前端调的必须在后端存在** —— 不满足直接失败（真 bug）；
4. 后端有、前端没调的只提示，不判失败。

### 结果

**117 个前端调用，后端一个都不缺** —— 说明这轮删 RPC 时前端引用都清干净了。
（这条不是运气：之前每删一个 RPC 都同步删了 UI 调用。）

后端有 64 个 handler 前端没调，绝大多数是给**团队成员工具**用的
（`board*`、`delegate*`、`bus*` 走 `/cmd`，不经过 UI），属于正常。

### 验收

全量 `verify-all.mjs`：**47 通过 / 0 失败 / 0 跳过**（用例 46 → 47）。
`verify-docs-facts` 立刻抓到"文档还写着 46"并要求更新 —— 这正是它该干的事。

---

## 一页给决策者的成果摘要（2026-11-25）

前面几十份记录都是写给开发者的。补一份 [`docs/SUMMARY.md`](docs/SUMMARY.md)（80 行），
写给**要决定"还要不要继续"的人**：

| 节 | 内容 |
|---|---|
| 一句话 | 能机械证明安全的全做完了，代码 −29%，每项都有防线，剩 4 件要产品判断 |
| 一、审计 8 类 | 逐条对比"审计说 → 现在"，含第 7 条（身份）明确标注"待决定" |
| 二、可量化结果 | 行数 / `!important` / 通道数 / 环境变量 / 用例 / 文档六行对照 + **顺手修掉的 4 个真缺陷** |
| 三、投入 | 56 轮、删 94 个文件、期间没有一次改到跑不起来 |
| 四、剩下 4 件事 | **每件都写"不做的代价 / 做的代价"**，而不是只列问题 |
| 五、建议 | 先定身份库；视图合并只删重复入口不动版面；另两件可以挂 |
| 六、怎么验证 | 一条命令 + "这份摘要的数字由 `verify-docs-facts` 自动核对" |

### 让摘要不会悄悄过期

- `verify-docs-facts.mjs` 的检查名单里加上了 `docs/SUMMARY.md` —— server 行数、CSS 行数对不上就红；
- `verify-docs-links.mjs` 的现役名单也加了它；
- `docs/README.md` 索引第一行指向它（决策者先看到的是摘要，不是变更日志）。

### 验收

全量 `verify-all.mjs`：**46 通过 / 0 失败 / 0 跳过**；现役文档 32 条链接 0 失效。

---

## 把七道防线写进交接文档（2026-11-25）

`HANDOFF.md` 的"验证方式"一节原来只有三条命令，没说**每道防线守什么**。
结果是：用例红了，接手的人只知道"挂了"，不知道"动到了什么"。

现在有了一张表，三列：**用例 / 守什么 / 红了通常意味着什么**。

| 用例 | 守什么 |
|---|---|
| `verify-imports` | 语法 + 相对 import 断链 |
| `verify-rpc-wiring` | `rpc/*` 工厂都被 import 且展开、没展开不存在的 |
| `verify-docs-links` | 现役文档 29 条相对链接 |
| `verify-docs-facts` | 四个常被引用的数字与实测一致 |
| `verify-no-mojibake` | 注释里没有 `??` 乱码 |
| `verify-css-integrity` | CSS 重复/空规则/被完全覆盖的声明 |
| `verify-watchdog` | 卡死阈值只有一份且与通道名无关 |

顺带在同一个位置补了两条**操作经验**（原来散落在 PROGRESS 里，接手的人看不到）：

- `verify-imports` 只查语法，**查不到运行时错误** —— 三次事故都是靠"搬完立刻写会真正调用它的用例"抓的；
- `verify-dsh-planmode-server` 偶发 `ECONNRESET` 是环境性的（复制主库时的并发写），单独重跑即可，
  **不要加自动重试** —— 那会连真 bug 一起放过。

`HANDOFF.md` 99 → 117 行；仍然只讲"接手第一天要用的东西"，不堆细节。

### 验收

`verify-docs-links` 0 失效；`verify-docs-facts` 四个数字全绿。

---

## 文档数字全量复核 + 数字守卫（2026-11-25）

上一轮证明"重新实测"能挖出真问题，这轮把同样方法用到**剩下三份文档**（HANDOFF / ARCHITECTURE /
docs/README）——结果：**引用的数字几乎全是旧的**。修正 16 处，并加了一个守卫防止再烂。

### 修正了什么

| 数字 | 文档写的 | 实测 |
|---|---|---|
| `server.ts` | 10,185 | **10,151** |
| `handlers` 内联成员 | 103 个 / 1,600 行 | **85 个 / 1,427 行** |
| `backend-ts` 总行数 | 34,257 | **34,406** |
| CSS（七个文件） | 21,710 | **22,027** |
| `core/` | 15 个 / 4,599 | 15 个 / **4,532** |
| `capability/` | 19 个 / 5,957 | 19 个 / **5,903** |
| 用例 | 45 | **46**（含本轮新增的守卫自己） |

### 两个错因

1. **CSS 少算了一个文件**：`21,710` 是六个文件的和，漏了 `plan-dsh.css`（317 行）。
   和 22,027 差 317 —— 正好对上，说明不是"又长回去了"，而是**一开始就数错了**。
2. **`handlers` 把 spread 也算成了成员**：旧统计脚本只跳过名字以 `...` 开头的属性，
   而 spread 的 `p.name` 是 `undefined`，于是 18 个 `...createXxxRpc()` 被当成 18 个普通成员 ——
   103 − 18 = 85，正好对上。

> 这两条都是"统计口径错"而不是"代码变了"，所以**光改数字没用**，得把口径写进脚本。

### 新增 `verify-docs-facts.mjs`：钉住四个最常被引用的数字

只钉 **四个**（不追求全覆盖，追求"别静悄悄地错"）：

- `server.ts` 行数、七个 CSS 文件合计行数、`!important` 个数 —— 在 HANDOFF / ARCHITECTURE /
  AUDIT-STATUS 三处都要一致；
- 用例总数 —— 在 `docs/README` 的运行说明里要对。

对不上就失败并告诉你"该改成什么"。**故意不加更多数字**：维护成本会超过收益。

### 验收

全量 `verify-all.mjs`：**46 通过 / 0 失败 / 0 跳过**（用例 45 → 46）。

---

## 复核审计状态：又揪出一个"死开关"（2026-11-25）

五十多轮改动之后，`AUDIT-STATUS.md` 里的数字和状态标记开始对不上。逐条复核（数字全部重新实测），
修正 10 处，其中 **1 处是真问题，不是文档问题**。

### 真问题：卡死阈值的三档表是死的

`capability/watchdog.ts` 里原本按通道给三档阈值：

```ts
const STALL_BY_CHANNEL = { sdk: 120000, headless: 90000, inproc: 300000 }
const limit = STALL_BY_CHANNEL[state.channel] ?? stallMs
```

通道合并成 DSH 之后，调用方写的是 `beginRun(gid, member.name, 'dsh')` —— **`'dsh'` 不在表里**，
于是每次判定都走 `?? stallMs` 兜底，而 `stallMs` 的初值恰好是 `headless` 那一档。

后果：**阈值是"碰巧"生效的**，而且 DSH 实际拿到 90s（旧 headless 值），比旧 sdk 的 120s 更激进 ——
推理模型思考久一点就可能被误判卡死。三个旧通道的环境变量（`AT_STALL_SDK_MS` 等）也成了死开关。

修法：只留一个 `AT_STALL_MS`（默认 **120s**，沿用旧 sdk 的保守值），删掉按通道查表、
删掉 `snapshot()` 里的 `stallMsByChannel`（前端只读 `stallMs`，没用到它）。
顺带给巡检定时器加了 `unref()` 并导出 `stopWatchdog()`，方便测试收尾。

[`verify-watchdog.mjs`](backend-ts/verify-watchdog.mjs)：**8 条断言** ——
默认 120s、`snapshot` 不再有按通道的表、**传 `'dsh'`/`'sdk'`/`'headless'`/`'inproc'` 阈值都一致**、
`startWatchdog` 能覆盖、在跑列表与进度记账。

### 文档侧改了 10 处

`callMember` 861→**460 行**、`server.ts` 10,185→**10,151**、用例 41→**45**、
`identity-panel` 583→**582**、`??` 乱码注释 ⚪→**✅**（已修完+守卫）、
现役文档 5→**7 份**、零调用导出 **34 个**（25+9）、失效 import **50 个**（37+13）、
`AT_*` 55→**60 个**（实测，不含 probe）、`handlers` 3,487→**对象 2,016 行**。

### 验收

全量 `verify-all.mjs`：**45 通过 / 0 失败 / 0 跳过**（用例 44 → 45）。

---

## 变更日志本身加了导航（2026-11-25）

`PROGRESS.md` 长到 1,772 行、51 个章节，**没有标题也没有目录**，而且首节还是 11-24 的
（被后面几十轮的新记录围在中间，读起来像"最上面那条是旧的"）。

三件事：

1. **加标题和读法**：顶部说明"最新在上"，并指向 `HANDOFF`（现在什么状态）、`DECISIONS`
   （为什么没做）、`ARCHITECTURE`（代码在哪）—— 日志只负责"发生过什么"。
2. **加分组索引**：51 节按日期分 5 组（11-25 系列 / 11-24 / 11-23 / 11-13 / 11-08）。
   索引是从标题**自动生成**的，避免手写漏项。
3. **修正顺序**：把顶部那节 11-24 的记录挪回 11-24 组首，让全文严格"新在上"。

> 索引里踩了个小坑：有三个标题的日期不在括号开头
> （如「（+ 一次事故复盘，2026-11-25）」），第一版正则匹配不到，全被归进"更早"组。
> 改成"取标题里最后一个日期"才对 —— 因为有些标题正文里会引用更早的日期。

### 验收

`verify-all.mjs --fast`：42 通过 / 0 失败 / 2 跳过；`verify-docs-links`：现役 29 条链接 0 失效。

---

## 文档合并：计划文档归档（2026-11-25）

`docs/CONSOLIDATION-PLAN.md`（281 行）是 2026-11-24 的分期方案，P0–P4 全做完、P5/P6 做完能机械
证明的部分 —— 它和 `AUDIT-STATUS.md`（现状）、`HANDOFF.md`（待办）大量重复，违反"一份事实只写一处"。

处理：**移进 `docs/archive/`**（不是删），顶部加归档横幅指向现役三份文档，正文保留当时的行级清单作历史。

顺带把其中**仍然有用的一条事实**搬进现役文档，避免随归档一起埋掉：

> 「5 个看板」其实是 **1 个容器（FlowBoard）+ 4 个视图（MemberBoard / TaskGraph / RunPanel / TicketBoard）**。
> 真正重复的不是页面，而是每个视图各算一遍 lane / edge / steps 的聚合（已抽进 `flowEvents.js`）。

已写进 [AUDIT-STATUS.md](docs/AUDIT-STATUS.md) 第 8 条 —— 这条能解释"为什么视图数还是 5，但重复已经消了"。

同时修正 `docs/README.md` 里过期的用例数（20+3 → **40+4**），并更新链接检查的现役清单。

### 验收

- `verify-docs-links`：现役 29 条链接 **0 失效**；
- 全量 `verify-all.mjs`：**44 通过 / 0 失败 / 0 跳过**。

---

## 乱码注释一次修完（150 行）+ 守卫（2026-11-25）

审计说 `server.ts` 里有 231 处 `??` 乱码注释，"已经不可读，属于负资产"。
实测：**注释里含 `??` 的行 138 行**（审计数偏高，剩下的 `??` 是代码里的空值合并）。

### 关键发现：原始注释在 git 里是好的

`git show HEAD:backend-ts/server.ts` 里**一行乱码都没有** —— 说明这些 `??` 不是历史遗留，
而是**编辑过程中**被某个写文件环节弄坏的（中文字符被替换成 `??`）。

所以不用猜原文：把 `??` 当通配符（1~4 个字），去 HEAD 的同一文件里找**唯一匹配**的行，直接还原。

结果：**138 行里 136 行一次匹配成功**；剩 2 行是这轮会话里新写的注释（HEAD 里没有），手写补全。

### 搬迁把乱码带进了新模块

搬 handlers 时，那 12 行乱码注释也跟着进了 `rpc/{decisions,members,runcontrol,tasks,thread}.ts`。
同样方法还原，但要多做一步：**去掉空白再比对** —— 因为搬动时缩进变了，
直接按原样匹配会 0 命中（第一次就踩了这个坑）。

### 新增守卫 `verify-no-mojibake.mjs`

- 扫 215 个源码文件，任何**纯注释行**里出现 `??` 就失败（代码里的 `a ?? b` 不算）；
- 顺带断言"HEAD 版本本身没有乱码"，把"这是编辑过程引入的"钉住 —— 万一以后又出现，
  说明是某个工具/脚本写文件时在毁中文，而不是有人手工写的。

### 验收

全量 `verify-all.mjs`：**44 通过 / 0 失败 / 0 跳过**（用例 43 → 44）。

---

## 第三轮死代码清扫（2026-11-25）

40 多轮删改之后重新扫一遍，结果：

| 检查 | 结果 |
|---|---|
| 零 import 的模块 | **0** |
| 全仓库零调用的导出函数 | **8 个**（清完后又级联揪出 1 个） |
| 未使用的 import | **13 个**（全在 `server.ts`） |

### 删掉的 9 个函数

| 文件 | 函数 | 为什么会变成孤儿 |
|---|---|---|
| `capability/approvals.ts` | `updateApproval` | 旧计划卡的"改 payload"路径删了 |
| `capability/auto.ts` | `markRunAuto` | 自动模式的旧分支删了 |
| `capability/procrun.ts` | `getRunLogs` | 运行日志改走别处 |
| `capability/watchdog.ts` | `consumeStall` / `markRecover` | 停摆判定简化后没人调 |
| `core/agentctx.ts` | `readManifest` / `cardDirOf` / `manifestPathOf` | 旧提示词组装器删了（第三个是删前两个后级联暴露的） |
| `core/runtime.ts` | `trackActiveRun` | 旧的"活跃轮次"账本删了 |

**级联值得注意**：删 `readManifest` 之后 `manifestPathOf` 才变成零调用 —— 所以清理脚本要**反复扫到收敛**
（这次用了 5 轮上限的循环，第 2 轮就干净了）。

### 13 个未使用 import

全在 `server.ts`，都是这几轮搬 RPC/删分支留下的：`cpSync` `renameSync` `rmSync` `pathSep`
`encryptKey` `invalidateKeys` `callMcpTool` `listMcpTools` `stageRootFor` `postMsg`
`listApprovals` `expireApprovals` `ApprovalKind`。现在全仓库未用 import **0 个**。

`server.ts` 10,185 → **10,151**。

### 验收

全量 `verify-all.mjs`：**43 通过 / 0 失败 / 0 跳过**。

---

## 两个"结构守门"测试（2026-11-25）

拆完 18 个 `rpc/` 模块、重写完文档之后，补两道自动检查 —— 这两类错误**语法检查抓不到**。

### 1. `verify-rpc-wiring.mjs` —— RPC 接线对账

拆分后的静默失效模式：**工厂写了、导出了，但忘了在 `server.ts` 里 `...createXxxRpc()` 展开** ——
语法没错、import 也通，只是那几个 RPC 凭空消失（前端调到才 404）。反过来也一样。

对账（23 条断言）：18 个工厂是否都被 import、是否都被展开、有没有展开不存在的工厂、
有没有"写了但没接线"的文件、每个工厂确实 `return {`。

### 2. `verify-docs-links.mjs` —— 文档相对链接

审计最后一条抱怨是"文档过时"。数据过时靠重写解决，**链接腐烂**靠这个：
删文件/改路径后，文档里指向它的链接会静默 404 —— 比没有链接更糟。

- 现役 10 份文档：链接必须全部有效（**28 条，现在 0 失效**）；
- 历史文档（`PROGRESS.md`、`docs/archive/`）：只打印不判失败。

**第一次跑就抓到 2 条真失效**：`docs/AUDIT-STATUS.md` 里写 `.run/README.md`，
但文档在 `docs/` 下，正确路径是 `../.run/README.md` —— 已修。

### 验收

全量 `verify-all.mjs`：**43 通过 / 0 失败 / 0 跳过**（用例 41 → 43）。

### 一个观察：慢用例偶发 ECONNRESET

首次全量跑时 `verify-dsh-planmode-server` 出现过一次 `fetch failed / ECONNRESET` 并跑了 622 秒；
**单独重跑 7.7s 通过，再跑全量 43/43 通过**。判断是环境性抖动（该用例要先复制一份主库，
而当时有一个 2026-11-24 起就在跑的后端进程占着主库）。

没有用"自动重试"掩盖它，只记在这里：**偶发失败先单独重跑一次**；变成常态再查复制库的并发写。

---

## 全量回归 + 交接说明（2026-11-25）

**全量 41 个用例：41 通过 / 0 失败 / 0 跳过**（含两个起真后端的产品级 e2e）；
`npm run build:electron` 通过、`electron/ui` 已同步。

新增 [`docs/HANDOFF.md`](docs/HANDOFF.md)，给"第一次接手 / 隔几周回来"的人：

1. 一句话现状；
2. **先跑什么**（`verify-all.mjs` 一个入口）；
3. 做完了什么（一张审计时 vs 现在的对照表，数字全部实测）；
4. 代码现在长什么样（entry / rpc / core / capability / own）；
5. **剩下的 4 件事**（全是产品决策，附影响面）；
6. 从哪继续（改功能 / 改行为 / 加删功能各自的入口）；
7. **已知的坑**（跨行正则、给常量注入可变状态、传整个 handlers、只跑语法检查、.ps1 编码）。

`docs/README.md` 的文档索引已把它放到第一位 —— 接手先读它。

---

## ARCHITECTURE.md 按真实结构重写（2026-11-25）

旧文档是 2026-11-22 生成的快照，**下半部分全是历史描述**（own 引擎 / inproc / headless / C#、
"195 个 RPC"、"39 张表"、"context.ts 173 行"…）。审计里"文档四套、数据过时"说的就是它。

这轮按**实测数据**重写（数据全部用脚本从代码和库里读出来，不是估的）：

| 章节 | 内容 |
|---|---|
| 现状 | 一条 DSH 通道、一个 `/cmd`、一个测试入口 |
| 进程拓扑 | Electron → server.ts → DB / DSH / 团队工具 |
| 后端结构 | `server.ts` 10,185 + **`rpc/` 18 个模块（逐个列出行数和职责）** + core 15 + capability 19 + own 8 |
| 数据表 | TS 建的 **22 张**、DB 里实际 **39 张**、其中 **13 张是 0 行历史遗留** |
| 前端结构 | 26 个组件（按大小列前 5）、`lib/`、CSS 21,710 |
| 测试 | 41 个用例、共享假网关、以及"搬代码必须补会调用它的用例"的教训清单 |
| 硬约定 | handler 抛错约定、注入模式、自引用处理、不用跨行正则、删功能连文档一起删 |

### 为什么值得做

旧文档最误导人的两处：

1. 它把 `context.ts` / `memoryfeed.ts` / `planapproval.ts` 列成"能力模块"——**这三个早就删了**；
2. 它说"39 张表"，而实际**代码只建 22 张**，剩下 17 张要么是历史表、要么是空壳。
   不知道这一点的人会去"维护"根本不存在的表。

### 验收

`verify-all.mjs --fast`：39 通过 / 0 失败 / 2 跳过。

---

## 任务/工单操作面搬出 handlers + 总账重算（2026-11-25）

`taskSetDeps` / `taskDepsUndo` / `ticketAssign` / `ticketSave` / `resumeVerify` / `verifyRun`
（228 行、依赖并集 12 个）进 [`rpc/tasks.ts`](backend-ts/rpc/tasks.ts)（294 行）。
`server.ts` 10,399 → **10,185**。

### 重算总账（前面十几轮的改动让老数字全过期了）

| 指标 | 审计时 | 现在 |
|---|---|---|
| `server.ts` | 14,347 | **10,185**（−29%） |
| `handlers` 内联成员 | 130 个 / 3,487 行 | **103 个 / 1,600 行**（+18 个 spread） |
| `rpc/` 模块 | 3 | **18 个 / 4,294 行** |
| `backend-ts` 总行数 | 45,343 | **34,406**（本轮基线） |
| 用例 | 19 个脚本、各写一套网关 | **41**（后端 37 / 前端 4），1 runner + 1 共享网关 |

### 还剩什么（`handlers` 里按大小）

| 行数 | 成员 | 处置 |
|---|---|---|
| 271 | `send` | 留在原地（D12） |
| 56 + 50 | `refreshCard` / `syncFromDesktop` | **身份卡相关**，等 D7 拍板 |
| 47→28 | 若干 | 可继续按域收，但已在"边际收益低"区间 |

也就是说：剩下的 1,600 行里，**321 行是身份卡功能（等决策）**，271 行是 `send`，
其余 1,000 行分散在 ~100 个小 handler 里。

### 验收

全量 `verify-all.mjs`：**41 通过 / 0 失败 / 0 跳过**。

---

## 决策队列面搬出 handlers（2026-11-25）

审计 #5 说"人工决策队列有 5 套"。代码结构上的收口：把其中**真在用的两套**的入口
收进 [`rpc/decisions.ts`](backend-ts/rpc/decisions.ts)（161 行）：

| RPC | 作用 |
|---|---|
| `approvals` | 列出待确认的审批（顺手把过期的标掉） |
| `approvalDecide` | 批准 / 拒绝 |
| `askCoordinator` | 成员提问（落 `pending_questions`，并要求模型**立刻结束本轮**） |
| `questionAnswer` | 负责人回答（投信 + 重开任务 + **唤醒整轮**） |

`server.ts` 10,496 → **10,399**。

### 循环依赖的处理

`questionAnswer` 回答完要"自动接着干活"，原本直接调 `handlers.send` —— 又是自引用。
这次没有传 `handlers`，而是注入一个**单向函数**：

```ts
sendTurn: (b) => handlers.send(b as never)
```

于是依赖方向变成 `decisions → send`，`send` 不反向依赖 decisions，环就断了。
（对比 D12：`send` 自己无法这样拆，因为它要调 `handlers` 里的**很多**成员。）

### 测试

[`verify-decisions-rpc.mjs`](backend-ts/verify-decisions-rpc.mjs)：**17 条断言**。

- `askCoordinator`：落库、带提问人、**instruction 必须包含"立刻结束本轮"**
  （否则模型会原地等答案，整轮卡死 —— 这是真实踩过的坑）；
- `questionAnswer`：改状态、重开任务、`sendTurn` 被调用且带 `__trigger`、文案是"继续"；
- 空问题 / 缺 questionId / 空回答 / 问题不存在四种拒绝。

### 验收

全量 `verify-all.mjs`：**41 通过 / 0 失败 / 0 跳过**（用例 40 → 41）。

---

## 斜杠命令面搬出 handlers（2026-11-25）

`slashRun`（92 行）+ `slashSuggest`（39 行）进 [`rpc/slash.ts`](backend-ts/rpc/slash.ts)（189 行）。
`server.ts` 10,613 → **10,496**。

### 差点带进去一个运行时错误

`slashRun` 的 `/model <name>` 分支里有一句 `modelOverride = arg`。`modelOverride` 在 server.ts 里是
**模块级 `let`**，我照习惯把它当常量注入了（`modelOverride: (agentName) => string`），解构后又赋值 ——
**给常量赋值，运行时会直接 TypeError**。

写测试时按分支逐条调才撞出来。修法：改成 `getModelOverride()` / `setModelOverride(v)` 一对，
server.ts 那边写成读写闭包。

同一轮还校准了两个类型：`scalar(sql)` 是"跑一条 SQL 返回首列"（不是 `(row)=>string`），
`readSlashHelp()` 无参数。

### 测试

[`verify-slash-rpc.mjs`](backend-ts/verify-slash-rpc.mjs)：**18 条断言**，每条分支都真的调一次：

- `/help` `/status`（组名 + 消息数）`/cost` `/clear`；
- `/model` 无参出列表（库里已有 + 预设）、带参**真的改了状态**；
- `/permissions` 读当前值、写 settings；
- 未知命令返回 `unsupported` 且提示可用命令；
- `slashSuggest`：空前缀空、前缀命中、**拼错也能靠编辑距离补出来**、最多 12 条。

### 验收

全量 `verify-all.mjs`：**40 通过 / 0 失败 / 0 跳过**（用例 39 → 40）。

---

## 团队管理面搬出 handlers（2026-11-25）

`createTeam` / `saveTeam` 进 [`rpc/teams.ts`](backend-ts/rpc/teams.ts)。`server.ts` 10,707 → **10,600**。

### 又抓到一个"死注入"

我照着 `send` 的依赖思路，给 teams 注入了 9 个；写完测试发现 **`currentGroupId` 和 `workspacePath` 根本没被用到**：

- `createTeam` 的工作区来自**请求体** `body.workspacePath`，不是注入的 helper（名字撞车，肉眼很容易看错）；
- `currentGroupId` 只有 `saveTeam` 用 `requireCurrent(body)`，不需要它。

已从接口、解构、server 传参三处删掉 —— 这类"为了显式而显式"的注入如果留着，
下一个人会以为它真被用到。

### 测试：15 条断言

[`verify-teams-rpc.mjs`](backend-ts/verify-teams-rpc.mjs) 用**记录型假 db**（记下每条 SQL 与参数），断言：

- 建团队：写 `groups` 行、带上工作区路径、**真的建出目录**、绑 2 个成员、记录 `agentId`；
- 负责人选择规则：默认第一个、**标签含"负责人/product/PM/lead"时优先**；
- 三种拒绝：空名称 / 没成员 / 标签重复；没有库时报"数据库不可用"；
- `saveTeam` 切模式写了 `UPDATE groups SET mode`，参数是 `work`。

### 验收

全量 `verify-all.mjs`：**39 通过 / 0 失败 / 0 跳过**（用例 38 → 39）。

---

## 会话视图聚合搬出 handlers（2026-11-25）

`handlers.thread`（218 行）是前端最常调的只读接口：一次返回消息 / 成员 / 工单 / 账本 /
流式快照 / 思考文本 / 权限 / 工作区。搬进 [`rpc/thread.ts`](backend-ts/rpc/thread.ts)（264 行），
`server.ts` 10,915 → **10,707**。

依赖 7 个（`db` / `convDb` / `convSessionOf` / `currentGroupId` / `listTickets` / `resolvedPerm` /
`workspaceFor`），其余从 `core/`、`capability/` 直接 import。

### 测试

[`verify-thread-rpc.mjs`](backend-ts/verify-thread-rpc.mjs)：**17 条断言**，假 db 覆盖聚合逻辑：

- **消息映射**：`role` 数字 → `user`/`ai`、作者（用户固定"你"）、颜色（用户固定蓝、AI 取成员色）、
  时间格式 `HH:MM`、首字母；
- **解绑的 work 组**：`unbound=true`，工单/步骤/流式内容全部为空、不显示工作区
  —— 这条防的是"删了团队还能看到旧对话"；
- 权限与 `sandbox` 标记、全权限时 `sandbox=false`、没有库时报错。

### 验收

全量 `verify-all.mjs`：**38 通过 / 0 失败 / 0 跳过**（用例 37 → 38）。

---

## 委派面搬出 handlers + 把裸 SQL 收回模块（2026-11-25）

委派这一面终于整了：账本在 `core/delegations.ts`，编排 RPC 进
[`rpc/delegate.ts`](backend-ts/rpc/delegate.ts)（256 行）：`delegateCreate` / `delegateStatus` / `delegateCancel`。
`server.ts` 11,065 → **10,915**。

### 写测试时发现模块边界漏了

`delegateCreate` 里还留着一段**裸 SQL**：

```ts
db.prepare('INSERT INTO delegations (...) VALUES (...)').run(...)
```

也就是说：账本模块负责 get/set/depth，插入却由调用方自己拼 SQL。用内存版账本写测试时立刻暴露 ——
假 store 根本收不到新行。已补上 `delegations.create({ id, gid, parent, agent, task, depth, now })`，
RPC 里不再出现 `INSERT INTO delegations`。

### 测试暴露的三个"契约其实不是我以为的那样"

写 [`verify-delegate-rpc.mjs`](backend-ts/verify-delegate-rpc.mjs)（**19 条断言**）时，第一版全部失败，
因为契约和我猜的不一样：

| 我以为 | 实际 |
|---|---|
| 返回 `{ ok, id }` | `{ task_id, agent, status }` |
| `delegateStatus({ id })` 同步 | **async**，入参是 `taskIds`，返回 `{ tasks: [...] }` |
| `delegateCancel({ id })` | 入参是 `taskId` |

按真实契约改完后覆盖：派活 → 立刻是 `running` → 后台跑完变 `completed`（用慢速假 `callMember`
才能观察到中间态）；失败路径 `failed` + 工单 `ok=false`；参数/成员/嵌套深度三种拒绝；查询未知 id 是
`unknown`；取消后是 `canceled`。

### 验收

全量 `verify-all.mjs`：**37 通过 / 0 失败 / 0 跳过**（用例 36 → 37）。

---

## 运行控制面搬出 handlers（2026-11-25）

三个"人插手一轮运行"的 RPC 进 [`rpc/runcontrol.ts`](backend-ts/rpc/runcontrol.ts)（241 行）：

| RPC | 作用 |
|---|---|
| `workRun` | 手动触发一次工作轮（不经过聊天） |
| `runRetry` | 把某个失败任务再跑一次（带熔断与血缘） |
| `reviewTask` | 对某个任务的产出做人工复核（调模型 + 落检查点） |

依赖注入：`db` / `currentGroupId` / `taskFailureStreak` / `writeTaskFeedback` / `callMember` /
`workspaceFor` / `workspacePath`；账本与解析函数直接从 `core/` 引。
`server.ts` 11,244 → **11,065**。

### 测试：一开始把约定搞反了

第一版断言写的是"缺参数**不能抛**"，结果 `workRun({})` 抛了 `数据库不可用` —— 我去查了
`handleCmd()` 才确认：**这个代码库的约定就是 handler 抛 Error，由 `/cmd` 统一包成 `{ok:false,error}`**。

所以测试改成断言"抛的是**可读的中文错误**"，并覆盖三条拒绝路径：

- 三个 RPC 参数不齐 → 抛错或返回对象，且错误信息含中文；
- `runRetry` 空白 taskId 被拒绝（不能当成"重试全部"）；
- `reviewTask` 没会话号被拒绝；
- 没有库时 `workRun` 报"数据库不可用"。

[`verify-runcontrol-rpc.mjs`](backend-ts/verify-runcontrol-rpc.mjs)：**10 条断言**。

### 验收

全量 `verify-all.mjs`：**36 通过 / 0 失败 / 0 跳过**（用例 35 → 36）。

---

## 成员管理面搬出 handlers（2026-11-25）

一次搬 5 个 RPC（约 250 行）进 [`rpc/members.ts`](backend-ts/rpc/members.ts)：

| RPC | 作用 |
|---|---|
| `saveAgent` | 新增/编辑成员（API key 加密落库） |
| `agentModels` | 用该成员的 key 拉一次可用模型（"刷新模型"） |
| `agentTest` | 用该成员配置真发一句话（"测试连接"） |
| `cards` | 看板用的成员卡（名字/角色/头像/最后一句/消息数） |
| `avatarResolve` | 头像解析（域名 → favicon，含厂商域名映射与降级顺序） |

依赖全部注入（`db` / `convDb` / `currentGroupId` / `newId` / `stampIso` / `decryptOne` /
`chatCompletionsUrl` / `diagnoseEndpoint` / 三个头像助手），共 11 个 —— 和 `createRunRpc(deps)` 一个路数。

`server.ts` 11,491 → **11,244**。

### 搬家时校准了 5 处类型

注入函数的签名我一开始是凭印象写的（`decryptOne(agentId)`、`avatarMimeOf(id)` 之类），
实际是 `decryptOne(blob)`、`avatarMimeOf(buf: Buffer)`、`diagnoseEndpoint(base, model)`…。
虽然 `strip-types` 不做类型检查、运行时没事，但**错的注释比没有注释更糟**，已按真实签名改正。

### 测试

[`verify-members-rpc.mjs`](backend-ts/verify-members-rpc.mjs)：**12 条断言**，假 db 覆盖读路径：

- `cards`：角色 / 颜色 / 最后一句 / 消息数 / 默认色；**头像只接受 data: 和 http(s)**，
  `javascript:` 这种协议头会被清空（XSS 防线）；
- 没有 db / 没有会话时返回空数组；
- `avatarResolve`：没有域名时 `ok=false` 且信息可读（不发网络请求）。

写路径（`saveAgent` / `agentTest`）依赖真实网络与 DPAPI，交给产品级 e2e 与人工验证 —— 这条边界
写在测试头部注释里，避免以后有人以为"全都测过了"。

### 验收

全量 `verify-all.mjs`：**35 通过 / 0 失败 / 0 跳过**（用例 34 → 35）。

---

## MCP 面板 RPC 收成一个模块（2026-11-25）

MCP 这一面此前散在三处：协议在 `own/mcpClient.ts`、列表在 `rpc/environment.ts`、其余四个
handler 在 `server.ts` 的 `handlers` 里。这轮全部收进 [`rpc/mcp.ts`](backend-ts/rpc/mcp.ts)（142 行）：

| RPC | 作用 |
|---|---|
| `mcp` | 列出已配置的服务器 + 命令能不能解析（诊断"配了但跑不起来"） |
| `mcpTools` | 连上去拉工具列表（设置页「测试」） |
| `mcpCall` | 连上去调一个工具（「调用」） |
| `mcpCalls` | 最近 30 次调用记录（`mcp.calls.jsonl`，坏行跳过） |
| `saveMcp` | 保存配置（只校验 JSON 合法性） |

`findMcpServer` 也一并搬进去（它只有这两个 RPC 用）。
`server.ts` 11,564 → **11,492**；`environment.ts` 206 → 177（`mcp` 与 `resolveExecutable` 依赖都移除了）。

### 测试

[`verify-mcp-rpc.mjs`](backend-ts/verify-mcp-rpc.mjs)：**15 条断言**，用假 MCP 服务器真连：
列表/命令探测、拉工具（名字不带 `mcp__` 前缀）、调工具拿到回显、调不存在的工具返回 ok=false、
调用记录跳过坏行并倒序、`saveMcp` 拒绝坏 JSON 且真的写进 settings。

### 验收

全量 `verify-all.mjs`：**34 通过 / 0 失败 / 0 跳过**（用例 33 → 34）。

---

## `tool` 执行器搬出 handlers —— 顺手补上一个越界写漏洞（2026-11-25）

`handlers.tool`（169 行）是**唯一一个不引用 server.ts 任何顶层名字**的 handler：它只依赖
fs / path / spawnSync，所以整块搬进 [`rpc/tool.ts`](backend-ts/rpc/tool.ts)（197 行）。
`server.ts` 11,731 → **11,564**。

### 搬家时的意外收获：写文件能越界

写单测时先按注释的承诺去断言"越界要拒"，结果发现：

| 操作 | 有没有 `insideRoot` 校验 |
|---|---|
| `delete` / `rename` / `move` / `copy_path` / `mkdir` | ✅ 有 |
| `write_file` | ❌ **没有** |
| `read_file` / `list_dir` | ❌ 没有（有意保留，见下） |

也就是说：**删不掉 root 外的文件，但可以覆盖它**。自相矛盾，已给 `write_file` 补上校验。

读取保持不限制 —— 文件浏览器要能打开用户在别处选中的文件；但这也意味着 `/cmd` 能读本机任意文件
（`/cmd` 目前无鉴权），这条写进 [DECISIONS.md](docs/DECISIONS.md) D11 作为**遗留风险**。

### 测试

[`verify-tool-rpc.mjs`](backend-ts/verify-tool-rpc.mjs)：**15 条断言**，临时目录当 root：
写入/读回/自动建父目录、**越界写被拒且没落盘**、越界删被拒且文件还在、读外边允许（文档化行为）、
512KB 上限、mkdir/rename/delete、未知工具名不抛。

### 验收

全量 `verify-all.mjs`：**33 通过 / 0 失败 / 0 跳过**（用例 32 → 33）。

---

## 任务跳过样板收成一个助手（+ 一次事故复盘，2026-11-25）

克隆清单最后一项：`runTaskGraph` 里"任务没跑就判跳过"的样板抄了三遍。

```ts
const o: TaskOutcome = { id, title, owner, ok:false, verified:false, ... text }
outcomes.set(t.id, o)
blocked.add(t.id)
try { deps.onTaskEnd?.(o) } catch (e) { log(...) }
```

三个触发点：**用户取消**、**整轮超时**、**上游未完成**。改成 `markSkipped(t, text)` 一处实现，
三处调用各一行。`core/orchestrator.ts` 1,357 → **1,315**。

### 事故复盘：正则误吞 856 行

第一次我用一条跨行正则匹配"对象 → 回调"整段并替换，结果 **正则从第一处一路吞到第三处**，
把中间 856 行代码删掉了（文件从 1,344 行变 488 行）。

处理过程：

1. `verify-imports` 立刻报 `Expression expected` —— 如果没这道门，这个文件会带着残缺进运行时；
2. 判断能否从 git 恢复：`HEAD` 版本 1,357 行，与事故前的 1,344 行只差 13 行（= 上一轮 walk 去重的净变化），
   说明这个文件在本次会话之外**没有别的未提交改动** → 可以安全 checkout；
3. `git checkout -- backend-ts/core/orchestrator.ts` 回到 1,357，再把上一轮的 walk 去重和这一轮的
   `markSkipped` **用行级编辑重做**（每步都断言"这一行应该长什么样"）。

教训（写进 [DECISIONS.md](docs/DECISIONS.md) D10）：**改代码不用跨行正则**。要用就先用 TS 编译器
API 拿到精确 offset，或者退化成"逐行定位 + 断言 + splice"。

### 验收

全量 `verify-all.mjs`：**32 通过 / 0 失败 / 0 跳过**。

---

## 忽略目录清单合并（2026-11-25）

克隆清单第 1 项：两份清单各自维护，**15 项完全重复**。

| 清单 | 用处 | 项数 |
|---|---|---|
| `capability/verify.ts` → `SKIP_DIRS` | 探测项目类型（找 package.json / pom.xml）时跳过 | 17 |
| `capability/worktree.ts` → `HEAVY_DIRS` | 复制影子目录时跳过（重且只读） | 23 |

新增 [`core/ignoreDirs.ts`](backend-ts/core/ignoreDirs.ts)：15 项共有部分提成 `BUILD_DIRS`，
两边各自独有的项原样保留（SKIP 多 `.cache` / `.agentteams-worktrees`；
HEAVY 多 `.m2` / `.pnpm*` / `.npm-cache` / `test-results` / `playwright-report` / `.pytest_cache` / `.agentctx`）。

以后新增"构建产物类目录"只改一处，两边自动同步，不会再出现"worktree 跳了、verify 没跳"。

### 搬家埋的雷（当场拆掉）

第一次替换我把 `const SKIP_DIRS = new Set([...])` 直接换成了 `const SKIP_DIRS = SKIP_DIRS`
—— **自引用**，运行时必然 TDZ 报错。修法是删掉本地 const、直接用 import 的名字，
并把 `walkFiles` / `listFiles` 的形参类型从 `Set` 放宽到 `ReadonlySet`。

### 测试

[`verify-ignore-dirs.mjs`](backend-ts/verify-ignore-dirs.mjs)：**14 条断言**，
把合并前两边的**每一项**逐条钉死（防止合并时悄悄少一项 —— 少一项 = 影子目录会把 node_modules
复制一遍，或者项目探测去翻构建产物），并验证"各自独有的项没有串边"。

### 验收

全量 `verify-all.mjs`：**32 通过 / 0 失败 / 0 跳过**（用例 31 → 32）。

---

## 递归 walk 合并（2026-11-25）

上轮克隆检测列出的第 2 项：两个函数有**完全相同的递归骨架**，只是产物不同。

| 函数 | 用途 | 产物 |
|---|---|---|
| `capability/worktree.ts` → `listFiles()` | 影子目录复制前列文件 | 相对路径数组 |
| `core/orchestrator.ts` → `snapshotWorkspace()` | 验收门判断"工作区到底动没动" | 路径 → `mtime:size` |

新增 [`core/walk.ts`](backend-ts/core/walk.ts)（57 行）：`walkFiles(root, { skip, depth, onFile })`，
产物交给 `onFile`。两边各自变成 5–10 行的包装。

合并时保留的语义（单测逐条钉住）：
- **深度上限**（root 记 0，默认 8 / 快照用 4）；
- **跳过重目录**（`node_modules` / `dist` 等，各调各的清单）；
- **`readdir` 失败静默跳过**（文件刚被删、无权限都不该让整轮失败）；
- 返回值是实际访问的文件数。

顺手删掉两个文件里因此不再使用的 `readdirSync` import。

### 测试

[`verify-walk.mjs`](backend-ts/verify-walk.mjs)：**10 条断言**，用临时目录造三层嵌套 + 两个重目录，
验证遍历完整性、跳过、`depth=1/2` 的边界、计数、以及"根目录不存在不抛"。

### 验收

全量 `verify-all.mjs`：**31 通过 / 0 失败 / 0 跳过**（用例 30 → 31）。

---

## 克隆检测：又找到一处整段复制（2026-11-25）

写了个脚本扫「连续 ≥10 行完全相同」的代码块（跨文件也算），227 个文件 / 36,655 行里检出 121 处。
大部分是"骨架相同但内容不同"的误报（比如两个递归 walk 的壳），但**第一处是真复制**：

| 位置 | 内容 | 行数 |
|---|---|---|
| `server.ts` | `salvageTruncatedJson()` + `extractJson()` | 87 + 31 |
| `capability/planjson.ts` | 同名两个函数（`replan.ts` 一直在用这份） | 同上 |

逐行比对确认：除了 `export` 关键字，**完全一致**。

### 处理

删掉 `server.ts` 里的两份，改成 `import { extractJson, salvageTruncatedJson } from './capability/planjson.ts'`。
`server.ts` 11,832 → **11,731**。

计划 JSON 的"截断抢救 + 代码块提取"现在只有一份实现，而且它已经有调用方（`capability/replan.ts`）。

### 验收

全量 `verify-all.mjs`：**30 通过 / 0 失败 / 0 跳过**（计划解析被 planmode 和产品级 e2e 覆盖）。

### 检出的其它候选（未处理，记在计划里）

- `capability/verify.ts` 的 `SKIP_DIRS` 与 `capability/worktree.ts` 的 `HEAVY_DIRS`：**两份忽略目录清单**，
  交集很大但有各自独有的项 —— 合并要逐项确认，收益 ~10 行；
- `capability/worktree.ts` 的 `listFiles()` 与 `core/orchestrator.ts` 的 `snapshotWorkspace()`：
  同一套递归 walk 骨架、不同产物（路径列表 vs mtime 映射）；
- `core/orchestrator.ts` 内部 3 处 `TaskOutcome` 构造几乎一致。

---

## MCP 协议实现去重（2026-11-25）

审计 #6 说的是"同一套语义写了两遍"。MCP 这一块也是：**协议被实现了两次**。

| 位置 | 内容 | 用途 |
|---|---|---|
| `own/mcpClient.ts`（218 行） | `connectMcp()`：spawn + initialize + tools/list + tools/call | 把 MCP 工具挂进 DSH 轮次 |
| `server.ts`（~150 行） | `mcpSession()` / `mcpHandshake()` / `mcpCallTool()` | 设置面板的「测试 / 调用」按钮 |

两处都在按行收发 JSON-RPC、都在等 `tools/list`，只是一个返回 `AgentTool[]`、一个返回原始数组。

### 处理

- 在 `own/mcpClient.ts` 里加两个薄封装：`listMcpTools(cfg)` / `callMcpTool(cfg, tool, args)`
  —— 复用 `connectMcp()`，用完就 `close()`，**没有新写一行协议代码**；
- `server.ts` 删掉那三个函数（−135 行），两个 handler 改成调新封装。

`server.ts` 11,967 → **11,832**；`own/mcpClient.ts` 218 → 273（+55，含注释）。

### 测试

[`verify-mcp-client.mjs`](backend-ts/verify-mcp-client.mjs)：**8 条断言**。写一个**假 MCP 服务器**
（`node` 起、按行收发 JSON-RPC、回 `initialize`/`tools/list`/`tools/call`），然后真跑一遍：

- 列出 2 个工具，**名字不带 `mcp__server__` 前缀**（面板要的是原始名）；
- 保留描述和 inputSchema；
- 按原始名调工具能拿到回显；
- 调不存在的工具会抛错（不静默返回空）；
- 服务器起不来会抛错。

### 验收

全量 `verify-all.mjs`：**30 通过 / 0 失败 / 0 跳过**（用例 29 → 30）。

---

## 诊断 RPC 搬出 handlers（2026-11-25）

第三组：`diagnostics` / `exportDiagnostics` / `diagLayout` → [`rpc/diagnostics.ts`](backend-ts/rpc/diagnostics.ts)（96 行）。

关键是**把 `spawnSync` 做成依赖**：`diagnostics` 要跑 `cargo build --message-format=json` 再解析输出，
不注入就只能起真 cargo 才能测。注入之后用假输出喂它，4 类边界全覆盖：

- 正常输出里挑 `compiler-message`（跳过非 JSON 行、`compiler-artifact`）；
- 缺 `spans` 不炸（file/line 给空值）；
- 消息超过 200 条要截断；
- 没有日志文件时 `exportDiagnostics` 返回 `ok=false` + 原因，不抛。

`server.ts` 12,026 → **11,967**。

### 搬家时又踩到一个

函数体里用的是 `spawnSync(...)`，我在模块里把依赖解构成了 `spawn` —— 运行时 `spawnSync is not defined`。
修法是解构时起别名（`spawn: spawnSync`），函数体一个字不改。
**这个错误 `verify-imports` 抓不到**（语法没问题、import 也没断），是单测第一次调用时炸出来的。

### 验收

全量 `verify-all.mjs`：**29 通过 / 0 失败 / 0 跳过**（用例 28 → 29）。

---

## 环境清单 RPC 搬出 handlers（2026-11-25）

继续拆 `handlers`：第二组是"这台机器上有什么"——`skillList` / `plugins` / `modules` / `mcp`。

- 新增 [`rpc/environment.ts`](backend-ts/rpc/environment.ts)（206 行）；
- 依赖：`ROOT_DIR` / `resolvePath` / `skillRoots` / `setting` / `resolveExecutable` / `handlerCount`；
- `server.ts` 12,200 → **12,026**。

### 搬家暴露的两个真 bug

1. **`modules` 里读 `Object.keys(handlers)`** —— 它在 handlers 内部自引用。搬到独立模块后
   `handlers` 不存在，只要前端打开模块面板就会 `ReferenceError`。改成注入 `handlerCount: () => Object.keys(handlers).length`。
   （TypeScript 的 strip-types 和 import 检查都发现不了这种问题，是写单测时对返回值才发现的。）
2. **`engine: 'inlined'`** —— 这是 own 引擎时代写死的值，现在只剩 DSH 一条通道，如实改成 `'dsh'`。

### 测试

[`verify-environment-rpc.mjs`](backend-ts/verify-environment-rpc.mjs)：**18 条断言**，
用临时目录真造一套环境（技能 SKILL.md、插件 manifest、两个会话文件、三行遥测、mcp.tools.json），
然后断言四个 RPC 报出来的数字对得上。

### 验收

全量 `verify-all.mjs`：**28 通过 / 0 失败 / 0 跳过**（用例数 27 → 28）。

---

## 用量 RPC 搬出 handlers（2026-11-25）

`server.ts` 里最大的不是 `runMode`，是 `handlers` 那个对象：**3,487 行 / 130 个 RPC**。
这轮按 `createRunRpc(deps)` 的现成模式，搬出第一组：

- 新增 [`rpc/usage.ts`](backend-ts/rpc/usage.ts)（156 行）：`usageStats` + `usageReport`；
- 依赖只有两个：`db`、`ensureUsageSchema()`（都是构造 handlers 时就能拿到的值，不需要 getter）；
- `server.ts` 12,324 → **12,200**。

### 搬完必须证明没搬坏

新增 [`verify-usage-rpc.mjs`](backend-ts/verify-usage-rpc.mjs)：用**假 db** 直接喂 SQL 结果，14 条断言：

- 有数据时：合计对、按成员分组对、按 input 降序、`thinking` 列存在时统计思考；
- **老库缺表/缺列时不抛**（以前抛了会让整个 `/cmd` 失败，前端拿到空数组，看板看着像"没花过钱"）；
- `db=null` 时返回零值结构而不是崩；
- `ensureUsageSchema()` 确实被调用（补列逻辑的前提）。

### 验收

全量 `verify-all.mjs`：**26 通过 / 0 失败 / 0 跳过**（用例数 27，慢用例 2 个算跳过时 25 通过）。

---

## 委派账本搬出 server.ts + 决策记录（2026-11-25）

审计 #3 的最后一项是 `delegations`（3 行）和 `tickets` 重复。这轮的结论是**不合并、但隔离**：

- 新增 [`core/delegations.ts`](backend-ts/core/delegations.ts)（129 行）：建表、`get`/`set`、`depthOf`；
- `server.ts` 里 5 个声明（类型 + 4 个函数）全部删除，11 处调用改成 `delegations.*`；
- `server.ts` 12,404 → **12,324**。

**为什么不合并**（完整理由见 [docs/DECISIONS.md](docs/DECISIONS.md) D1）：
委派是异步子任务（有 parent/depth 嵌套），工单是给人看的活（有编号 + 状态机 + 测试关卡）。
合并会让工单编号跳号，还会让委派出现在工单板上 —— 那是改产品行为，不是去重。

另外新增 **[docs/DECISIONS.md](docs/DECISIONS.md)**：把这 9 条"看起来该动、但其实想清楚了不动"的
决策写下来（`!important`/`@layer`、`board_events`、`vendor/`、`probe/`、身份库、视图合并、`.run` 清理策略…）。
目的：下一轮别再重新论证一遍。

### 验收

全量 `verify-all.mjs`：**26 通过 / 0 失败 / 0 跳过**；`verify-imports`：0 语法错误 / 0 断链。

---

## 清 `.run`：1,425 个临时文件 / 1.18GB（2026-11-25）

审计说 `.run` 有 "439 个一次性脚本、16.8GB"。实际体检下来更夸张：**2,479 个顶层条目**。
这轮先给它立规矩，再清掉确定没用的。

### 新增两份东西

- [`.run/README.md`](.run/README.md)：讲清这里是什么、现在多大规模、怎么清、以后什么东西该放哪；
- [`.run/cleanup.ps1`](.run/cleanup.ps1)：分三档清理，**默认 dry-run**（只打印），加 `-Force` 才删。

| 档 | 内容 | 规模 |
|---|---|---|
| 1（默认） | `*.log` / `*.out` / `*.err`、`.audit-profile-*`、`_*` 临时脚本 | 1.17GB |
| 2（`-IncludeScratch`） | 根目录 `*.mjs` / `*.py` / `*.html` 一次性脚本 | 2.2MB |
| 3（`-IncludeCaches`） | `installer` / `rust` / `mingw64` / `jdk25` / `tmp` / `dist` / `ls` / `portable-test` / `harvest` | ~15GB |

这轮跑了 1+2 档：**删 1,425 项、释放 1,176MB**（555 个日志、17 个临时 profile、853 个脚本）。
`16.8GB → 15.3GB`，文件数 **128,366 → 110,768**。

第 3 档（工具链，~15GB）**没删** —— 做安装包还要用，留给你自己决定。

### 顺手修的

`verify-dsh-server-e2e.mjs` 的"用法"注释还写着 `node .run/e2e-server-dsh.mjs`（那个文件早没了），
改成真实路径。

### 验收

`verify-all.mjs --fast`：24 通过 / 0 失败 / 2 跳过。

---

## 探针分流：能断言的就变成用例（2026-11-25）

审计说"测试脚本三套：19 个 verify、29 个 probe、439 个 `.run` 脚本，没有统一 runner"。
这轮把 `probe/` 里**本来就是测试**的那几个收编，剩下的写清用途。

### 收编成用例

| 探针 | 变成 | 说明 |
|---|---|---|
| `probe/ticketflow-check.ts` | `verify-ticketflow.mjs` | 工单状态机纯函数，**17 条断言**（含 4 条"必须先过测试"红线） |
| `probe/enc-check.ts` | `verify-dpapi.mjs` | key 加密往返：来回一致、两次密文不同、坏输入不抛（8 条断言） |

两者现在都在 `verify-all.mjs` 里跑（用例数 24 → **26**）。

### 直接删除

- `probe/rs-read-check.ts` —— 依赖 `.run/rs_key_case.json`，那是某次调试的一次性产物，脚本早就跑不动了。

### 剩下的 15 个 + 一份 README

`backend-ts/probe/README.md` 讲清了两件事：**能写成断言的就别加探针**；
每类探针查什么问题、依赖什么 env、什么时候该删。顺手修了三处**指向不存在路径**的"用法"注释
（早就搬到 `probe/` 了，注释还写着 `backend-ts/xxx.ts`）。

### 验收

`verify-all.mjs`：**26 通过 / 0 失败 / 0 跳过**；
`verify-imports`：0 语法错误 / 0 断链。

---

## 删掉空转的「决策闸门」（decision_gates，2026-11-25）

审计 #5 把 `decision_gates` 列为 5 套决策队列之一，说它"0 行，平时根本不用"。查下来的结论更彻底：
**它没有任何生产者**。

- 表有了（`decision_gates`）；
- 三个 RPC 有了（`gateCreate` / `gateList` / `gateResolve`，在 `rpc/run.ts`）；
- 运行面板还有一段"从 `run_events` 还原未决闸门 + 回答"的 UI；
- 但**全仓库没有一处调用 `gateCreate`** —— 成员提问走的是 `askCoordinator → pending_questions`。
  所以这块面板永远渲染不出来，表永远是 0 行。

### 删了什么

| 位置 | 内容 |
|---|---|
| `server.ts` | `ensureGatesTable()`（建表 13 行）、`GateRow` 类型、`pendingGateOf()`、重试时的"这个任务在等一个决定"拦截、`createRunRpc` 的 deps 传参 |
| `rpc/run.ts` | `gateCreate` / `gateList` / `gateResolve` 三个 RPC、`GateRow`、`ensureGatesTable` dep（−73 行） |
| `run-panel.jsx` | `openGates` 推导（25 行）、未决闸门面板（20 行）、"需要你"状态分支（−106 行） |
| `flow.css` | `.run-gate*` 6 条规则（`.run-gates` 保留 —— 待答问题还在用） |

顺带清掉一段**孤儿注释**（"组地址展开"的 docstring，函数早就不在了）。

### 验收

- `verify-imports`：0 语法错误 / 0 断链；
- `npm run build` 通过、`electron/ui` 已同步；`verify-css-integrity` 通过；
- 全量 `verify-all.mjs`：**24 通过 / 0 失败 / 0 跳过**。

`server.ts` 12,471 → **12,404**；`rpc/run.ts` 273 → **200**；`run-panel.jsx` 879 → **827**；
六个主 CSS 21,751 → **21,710**。

---

## CSS 覆盖链瘦身：只保留胜出的声明（2026-11-25）

上两轮清的是"同值重复"，这一轮清**同属性但值不同、永远轮不到生效**的旧声明。

### 为什么可以删

同一个 `@media` 上下文里，**同一个选择器**的同一属性出现多次时：特异性相同 →
先比 `!important`（有 `!important` 的最后一条胜出），再比书写顺序。**只有胜出的那条会生效**，
其余对任何元素的计算值都没有贡献。

- 判定：`重要声明里最后一条` 优先，否则 `最后一条普通声明`；
- **同一条规则块内的重复属性不碰** —— 那是老式渐进增强回退（`display:-webkit-box; display:flex`），删了会破老浏览器；
- 跨 `@media` 不合并（视口不变时两者行为不同）。

### 结果

删 **1,642 条**被覆盖声明（styles 599 / flow 586 / plan 205 / chat 196 / files 56），
再清掉因此变空的 **371 条**规则。

- 六个主 CSS **24,072 → 21,751 行**（审计时 25,355，累计 −14%）；
- `!important` **4,046 → 3,610**（删掉的被覆盖声明里 436 条带 `!important`）。

### 等价性证明（不是"看着没变"）

对五个改动文件逐个比对"去重前后每个 `上下文+选择器+属性` 的最终胜出值"：

```
styles.css ✓ 7,026 条一致    flow.css ✓ 6,118 条一致
chat.css   ✓ 1,434 条一致    plan.css ✓   487 条一致    files.css ✓ 388 条一致
```

### 验收

`npm run build` 通过、`electron/ui` 已同步；`verify-css-integrity` 通过；
全量 `verify-all.mjs`：**24 通过 / 0 失败 / 0 跳过**。

---

## CSS 重复声明清理 + 完整性测试（2026-11-25）

上一轮清的是"整条规则重复"，这一轮清的是**同一条声明重复**：同一 at-rule 上下文里，
同一选择器的同一属性、同值、同 `!important` 出现多次 —— CSS 只认最后一条，前面的纯噪音。

### 做法与验证

- 括号配平解析 + **引号/括号感知**的声明切分（`data:` URI、`content: "a;b"` 不会被切错）；
- **`@media` 内外严格分开**（不同上下文不去重，避免误删响应式覆盖）；
- 只做子串删除，不改格式；删完再清掉变空的规则（66 条）；
- **等价性验证**：写了一个校验器，比对"去重前后每个 `上下文+选择器+属性` 的最终生效值"，
  `styles.css` **7,026 条全部一致**，脚本幂等（再跑一次 0 条）。

结果：删 **788 条**重复声明（styles 367 / chat 202 / flow 100 / plan 77 / files 42）+ 66 条空规则，
六个主 CSS **24,525 → 24,072 行**。

### 踩到的坑（值得记住）

第一版解析器**不跳注释**：`flex-wrap: wrap; /* 关键：换行 */ align-items: center;` 里的
第二条被解析成 `/* 关键… */ align-items`，于是 10 条重复没被发现，还出现过一次
**把注释切开**（`plan.css` 里 `} + 中心点；…`）。修法：

1. 解析器先跳过注释再取声明；
2. 修好 `plan.css` 被切开的注释块；
3. 加了一次性扫描：**注释外出现中文**必须为 0（现在通过）。

### 新增回归测试 `ui-react/verify-css-integrity.mjs`

七个 CSS 文件各查 6 项：花括号配平、注释配平、无空规则体、无完全重复声明、
以换行结尾、无 3 个以上连续空行。跑法都行（脚本用 `import.meta.dirname` 定位，不依赖 cwd）：

```bash
node ui-react/verify-css-integrity.mjs
node backend-ts/verify-all.mjs css
```

### 验收

`npm run build` 通过、`electron/ui` 已同步；全量 `verify-all.mjs`：**24 通过 / 0 失败 / 0 跳过**。

---

## 清掉计划卡下线后遗留的死 UI（2026-11-25）

P1 把计划审批收敛成 `pending_questions(kind=plan-review) → PlanReviewCard` 之后，
还有两处"只读不写"的分支留在界面上，永远不会渲染 —— 因为后端现在只创建
`merge` / `destructive` / `blocked` 三类审批，并且不再返回 `pendingPlan` 字段。

| 位置 | 删了什么 | 证据 |
|---|---|---|
| `main.jsx` `ApprovalInbox` | `kind === 'plan'` 的批准/查看分支、`planHistory`（计划版本历史）、`planText()`、`onApprovePlan`/`onViewPlan` 两个 prop 和 22 行处理器 | `createApproval` 的 4 个调用点只传 merge/destructive/blocked；`pendingPlan` 后端 0 引用 |
| `run-panel.jsx` | 「DSH 计划评审」面板（28 行）+ 它的 `refId.startsWith('plan-review:')` 查找 | 全仓库只有这一处提到 `plan-review:`，没有任何生产者 |
| `flow.css` | `.run-plan-review*` / `.plan-history` / `.plan-version` 共 **14 条规则** | JSX 里 0 引用 |

六个主 CSS 24,537 → **24,525**；`main.jsx` −49 行、`run-panel.jsx` −31 行。

### 验收

`npm run build` 通过、`electron/ui` 已同步；三个 UI 单测通过；
全量 `verify-all.mjs`：**23 通过 / 0 失败 / 0 跳过**。

---

## 统一 runner 收编前端单测（2026-11-25）

上一轮盘点时发现一处没闭环：`verify-all.mjs` 只扫 `backend-ts/`，而前端那 3 个单测
（`verify-flow-events` / `verify-ticket-actions` / `verify-plan-review-card`）还得单独记命令跑 ——
等于"统一入口"只统一了一半。

现在 runner 同时发现两处用例，并各自用正确的工作目录启动：

```bash
node backend-ts/verify-all.mjs          # 后端 20 + 前端 3 = 23 个
node backend-ts/verify-all.mjs --fast   # 跳过起真后端的，21 个
node backend-ts/verify-all.mjs ticket   # 前后端一起按名字过滤
```

- 展示名带目录前缀（`ui-react/verify-…`），一眼看出是前端用例；
- 慢用例判定（`server-e2e`/`planmode-server`）不受影响，仍排在最后；
- 实测全量：**23 通过 / 0 失败 / 0 跳过**。

---

## 审计处置状态盘点 + 发现一处空转功能（2026-11-25）

新增 **[docs/AUDIT-STATUS.md](docs/AUDIT-STATUS.md)**：把当初审计的每一条映射成
✅ 已完成 / 🟡 部分 / ⛔ 待拍板 / ⚪ 未动，附实测数字和"为什么没做"。

盘点时顺手发现一处审计没提的空转功能：**`decision_gates`（决策闸门）**。

- 表有了、`gateCreate` / `gateList` / `gateResolve` 三个 RPC 有了、运行面板也有一段
  "还原未决闸门 + 回答"的 UI（`run-panel.jsx` 的 `openGates`）；
- 但**全仓库没有一个地方创建闸门** —— 唯一入口 `gateCreate` 没有任何客户端调用，
  成员提问走的是 `askCoordinator → pending_questions`。所以库里 0 行，面板永远是空的。
- 这不是"删不删"的技术判断，是"这个功能还要不要"的产品判断 → 写进待拍板清单，没动。

同批确认的还有：`ApprovalInbox` 里 `kind='plan'` 的历史展示分支（P1 删计划卡后已无新数据，
永远不会渲染），留给决策队列合并那一轮一起清。

### 当前总的账

| | 审计时 | 现在 |
|---|---|---|
| AI 通道 | 5 套 | **1 套** |
| 计划审批 | 3 套 | **1 套** |
| 团队工具 | 2 套（10 vs 23） | **1 套（23）** |
| `server.ts` | 14,347 行 | **12,471** |
| `backend-ts` | 113 文件 / 45,343 行 | **89 文件 / 32,149 行** |
| `AT_*` 开关 | 87（审计估） | **55** |
| 测试用例 | 19 个脚本、各写一套网关 | **20 个用例、1 个 runner、1 个共享网关** |

---

## 从 runMode 里拆出故障转移（2026-11-25）

`runMode()` 2,476 行，第一步拆最独立的一块：**成员故障转移**。

以前这段（144 行）嵌在 `runMode` 里，只靠"真挂一个网关"才能验证。现在搬到
[`core/failover.ts`](backend-ts/core/failover.ts)：

- `createFailover(members)` 返回 `{ failedMembers, busyMembers, faultLedger,
  substituteCandidates, failoverRun }`；
- "怎么调某个成员"通过 `invoke` 传进来，所以规划轮 / 任务图 / 收口轮共用同一套骨架；
- 依赖 `capability/fault.ts` 的判定（余额/限流/超时/5xx → 可换人；unknown → 不换）。

`server.ts` 里只留一行解构赋给同名局部变量（`failedMembers` 等），其余代码零改动：
`server.ts` 12,612 → **12,474**。

新增 [`verify-failover.mjs`](backend-ts/verify-failover.mjs)：**15 条断言**
（网关故障换人、非网关故障不换、全挂汇总、熔断名单跨调用生效、`extraBusy` 避开正忙）。
以前这段逻辑 0 测试，现在覆盖到边界。

### 验收

全量 `verify-all.mjs`：**20 用例**（新增故障转移那个），语法/断链 0。

---

## 再扫一遍死代码：孤儿模块 + 25 个零调用导出（2026-11-25）

之前清过一批（router / promise / memoryfeed / contractForTask…）。这轮用两个脚本复查：

1. **零 import 的模块**：只剩 `core/context.ts`（173 行）—— 它是 headless 通道的
   `buildContext`，通道删掉后就没人 import 了，删。
2. **导出但全仓库零调用**（`.ts` + `.mjs` 一起算，排除"只在本文件用"的）：**25 个函数**，
   用 TypeScript 编译器 API 精确切（不做手写括号匹配，避免模板字符串里的 `{}` 算错）。

| 文件 | 删除 |
|---|---|
| `core/agentctx.ts` | `splitSkillSections` / `relIn` / `manifestHint` / `noteReads` / `ensureCardFile`（旧提示词组装器的残留） |
| `capability/mergegate.ts` | `discardRound` / `hasPendingMerge` / `diffFileCount` / `stageFileCount` |
| `capability/providers.ts` | `providerByBaseUrl` / `providerByModel` / `canonicalProviderId` |
| `capability/watchdog.ts` | `snapshotAll` / `stopWatchdog` |
| `capability/lsp.ts` / `procrun.ts` / `approvals.ts` / `auto.ts` / `tail-commands.ts` / `terminals.ts` / `worktree.ts` | 各 1–2 个 |
| `core/dpapi.ts` / `own/approval.ts` / `own/mcpClient.ts` | `cachedKey` / `withApproval` / `connectMcpServers` |

顺带扫出 **37 个"导入了但不再使用"的名字**（`server.ts` 31 个，多是通道收敛后留下的
`getRunLogs` / `killActiveRuns` / `publishTask` 这类），一并清掉 —— 现在全仓库未用 import **0 个**。

`backend-ts` 87 文件 / **32,041 行**；`server.ts` **12,612 行**。

### 验收

`verify-imports` 0 语法错误 / 0 断链；全量 `verify-all.mjs`：**19 通过 / 0 失败 / 0 跳过**。

---

## 工单流转表合一 + `pickMember` 归位（2026-11-25）

审计 #8 说"看板展示同一批工单，过滤和聚合各写一份"。这轮先修最实的一处：**状态流转表**。

### 问题

同一个"这张工单能往哪走"，写了两份：

- `lib/tickets.js` 的 `TICKET_ACTIONS` / `ticketActions()`（详情弹窗用）；
- `ticket-board.jsx` 里手写的 `if (status === 'new') …` 那一串（看板用）。

两边已经漂移：看板里缺陷在 `fixing` 只能"提交待回归"，弹窗里还多一个"提交测试"；
看板里 `reproduced` 没有"作废"，弹窗里有。

### 改了什么

- 看板改调 `ticketActions(t)`，删掉 15 行手写表 —— 现在看板和弹窗同一份语义；
  任务工单的「标记完成 / 重新打开」仍由看板单独渲染（那是任务特有按钮，不在通用表里）。
- `pickMember()` 从 `ticket-board.jsx` 搬到 `lib/tickets.js`：它是个纯函数，
  以前详情弹窗为了用它反过来 `import` 组件文件 —— 依赖方向是反的。
- 新增 `ui-react/verify-ticket-actions.mjs`：10 条断言钉住流转语义
  （任务 `fixing` 只能提交测试、缺陷可直接待回归、未知状态不炸…）。

### 验收

`npm run build` 通过、`electron/ui` 已同步、`verify-ticket-actions` **10/10**、
`verify-flow-events` 9/9、`verify-plan-review-card` 7/7。

**没动的**：视图数量还是 5 个。真正的"5 → 3"要合并 `flow-board` 的 tab 与
`ticket-board` 的列表入口，属于产品交互调整，不是纯重构 —— 这轮先把数据层统一了。

---

## CSS 重复规则合并（2026-11-25）

接着上一轮的死规则清理，把**跨文件完全重复**的规则清掉。

### 判定与做法

- 括号配平解析 7 个文件，按"归一化选择器"分组（737 组同名选择器跨文件出现）；
- 只处理**声明体完全一致**的组（58 组）：按 import 顺序保留**最后一条**、删前面的副本 ——
  级联里今天生效的本来就是最后那条，删前面的不改变计算值；
- 声明体不同的组（刻意覆盖）**一律不动**。

结果：删 60 条 / 173 行（`styles.css` 44、`chat.css` 7、`flow.css` 4、`plan.css` 4、`files.css` 1），
六个主 CSS 文件 24,650 → **24,537**。抽查被删的 `.pick-main` / `.dock-dot` / `.ws-caret-spacer`
都还在（保留的是靠后那份）。

### 为什么没做 `@layer`

原本计划分 `base / components / overrides` 三层重排，卡在一个硬约束：
**`!important` 在层间是反序的** —— 未分层时"后导入的重要声明赢"，分了层就变成"先声明的层赢"。
现在还有 4,415 个 `!important`，直接分层等于把一批准 `!important` 抢赢的规则反向，
必须先把 `!important` 降到接近 0 才能安全分层。这一步留给下一轮（或干脆不做，先把重复度降下来）。

### 验收

`npm run build` 通过、`electron/ui` 已同步、`verify-plan-review-card.mjs` 7/7。

---

## 统一测试入口 + 共享假网关（2026-11-24）

审计："19 个 verify-*.mjs（2,704 行，17 个各自重写一遍假 OpenAI SSE 网关）… 没有统一 test runner"。

### 统一入口 `backend-ts/verify-all.mjs`

```bash
node backend-ts/verify-all.mjs            # 全跑（含慢用例）
node backend-ts/verify-all.mjs --fast     # 17 个快用例，约 25 秒
node backend-ts/verify-all.mjs planmode   # 按名字过滤
```

- 自动发现 `verify-*.mjs`，快的排前面、起真后端的（`server-e2e` / `planmode-server`）排最后；
- 每个用例单独进程 + 20 分钟超时；退出码 2 视为"缺前置条件"按跳过算；
- 输出统一结果表（`✓/✗/· + 耗时`）和 `通过 N / 失败 M / 跳过 K`。
- 实测：**17 通过 / 0 失败 / 2 跳过**。

### 共享假网关 `backend-ts/verify-lib/mock-llm.mjs`

把"读 body → writeHead → 拼 `data: {...}\n\n` → 写 `[DONE]`"这套收成 `startMockLlm(handler)`，
脚本只写这一轮回什么（`text()` / `toolCall()` / `fail()` / `end()`）。

已迁移**全部 14 个**带假网关的脚本（2026-11-24/25）：

| 脚本 | 覆盖的网关形态 |
|---|---|
| `verify-dsh-runtime.mjs` | 工具调用 → 等工具结果 → 收尾 |
| `verify-dsh-retry.mjs` | 前两次 500 → 第三次成功 / 一直 500 |
| `verify-dsh-agents-md.mjs` | 单轮正文 + 记录请求体 |
| `verify-dsh-askuser.mjs` | `ask_user_question` 工具调用 → 用户回答后续轮 |
| `verify-dsh-team-tools.mjs` | 产品 RPC mock + LLM mock 并存 |
| `verify-dsh-compaction.mjs` | 每轮 90k usage 触发压缩；`chars` 报告请求体大小 |
| `verify-dsh-resilience.mjs` | 200k 工具结果 → pruner/spill |
| `verify-dsh-sandbox.mjs` | 两轮 write：区内成功 / 区外被拒 |
| `verify-dsh-workflow.mjs` | workflow 工具执行 `return 42` |
| `verify-dsh-extras.mjs` | 按用户话术分支：ext_echo / 危险 pwsh / write |
| `verify-dsh-mcp.mjs` | `mcp__*` 工具 + `read_mcp_resource` 资源 turn |
| `verify-dsh-subagent.mjs` | fork / spawn 子 agent + 危险命令走父轮审批 |
| `verify-dsh-planmode.mjs` | 剧本式多轮：exit_plan_mode + Keep planning 回环 |
| `verify-dsh-planmode-server.mjs` | 产品级：规划轮 + 成员任务两套剧本 |
| `verify-dsh-server-e2e.mjs` | 产品级 7 场景：write / board / ask_user 三套剧本 |

（表格 15 行是因为 `team-tools` 同时有产品 RPC mock；带 LLM 网关的是 14 个。）

现在 `verify-*.mjs` 里 **0 处手写 `createServer` 假网关、0 处手拼 `data: {...}`**：
`grep 'const mock = createServer'` 和 `grep 'res.write(\`data: '` 都是空。

共享实现里顺手补的：`raw`/`chars`、`hasToolResult`、`close()` 幂等 + `closeAllConnections()`。

---

## CSS 死规则清理（2026-11-24）

审计 #8 说 CSS 25,354 行、291 个 class 重复定义、靠 `!important` 互相覆盖。
这轮先咬**能证明是死的**那部分：类名在 JSX/JS 里 0 出现的规则。

### 怎么判定"死"

对 7 个 CSS 文件做括号配平扫描，取选择器里的类名，和 `ui-react/src/**/*.{jsx,js}` 全文比对。
为防误杀，以下情况一律**算活**：

- 类名带状态后缀（`-done/-running/-failed/-pending/-ok/-bad/-open/-on/-off/-live/-warn/...`）
  且前缀在源码里出现过 —— 这类是 `"s-" + status` 拼出来的；
- 类名首段前缀在源码里出现过（`x-foo` → 源码有 `x-`）；
- `hljs-*`（highlight.js 运行时加的高亮类，源码里当然没有）。

### 结果

| 文件 | 删除 |
|---|---:|
| `styles.css` | 202 条 / 648 行 |
| `flow.css` | 4 条 / 21 行 |
| `chat.css` | 3 条 / 16 行 |
| 合计 | **209 条 / 685 行** |

六个主 CSS 文件 25,126 → **24,650**；`!important` 4,534 → **4,415**。
删掉的都是旧 UI 残留（`chatrow` / `gc-*` 群卡片 / `fr-*` 旧流水 / `dir-*` 目录条 /
`hub-*` / `ws-*` / `stat-*` 等），现在页面里没有元素带这些类。

### 没动的

- **311 个跨文件同名选择器**：多数是"后一个文件覆盖前一个"的刻意写法，删哪份都要改级联顺序，
  不做批量删除；
- **4,415 个 `!important`**：同上，属于"用 !important 抢赢 import 顺序"的历史债，
  要动得配合 `@layer` 重排，属于下一轮。

### 验收

`ui-react npm run build` 通过；`verify-plan-review-card.mjs` 7/7；`electron/ui` 已同步。

---

## 交接聚合收到 flowEvents.js（2026-11-24）

审计 #8 说"flow-board / run-panel / member-board 各自实现一遍交接聚合，语义还不完全一致"。
先把**数据层**合了：

| 改动 | 结果 |
|---|---|
| `buildHandoffRows()`（工单 / 派活步骤 / @提及 三源合并去重） | 从 flow-board 搬进 [flowEvents.js](ui-react/src/flowEvents.js)，flow-board 687 → **614** 行 |
| `handoffPairs()`（`run_events(type='handoff')` 按 from→to 聚合） | 从 run-panel 搬进同一模块，run-panel 930 → **910** 行 |
| 新增 `ui-react/verify-flow-events.mjs` | 9 条断言，纯函数、不用 DOM/React：三源合流、@提及不串行、排序、去重、交接计数 |

### 测试当场抓到一个真 bug

`dedupeEvents` 的"工单号别名"登记条件写成了 `event.ticket || …`，而派活步骤和 @提及
也带 `no`（合成序号 `1e9 - seq`，只为排序）。结果：**派活行把自己的合成序号登记成了工单号别名**，
后面序号相同（`1e9 - mseq`）的 @提及 就被并进工单行 —— 看板上"提及"会凭空消失、
sources 里还多出一个假的 `mention`。

修法：只有 `via === 'ticket'` 或带 `rep`（真工单）才登记别名。

### 验收

- `ui-react/verify-flow-events.mjs`：**9/9**
- `ui-react/verify-plan-review-card.mjs`：**7/7**（SSR 渲染没被带崩）
- `ui-react npm run build` 通过，`electron/ui` 已同步

**没动**：视图数量（还是 5 个）和 CSS 分层，那是下一步；这轮只保证"同一份数据、同一个算法"。

---

## 清掉死产物 + 文档收敛（2026-11-24）

### 死产物（约 1.05GB）

审计点名"三份 UI 构建产物"和"C# 旧后端"。核对后删了三类**没有任何引用**的东西：

| 目标 | 规模 | 证据 |
|---|---:|---|
| `Release/ui/` | 121 文件 / 6.4MB | UI 产物第三份，asset hash 早已和另两份不一致；全仓库无引用（App 只读 `electron/ui`） |
| `Setup/` | 933MB | 自研 WinForms 安装器 + 72MB payload；输入是已删除的 `AgentTeams.exe`，产品现在走 electron-builder portable |
| `.run/make-installer.ps1` | — | 打包上面那个安装器的脚本，`Release\AgentTeams.exe` 不存在后必失败 |
| `Release/AgentTeams.exe` / `.dll` | 86MB | 旧 C# 主程序二进制，`electron/main.js` 的兜底分支删掉后已无引用 |

### 文档：四套 → 一套入口

- 新增 [docs/README.md](docs/README.md)：现役 5 份（ARCHITECTURE / RUNTIME / ADR-plan-mode /
  CONSOLIDATION-PLAN / PROGRESS）+ 归档区 + 写文档的三条规矩；
- `DEVELOPMENT.md`（11,279 行 / 621KB）→ `docs/archive/DEVELOPMENT.md`，加"WPF/C# 时代已失效"横幅；
- `backend-ts/PROGRESS.md`（4,151 行）→ `docs/archive/backend-ts-PROGRESS.md`，结论已并入根 PROGRESS。

---

## 工单事件并入 run_events（2026-11-24）

审计第 4 条（事件/日志 3 套）里，先合掉真正的重复：`ticket_events`。

### 为什么先合它

- `ticket_events` 在 TS 里**从来没建过表**（只有旧库/种子里有），
  也就是说换台新机器、重新初始化库，派活那一步的 `INSERT` 会直接炸 —— 这是隐患；
- `run_events` 是 TS 自己建的表（`ensureLedgerTables`），已经有 443 行真实数据。

### 改了什么

| 项 | 改动 |
|---|---|
| 写入 | 三处 `INSERT INTO ticket_events` → `recordTicketEvent()`，写 `run_events(type='ticket', task_id=工单id, payload={from,to,by})` |
| 读取 | 工单列表的流转历史改读 `run_events`，payload 解析回 `{from,to,by,ts}` |
| 迁移 | 启动时 `migrateTicketEvents()`：老库 `ticket_events` 一次性搬进 `run_events`，搬完 `DROP TABLE`（幂等，无表则跳过） |
| 清理 | `purgeTeamData` / `purgeConvStore` 里对 `ticket_events` 的删除改成对 `run_events(type='ticket')` |
| 探针 | `probe/gate-integration-check.ts` 的 SQL 同步改掉 |

### board_events 保留（和审计假设不同）

它不是"第三套日志"，是 `board_wait` 的**唤醒游标**：自增 id 当 `lastEventId`，
进程内 EventEmitter 负责即时唤醒。合进 `run_events` 会把"审计日志"和"等待队列"
两种语义混在一起，所以这张表留着了，[board.ts](backend-ts/core/board.ts) 顶部注释写清定位。

### 验收

`verify-imports.mjs` 86 文件 0 错；`verify-dsh-planmode-server.mjs` **17/17**
（新增"ticket_events 已迁入 run_events 并删表"）；`verify-dsh-server-e2e.mjs` **16/16**。

---

## 删掉「项目模式」整条死功能（2026-11-24）

审计说 `projects` / `project_tasks` / `project_memory` 三表 0 行、前端 0 入口，
但「后端」还在。核对后确认：UI 里唯一的 `project*` 是**项目技能**（`projectSkill`，
另一套东西），真正的项目模板功能没有任何调用方。

删掉的东西（`server.ts` **−399 行**）：

| 目标 | 行数 |
|---|---:|
| `runProjectAsync`（项目任务翻译成 GraphTask 的那套） | 231 |
| `ProjectTaskTemplate` + 模板读取 + `projectTasks` | 47 |
| `pickMemberFor`（按角色挑成员，本来 0 调用） | 32 |
| `projectStatus` / `projectStart` / `projectRun` 三个 RPC | 65 |
| `purgeTeamData` 的项目层清理 | 16 |
| `thread.project` 字段 + `backend-ts/data/project-template.json` | 8 |

现在后端对 `projects` / `project_tasks` / `project_memory` 三张表**零引用**；
老库里残留的表不再维护（和 `board_tasks` 一样处理）。

### 验收

`verify-imports.mjs` 86 文件 0 错；`verify-dsh-planmode-server.mjs` 16/16；
`verify-dsh-server-e2e.mjs` 16/16。

---

## 记忆合一 + 旧提示词分支退役（2026-11-24）

审计第 7 条（记忆/身份各两套）里，先做记忆这一半。

### 记忆：两套 → 一池

`memory_pool`（25 行，计划/交接/验收都在写）才是真在用的；`agent_memory`
是旧 KV 表（0 行），但设置页「长期记忆」面板读的偏偏是它。合并方向：

- `memories` / `memoryAdd` / `memoryClear` 三个 RPC 改读写 `memory_pool`；
- `memoryClear` 顺手修了个 bug：以前是 `DELETE FROM agent_memory` 清**全表**，
  会把别的组的记忆一起清掉；现在只清当前组；
- 会话库不再建 `agent_memory` 表，`purgeTeamData` 与诊断计数同步改掉；
- E2E 加三条断言：手动写入 → 列表读得到 → `agent_memory` 0 行（或表不存在）。

### identity：先不动

`identity_docs` / `identity_chunks` 是 0 行，但 `identity-panel.jsx`（583 行）还在用。
删它等于删功能，归 P5 的"删身份面板"一起处理。

### 提示词旧分支退役

`withIdentity` 里 `AT_CONTEXT_MODE=legacy`（每轮塞满 prompt）和 `AT_MEMBER_CARD=full`
（灌身份卡+技能全文）两条分支删掉，85 → 31 行。它们是 A/B 对比用的逃生口，
DSH 路径稳定后没有保留价值；静态规则只走 AGENTS.md。

### 验收

`verify-imports.mjs` 86 文件 0 错；`verify-dsh-planmode-server.mjs` **16/16**（新增 3 条记忆断言）；
`verify-dsh-server-e2e.mjs` **16/16**。

---

## 团队工具合一：删掉 826 行 MCP server（2026-11-24）

审计说"团队工具两套，mcp-delegate 23 个、teamTools 10 个，能力还漂移了"。
查下来方向反了：**死的那个是 mcp-delegate.mjs** —— 唯一 spawn 它的进程是
`core/inproc.ts`，通道收敛之后没有任何地方再拉起这个 stdio MCP server。

做法：

1. 把 mcp-delegate 多出来的 13 个工具逐个搬进 `own/teamTools.ts`（10 → 23）：
   `get_delegation_status` / `cancel_delegation` / `board_wait` / `run_smoke` /
   `start_service` / `service_status` / `stop_service` / `terminal_{open,send,read,signal,close,list}`；
   全部走本机 `/cmd`（`delegateStatus` / `boardWait` / `smokeRun` / `fileRun` / `terminal*`），
   smoke/service 的返回压成摘要，避免把整段日志塞进上下文。
2. 删 `backend-ts/mcp-delegate.mjs`（826 行）。工具面从此只有一份，能力不再漂移。

顺带（P3 的第一刀）：`board_tasks` 停止建表 —— 它只建表/删行、从没写过；
`purgeTeamData` 里对 `board_tasks` / `team_runs` / `team_run_items` 的删除语句也删了。

### 一个留给你决定的点

成员任务轮仍按 `MEMBER_TOOLS` 过滤（10 项），所以 terminal / service / smoke 这些新工具
**目前只有负责人轮看得到**。要不要给成员开 terminal 是"能力 vs tool schema 体积"的取舍，
这次没动。

### 顺手删的两处死代码

- **`mdHtml` + `mdRender` RPC**（`server.ts` −159、`rpc/file.ts` −5）：`mdRender` 没有任何客户端调用；
  `server.ts` 用它生成的 `html` 字段，前端 JSX 里 grep 不到 `.html` 读取 —— 连字段带注入一起删。
- **`board_tasks` 建表**：只建表/删行、从没写过；`purgeTeamData` 里对
  `board_tasks` / `team_runs` / `team_run_items` 的删除语句一并删了。

### 验收

- `backend-ts/verify-dsh-team-tools.mjs`：工具面 **23 个** + 13 个新工具都进了模型请求 +
  board_publish 全链路 —— 全过
- `backend-ts/verify-dsh-server-e2e.mjs`：**16/16**
- `backend-ts/verify-imports.mjs`：86 个文件 0 语法错误 / 0 断链

---

## 计划审批合流：只剩 DSH plan review（2026-11-24）

计划审批原来有三套（旧 JSON 计划卡 / DSH plan review / planProbe 诊断）。
这次把后两套之外的都删了，只留 **`exit_plan_mode` → `pending_questions(kind=plan-review)`
→ `PlanReviewCard`** 一条链。

### 删了什么

| 目标 | 位置 | 行数 |
|---|---|---:|
| planProbe + planReviewCapability | `server.ts` RPC、`run-panel.jsx`（能力查询 + 「DSH 评审」按钮）、`scripts/e2e-plan-review.mjs` | ~70 |
| 旧计划卡门（保存/批准/拒绝/风险审查） | `server.ts` | 80 |
| `pendingPlan` RPC + thread 字段 | `server.ts` | 25 |
| `reviewPlan` / `planRevise` | `server.ts` | 141 |
| `capability/planapproval.ts` | 整个文件（`pending_plans` 表操作） | 273 |
| `PlanApprovalCard` / `PlanEditDialog` / `approvePendingPlan` | `plan-approval-card.jsx`、`main.jsx` | ~120 |

`server.ts` 13,692 → **13,354**；`main.jsx` 4,968 → 4,870。
`AT_PLAN_FLOW` / `AT_PLAN_APPROVE` / `AT_PLAN_AUTO_REVIEW` / `AT_PLAN_PROBE` /
`AT_PLAN_HUMAN_REVIEW` 一并退役。

### 行为变化

- 交互轮不再有"先出 JSON 计划卡、等用户点批准"这条路：规划轮本身就在
  `exit_plan_mode` 里等用户 Approve / Keep planning，批准后同一轮直接派活。
- `auto` 无人值守轮本来就不做计划审批（`planApprovedInTurn` 之外直接派活），不受影响。
- 计划的风险审查（`reviewPlan`）随计划卡一起删了；危险操作的审批闸门
  （`approvals` 里的 `destructive`）不受影响。

### 验收

- `backend-ts/verify-dsh-planmode-server.mjs`：**13/13**
- `backend-ts/verify-dsh-server-e2e.mjs`：**16/16**
- `backend-ts/verify-imports.mjs`：87 个文件 0 语法错误 / 0 断链
- `ui-react npm run build` 通过，`electron/ui` 已同步

### 顺手清的死样式

`.dag-*`（project DAG）在 JSX 里 0 处使用，CSS 里却有 69 条规则：
`styles.css` −155 行、`chat.css` −47、`flow.css` −25，共 −227 行；
六个主 CSS 文件 25,355 → **25,126**。混合选择器的规则只摘 `.dag-*` 那几项，
不误删同一规则里的 `.working-chip` / `.code-write-error`。

---

## 只留 DSH：删掉 3 条回退通道 + C# 旧后端（2026-11-24）

用户拍板「只留 dsh」，按方案 A（单通道）执行：`own` 引擎、`core/inproc.ts`、
`core/engine.ts`（headless）、C# 旧后端 `AgentTeams/` 全部删除，只留
`own/dshRuntime.ts + engine/`。

### 删了什么

| 目标 | 规模 | 备注 |
|---|---:|---|
| `core/inproc.ts` | 1,875 行 | vendor 同进程引擎；顺带 `core/dsh_home.ts` 138 行也成了死代码 |
| `core/engine.ts` | 448 行 | headless CLI + `buildPatch()` |
| `own/{engine,agent,tools,pshell,compact,modes,history}.ts` | ≈1,600 行 | 自有引擎的循环/工具/压缩/模式 |
| `AgentTeams/` | 59 个 git 文件 / 13,766 行 / 693MB | WPF 旧后端，git 可恢复源码 |
| `verify-dsh-parity.mjs` + 10 个 inproc/headless probe | — | 测的是已删通道 |

`server.ts`：`callMember` 从 4 条分支（861 行）改成单通道，14,347 → **13,712 行**。
以前默认路径要先 `ensureInprocOnce()` 把 vendor 引擎 boot 起来才能进 DSH 分支，
现在没这层了。

### 补齐的事件面（否则 UI 会掉功能）

- `onToolCall`：工具**开始**时就发（原来只有结果回调），steps / 计步 / 实时目标靠它；
- `onLiveWrite`：从 `tool-call-delta` 里抠半截 JSON，写文件时正文边生成边推给代码区
  （路径必须等收尾引号，否则会按半截路径 mkdir 出垃圾目录）；
- `cancelDshTurn`：产品「停止」真的能 cancel 本轮（以前只有 inproc 通道有 kill 句柄）。

### 退役配置

`AT_DSH_RUNTIME` / `AT_OWN_ENGINE` / `AT_ALLOW_HEADLESS` 不再读取；
设置页 `own_engine` 字段保留，但 `setOwnEngine` 如实返回「已移除」。
`electron/main.js` 不再找 `AgentTeams.exe`；`electron/package.json`、
`scripts/package-portable.mjs`、CI 里的 dotnet 流水线一起清掉。

### 验收

- `backend-ts/verify-imports.mjs`（新增）：88 个文件 **0 语法错误 / 0 断链**
- `backend-ts/verify-dsh-planmode-server.mjs`：**13/13**
- `backend-ts/verify-dsh-server-e2e.mjs`：**16/16**（只读权限、团队工具落 tickets、
  5 成员并发、ask_user）

---

## 规划轮 = DSH plan mode（2026-11-24）

### 对照（用户给的验收表）

| | DSH plan mode | 我们（现在） |
|---|---|---|
| 输出 | Markdown 计划 | Markdown 计划（固定小节 + 任务表），批准后解析成任务图 |
| 工具 | 全部保留 | 全部保留（read/write/edit/glob/grep/pwsh…；sandbox 只读兜底） |
| 审批 | Approve / Keep planning | 同左：`exit_plan_mode` → `pending_questions(kind=plan-review)` → composer 计划评审卡 |
| 步数 | 模型自己决定，无固定 | 不设 `maxSteps`；规划轮独立会话，模型自己探索几轮 |

### 已落地

1. **dshRuntime 挂 DSH 原生 `plan-plan-mode`**（`engine/plan-plan-mode`）：
   - boot 时 `mount(ctx,'planMode', PlanModeController, { section: DSH_PLAN_MODE_POLICY })`；
   - 规划轮 `runDshTurn({ mode:'plan' })` 先 `ctx.planMode.set(agent,true)`，结束后落 `plan/mode(false)`；
   - 删除旧的 `systemPrompt.section('app:plan-policy')` 自拼规则。
2. **工具全部保留**：删掉 `PLAN_TOOLS=[]`（0 工具、1 次请求那套）；规划轮不再
   `tools.restrict`，只把 sandbox 压成 `read-only`；有副作用的 extraTools（board/mail/delegate）不注册。
3. **规划规则 = `plan:policy` system section**（`core/planPolicy.ts` 的
   `DSH_PLAN_MODE_POLICY`）：要求以 `# 计划：…` 开头，含 `## 目标`、`## 任务分工`（固定表头
   `编号|负责人|任务|产出文件|依赖|验收命令|阶段`）、`## 验收标准`、`## 约定`；
   写完调 `exit_plan_mode`，Keep planning 按反馈改稿再提交。
4. **审批桥**：`askUserThroughProduct` 识别 `intent.kind='plan-review'` →
   `pending_questions` 新增 `kind/detail` 列（老库自动 ALTER），detail 存整份 Markdown；
   答案回来后 `onPlanReview` 把「计划 + 是否批准」带回 `runMode`。审批等待
   `AT_PLAN_REVIEW_TIMEOUT_MS`（默认 30 分钟），取消/超时会落 `cancelled/timeout`，不留死卡。
5. **批准即执行**：`runMode` 在规划轮内部拿到批准 → `parsePlanMarkdown` 解析 Markdown 任务表
   → 跳过旧 `pending_plans` 计划卡门 → 直接跑任务图（验收/合并/重编排原样保留）。
   计划轮使用独立会话（sessionTag=`plan`），探索轨迹不污染执行轮上下文。
6. **前端**：新增 `PlanReviewCard`（`ui-react/src/components/plan-approval-card.jsx`）：
   composer 接管，Markdown 渲染 + 「继续规划（可带反馈）」/「批准并开始」；
   `main.jsx` 轮询 `questionList`（kind=plan-review）并回答 `questionAnswer`。
7. **回退边界**：own 引擎、`auto` 无人值守轮、`AT_PLAN_FLOW=json` 仍走 JSON 规划 +
   旧计划卡（`exit_plan_mode` 必须有人审批，无人值守不能卡在等人）。

### 验收（全部通过）

- `backend-ts/verify-dsh-planmode.mjs`：运行时假网关 —— system 有 plan:policy、
  工具含 read/write/pwsh/exit_plan_mode、`intent=plan-review` + Approve/Keep planning、
  Keep planning 反馈回模型后再提交、Approve 后 plan/mode true→false。
- `backend-ts/verify-dsh-planmode-server.mjs`：产品级真起 `server.ts` ——
  work 组发需求 → pending question(kind=plan-review) → `questionAnswer=Approve`
  → 解析 Markdown 任务表 → 派活并完成，`pending_plans` 为空。
- `backend-ts/verify-plan-markdown.mjs`：任务表列顺序/依赖/阶段/约定/无表兜底。
- 旧回归：`verify-dsh-runtime`、`verify-dsh-askuser`、`verify-dsh-parity`、
  `verify-dsh-server-e2e`（7 场景）全过；`.run/verify-plan-policy.mjs`、
  `.run/verify-tool-profiles.mjs` 已按新语义更新。
- 前端 `npm run build` 通过，`node electron/sync-ui.js` 已同步；计划评审卡 SSR 渲染
  （标题/表格/两个按钮/反馈框）验证通过：`node ui-react/verify-plan-review-card.mjs`（cwd=ui-react）。

### 环境变量

```
AT_PLAN_FLOW=json           回退到 JSON 规划（默认交互轮走 plan mode）
AT_PLAN_REVIEW_TIMEOUT_MS   计划评审等待上限（默认 1800000 = 30 分钟）
AT_PLAN_OUTPUT_BUDGET       规划轮输出预算（默认 max(maxTokens, 32768)）
AT_PLAN_THINKING            规划轮思考档位（默认 low）
```

### 新增/改动文件

- `backend-ts/core/planPolicy.ts`（+ `DSH_PLAN_MODE_POLICY`、`PLAN_TABLE_COLUMNS`）
- `backend-ts/core/planMarkdown.ts`（Markdown 计划解析器）
- `backend-ts/core/toolProfiles.ts`（删 `PLAN_TOOLS`）
- `backend-ts/own/dshRuntime.ts`（挂 plan-plan-mode；plan 轮不摘工具；intent/signal 透传）
- `backend-ts/server.ts`（DSH 规划流、审批桥 kind/detail、跳过旧计划卡门、Markdown 解析派活）
- `ui-react/src/components/plan-approval-card.jsx`（`PlanReviewCard`）
- `ui-react/src/main.jsx`（轮询计划评审 + composer 接管）
- `ui-react/src/plan-dsh.css`（计划评审卡样式）
- 验收脚本：`backend-ts/verify-dsh-planmode.mjs`、`backend-ts/verify-dsh-planmode-server.mjs`、
  `backend-ts/verify-plan-markdown.mjs`

### 已知边界

- 规划轮 native 工具全保留；board/mail/delegate 这类带外部副作用的团队工具仍不在规划轮暴露。
- Markdown 任务表是“批准即执行”的唯一依据：表头被改坏 → 解析不到任务，会如实告诉用户
  “计划已批准但计划里没有可执行任务”，不会偷偷回退到 JSON。
- 计划评审卡占用 composer（DSH 的 takeover 语义）；等待期间要停本轮只能走运行面板。
- 计划评审问题存在 `pending_questions`，目前没有“审批历史”视图（批准后行保留为 answered）。

---

## DSH 引擎接入（engine/ 23 万行 → 产品，2026-11-23）

### 阶段状态

| 阶段 | 状态 | 证据 |
|---|---|---|
| 0 构建 + 全量导出 | ✅ | `engine/build.mjs` 231/231；`engine/verify-exports.mjs` 231 包、1642 导出、**0 个坏导出**（7 个已知不可用：原生 addon / 纯浏览器测试包） |
| 1 cordis 容器 + ctx.agents | ✅ | `ctx.agents.create/resume` 均为 function；**AgentHandle 没有 run/prompt**，驱动是 `agent.followup(msg)` + `await agent.whenIdle()` |
| 2 会话持久化 | ✅ | `session-session-persistence-jsonl` 挂载成功，`Release/data/dsh-sessions/` 启动即建；会话按 `<project>/<sessionId>/session.v4.jsonl.zstd` 落盘，第二轮 resume 实测通过 |
| 3 模型网关 | ✅ | **没有用 llm-llm-deepseek**：新增 `own/dshLlmAdapter.ts` 把 `own/llm.ts` 的 streamChat 包成 DSH `LlmAdapter`（保留五家网关思考字段翻译）。假网关全链路通过；真网关 GLM-5.3 实测 `收到。`，1143ms，usage 1541/3 |
| 4 工具 | ✅（标准集 + 产品工具） | read/write/edit/glob/grep/pwsh 已注册；假网关触发 write → 文件真的写出；规划/只读模式用 `agentCtx.tools.restrict({ allow: [...] })` 在工具层摘写工具；**产品 teamTools 10 个（board/mail/task/delegate）与 MCP 工具经 `extraTools` 注册进 agent scope，实测 board_publish → 产品 `/cmd boardPublish` → 结果回模型** |
| 4.1 审批闸门 | ✅ | `tools/pre-execute` waterfall 接产品 `makeOwnApprovalGate` + `assessRisk`：destructive 调用先问用户，异常/拒绝按 deny；safe 工具（write）不打扰。实测拒绝后工具结果是失败且带「用户未批准」 |
| 4.2 进程沙箱 | ✅ | boot 可挂 `sandbox-sandbox-policy` + `sandbox-sandbox-local` + `fs-fs-sandbox` + `shell-pwsh-sandbox`；每轮把产品权限写成 session 级 `sandbox/mode`。实测 workspace-write：工作区内 write 成功、工作区外被拒且文件没生成；read-only：write 工具直接不出现 |
| 4.3 上下文压缩 | ✅ | boot 挂 `llm-token-meter` + `compaction-basic`（阈值 = contextWindow 80%）；adapter 必须报告 contextWindow，成员未配置时按 128k 兜底；`verify-dsh-compaction.mjs` 用 4 轮中等消息 + 大 usage 实测触发 `compaction/start → summary → end`，压缩后请求体从 201k 降到 82k |
| 4.4 子 agent | ✅ | 挂 `subagents + spawn/fork provider + tool-subagent + control`；spawn 与 fork 都实测：父轮等子结算后继续跑，子结果回父轮；子 agent 的 usage/工具事件计入本轮；审批闸门按 lineage 覆盖子 agent（危险命令实测被拒） |
| 4.5 扩展工具 | ✅ | `todo_write` / `job_*` / `present` / `str_replace_editor` / `apply_patch` / `web_fetch`（本地页面实测抓取）/ `skill`（加载产品 `Release/data/skills/agentteams-fullstack`）/ `create_goal+get_goal` / `schedule_create+schedule_list` |
| 4.6 MCP 原生 | ✅ | `mcp-mcp-client` 挂一个最小 stdio MCP server，注册 `mcp__probe__echo` 并调用成功；`mcp-mcp-resources` 同时挂载，`list_mcp_resources` / `read_mcp_resource` 实测读到 `RESOURCE-OK`；产品既有 MCP 仍走 extraTools（不重复挂） |
| 4.7 长任务韧性 | ✅ | `llm-retry`（500×2 后成功、持续 500 时 ok=false+rawError）、`session-checkpoint-policy`、`tool-result-pruner + spill`（200k 字符结果裁到 49.9k 且外溢落盘）、`image-offload` |
| 4.8 workflow | ✅ | `ptcRuntime + workflow-engine + workflow`；根因是 per-file 构建后 `process.js` 不是入口，改为 `bootstrapPath=process-entry.js`；实测 workflow 脚本 `return 42` 返回模型，sandbox workspace-write 下通过 |
| 4.9 ask_user | ✅ | `userQuestions + tool-ask-user` + 产品 `pending_questions` 桥：模型提问 → 前端问题列表 → `questionAnswer` → 工具结果回模型；server E2E 里测试真的回答了问题 |
| 4.10 输出/上下文规范三层 | ✅ | ① Markdown：产品 `ui-react/src/markdown` 与 DSH `ui-primitives/src/markdown` 的 MarkdownText/CodeBlock CSS 哈希一致；并从 DSH `ui-theme` 补了 `--dsw-font-markdown-*` / `--ds-font-family-code` 排版 token（之前只抄组件没抄 token，字体/表格全部退回浏览器默认）；② Prompt：DSH 路径开启 harness identity + runtime context + 中性 persona，own 引擎用 `system` 传人设；规划轮改为 DSH 的 scoped `systemPrompt.section('app:plan-policy')`，规则不再塞 user prompt（2026-11-24 起再改为 DSH 原生 plan mode 的 `plan:policy`，见顶部「规划轮 = DSH plan mode」）；③ AGENTS.md：`context-agent-instructions` 已挂进 DSH runtime，团队工作区由 `syncTeamAgentsMd` 维护托管块；`verify-dsh-agents-md.mjs` 实测 AGENTS.md、persona、harness identity、runtime context、技能目录（agentteams-fullstack）进入请求；`AT_CONTEXT_MODE` 默认 `file`，`legacy` 可回退。`REPLY_STYLE` 已按用户要求移除，回复格式不再由产品固定 |
| 5 接线产品 | ✅ | `server.ts` 的 `callMember` 增加 DSH 分支，返回结构与 own/inproc 对齐；extraTools（团队 + MCP）两套引擎共用同一批；**2026-11-23 起默认走 DSH**，`AT_DSH_RUNTIME=0` / `AT_OWN_ENGINE=1` 可回退 |
| 6 事件适配 | ✅ | `runDshTurn` 内部把 `agent/assistant-stream` / `session/event`(tool/call, tool/result) 转成 onDelta/onUsage/onTool，server.ts 调用方零改动 |
| 7 回归 | ✅（模块级 + 产品级） | `verify-dsh-parity.mjs`：产出文件一致、工具链各 1 次、usage 一致、耗时同量级；`verify-dsh-server-e2e.mjs`：真起 server.ts 跑 7 个场景 —— dsh/own 各执行 1 次 write（文件落盘），dsh 在 read-only 权限下工具不出现、文件不落盘，work 组 Parallel 团队任务里 dsh 调用 board_publish 并在 tickets 表落库，**5 个成员并发各跑一轮 DSH 全部 ok（1.3s，provider/session 互不串）**，ask_user 问题挂起后由测试调 `questionAnswer` 回答并回到模型；trace 命中 `dsh-runtime` / `dsh-tool` / `own-engine` / `own-tool` |

### 新增文件

- `backend-ts/own/dshRuntime.ts`：boot（核心插件 + 可选能力组）+ `runDshTurn`（成员级持久 provider、session resume、子 agent 结算、审批/问答桥）
- `backend-ts/own/dshLlmAdapter.ts`：DSH LlmAdapter → own streamChat
- `backend-ts/verify-dsh-runtime.mjs`：运行时验收（假网关，不需要 key）
- `backend-ts/verify-dsh-extras.mjs`：产品额外工具 + 审批闸门验收
- `backend-ts/verify-dsh-subagent.mjs`：子 agent（spawn/fork）+ 父子结果 + 子 agent 审批
- `backend-ts/verify-dsh-team-tools.mjs`：团队协作工具 → 产品 /cmd 全链路验收
- `backend-ts/verify-dsh-tools-extra.mjs`：todo / goal / str_replace / jobs / web_fetch / skill / schedule / present
- `backend-ts/verify-dsh-resilience.mjs`：pruner + spill（大结果裁剪与外溢）
- `backend-ts/verify-dsh-retry.mjs`：瞬时失败重试成功 + 持续失败正确报错
- `backend-ts/verify-dsh-mcp.mjs`：stdio MCP server → `mcp__probe__echo` + resources 读取
- `backend-ts/verify-dsh-compaction.mjs`：多轮压力触发 `compaction/start → summary → end`
- `backend-ts/verify-dsh-workflow.mjs`：workflow 工具执行脚本并返回 42
- `backend-ts/verify-dsh-askuser.mjs`：ask_user_question → 产品问答回调
- `backend-ts/verify-dsh-agents-md.mjs`：工作区 AGENTS.md + persona 进入 DSH 请求
- `backend-ts/verify-markdown-parity.mjs`：产品 Markdown 组件/CSS/排版 token 与 DSH 同源
- `backend-ts/verify-dsh-sandbox.mjs`：workspace-write 沙箱边界（里写成功 / 外写被拒）
- `backend-ts/verify-dsh-parity.mjs`：own vs DSH 模块级对跑
- `backend-ts/verify-dsh-server-e2e.mjs`：真起 server.ts 的产品级对跑（write / read-only / 团队任务 board_publish / 5 成员并发 / ask_user 问答）
- `backend-ts/probe-dsh-real.mjs`：真网关冒烟（从产品库取成员、DPAPI 解密 key）

### 环境变量

```
AT_DSH_RUNTIME       DSH 引擎开关：默认 1；0=关闭并回退 own/inproc
AT_OWN_ENGINE=1      显式选 own（同时关闭 DSH）；=0 时回退 inproc
AT_DSH_SESSIONS      覆盖会话落盘根（默认 <项目根>/Release/data/dsh-sessions；server 已按此 boot）
AT_CONV_DIR          覆盖产品会话库目录（默认 Release/data；测试用临时目录隔离历史）
AT_DSH_SANDBOX       沙箱模式：workspace-write（默认）/ read-only / danger-full-access / 0=关
AT_DSH_FEATURES      可选能力组：默认 subagent,resilience,tools,skill,askuser；all=全开
AT_DSH_ASK_TIMEOUT_MS ask_user_question 等待前端回答的上限（默认 300000）
AT_CONTEXT_MODE      上下文模式：file（默认，静态规则走 AGENTS.md）/ legacy（旧版每轮塞 prompt）
AT_AGENTS_MAX_BYTES  AGENTS.md 注入上限（默认 8192；只影响注入，不改文件）
                     （goal/schedule/workflow 默认不挂：目标/调度与产品语义重叠、workflow 会执行模型 JS；
                       mcp 需 boot 传 mcpServers）
```

server.ts 在 DSH 分支首次进入时会先 boot 一次沙箱栈；平台不支持时自动退回 local provider 并在 trace 里留一行。

### 实现要点（读源码核实，和最初设想不同）

1. `Context` 构造时已经内置 events/registry/logger，**不需要再 ctx.plugin(EventsService) 之类**；
   `await ctx.plugin(X, config)` 返回 thenable fiber，await 即等装载完成，不用轮询。
2. `AgentRegistry` 只是注册表，create/resume 由 `core-agent-loop` 的 `AgentLoop` 提供（不挂会抛
   "no agent factory registered"）；`AgentRegistry.inject = ['sessionProjections']` 属实。
3. `AgentOptions` 字段：`provider / model / reasoningEffort / maxTokens`。
4. DSH 事件：`agent/assistant-stream`（文本/思考/usage 增量）、`session/event`（tool/call、tool/result、
   assistant/message）、`agent/status`、`agent/error`。
5. 每轮 provider 名唯一 + `agent.model.select()`：避免并发成员串 baseUrl/apiKey，也避免 resume 时拿到已注销的 provider。

### 已知边界（下一步）

- **默认已切到 DSH**：`dshRuntimeEnabled()` 未显式关闭时返回 true；`AT_DSH_RUNTIME=0` 或 `AT_OWN_ENGINE=1`（/设置页 own_engine=1）回退 own。产品级 E2E 已加“不设 AT_DSH_RUNTIME”场景，验证默认走 `dsh-runtime`。
- 图片/文件内容块仍降级为占位文本：adapter 只发文本（attachment 服务、read_image、视觉请求都还没接）。
- 未挂：read_image（需要 attachment + 视觉网关）、bash/persistent shell（Windows 无 bash、persistent 依赖 terminal 服务）、terminal（产品已有自己的 PTY）、lsp（需要语言服务器配置）、web_search（需要 DeepSeek key 配置）；command-compact 需要客户端 slash 命令 UI。
- `load_workspace_dependencies` 需要 DSH 桌面版的 Python/Node payload（runtime.json + dependencies），当前 vendor 副本没有这个 payload，所以没挂。
- 压缩已挂 `compaction-basic`，并用 4 轮压力实测触发 `compaction/start → summary → end`；pruner/spill 已用 200k 结果实测。
- workflow 已实测但默认关闭（会执行模型写的 JS）；ask_user 已接产品问题面板。
- `maxSteps` 目前是"超过就 cancel"，与 own 引擎的"硬上限+报告"语义接近但错误文案不同。
- 沙箱在 Linux/macOS 上依赖 bwrap/seatbelt；不可用时 server 会退回 local provider（trace 可见）。

---

## 可靠性收口：验证门 / 暂存合并 / 重编排 / 自愈 / 里程碑（2026-11-13）

### 已落地

1. **每任务 verify_cmd 由系统执行（P0）**
   - 新增 `backend-ts/verify.ts`：命令探测（显式设置 → package.json build/test → pom.xml → 子模块）、
     异步执行（日志写临时文件，不依赖 pipe）、GBK/UTF-8 自适应解码、环境性失败分类。
   - `orchestrator.ts`：任务收割后在**本轮工作区**跑 `verify_cmd`：
     跑通 → `verified`；命令不存在/被环境拦截 → `verifyUnknown`（不返工、不连坐下游）；
     真失败 → 带命令+输出尾部返工一次。`TaskOutcome` 增加 `verifyCmd/verifyRan/verifyOk`。
   - 规划提示：`verify` 改为**必填**（必须能跑，禁写"人工检查"）。
   - `verifyRun` 命令改为异步，返回结构化报告 + `summary`。

2. **整轮暂存区 + 合并确认（P0）**
   - 新增 `backend-ts/mergegate.ts`：整轮工作副本（round stage）、逐文件 diff（+/- 行数、片段预览、冲突标记）、
     `pending_merges` 表（基线快照随记录落库，重启后仍能判冲突）。
   - 收口顺序改为：任务图 → **暂存区 build && test** → 通过才合并；不过**主目录一个字节都不动**。
   - 默认人工确认（聊天指令）：`合并 / 丢弃本轮 / 查看改动 / 重跑验证 / 打开自动合并 / 关闭自动合并`。
   - 自动模式默认 auto-merge；也可用 `merge.auto.<gid>` 或 `AT_AUTO_MERGE=1/0` 控制。
   - 有未合并改动时，新一轮会被拦下（否则新任务从旧主目录复制，把待合并产出绕过去）。

3. **失败自动重编排（P1）**
   - 新增 `backend-ts/replan.ts`：把 blocked 任务 + 报错证据交给负责人拆**替代任务**（禁止原样重派）。
   - 新任务写回账本（`appendRunTasks`）并开新工单，在同一套 `graphDeps` 上再跑一张图。
   - 默认一轮（`AT_REPLAN_MAX`，上限 2）；无 deliverable 的替代任务直接丢弃。

4. **后端自愈（P1）**
   - `electron/main.js`：TS 后端进程守护 —— 意外退出按 1s/2s/4s… 退避重启（10 分钟最多 5 次），
     重启后更新 bridge 并刷新窗口；主动退出不重启。
   - `server.ts`：`recoverRunsOnBoot()` —— 把重启前 `status='running'` 的轮次标为 `interrupted`，
     给非自动模式会话留"干到哪、怎么继续"的提示，并提醒"还有改动没合并"。

5. **项目/里程碑层（P2）**
   - 里程碑真正接进主链路：`applyMilestoneGates` 此前是死代码，现在会按 M1/M2 补依赖（上一阶段全过才开下一阶段）。
   - 任务上限从写死 4 改为默认 12（`AT_MAX_TASKS`，上限 24），超限硬裁并告知用户。
   - `runProjectAsync` 重写为走 `runTaskGraph`：项目任务共用隔离、每任务 verify、依赖/并发/截止时间与工作模式一致，
     状态回写 `project_tasks`。

### 验证
- `.run/probe-verify-gate.mjs`：探测 / build 失败短路 / missing / GBK / 多模块。
- `.run/probe-orchestrator-verify.mjs`：验收通过 / 真失败返工一次 / 环境性失败不返工 / 无产物返工。
- `.run/probe-merge-gate.mjs`：diff 统计 / 合并 / 冲突保留 / 丢弃 / 待合并记录。
- `.run/probe-replan.mjs`：提示词约束 / JSON 解析 / id 去重 / 无产物丢弃 / 截断抢救。
- `.run/probe-stage-flow.mjs`：主目录隔离 → 任务隔离 → 每任务验收 → 收口门 → 合并/不合并 全链路。
- 后端冒烟：`AT_TS_PORT=47999` 起服务，`verifyRun / mergeList / mergeApply / mergeAuto` 均实测通过。

### 环境变量
```
AT_STAGE=0               关掉整轮暂存（排障用，风险自负）
AT_AUTO_MERGE=1|0        强制自动合并 / 强制人工确认
AT_ROUND_VERIFY_TIMEOUT_MS  收口验证单条命令超时（默认 15 分钟）
AT_TASK_VERIFY_TIMEOUT_MS   每任务验收超时（默认 5 分钟）
AT_REPLAN=0 / AT_REPLAN_MAX / AT_REPLAN_TASKS
AT_MAX_TASKS             规划任务上限（默认 12）
AT_PROJECT_CONCURRENCY / AT_PROJECT_DEADLINE_MS
```

### 已知边界
- 合并确认目前走聊天指令（没有做 UI 按钮）；`mergeList/mergeApply/mergeDiscard/mergeAuto` 命令已就绪，接 UI 只差一层调用。
- 暂存区是全量复制（跳过 node_modules 等重目录，改用目录联接）；超大仓库每轮复制会慢，必要时 `AT_STAGE=0`。
- `.conflict-<成员>` 文件在合并冲突时生成，需要人工看后再决定保留哪份。

---

## 质量关卡改造（2026-11-08 夜）

### 已落地
1. **环境就绪关卡**：测试前真跑 `npm install` + `mvn -DskipTests compile`，失败带报错原文打回开发（`readinessGate`）。
2. **完成判据由系统执行**：任务带 `verify` 时系统真跑一遍，退出码非 0 即判失败并附输出尾部。
3. **verify 必填**：规划提示改为必填，且必须是可执行命令；未填的任务记 `task-no-verify`。
4. **测试要可执行证据**：报告必须含【执行命令】+【命令输出】，否则 PASS 无效。
5. **返工证据包**：打回时带失败命令 + 输出尾部 + 缺陷描述。
6. **收尾边界**：收口阶段禁止改代码/跑构建/调工具，只写结论。

### 待验证（用新工作区跑一轮）
- [ ] 规划里每个任务都有 verify
- [ ] trace 出现 `task-verify ok/fail`
- [ ] 失败真的打回并带输出尾部
- [ ] 测试报告带命令与输出
- [ ] 最后真的启动项目并打开浏览器

### 已知遗留
- `runTrace` 里 `task-verify` 那行有个手误（`res.ok ? '' : ''`），下次改到该处清理。
- 「运行」指令改由负责人执行后，曾出现 300s 超时（需观察是否因模型侧慢）。
- Maven/npm 缓存已重定向到工作区 `.cache/`，避免沙箱写用户目录被拒。
- `Release/data/ts-backend.log` 现已记录 TS 后端启动输出，可定位回退到 C# 的原因。
