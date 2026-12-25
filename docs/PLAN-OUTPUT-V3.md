# 多 agent 输出新方案 V3：轮次块改成「一行一条 + checkpoint」

> 2026-12-21。上一版（2026-12-08「AI 输出内容新方案」）把多 agent 轮次做成了
> **轮次头 + 花名册 + N 张任务卡 + 并发条 + 协同轨**，任务卡默认展开。
> 这一版不推翻那套数据层（`lib/output-model.js` 的 `buildRound` 归组口径不动），
> 只重做**展示层**：参考开源 Orca 的信息模型，把轮次块从「摘要卡片堆」改成
> **一行一条的 checkpoint 清单**，问题置顶、明细按需展开。

---

## 一、为什么要再做一版

### 现状（实测）

多 agent 轮次块渲染在用户消息正下方（`chatSnapshot.js:731-761` 插入 `round` 节点，
`ChatTimeline.jsx:94-95` 渲染），结构是 5 个顶层块堆叠：

| 块 | 组件 | 位置 |
|---|---|---|
| 轮次头（目标 + 状态药丸 + 结果拆分） | `RoundCard.jsx:66-74` | `components/output/RoundCard.jsx` |
| 参与人花名册 | `AgentRoster` | `RoundCard.jsx:19-36` |
| 任务行 × N（**默认展开**） | `DeliverableCard` | `DeliverableCard.jsx:36` `useState(true)` |
| 并发条 | `ConcurrencyStrip` | `RoundCard.jsx:82` |
| 协同轨 | `EventRail` | `RoundCard.jsx:83` |

四个真问题：

1. **信息洪水**：任务行默认展开，5 个任务 = 5 大块（实测轮次块整块 641px），
   用户要的是「扫一眼就知道成没成」。
2. **和右侧实时面板重复**：任务名 / 负责人 / 状态、产物文件、成员名与角色，
   实时面板（`team-live-panel.jsx`）已经各有一份，两处数字还不同口径
   （轮次卡按 `state==='done'`，实时面板按 `settled`）。
3. **「AI 感」重**：每个任务行都带头像 + 角色徽章 + 999px 状态药丸，
   和用户反复说的「扁平、紧凑、去冗余 chip、去头像」相反。
4. **有数据没露出**：交付回执全文（`event.text`）在渲染时被直接丢掉
   （`EventRail.jsx:12`）；`task.deps/blockedBy/blockers` 算了不用；
   `rawKey`（原始流水入口）写了没人读。

### Orca 怎么做（2026-12-21 调研）

Orca = orca.dev，MIT 开源（github.com/stablyai/orca），Stably AI 的
「Agent Development Environment」。它和我们的差别很大（它是外部 CLI agent 的编排台，
我们是产品内自带的成员），但**信息模型**值得抄：

