# 决策记录

合并/删除这类"看代码看不出来为什么"的选择，记在这里。每条写清楚：**当时面对什么、为什么不那样做**。
目的只有一个：下一轮别再重新论证一遍。

> **关于文中的数字**：这里的行数/个数都是**写下当时的实测值**，用来说明"当时的量级"，会随代码演进而过期。
> 要**现在**的数字请看 [HANDOFF](HANDOFF.md) 和 [ARCHITECTURE](../ARCHITECTURE.md)（那两份由 `verify-docs-facts` 盯着）。
> 2026-11-25 复核：文中引用的文件**全部还存在**（0 个失效引用）。
>
> **顺序**：按编号**倒序**（最近的决策在前）。2026-11-25 统一过一次 —— 之前 D10–D14 在前、D1–D9 在后，
> 读起来像两份文档拼在一起。

---

## D22. 依赖按证据推导，不按角色写死（2026-12-06）

**背景**：负责人常把前端写成 `deps: ["T1"]`，成员在工单上一直「待接收」。
但「不同成员的 dev 任务一律拆依赖」是写死的规则 —— 遇到「前端真的 import 后端模块」就会错。

**决定**：派活前跑 `resolveTaskDependencies`（`core/orchestrator.ts`），只保留**有证据的数据依赖**，
对所有负责人、所有项目一致：

- 证据①：任务声明 `needs: ["server/auth.js"]`；证据②：任务说明/验收命令里出现上游的产出文件
  （相对路径，或带扩展名的文件名）。命中则降为 `file:` 级依赖（文件落盘即放行），不阻塞整个任务；
- 没有证据的任务级 deps → 拆掉并写 run trace；接口联调由批准时冻结的契约承载，不算互相等待；
- 永远保留：同一成员（同引擎不能并发）、显式文件依赖、显式里程碑闸门（跨阶段串行）、
  test 任务（自动依赖全部 dev 任务）；
- `AT_DEP_INFER=0` 可整体回滚。

**为什么不是提示词**：负责人模型会换，提示词约束不可靠；后处理按「任务自己声明的产物」推导，
既不写死角色，也不依赖某个模型的自觉。

**验收**：`verify-parallel-dev.mjs` 16 项：无证据拆依赖 / 文本证据 / `needs` 证据 / 同人保留 /
显式文件保留 / 只引用也补文件依赖 / 测试等全量 / 里程碑仍串行 / 开关回滚 / 共享契约不产生依赖 / 不变量。

---

## D21. 审批触发规则只使用 DSH 原生实现

**背景（2026-11-30）**：产品曾在 `tools/pre-execute` 里用正则扫描工具参数，
造成邮件正文提到 `package.json`、普通代码内容出现 `npm install`、读取依赖清单
也被当成“危险动作”并弹审批。这些文本不是实际的文件操作，审批噪声远大于收益。

**决定**：删除 `assessRisk`、危险正则和第二个 `tools/pre-execute` 审批钩子。
产品只保留 DSH `interaction-user-approval` 的应答器：

- DSH 原生 `approval/request` 决定何时询问，例如工具申请更宽的沙箱权限；
- `ask` 交给产品审批队列，`never` 直接 fail-closed，`allow` 由应答器自动返回一次授权；
- `allowed-once` 只放行当前调用，审批审计仍写 `approval/asked → approval/decided`。

**边界**：重复调用守卫和工具超时还在 `tools/pre-execute` / `tools/execute`，
它们不属于审批，不受这次删除影响。

**验收**：`verify-approval-policy` 验证正文危险字样不触发审批、原生提权才触发；
`verify-dsh-extras` 与 `verify-dsh-subagent` 同步改为原生提权场景。

---

## D20. 验收门不再"拍快照看深度"，改成按工作区选策略的变更探针

