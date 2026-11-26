# 后续路线图（可执行版）

> 这份文档把"剩下要做的事"写成**可以照着做的步骤**，每项都给出：改动面、风险、验证方法、预计成本。
> 目的是让你用几分钟做决定，而不是继续读分析。

状态：2026-11-25，第 71 轮。

> **2026-11-25 晚补记（已执行）**：① 身份库已**删除**（UI + 3 表 + 9 RPC，数据已导出备份）；
> ② "视图 5 → 3"经核对**没有重复入口可删**（`TicketBoard` 早已删除，工单只在看板卡片 + 详情弹窗）；
> ⑤/⑥ 里的聊天页签**已设只读**（保留 ask_user / read / web_fetch 等无副作用工具），沙箱根**暂缓**。
> 下面保留当初的分析，作为决策依据；"怎么做"以 PROGRESS 最新一轮为准。

---

## 先说一个**更正**（重要）

之前几份文档写"`vendor/` 2.56GB 已无运行时引用、可删" —— **这个说法是错的**，实测：

| 路径 | 大小 | 状态 |
|---|---:|---|
| `vendor/node/node.exe` | **87 MB** | **必须保留**：`capability/lsp.ts` 用它起 LSP，`electron/package.json` 打包时要拷它 |
| `vendor/deepseek-harness/` | **2.50 GB** / 141,745 文件 | ✅ **2026-11-26 已删**（旧 DSH 副本，`engine/` 是现行副本） |

所以 `vendor/` 不能整删：删的是 `vendor/deepseek-harness/`，`vendor/node` 保留。已在 [DEBT](DEBT.md) D-7 更正。

---

## 一、五个待定项（按建议顺序）

### ① 身份库：删还是接回数据？（建议：**删**）

> **2026-11-25 已执行：删除。** 实际动手时更正了下面的诊断 —— 面板入口 11-09 就关了，
> `refreshCard`/`syncFromDesktop` 写的本来就是 `settings.identity_cards`，不是 0 行表；
> 真正死的是 `identity_docs/chunks` + 知识库 RPC + 只写不读的 `workspace_identities`。
> 已删：561 行面板 + 3 张表 + 9 个 RPC（identityCards/saveCard/deleteCard/refreshCard/
> syncFromDesktop/kdocs/kDelete/kClear/kIngest）；卡与工作区身份已导出备份。

**2026-11-25 诊断（重要，保留作决策依据；"刷新按钮死操作"一句已被代码核对推翻）**：身份卡的数据存在**三个地方，互不同步**：

| 存储 | 现状 | 谁读 | 谁写 |
|---|---|---|---|
| `settings.identity_cards`（JSON） | **8,689 字符 / 4 张卡** | 面板列表 `identityCards` | 面板的保存 |
| `identity_docs` + `identity_chunks` | **0 行** | 状态接口 / `refreshCard` 回读 | `refreshCard`（"从桌面同步"） |
| `workspace_identities` | 6 行 | `rpc/team.ts` | 团队/工作区绑定 |

**结论：面板里那个"刷新/从桌面同步"按钮是死操作** —— 它把内容写进 0 行的表，
而面板列表读的是 settings 里那份，所以点了看不出任何变化。

所以这一项不是"功能完整但没人用"，而是**接线错位**。两条路：
**A. 修**（把 `refreshCard` 改成写 `settings.identity_cards`，约 1 轮）；**B. 删**（面板 + 3 张表 + 2 个 RPC）。
**改动面**

- `ui-react/src/components/identity-panel.jsx`（582 行）
- `backend-ts/server.ts` 里 5 个 handler：`refreshCard` / `syncFromDesktop` / `identityCards` / `saveCard` / `deleteCard`
- 表：`identity_docs` / `identity_chunks`（都是 0 行）

**为什么建议删**：代码注释已经写明"成员不再灌身份卡"，且这两张表从没有过数据 —— 它已经不参与对话，只占 UI 和 RPC。

**怎么做**：删面板 + 删 5 个 handler + 从设置页移除入口。删完跑：

```bash
node backend-ts/verify-all.mjs        # rpc-contract 会告诉你还有没有 UI 在调这 5 个
```

**成本**：1 轮。**风险**：低（`verify-rpc-contract` 兜底）。

---

### ② 视图 5 → 3：工单列表放哪？（建议：**只删重复入口，不动版面**）

> **2026-11-25 已核对：没有 TicketBoard 可删。** 它早在"死组件可达性检查"那一轮就被删了
> （见 PROGRESS）；现在工单只在 MemberBoard 卡片 + 详情弹窗出现。FlowBoard 剩 5 个 tab
> （看板/动态/任务图/运行/验收），**这一项实际已成空操作**，不再需要你选。

现状（写这份时的判断，已过期）：**1 个容器（FlowBoard）+ 4 个视图**（MemberBoard / TaskGraph / RunPanel / TicketBoard），
工单在会话页（TicketBoard）和看板里各出现一次。

**最小改动方案**：把 TicketBoard 从看板移除，只在会话页保留 —— 看板专注"交接与依赖"，
工单列表归会话页。涉及 `flow-board.jsx` 的 tab 定义（几十行），不动任何聚合逻辑。

**成本**：1 轮。**风险**：中（要你确认交互取向）。

---

### ③ `!important` 3,255：还要不要降？（建议：**先不降**）

分布（实测）：