| Orca 的做法 | 出处 | 我们怎么落 |
|---|---|---|
| **Agents feed**：跨所有 worktree 的一条时间线，每条 = 一个事件（完成一轮 / 阻塞提问 / 等输入超时 / 新建 worktree），**带一小段回复预览**，不打开也能扫一遍 | [docs/activity](https://orca.dev/docs/activity) | 任务行默认一行 + 一句 checkpoint 摘要（交回 / 最后在做什么） |
| **running 置顶**，线程按状态分组 | 同上 | **问题置顶**：失败 / 被阻塞 / 已换人排最前，在跑紧随其后 |
| **状态词一套**（`todo / in-progress / in-review / completed`）+ 自由文本注释 | [docs/cli/worktree-checkpoints](https://orca.dev/docs/cli/worktree-checkpoints) | 状态符号 + 词一张表（进行中 / 有产物 / 待验收 / 未完成 / 被阻塞 / 已换人），checkpoint 一句跟在标题后 |
| **checkpoint**：agent 自己写「刚发生了什么、在哪、下一步」；配套 `orca worktree set --comment --workspace-status` | 同上 | 任务行的「交回：…」/「最后：…」；状态用符号 + 词 |
| **阻塞是独立显眼的一类**，还会主动通知「需要你」 | [docs/activity](https://orca.dev/docs/activity)、[docs/bots](https://orca.dev/docs/bots) | 阻塞任务用 `!` 符号 + 「被 #x 阻塞」原因，置顶 |
| **交付全文不丢** | 同上 | 交回摘要在行上，全文进展开体 |
| 输出以 **diff 为中心**：审阅 → 行内标注 → 发回 agent → 合并赢家 | [docs/review/diff-viewer](https://orca.dev/docs/review/diff-viewer)、[docs/recipes/review-ai-diff](https://orca.dev/docs/recipes/review-ai-diff) | 我们已有 worktree + 合并门；P1 起把 diff 汇总进轮次块 |

**Orca 不做、我们也不该抄的**：它没有头像 / 药丸 / 状态点脉冲；它的主体是终端和 diff，
不是仪表盘。我们保留实时面板（那是"此刻"），轮次块退回"这一轮的结论"。

---

## 二、V3 长什么样

```
目标这一句要做什么                                    进行中 ▸   展开全部
3 个任务 · 5 个产物 · 2 分 28 秒
▸ 实现零依赖脚本     交回：改成参数化入口…      前端 · #3   2 个产物 · 1 步 · 12 秒
! 商品列表 GET 失败   交回：登录态丢了…          后端 · #2   1 个产物 · 3 步
· 改 server.ts                                  架构 · #5   3 个产物 · 2 步
（点开一行：失败原因 / 被谁挡 / 交回全文 / 产物清单 / 验收行）
[并发条]
[协同轨]
```

四条原则：

1. **结论先行**：第一眼回答「成没成 / 卡在哪 / 产出了什么」，明细按需展开。
2. **一行一件事**：每条任务默认一行，不默认展开；一个「展开全部 / 收起全部」统管。
3. **问题置顶**：失败 / 被阻塞 / 已换人排在最前，在跑的紧随其后，其余按任务先后。
4. **不重复**：成员信息归实时面板，轮次块只留本轮归档结论（不再画花名册）。

### 状态符号表（与实时面板同一套视觉语言）

| 状态 | 符号 | 词 |
|---|---|---|
| running | `▸` | 进行中 |
| failed | `!` | 未完成 |
| blocked | `!` | 被阻塞 |
| reassigned | `↻` | 已换人 |
| done | `✓` | 有产物 |
| pending | `·` | 待验收 |
| empty | `·` | 未完成 |

---

## 三、分期

### P0（这一版落地 · 2026-12-21 已完成）

1. 任务行**默认收起**，轮次头加「展开全部 / 收起全部」。
2. 任务行**瘦身**：去掉头像、角色徽章、999px 状态药丸，改成「符号 + 词」。
3. 任务行加 **checkpoint 摘要**：交回优先，没有交回就看最后一个**动手**的工具步
   （思考步 `cli:<模型>:thinking` 不算做了什么，跳过它才落得到真正改过的文件上；
   后端把工具参数截断到 160 字，CLI 步骤的 target 是半截 JSON，路径要按字段名兜底捞）。
4. **问题置顶**：失败 / 被阻塞 / 已换人排最前。
5. **删掉花名册**（实时面板的成员区已经有人）。
6. 轮次头收敛成两行：目标 + 状态 + 计数。
7. 计算层加 `task.last`（纯计算，`verify-output-model.mjs` 加判据）。
8. 展开体里给「交回全文」（现在被丢在 `event.text` 里）。

### P1

- 依赖结构直接显示（`task.blockedBy` / `blockers` 已有数据）。
- 产物 diff 汇总（`+N −M`）提到轮次头。
- 验收失败单独提到块顶（现在藏在任务行里）。
- 「原始流水」入口接线（`rawKey` 写了没读）。
- 成员真实模型 id（后端 `rpc/thread.ts:127` 的 members 补 `model`）。

### P2

- 并发泳道甘特（`concurrencyStrip` 的 `spans` 已算出来，现在只画了 4 个聚合数）。
- 轮次对比 / 导出纪要。
- 轮次未读角标 + 「需要你」通知（Orca 的 inbox）。

---

## 四、验收

- `ui-react/verify-output-model.mjs`：计算层加判据（`task.last` 的口径）。
- `ui-react/verify-output-round.mjs`（新）：渲染层判据 —— 默认收起 / 展开全部 /
  问题置顶 / 没有花名册 / 符号 + 词 / checkpoint 在行上 / 交回全文在展开体里。
- 浏览器实测：真实多 agent 轮次里量高度（轮次块应从 641px 降到 ~200px 以内）、
  控制台 0 警告。

---

## 五、边界

- **不动数据层归组口径**：`buildRound` 怎么归任务、怎么判状态都不改，
  免得和实时面板、历史快照对不上。
- **不改后端**：`server.ts` 只剩 22 行预算（11,578 / 11,600），这一版一行都不动。
- **CSS 预算**：D-2 只剩 71 行（27,929 / 28,000）。这一版**净减**：
  花名册与头像 / 药丸的样式删掉，新增的只有几行。

---

## 六、V4：任务单（2026-12-25 已完成）

> 用户反馈：多 agent 一起工作时输出还是太乱、不美观。V3 只改了轮次块内部，
> 一轮里仍然同时有过程块、协同轨、并发条、成员实时卡和底部运行行五套东西在说同一件事。
> V4 把「这一轮」收敛成**一块**：用户消息 → 负责人的计划 → 任务单 → 原始流水（收起）→ 结论。

### 三条规则

1. **一轮一块**：多 agent 轮次里，过程块、协同轨、并发条、成员实时卡、底部运行行都不再单独出现；
   成员的实时正文写在自己那一行。
2. **块里只有任务**：按工单顺序固定排（不按状态重排）；每行 = 标题 · 负责人 · 状态词 ·
   成员最新的话（交回原文 / 实时正文 / 最后一步）· 产物文件与增删。
3. **明细按需展开**：点开一行才看该任务的工具流水和验收输出；验收未过、等谁单独标一行；
   原始流水整轮收成一个默认收起的次级入口，什么都不丢。

### 计划消息怎么判

计划 = 第一条出现在**成员动手之前**的助手正文（成员 = 任务负责人；派活 / 交付 / 换人不算动手）。
实测（团队 552）负责人自己的 `exit_plan_mode` / `read_file` 和派活都排在第一句话之前，
按「第一条工具步之前」判会把开场白错当成过程备注。整轮还没有成员动手时退回第一条助手正文；
一条都没有就紧跟用户消息。

### 状态词

状态词在 `RoundSheet.jsx` 里算（进行中 / 已交回 / 未验收 / 验收未过 / 交付失败 / 未开始 / 已换人 / 未完成），
计算层的 `STATE_LABEL` 不动，实时面板和历史快照对得上。

### 结构变化

| 变化 | 文件 |
|---|---|
| 新增任务单组件 | `components/output/RoundSheet.jsx` |
| 删除四个旧组件 | `RoundCard.jsx` / `DeliverableCard.jsx` / `EventRail.jsx` / `ConcurrencyStrip.jsx` |
| 样式重写（448 → 414 行） | `output.css` |
| 删死导出 `EVENT_LABEL` | `lib/output-model.js` |
| 轮次节点带 `steps` / `remarks` / `live`，原始流水收成 `process:<turn>` | `lib/chatSnapshot.js` |
| `workerStreams` 交给任务单，任务单轮次不渲染 `tailSlot` | `dsh-chat/ChatTimeline.jsx`、`main.jsx` |

### 验收

- `ui-react/verify-output-round.mjs`（重写，41 条）。
- `ui-react/verify-chat-timeline.mjs`：多 agent 段改写成任务单口径，另补 2 条 ——
  负责人工具步排在第一句话之前仍判计划；第一句话在成员动手之后不判计划。
- 计算层归组口径不动，`verify-output-model.mjs` 照旧全绿。