**背景（2026-11-27）**：验收门一直用 `snapshotWorkspace()`：mtime+size 快照、深度写死 4 层。
三个真实问题叠在一起：
- Java 标准目录 `backend/src/main/java/com/x/Foo.java` 是第 6 层 —— **改了也看不见**，
  成员明明干完活却被判"没产出"，然后被换人重做；
- 只比 mtime：文件被格式化工具/外部脚本整文件重写时，mtime 变了但内容可能没变（虚报）；
- 全量递归 + 固定深度：大仓慢，深目录又漏 —— 深度成了产品参数，但没人说得清 4 还是 8。

**决定**：新增 `core/changeProbe.ts`，按工作区自动选策略，**深度不再是产品参数**：
1. 有 `.git` → `git status --porcelain -z` + `git diff --name-status -z`（任意深度、自带忽略规则）；
2. 没有 git、但工具写过文件 → 任务级写账本（`core/writeLedger.ts` 的 path+version，不递归扫盘）；
3. 没有 git、也没走工具（纯 shell 副作用）→ 内容哈希清单
   `.agentteams/state/manifest-<hash>.json`，遍历 64 层安全上限、比 sha256 而不是 mtime。

**为什么不直接把深度改成 8/16**：那只是把"漏"推迟到下一层；而且 git 工作区根本不需要扫盘。
只有非 git + 不可 watcher + 极端大仓时，才在工作区 `.agentteams/config.json` 里配 `scan.ignoreGlobs`。

**踩到的坑**：清单文件写在 `.agentteams/` 里，如果扫描不跳过它，每轮都会"自己改自己" →
验收门永远认为有改动。现在 `.agentteams` 同时进了 `SKIP_DIRS` / `HEAVY_DIRS` 和探针的跳过集合。

---

## D19. 契约按 run_id 持久化，不按"当前工作区"；重派按证据不按 files.length

**背景（2026-11-27）**：两个断点让"继续"不可靠：
- `resumeState` 只恢复任务清单，**不恢复 contract**。用户跑完 run A、切到工作区 B、说「继续」，
  A 的契约就丢了 —— 成员只能各自发明字段（2026-11-09 前后端对不上的老问题）；
- 换人重派的判据是 `final.files.length === 0`，但那只是"交付物清单为空"，
  不代表"没干活"：任务本来没写 deliverable、或用 shell 把文件写到别处，都会被误换。

**决定**：
- 新增 `work_run_meta`（run_id 主键）存 contract + plan_json；规划/派活时写，续跑时
  `getRunMeta(runId)` 读回来塞进 `contractBrief`。旧 run 没 meta 时明确记 `contract missing`，
  并尽量从 plan_json / 工单交付物反推，**不静默变成 contract none**。
- 重派证据门（`core/orchestrator.ts`）：写账本有记录 / 收到 task_complete / 交付物存在 /
  ChangeProbe 有变化 —— 任一成立就不许换人；全都没有才换，且**只换一次**，之后 blocked。
- 换人可见（`core/reassign.ts`）：`task/reassign` 事件按 run/task 落库 + 聊天系统消息 +
  任务卡/工人卡 owner 一起改（账本 who + 工单 assignee），卡片不再读计划里的初始 owner。

**为什么不做"按工作区存一份契约"**：resume 的键是 run_id，不是侧栏选中的目录；
按工作区存会在换工作区时丢，而且同一工作区的两轮契约会互相覆盖。

---

## D18. `Release/` 只留运行时数据：旧 C# 产物与重复 DSH 副本清掉

**背景（2026-11-26）**：`Release/` 3.34GB，但只有 `data/`（SQLite 主库与运行时目录）是现役的。
其余是 2026-11-24 通道收敛时没跟着删的东西：

- **C#/WPF 旧应用的发布产物**：根目录 38 个文件（`AgentTeams-latest.exe` 172MB、`AgentTeams-serve.exe`
  85MB、一批 `*.dll` / `*.pdb` / `*.deps.json`）、12 个语言目录、`cs/`、`runtimes/`（SQLitePCLRaw 的
  .NET 原生库）、`webview2-data/`、`README.txt`（"双击 AgentTeams.exe"的旧手册）、
  `更新到最新版.cmd`（从已删除的 `AgentTeams/bin/...` 拷文件，早已失效）；