| 文件 | 行数 | `!important` |
|---|---:|---:|
| `styles.css` | 10,331 | 1,540 |
| `flow.css` | 6,783 | 960 |
| `chat.css` | 2,634 | 779 |
| `files.css` | 845 | 266 |
| `plan.css` | 1,010 | 59 |
| `browser.css` | 108 | 6 |

剩下的基本是**跨选择器竞争**（谁能压过谁取决于 import 顺序），机械手段已经用尽；
再降需要逐条看视觉 —— 只能人工做，且容易改坏。

**建议**：挂起。等真的要用 `@layer` 时再一起做（那时必须先把特异性理顺）。

---

### ④ `vendor/deepseek-harness` 2.50GB：删不删？（**已删，2026-11-26**）

> **2026-11-26 已执行**：删掉 2.56GB / 141,745 文件；删前 `verify-vendor-assets` 确认代码 0 引用，
> 删后 `verify-all --fast` 66/66 通过，`providerCatalog()` 仍是 34 家厂商。`vendor/node`（87MB）保留。

**为什么安全**：`engine/` 是它的现行副本，运行时只从 `engine/` 加载；打包也不再拷它。

**怎么做**：删目录即可（不可恢复，但 `engine/` 在）。

**成本**：一次性。**收益**：省 2.5GB / 14 万文件，备份和搜索都变快。

---

### ⑤ 种子库发布策略 —— **已解决（工具级，2026-11-25）**

`node backend-ts/init-db.mjs` 能从 `backend-ts/schema.sql` 建出完整空库，后端可用。
下面保留原始分析，只剩"要不要连示例数据一起发"这个次要问题。

**问题**：`Release/` 和 `*.db` 都被 `.gitignore` 忽略 → **全新克隆没有数据库**，
后端起来后 `db=missing`，所有要库的功能失效（已补告警，但仍需人工拷库）。

**两个方案**

| 方案 | 做法 | 成本 | 代价 |
|---|---|---|---|
| A. 种子库进仓库 | 把 `Release/data/agentteams.db`（约几 MB）加进 git，去掉 `.gitignore` 里的 `*.db` | 极小 | 库里含用户数据时要脱敏 |
| B. 代码建 schema | 写 `schema.sql`（22 张表 DDL）+ 启动时执行；老表 `agents/groups/tickets` 也要补 DDL | 2–3 轮 | 要防"新库和老库列不一致" |

**建议 A**：先把种子库（脱敏后）进仓库；B 作为长期方向。

---

## 二、可以直接删的（不需要你决定）

| 项 | 证据 | 成本 |
|---|---|---|
| 库里 13 张 0 行历史表 | 代码已不写（见 [DEBT](DEBT.md) D-8） | 一条 `DROP TABLE` 脚本，但**不可逆**，建议先备份 |
| 48 个用例里重复的 `check()`（约 480 行） | 逐字相同 46 份（D-11b） | 2 轮，收益低，可等"要统一测试输出"时再做 |

---

## 三、不建议再做的

| 项 | 原因 |
|---|---|
| `runMode`（2,337 行）继续拆 | 依赖 20+，硬拆会把复杂度挪进参数（[DECISIONS](DECISIONS.md) D12） |
| 继续找"能自动证明"的问题 | 最近 6 轮的原计划目标（`dshRuntime` / 单消费者模块 / 不可达代码 / TODO）**全部是干净的**，说明清理已经到底 |
| `.run` 里 15GB 工具链 | 属你的本地环境，脚本已就绪（`.run/cleanup.ps1 -IncludeCaches`） |

---

## 四、如果你只给我一句话

**2026-11-26 之后只剩一件**（其余已定或已成空操作）：

1. ~~**"vendor 的 deepseek-harness 删掉"**~~ → **已办（2026-11-26）**：2.56GB 已删，`vendor/node` 仍保留；
2. **"继续降 !important"** → 只能逐条人工看视觉，成本高、收益低，建议继续挂着；
3. 什么都不说 → 我就按 [DEBT](DEBT.md) 守着现有防线，不再主动改动。

> 已办：身份库删除、聊天页签只读、`vendor/deepseek-harness` 删除、`Release/` 旧 C# 产物清理；
> 视图 5→3 经核对无重复入口；沙箱根按 D14 暂缓。

---

## 六、2026-11-25 新增：两个隔离相关的决策

都源自"群聊里成员乱翻文件"（见 [DECISIONS D14](DECISIONS.md)）。

### A. 沙箱根改成"按工作区" —— **2026-11-25 决定：暂缓**

现在 `dshRuntime` boot 沙箱时传 `workspaceRoot: process.cwd()`（仓库根），
所以"写工作区外"只能靠审批拦（`assessRisk` 的路径判定）。

要真隔离：把沙箱按 agent 的 workspace 挂载（每个工作区一个沙箱实例，或改用 per-session root）。
代价：要动 boot 结构；收益：越界从"问一声"变成"物理做不到"。
按 [DECISIONS D14](DECISIONS.md) 的原判断先不动；等真要把工作区交给不完全信任的模型时再上。

### B. 聊天页签设只读 —— **2026-11-25 已做**

纯聊天的 cwd 是 `Release/data/chat`（`chatCwd()`），但读取类工具以前只被"问一声"（sensitive）。
现在 `send` 的 `chatOnly` 分支强制 `permission='read-only'`：DSH 侧只读（不写文件），
但保留 `read/glob/grep/web_fetch/todo_write/present/ask_user_question` 这些无副作用工具
（只留 read/glob/grep 会把 ask_user 一起摘掉 —— e2e 抓到的回归）。
代价：聊天里"帮我写个脚本"用不了，需要切到工作区；这是产品决定。
