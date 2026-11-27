# Agent Teams 代码结构

> 更新：2026-11-25（按当时的真实代码重算，数字都可复现）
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
      ├─ SSE   GET  /events   运行事件推送
      ├─ WS    /pty           真终端（node-pty）
      ├─ SQLite Release/data/agentteams.db            主库
      ├─ SQLite Release/data/team/<ws>/<gid>.db       每会话库（messages 等）
      └─ DSH 运行时（own/dshRuntime.ts → engine/）
           └─ 团队工具 own/teamTools.ts（24 个，走本机 /cmd）
```

**改了后端代码必须重启 App** —— 后端是 App 启动时拉起的子进程。

---

## 三、后端结构

`server.ts` 仍是入口与编排中心，但业务已按域拆进 `rpc/`、`core/`、`capability/`、`own/`。

| 目录 | 内容 | 规模 |
|---|---|---|
| `backend-ts/server.ts` | 进程启动、DB 初始化、`runMode`（编排主循环）、`callMember`（DSH 单通道调用）、`handlers` 对象（**76 个内联 RPC + 18 个从 rpc/ 展开**） | 10,663 行 |
| `backend-ts/rpc/` | 按域拆出的 RPC 工厂：`createXxxRpc(deps)` | **18 个 / 4,294 行** |
| `backend-ts/core/` | 领域内核（不依赖 server）：调度、账本、工单、DSH 会话状态 | 15 个 / 4,532 行 |
| `backend-ts/capability/` | 能力模块（LSP / 验收 / 合并 / 终端 / 故障分类…） | 19 个 / 5,903 行 |
| `backend-ts/own/` | **适配层**（不是第二个引擎）：DSH boot + LLM 适配 + 团队工具 + MCP | 8 个 / 2,918 行 |
| `backend-ts/probe/` | 一次性排查脚本（需要真 key / 真库，不是测试）。语法/import/说明由 `verify-probes` 盯着 | 19 个 / 2,026 行 |

### `own/` 的 8 个模块（审计最关心的问题：它们不是"第二个引擎"）

审计原话是"own 引擎自己的工具/LLM/压缩/模式（约 2,600 行）基本是 DSH 的二次实现"。
2026-11-25 复核：**引擎（agent 循环 / 工具 / 压缩 / 模式）已全部删除**，剩下的是把 DSH 接到产品上的适配件。

| 模块 | 行数 | 干什么 | 为什么不能删 |
|---|---:|---|---|
| `dshRuntime.ts` | 1,009 | boot `engine/`、跑一轮、流式增量、取消 | 唯一的通道入口 |
| `dshLlmAdapter.ts` | 222 | 把 `streamChat` 接到 DSH 的 LLM 接口 | 模型配置（base_url / key / 型号）存在产品库里，DSH 自带 provider 不认 |
| `llm.ts` | 381 | HTTP + SSE 客户端（`streamChat` / `parseSseLine` / `stripThink`） | **只有一份**，被上面那个适配器用；不是"每条通道各写一套" |
| `teamTools.ts` | 509 | 24 个团队协作工具（board / mail / delegate / recruit / service / terminal） | DSH 不知道"团队"是什么 |
| `mcpClient.ts` | 273 | 外部 MCP 工具接入 | DSH 没有 MCP 客户端 |
| `approval.ts` | 121 | 三级风险判定（读/写/高危） | 产品策略 |
| `toolTypes.ts` | 18 | 工具类型定义 | 类型 |
| `shell.ts` | 384 | 进程树管理（`OwnShell` / `killTree`） | `capability/smoke.ts` 和 `capability/verify.ts` 用它起/杀真实进程 |

### `rpc/` 的 18 个模块

| 模块 | 行数 | 覆盖 |
|---|---:|---|
| `team.ts` | 637 | 团队会话内部编排 |
| `file.ts` | 501 | 文件读写 / 搜索 / 草稿 |
| `members.ts` | 328 | 成员增删改、模型列表、连接测试、成员卡、头像 |
| `tasks.ts` | 294 | 任务依赖、工单改派/保存、验收运行与续跑 |
| `delegate.ts` | 271 | 异步派活（创建 / 查询 / 取消） |
| `thread.ts` | 264 | 会话视图聚合（前端一屏要的全部数据） |
| `runcontrol.ts` | 241 | 手动起轮、任务重跑、人工复核 |
| `board.ts` | 200 | 共享任务板与信箱 |
| `run.ts` | 200 | 账本查询、暂停/停止/复位 |
| `tool.ts` | 197 | 工具面板的本地执行器（有路径边界） |
| `slash.ts` | 192 | 斜杠命令执行与补全 |
| `environment.ts` | 175 | 技能 / 插件 / 模块 / MCP 清单 |
| `decisions.ts` | 161 | 审批、成员提问与回答 |
| `usage.ts` | 156 | token 用量统计 |
| `teams.ts` | 147 | 团队新建 / 修改 |
| `mcp.ts` | 142 | MCP 配置与调用、调用记录 |
| `diagnostics.ts` | 97 | cargo 构建诊断、日志打包 |
| `terminal.ts` | 91 | 成员终端会话 |

### 留在 `server.ts` 的三块（有意为之，见 [docs/DECISIONS.md](docs/DECISIONS.md) D12）

| 函数 | 行数 | 为什么留 |
|---|---:|---|
| `send` | 271 | 编排入口，引 23 个顶层名字（含 `handlers` 自引用） |
| `runMode` | 2,337 | 规划→派活→测试关卡→合并→收口全流程的状态都在闭包里 |
| `callMember` | 460 | 单通道 DSH 调用 + 重试 + 记账 |

---

## 四、数据表

- **TS 代码会建的 22 张**：`approvals` `board_cursor` `board_events` `board_msgs` `conv_sessions`
  `delegations` `memory_pool` `messages` `mutation_receipts` `pending_merges` `pending_questions`
  `ralph_runs` `run_checkpoints` `run_events` `run_idempotency` `settings` `task_feedback`
  `team_bindings` `team_triggers` `token_usage` `work_run_items` `work_runs`
  （`mutation_receipts` 是**用到才建**，当前库里还没有）
- **TS 不建、但库里有的 5 张历史表**：`agents` `groups` `group_agents` `tickets` `memory_cursor`
  （老版本/迁移带过来的，TS 只读写不建表 —— 这也是 `init-db` 必须靠 `schema.sql` 的原因）
- **已清（2026-11-25）**：共删 12 张历史表 —— 先删 9 张 0 行表，再把身份库 3 张表随功能下线
  （`identity_docs` / `identity_chunks` / `workspace_identities`，删前导出 4 张卡 + 6 行工作区身份）。
  库里从 39 → **26 张**（21 张 TS 建的 + 5 张老表）；`schema.sql` 已重新导出，
  `verify-schema-sql` 与 `docs/DATA-DICTIONARY.md` 同步为 26 张。
- `ticket_events` **已迁移完成**（2026-11-25 重启后触发）：31 行并入 `run_events(type='ticket')`，旧表已删。
  `run_events` 在清掉历史孤儿行后现为 361 行。

看板上"谁把活交给了谁"以 **`tickets` 为唯一真相**；`run_events` 是事实日志，
`board_events` 是 `board_wait` 的唤醒游标（不是日志，见 D3）。

---

## 五、前端结构

| 部分 | 内容 |
|---|---|
| `ui-react/src/main.jsx` | 应用外壳与大部分页面逻辑（4,407 行） |
| `ui-react/src/components/` | 22 个组件；最大的 `run-panel`(827) `files-pane`(759) `settings-panel`(731) `task-graph`(629) `flow-board`(614) |
| `ui-react/src/lib/` | 纯函数：`tickets.js`（工单流转/折叠）、`flowEvents.js`（交接聚合）、`format.js`、`constants.js` |
| CSS | 7 个文件共 **21,287 行**（`styles` 最大），由 `verify-css-integrity.mjs` 守着 |
| 构建 | `npm run build:electron` = vite build + `electron/sync-ui.js` 同步到 `electron/ui` |

---

## 六、测试与验证

```bash
node backend-ts/verify-all.mjs          # 全部 105 个用例（后端 62 + 前端 5）
node backend-ts/verify-all.mjs --fast   # 跳过起真后端的两三个慢用例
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