- **`Release/dsh-runtime/` 1.56GB**：一份完整 DSH monorepo 副本，但代码只用到其中一个路径 ——
  `capability/providers.ts` 读 `node_modules/@earendil-works/pi-ai/dist/providers/data/*.json`（0.94MB）；
  其余 14 万文件对运行、构建、打包都没有引用（`own/dshRuntime.ts` 从 `engine/` import）。

**决定**：

- 删 C# 全部发布产物；**保留 `LICENSE.txt`** —— 安装器与产品 EULA 要用；`data/`、`data-backups/`、
  `claw/`、`workspace/` 不动；`dist/` 里那个 2026-10-23 的旧安装包（`AgentTeams-Setup-9.80.exe`，52MB，
  现行安装包在根 `安装包/`）也一并删掉；
- `Release/dsh-runtime` 只保留 `pi-ai` 包（13MB），其余删掉 —— 路径不变，`providerCatalog()` 实测
  仍是 34 家厂商；
- `Release/docs/` 的 5 张旧截图并入 `screenshots/release-docs/`。

**踩到的坑（重要，已修）**：删完 `vendor/deepseek-harness` 后 **14 个 DSH 用例立刻红** ——
`engine/node_modules` 里有 **33 个 pnpm junction 直接指向 `vendor/deepseek-harness/node_modules/.pnpm/...`**
（engine 的依赖当初是从上游 pnpm workspace 装出来的，链接目标留在 vendor 里）。源码 grep 看不到这种依赖，
`verify-vendor-assets` 原来的"代码 0 引用"因此漏判。处理：

- 用 npm 按各包声明范围重装缺失的第三方包（`--install-strategy=nested`，不动 engine 原有树）；
- 6 个 `@deepseek-ai/dsh-*` 改指向 engine 自己的包目录（它们本来就是 workspace 包）；
- 8 个没有任何代码引用的 client 包（`dsh-client-ui-*` 等）直接去掉死链；
- `verify-vendor-assets` 增加第 3 项：**engine/node_modules 里链接目标必须存在**（扫 2.2 万条目）；
- `verify-markdown-parity` 原来对比的 `ui-primitives/src/markdown/*.css` 也随 vendor 消失，
  改为**钉住当时的两个 sha256**（npm 上只有编译产物，没有 src CSS）。
修完 `verify-all --fast` 回到 66/66。

**收益**：`Release/` 3344 → **1443MB**；`vendor/deepseek-harness` 另删 2560MB。两处目录体积合计
减少约 4.5GB（其中大量是 pnpm 硬链接/junction，磁盘实测多出 1.2GB 可用）。

**为什么不留着"以防万一"**：C# 代码 2026-11-24 就删了，这些二进制没有对应源码，留着只能证明
"以前跑过 WPF"；DSH 上游副本 `engine/` 里已经有一份，`vendor/deepseek-harness` 是第二份 ——
同一份东西留两遍，正是这次清理的主要对象。

---

## D17. 顶层骨架：只留现役目录，产物不进版本库

**背景（2026-11-26）**：顶层一度有 22 个目录，混着四类东西：

- 已下线通道的**第三方文档**：`backend/` 是 claw-code（Rust）的 README / USAGE / PARITY，
  而 Rust 引擎在 2026-11-24 的通道收敛里已经删了；
- **别的项目模板**：`rules/` 是 SpringBoot / Vue 那套角色提示词，本仓库代码 0 引用；
- **重复证据目录**：`shots/`（被跟踪）与 `screenshots/`（被忽略）各存一套截图，谁也没引用谁；
- **本该忽略的产物**：`安装包/` 里 78MB 便携版 zip 在 git 里（`.git` 91MB 基本就是它）；
  另外 `refs/`（4 份 DSH 上游副本）、`third_party/`（claw-code 源码）、`backups/`（11-07 的 zip）
  三份临时副本留在根上，备份和搜索都被它们拖慢。

