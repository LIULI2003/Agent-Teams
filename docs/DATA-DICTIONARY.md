# 数据字典（29 张表）

> 数据来源：`Release/data/agentteams.db`（只读查 `sqlite_master` + 行数）+ `backend-ts` 代码引用扫描。
> 生成于 2026-11-25。**行数是当天快照**，会随使用变化；结构与引用关系以 `backend-ts/schema.sql` 为准。
>
> 图例：✅ 在用 ｜ ⚪ 0 行（代码仍读写，暂未产生数据）｜ ⛔ 死表（代码 0 引用，可删）｜ 🔄 待迁移（迁移代码已写好，等重启执行）

---

## 一、会话与团队（核心）

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `groups` | 22 | 老库 | 团队/工作区（`kind` 区分 team / work） | ✅ |
| `group_agents` | 30 | 老库 | 团队 ↔ 成员绑定（含 `role` 标签、`nickname`） | ✅ |
| `agents` | 5 | 老库 | 成员本体（模型、base_url、加密后的 key） | ✅ |
| `messages` | 0 | `server.ts` | 会话消息（每会话库 `team/<ws>/<gid>.db` 里也有） | ✅ |
| `conv_sessions` | 0 | `server.ts` | 会话 → DSH 会话 id 的映射 | ✅ |
| `team_bindings` | 35 | `server.ts` | 团队与工作区/目录的绑定关系 | ✅ |
| `settings` | 45 | `server.ts` | 全局键值设置（权限、模型覆盖、开关） | ✅ |

## 二、工单与交接

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `tickets` | 19 | 老库 | **对用户可见的工单**（看板"唯一真相"） | ✅ |
| `delegations` | 3 | `core/delegations.ts` | `delegate_to_agent` 的异步派活账本（含 `depth` 层级） | ✅ |
| `board_msgs` | 1 | `core/board.ts` | 成员信箱（交接留言） | ✅ |
| `board_cursor` | 1 | `core/board.ts` | 信箱已读游标 | ✅ |
| `board_events` | 30 | `core/board.ts` | `board_wait` 的唤醒游标（**不是日志**，见 DECISIONS D3） | ✅ |


## 三、运行账本

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `work_runs` | 9 | `core/runledger.ts` | 一轮工作模式运行 | ✅ |
| `work_run_items` | 16 | `core/runledger.ts` | 每轮每个任务的执行结果 | ✅ |
| `run_checkpoints` | 135 | `core/runledger.ts` | 断点续跑检查点 | ✅ |
| `run_events` | 361 | `core/runledger.ts` / `core/chatStepLedger.ts` | **事实日志**（调度 / 交接 / 闸门 / 工单流转 / `task/reassign` / `worker/closed` / 聊天工具步骤 `chat-tool` 的 start/end） | ✅ |
| `run_idempotency` | 57 | `core/runledger.ts` | 幂等回执（同一请求重放不重复开单） | ✅ |
| `work_run_meta` | 0 | `core/runledger.ts` | 按 `run_id` 存契约正文 + 计划 JSON（续跑/换工作区后仍能恢复，2026-11-27） | ✅ |
| `run_dispatches` | 0 | `core/dispatchLedger.ts` | 每次任务尝试的 dispatch 凭证：`started/succeeded/failed/blocked/stale` + 心跳时间 + 结果 JSON（R3，`AT_DISPATCH_DB=1` 时写；迟到结论/心跳据此丢弃） | ⚙️ |

## 四、人工决策

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `approvals` | 10 | `capability/approvals.ts` | 统一审批索引（计划评审 / 合并 / 高危确认）。2026-11-25 清理后：**9 已批 / 1 过期 / 0 待处理**（历史孤儿行已清） | ✅ |
| `pending_questions` | 2 | `server.ts` | 成员提问（含 `kind='plan-review'` 的计划评审） | ✅ |
| `ui_design_briefs` | 0 | `rpc/uiDesign.ts` | 按 questionId 持久化的设计简报与三套方向（模型失败时保存草稿推断） | ✅ |
| `pending_merges` | 0 | `capability/mergegate.ts` | 待确认的合并（当前无待处理） | ✅ |

## 五、记忆、反馈与用量

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `memory_pool` | 25 | `server.ts` | 记忆池（**唯一记忆存储**） | ✅ |
| `memory_cursor` | 12 | 老库 | 记忆增量注入游标 | ✅（仅 `server.ts` 读） |
| `task_feedback` | 3 | `server.ts` | 返工欠账（任务被打回的原因与次数） | ✅ |
| `token_usage` | 160 | `server.ts` | 按成员/按轮的 token 记账 | ✅ |
| `ralph_runs` | 6 | `capability/ralph.ts` | 轻量 Ralph 运行状态 | ✅ |

## 六、已废弃（等待清理）

| 表 | 行数 | 谁建 | 用途 | 状态 |
|---|---:|---|---|---|
| `team_triggers` | 0 | `capability/auto.ts` | 自动模式的触发记录 | ⚪ 代码仍写，暂无数据 |

---

## 清理记录（2026-11-25 已执行）

下面 **12 张表已经从库里删掉**（删前自动备份到 `Release/data/agentteams.db.bak-*`）：

- 2026-11-25 第一轮（9 张）：`board_tasks` `team_runs` `team_run_items` `projects`
  `project_tasks` `project_memory` `agent_memory` `decision_gates` `pending_plans`
- 2026-11-25 第二轮（身份库 3 张）：`identity_docs` `identity_chunks` `workspace_identities`
  —— 删前把 4 张身份卡、6 行工作区身份导出到
  `Release/data/identity-backup-2026-11-25T07-19-48.json`，库备份
  `Release/data/agentteams.db.bak-identity-2026-11-25T07-19-48`。

删除判据：第一轮是**0 行 + 代码 0 语句引用**（脚本 `backend-ts/drop-dead-tables.mjs` 逐条验证）；
第二轮是产品决策"身份库删除"（面板 + RPC + 表一起下线，见 PROGRESS）。
2026-11-25 库里从 39 张表清到 26 张；2026-11-27 新增 `work_run_meta`、2026-12-06 新增 `run_dispatches` 后现为 **29 张**，`schema.sql` 已重新导出。

## 还剩哪些可以清（等决策）

| 类别 | 表 | 卡在哪 |
|---|---|---|
| 已删 | ~~`identity_docs`、`identity_chunks`、`workspace_identities`~~ | 2026-11-25 随身份库删除（数据已导出备份） |
| 已完成 | ~~`ticket_events`~~ | 2026-11-25 后端重启后自动迁移：31 行并入 `run_events(type='ticket')`，旧表已删 |
| 0 行但代码仍在写 | `pending_merges`、`team_triggers` | 功能还在，只是当前没数据 |

> 删表不可逆。再要删之前：先备份库 → 跑 `node backend-ts/drop-dead-tables.mjs`（默认 dry-run）
> → 确认后加 `--apply` → 最后 `node backend-ts/export-schema.mjs`。