**决定**：顶层只留现役骨架（`backend-ts/ ui-react/ electron/ engine/ scripts/ docs/`
加数据目录 `Release/` 与第三方区 `vendor/`），其余按下表处理：

| 对象 | 处理 | 依据 |
|---|---|---|
| `backend/`（9 份 claw-code 文档） | **删** | 引擎已换 DSH，全仓库 0 引用；要查用 `git show <旧 commit>:backend/...` |
| `rules/`（4 份角色提示词） | **删** | 是别的项目（SpringBoot / Vue）的模板，0 引用 |
| `shots/` + `screenshots/` | **合并**：`shots/` 16 个文件并入 `screenshots/`，仓库只留一个截图目录（本地、忽略） | 两套目录都没被任何文档引用 |
| `third_party/`（claw-code 源码 + claw.exe，554MB） | **并入** `vendor/claw-code-source/` | 都是第三方代码，合成一个第三方区；`.run/build-claw.ps1` 路径已改 |
| `refs/`（202MB）、`backups/`（2.9MB） | **删** | 都是临时副本；上游副本 2026-11-26 也已删（见 D18） |
| `安装包/`（78MB zip + 安装器） | `git rm --cached` + 进 `.gitignore` | 产物不进版本库；本地文件不动 |
| 根 `start-admin.cmd` / `kill-agentteams-admin.cmd` / `启动热部署.cmd` | 移进 `scripts/` | 根上只留一个人人都点的 `启动应用.cmd`；热部署改用 `vendor/node`，不再写死 `C:\Users\LIU` |
| `.vscode/tasks.json` / `launch.json` | **重写** | 原来指向已删除的 `AgentTeams/AgentTeams.csproj`（.NET），对本项目 0 有效 |
| 根 `README.md` | **补** | 它是骨架入口；`verify-docs-links` 的 ACTIVE 列表里早就登记了它，但文件一直不存在 |

**为什么 `backend/` 不挪进 `docs/archive/`**（该归档目录已于 2026-12-25 随仓库瘦身清掉）：归档放"我们自己的历史"；这 9 份是 claw-code 上游文档，
放进去会继续让人以为"我们有个 Rust 后端"。删掉、git 历史留底，比归档更不容易误导。

**没动的**：`Release/data` 的运行时数据、`.run/` 的工具链（按 [D9](DECISIONS.md) 不动）。

---

## D16. 身份库删除：入口早关、卡不参与对话，留着只是死代码

**背景（2026-11-25 复核）**：审计 D-5 的诊断是"从桌面同步写 0 行表，所以按钮是死的"。
核对代码后不成立：`refreshCard` / `syncFromDesktop` 写的**就是** `settings.identity_cards`；
面板入口 11-09 就 `{false ? ...}` 关掉了；`identity_docs/chunks` 0 行且只剩知识库 RPC 在用；
`workspace_identities` 只写不读；28 条成员绑定的 `role` 全空 → 卡不参与任何 prompt。

**决定**：**删，不修**。

- 删 UI：`identity-panel.jsx`（561 行，唯一入口已关）+ 设置页 `false ?` 的知识库块；
- 删 RPC：`identityCards` / `saveCard` / `deleteCard` / `refreshCard` / `syncFromDesktop` / `kdocs` / `kDelete` / `kClear` / `kIngest`；
- 删表：`identity_docs` / `identity_chunks` / `workspace_identities`（删前导出 4 张卡 + 6 行到 `Release/data/identity-backup-2026-11-25T07-19-48.json`，库备份 `agentteams.db.bak-identity-2026-11-25T07-19-48`）；
- 顺带去掉 `loadCards` / `storeCards` / `identityOf` 与 `createTeam` 的 `cardId` 回退（只有老 UI 才传）。

**为什么不修**：修的前提是"卡要参与对话"，但 2026-11-09 起成员 `role` 已改成标签；
要恢复卡就得推翻标签制 —— 那是产品回滚，不是 1 行接线修复。

**代价**：老库里若有 `role=卡 id` 的团队，标签会显示成 id（真实库 0 条）；数据已导出，可恢复。

---

## D15. 聊天页签一律只读（但保留无副作用工具）

**背景（2026-11-25 产品决策）**：纯聊天页签的 cwd 是 `Release/data/chat`，往上是数据目录；
以前 `chatOnly` 轮按会话权限跑（默认 `workspace-write`），模型可以在"聊天"里写文件。

**决定**：`send` 对**非 work 组**一律用 `permission='read-only'`（不只 `chatOnly` 分支 ——
自动触发 / 外部脚本走 `runMode` 时也不能写，否则"聊天只读"有后门）；
`thread` 对非 `work` 组也如实返回 `read-only`（UI 不再显示一个改了不生效的权限档）。

**为什么不是只留 `read/glob/grep`**：那样会把 `ask_user_question` 一起摘掉 ——
纯聊天里模型不能向用户提问，是明显回归（e2e 的 ask 场景抓到的）。
只读的语义是"不能改文件"，不是"不能交互"：保留 `read/glob/grep/web_fetch/todo_write/present/ask_user_question`，
去掉 `write/edit/apply_patch/str_replace_editor/pwsh` 这些能改东西的工具。

**代价**：聊天里"帮我写个脚本"用不了，要切到工作区；这是产品取舍。

---

## D14. 审批要看**工具目标路径**，不能只看命令字符串（已被 D21 取代）

**背景（2026-11-25 实测）**：群聊页签里一个成员在"探索文件系统"，顺手能翻到 `Release/data`。
顺着查发现 `assessRisk`（工具执行前的高危判定）只把参数当文本匹配危险命令 ——
于是 `write ../Release/data/agentteams.db` 被判 **safe** 直接执行，而那是应用数据库。
`chatCwd()` 的注释写着"不能读项目文件"，但读取类工具同样没有任何路径限制：**注释是意图，代码没做**。

**决定**：给 `assessRisk` 加 `opts.root`（agent 的工作区根），在命令模式匹配**之前**先判路径：

| 操作 | 判定 | 理由 |
|---|---|---|
| 写 `Release/data/**` 或任何 `agentteams.db` | **destructive** | 可能覆盖数据库 / 别的团队会话库 |
| 写路径解析后跑出工作区根 | **destructive** | 越界写 |
| 读 `Release/data/**` | **sensitive** | 泄露别的团队数据，但不破坏 |
| 读路径跑出工作区根 | **sensitive** | 同上 |
| 工作区内正常读写 | **safe** | 不误报，否则正常干活处处弹窗 |

要点：读判定必须放在 `ALWAYS_SAFE` 提前返回**之前**（`read_file` 属于只读工具集合，
否则新规则永远不生效）。

**为什么不直接上沙箱隔离**：真正的隔离要靠 DSH 沙箱的 `workspaceRoot`，而我们 boot 时
传的是 `process.cwd()`（仓库根），不是每个 agent 的工作区。改成 per-turn 根需要重挂沙箱栈，
是结构性改动 —— **没做，等真的需要物理隔离时再上**。现在这一层的作用是：
把"静默放行"变成"必须人点一下"，而不是假装隔离。

**代价**：工作区 = 仓库根的团队（例如 `Test`）读自己仓库里的 `Release/data/**` 也会被问一次。
可接受：那是运行时数据，和源码不是一回事。

**关掉的办法**：`AT_OWN_APPROVAL=0`（整个闸门关闭）；或把工作区设成真实项目目录（根变小，误报变少）。


---

## D13. 删代码的判据：静态引用只能证明"我们自己不调用"

**背景（2026-11-25 事故）**：我按"源码里 grep 不到这个 class"清理 CSS 死规则，删了 589 条 / 3,376 行。
其中 **86 行 `.hljs-*` 被误删** —— 那些类名是 `highlight.js` **在浏览器里运行时生成**的，
源码里当然找不到。后果：代码高亮全部变成单色，而**构建、测试全绿**。

**决定**：凡是"按引用数判断能不能删"，必须先分清真死还是"静态看不见的活"：

| 类型 | 静态引用能不能当判据 | 例子 |
|---|---|---|
| JS/TS 的 import / 导出 | ✅ 能（引用是显式的） | 删掉的 34 个零调用函数 |
| RPC / IPC 的**字符串**名字 | ⚠️ 要全仓库搜（含 HTML、预加载、脚本） | `skills:list`、`fs:openPath` |
| **第三方库运行时拼的类名** | ❌ 不能 | `hljs-*`、`xterm-*`、`katex-*`、`code-line` |
| 数据库表/列 | ⚠️ 要看迁移代码和真实数据 | `ticket_events` 曾还有 31 行没迁，重启后自动迁完 |

**已加的措施**：

- `verify-css-integrity` 里的**金丝雀**：`.hljs-*` 和 `.code-line` 的样式必须存在，删了就红；
- 删表脚本 `drop-dead-tables.mjs`：默认 dry-run、删前备份、逐条校验"0 行 + 代码 0 引用"；
- 删 IPC 前用 `verify-electron-ipc` 对账（preload / main / 前端三方）。

**教训一句话**：**"源码里没有" ≠ "运行时用不到"。** 判断依据的强度，要和被删对象的"可见性"匹配。


---

## D12. `send` / `runMode` / `callMember` 留在 `server.ts`

**背景**：`handlers` 里最后三块大函数（`send` 271 行、`runMode` 2,337 行、`callMember` 459 行）
看起来最该继续搬，但依赖统计说明不该搬：

| 函数 | 引用 `server.ts` 顶层名字 | 备注 |
|---|---|---|
| `send` | **23 个** | 其中一个就是 `handlers` 自己 —— 它在内部回头调 `handlers.*` |
| `runMode` | 20+ 个 | 规划/审批/任务图/合并/收口全流程的状态都在闭包里 |
| `callMember` | 15+ 个 | 单通道 DSH 调用 + 重试 + 记账 |

**决定**：这三个不搬。它们是**编排核心**，职责本来就是"把十几件事串起来"。
硬搬的后果是把它们变成"23 个参数的小函数"，调用点更难读，而且 `send` 还要传
`getHandlers: () => handlers` 来包住自引用 —— 等于把循环依赖藏进参数里。

**判据（以后遇到类似的就这么判断）**：

- 依赖 ≤ 12 个、且没有自引用 → 搬（`thread` 7 个、`members` 11 个、`delegate` 15 个都搬了，
  delegate 虽然多但都是无环的纯函数）；
- 依赖 20+ 或需要"回头调自己所在的对象" → 留在原地，并在函数头注释里写清它为什么大。

**已经搬的成果**：`handlers` 从 3,487 行降到约 1,840 行，`server.ts` 14,347 → 10,496。


---

## D11. `tool` RPC 的边界：写/删/改名必须留在 root 内，读取不限

**背景**：2026-11-25 把 `handlers.tool`（169 行，文件面板的本地执行器）搬进 `rpc/tool.ts` 时写单测，
发现它的"安全边界"只覆盖了一半：

| 操作 | 原来是否有 `insideRoot` 校验 |
|---|---|
| `delete` / `rename` / `move` / `copy_path` / `mkdir` | ✅ 有 |
| `write_file` | ❌ **没有**（能覆盖 root 外任意文件） |
| `read_file` / `list_dir` | ❌ 没有 |

**决定**：

1. **给 `write_file` 补上 `insideRoot`** —— "能删但不能写"是自相矛盾的，且写文件与删除同属破坏性操作；
2. **读取保持不限制** —— 文件浏览器需要打开用户在别处选中的文件，收紧会破坏这个功能；
3. 把模块顶部注释改成与实际一致（原来写的是"所有路径都解析到 root 之下"，那是假的）。

**遗留风险（未处理，需要产品或安全决策）**：`/cmd` 是**无鉴权的本地 HTTP 接口**，
所以本机任意进程都能调 `tool` 读任意文件、或在工作区内写文件。要彻底解决得给 `/cmd` 加 token
（Electron 启动时下发），这是独立的一件事，不在"合并重复"的范围里。


---

## D10. 改代码不用跨行正则

**背景**：2026-11-25 合并 `runTaskGraph` 三段样板时，我用一条 `[\s\S]*?` 跨行正则匹配
"对象构造 + 三层回调"，结果正则从第一处一路吞到第三处，**删掉了 856 行代码**。

**决定**：改代码只用下面三种方式之一：

1. **TS 编译器 API** 拿 `node.getStart()` / `getEnd()` 精确切；
2. **逐行定位 + 断言 + splice**：先断言行内容符合预期（`if (!l.includes('xxx')) throw`），再切；
3. 单纯改名/字面量替换才用单行 regex。

**为什么**：正则的贪婪/回溯行为在"结构相似的多处代码"上极不可控，而且改错了不报错 ——
这次是 `verify-imports` 的语法检查兜住的，如果吞掉的是一段可解析但语义错误的代码，全量 e2e
才可能发现，甚至发现不了。


---

## D9. `.run` 只清草稿，不动工具链

**决定**：清日志 / 临时 profile / 一次性脚本（1,425 项 / 1.18GB），
**保留** `installer` / `rust` / `mingw64` / `jdk25` 等打包工具链（~15GB）。

**理由**：那些是构建安装包要用的，删了要重下几百 MB 到几 GB。
清理脚本 [`.run/cleanup.ps1`](../.run/cleanup.ps1) 把三档分开，谁清什么一目了然。

---

## D8. 视图 5 → 3 暂缓

**状态：2026-11-25 核对后关闭。** `TicketBoard` 早已当死组件删掉；现在工单只在
MemberBoard 卡片 + 详情弹窗出现，**没有重复入口可删**。FlowBoard 剩 5 个 tab
（看板/动态/任务图/运行/验收），合并它们是新的交互设计，没有收益证据，不做。

**当时的现状**：`flowEvents.js` 已经把交接聚合统一了，`lib/tickets.js` 统一了工单流转表，
但"工单列表放会话页（现状）还是收进看板 tab"是交互设计，不是重构。


---

## D7. 身份库（`identity-panel` + `identity_docs/chunks`）暂不处理

**状态：2026-11-25 已由 [D16](#d16-身份库删除入口早关卡不参与对话留着只是死代码) 取代 —— 已删除。**

**当时的现状**：面板 583 行还在，但成员早就不灌身份卡（静态规则只走 AGENTS.md），
表里 0 行。两条路：删掉面板和表，或者把它接回真实数据。


---

## D6. `probe/*.ts` 保留 15 个，但写清楚用途

**背景**：审计说测试脚本有三套。

**决定**：把其中两个**本来就是测试**的收编成 `verify-*.mjs`（`ticketflow` / `dpapi`），
删掉依赖一次性调试产物的那个（`rs-read-check`），剩下的 15 个保留并写 `probe/README.md`。

**理由**：剩下的都是需要**真 API key / 真数据库**的现场排查工具（某个厂商为什么报错），
不是"跑一遍就该绿的测试"。放 `verify-all` 里会变成一堆需要凭据才能跑的用例。

**规矩**：能写成断言的就别加探针；问题修完、结论进注释后，探针就该删。


---

## D5. `vendor/` 保留 `node/` 与 claw-code 源码；`deepseek-harness` 已删

**决定**：保留 `vendor/node`；`vendor/deepseek-harness`（2.50GB）**2026-11-26 已删**。

**理由**：

- `vendor/node/node.exe`（87MB）**不能删** —— `capability/lsp.ts` 用它起 LSP，
  `electron/package.json` 打包时要拷它（`verify-vendor-assets.mjs` 会拦）；
- `vendor/deepseek-harness` 已于 2026-11-26 删除：它是 `engine/` 的上游旧副本，运行时只从 `engine/` 加载，
  打包也不拷它；删前 `verify-vendor-assets` 确认代码 0 引用，删后 `verify-all --fast` 66/66。
  以后要 diff 上游重新拉取即可；
- `vendor/claw-code-source/`（554MB）—— claw-code 上游源码 + 已编好的 `claw.exe`，
  2026-11-26 从根 `third_party/` 并入。只有 `.run/build-claw.ps1` 重建二进制时用，运行时不用。

> 上一版这里写的是"整个 `vendor/` 保留、已无运行时引用"，**漏查了 `vendor/node`** ——
> 按那句话整删会让 LSP 挂掉、打包缺文件。


---

## D4. 不做 `@layer` 分层（暂时）

**背景**：CSS 六个文件靠 import 顺序互相覆盖，想用层把它整理成 base / components / overrides。

**决定**：暂不做，先把 `!important` 降下来。

**理由**：**`!important` 在层之间是反序的**。未分层时"后导入的重要声明赢"，
分了层变成"先声明的层赢" —— 当时还有 3,610 个 `!important`（现在 3,579），直接分层等于把一批准 `!important`
抢赢的规则反向，这是纯视觉回归，没法用测试兜住。

**已做的替代**：清死规则、清整条重复、清重复声明、清被覆盖声明（累计 25,355 → 21,710 行），
并加了 `verify-css-integrity.mjs` 守着。


---

## D3. `board_events` 保留，不并进 `run_events`

**背景**：审计 #4 说事件有三套。

**决定**：`run_events`（事实日志）和 `board_events`（看板唤醒游标）职责不同，保留两张。

**理由**：`board_wait` 是"等某个看板变化就醒"的机制，需要 **cursor 语义**（可我读到哪了）。
把它塞进 `run_events` 意味着每次唤醒都要扫全表日志，而且日志会无限增长。
`board.ts` 顶部注释已写明这一点。


---

## D2. `decision_gates` 直接删（2026-11-25）

**背景**：审计 #5 说它在库里 0 行。查下来发现**根本没有创建入口** —— `gateCreate` RPC 零调用，
成员提问走的是 `askCoordinator → pending_questions`。

**决定**：整链路删除（表 / 3 个 RPC / 运行面板一块 UI / 6 条 CSS）。

**判据**：一个功能如果"有 UI、有接口、但没有生产者"，它就是死代码，不需要产品决策 ——
唯一的问题是"以后还想不想要"，真要就重写（比留半套更容易）。


---

## D1. `delegations` 不并进 `tickets`，而是关进 `core/delegations.ts`

**背景**：审计 #3 说"同一件派出去的活会同时进 delegations + tickets + steps + memory_pool"。

**决定**：不合并，把 `delegations` 的表/读写/补列全部搬进 `core/delegations.ts`（2026-11-25）。

**为什么不合并**：

1. 两者语义不同 —— 委派是**异步子任务**（有 `parent` / `depth` 嵌套，状态是 running/completed/failed/canceled）；
   工单是**给人看的活**（有 `no` 编号、状态机 new→…→closed，还要过测试关卡）。
2. 合并会**打乱工单编号**：编号是用户可见的 `#12`，委派如果也占号，用户会看到跳号。
3. 合并会让委派**出现在工单板上** —— 那不是审计要的"去重"，是改产品行为。

**收益**：虽然没合并，但"委派到底有几份账本、谁在写"现在是可回答的（一个模块）。
