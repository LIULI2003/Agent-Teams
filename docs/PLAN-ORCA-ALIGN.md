# Orca 对齐方案：任务级 worktree + Dispatch + 合并门

> 2026-12-06。目标不是“再抄一个 Orca”，而是把它真正解决并行/多 CLI 的三个结构性优点
> 落到 Agent Teams 现有架构里：**隔离、所有权、合并**。
>
> 参考：Orca [Worktrees](https://orca.dev/docs/model/worktrees)、
> [Orchestration](https://orca.dev/docs/cli/orchestration)、
> [Supported agents](https://orca.dev/docs/agents/supported)。

---

## 一、结论先行

Orca 的并行不是靠“让模型别写同一个文件”，而是三层硬结构：

1. **每个任务一个 git worktree**：物理上不共享工作区，CLI 随便并行；
2. **Dispatch 所有权**：一次尝试一张凭证（`taskId + dispatchId`），旧尝试不能覆盖新结果；
3. **Diff → Review → Merge 闭环**：worktree 里的改动经过 diff/合并门才回主工作区。

我们已经有 Run / Task / 依赖 / 并发 / 邮箱 / 审批，缺的正是 1、2 和 3 的收口。
补齐后：任何 CLI（Claude/Codex/Qwen/Kimi/DSH…）都只是“在某个 worktree 里跑的进程”，
版本/参数变化不再影响主链路。

---

## 二、目标与非目标

**目标**

- 并行任务之间**零文件冲突**（同一文件也能同时改，合并阶段再解决）；
- CLI 不可用/升级/换厂商时，**主链路不断**：探测 → 回退内置 DSH；
- 任务结果可审计：哪个 dispatch、哪个 worktree、改了哪些文件、怎么合的；
- 失败/停止时工作区干净，不残留 worktree/分支。

**非目标（本方案不做）**

- 不做 Orca 的完整 GUI（浏览器、Design Mode、移动端）；
- 不做多云/SSH 远程 worktree（先本地，P2 再评估）；
- 不做 PR 托管集成（先本地 diff/合并门）；
- 不把 worktree 当安全沙箱（它只是隔离 checkout，CLI 仍可访问整机——和 Orca 的边界一致）。

---

## 三、能力对照

| Orca 优点 | 我们现状 | 差距 | 方案 |
|---|---|---|---|
| 每任务独立 worktree、独立分支/终端 | 全员共享一个工作区 | 并行写同一文件必冲突 | P0：`capability/worktree.ts`，任务 cwd 切到 worktree |
| 共享 `node_modules`/`.cache`，`.env` 复制 | 无 | 新 worktree 缺依赖 | P0：目录 junction/symlink + `.worktreeinclude` |
| Dispatch 所有权、worker_done 带凭证 | 有 taskId/outbox、dispatch-fence 雏形 | 缺持久化 dispatchId/attempt | P1：`run_dispatches` 表 + 协议字段 |
| 任意 CLI 当进程，少量深度适配 | 固定 preset + 参数 + 探测/回退 | 适配层写死在 `memberCliArgs` | P1：适配器注册表 + 能力探测 + 自定义路径 |
| Run inbox / Message / Gate | 文件邮箱 + 审批队列 | 缺统一消息类型与唤醒语义 | P1：复用 mailbox，补 dispatch/heartbeat/escalation |
| Diff/Review/合并 | pendingMerge + 文件 diff | 合并基于共享工作区，难隔离 | P0/P2：worktree diff → 合并门 → 清理 |
| 嵌套 worker（默认 4 层） | 扁平任务 | 无 | P2，可选 |
| Chat/终端一致、会话恢复 | 有会话/账本 | 无 worktree 绑定 | P1 记录 worktree 到账本 |

---

## 四、总体架构

```
runMode
  └─ runTaskGraph（并发 N）
       ├─ task T1 → WorktreeManager.ensure(runId,T1)
       │              ├─ .agentteams/wt/<runId>/<T1>   （git worktree）
       │              ├─ 共享 node_modules/.cache
       │              └─ cwd = worktree
       │                    ├─ member CLI / 内置 DSH
       │                    ├─ deliverable 校验（在 worktree 内）
       │                    └─ outbox（taskId + dispatchId）
       ├─ task T2 → 另一个 worktree（可同时改同一文件）
       └─ 全部结束 → 按依赖拓扑序 merge
                         ├─ 无冲突 → 合回主工作区 + 归档 diff
                         ├─ 冲突   → 任务 blocked，列冲突文件，等人/负责人处理
                         └─ 清理 worktree/分支（失败按配置保留）
```

---

## 五、P0：任务级 worktree

### 5.1 新模块 `backend-ts/capability/worktree.ts`

```ts
export interface WorktreeRef {
  runId: string
  taskId: string
  path: string        // 绝对路径
  branch: string      // at/<runId>/<taskId>
  baseRef: string     // run 开始时的 HEAD
}

ensureWorktree(workspace, runId, taskId, opts): Promise<WorktreeRef>
diffWorktree(ref): Promise<{ files: FileChange[]; patch: string }>
mergeWorktree(ref, opts): Promise<{ ok: boolean; conflicts: string[] }>
discardWorktree(ref, opts): Promise<void>
listWorktrees(workspace): Promise<Array<{ path; branch; taskId?; dirty: boolean }>>
```

实现要点：

- `git -C <workspace> worktree add <path> -b <branch> <baseRef>`；`baseRef` 在 run 开始时取一次 `git rev-parse HEAD`，保证同轮所有 worktree 同一个起点；
- 路径固定在 `<workspace>/.agentteams/wt/<runId>/<taskId>`，写入 `.gitignore`；
- 共享目录：`node_modules`、`.cache`、`vendor` 等按配置做 junction（Windows，无需管理员）或 symlink；只允许 gitignored 目录；
- `.worktreeinclude`（可选，P0 可先不做）：复制 `.env`、本地配置；
- 合并前先 `git add -A && git diff --cached` 生成补丁；合并用 `git apply --3way` 或 `git merge --no-commit --no-ff`；
- 冲突：返回冲突文件列表，不自动重写；任务标 blocked，保留 worktree 供人工处理；
- 清理：`git worktree remove --force` + `git branch -D`；失败时保留并在 `worktreeList` 可重试。

### 5.2 调度接入（`core/orchestrator.ts` + `server.ts`）

- `GraphTask` 增加 `worktree?: WorktreeRef`；
- `execOne` 把 `cwd` 从 `workspace` 换成 `task.worktree.path`；`call` 已有 cwd 参数；
- deliverable / verify 在 worktree 内执行；
- 任务成功后不立即合并，先记录 outcome；全部 dev 任务结束（或依赖满足）后按拓扑序合并；
- 合并失败 → 该任务 `blocked`，下游连坐；不影响其他分支；
- 开关：`AT_WORKTREE=1`（默认关，先灰度）；`AT_WORKTREE_KEEP=1` 失败保留；`AT_WORKTREE_SHARE=node_modules,.cache`。

### 5.3 Windows/路径细节

- 目录共享优先 `fs.symlink(target, path, 'junction')`（目录 junction 不需要开发者模式）；
- 路径长度：`<workspace>/.agentteams/wt/<runId>/<taskId>`，runId 取后 8 位、taskId 截断，整体控制在 120 字符内；
- 杀毒/文件锁：清理失败不阻塞主流程，记录待清理列表。

### 5.4 边界

- 工作区不是 git 仓库 / `git worktree` 不可用 → 自动降级为当前共享工作区，并在 run trace 写明；
- 工作区有未提交改动：默认要求干净；不干净时先 `git stash create` 生成临时 base（不弹栈）或提示用户，**绝不丢改动**；
- 子模块/嵌套仓库：P0 跳过，按普通目录处理；
- CLI 写绝对路径到工作区外：worktree 不防这个（和 Orca 一样，它不是安全沙箱），靠审批/权限兜底。

### 5.5 验收

- 临时 git 仓库用例：两个任务同时改同一文件 → 各自 worktree 成功 → 合并出冲突 → 任务 blocked、文件不丢；
- 串行任务合并成功、主工作区内容正确；
- 停止/异常 → worktree/分支清理；`AT_WORKTREE_KEEP=1` 时保留；
- 非 git 工作区降级路径可用；
- 新增 worktree 用例（≥15 项），并扩展 `verify-task-state`。

---

## 六、P1：Dispatch 所有权与消息协议

### 6.1 数据模型（`schema.sql` + 迁移）

```sql
CREATE TABLE run_dispatches (
  id TEXT PRIMARY KEY,          -- dispatchId
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  member TEXT NOT NULL,
  worktree TEXT NOT NULL,
  status TEXT NOT NULL,         -- started|succeeded|failed|blocked|stale
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT ''
);
```

- `outbox/<taskId>.json` 增加 `dispatchId`；`collectOutcome` 校验必须匹配当前 dispatch，否则判 stale；
- 心跳：CLI 每 15s 更新 `run_dispatches`；watchdog 只读这张表；
- 已有 dispatch-fence 逻辑复用，改为 DB 事实源。

### 6.2 消息类型（复用 `.agentteams/team` 邮箱）

`task / dispatch / worker_done / heartbeat / question / escalation / status`

- `worker_done` 必带 `taskId + dispatchId + outcome`；
- `question` 路由给负责人 inbox（已有）；
- `escalation` 触发决策门（复用 pending_questions/approvals）；
- 消息落盘后才唤醒协调者（避免内存丢消息）。

### 6.3 验收

- 旧 dispatch 迟到写 outbox → 被 fence 丢弃并记 trace；
- 进程重启后 dispatch 状态可从 DB 恢复；
- `verify-cli-team-mailbox` 增加 dispatchId 必填/迟到覆盖用例。

---

## 七、P1：CLI 适配层（Agent Adapter）

CLI 是这套方案里**唯一会持续被上游改坏**的部分，所以不能继续用 `if preset === 'claude'` 这种
写死在业务代码里的分支。策略是：**CLI 当黑盒进程 + 声明式适配器 + 分层支持 + 探测/回退**。

### 7.1 CLI 只暴露四个稳定契约

不管哪家 CLI，我们只依赖：

1. **启动方式**：命令 + 参数（非交互模式）；
2. **输入**：任务提示从 stdin 传入（不拼进 shell 命令）；
3. **输出**：stdout 事件流（优先 `stream-json`/JSONL；退化为纯文本）；
4. **交付**：文件写进当前 cwd（worktree）+ `outbox/<taskId>.json`（含 `dispatchId`）。

登录、模型、额度、权限都由 CLI 自己管；我们不读它的配置文件、不碰它的凭据。

### 7.2 三层支持矩阵

| 层级 | 对象 | 支持深度 | 维护成本 |
|---|---|---|---|
| **Tier 1 深度适配** | Claude Code、Codex、DeepSeek DSH | 结构化事件、usage、权限映射、模型/effort、版本探测 | 中（但只 3 家） |
| **Tier 2 基础适配** | Qwen Code、Kimi Code（新版）、Gemini CLI | 非交互 args、权限、模型兼容、探测；事件按 JSONL/文本解析 | 低 |
| **Tier 3 自定义** | 任何 `custom` 命令 | 用户自填命令/参数/输出模式 | 0（用户负责） |

**不做什么**：不再为旧 Kimi CLI（已弃用）、MiniMax 之类没有稳定非交互入口的厂商做专门分支；
没有对应 CLI 的成员走内置 DSH。

### 7.3 适配器声明式定义

```ts
interface AgentAdapter {
  id: string
  label: string
  tier: 1 | 2 | 3
  command: string                       // 默认命令，可被用户路径覆盖
  args: (cfg, perm, model) => string[]  // 非交互参数
  parse: 'stream-json' | 'jsonl' | 'text'
  probe: { args: string[]; ok: (out: string) => boolean; version?: RegExp }
  caps: {
    structuredEvents: boolean
    usage: boolean
    modelArg?: RegExp                   // 只传它能认的模型 ID
    effortArg?: boolean
    permissionMap: Record<'read-only' | 'workspace-write' | 'danger-full-access', string>
  }
  setupHint?: string                    // 未安装时给用户的一句话
}
```

- 适配器放在 `backend-ts/capability/agentAdapters/`，**新增 CLI = 加一个数据文件**，不改调度；
- 现有的 `memberCliArgs` / `probeMemberCli` 收敛为适配器实现，保留旧 preset 兼容；
- 设置页显示：命令、是否安装、版本、能力（结构化/usage）、[检测]。

### 7.4 版本与能力探测

每次进程内首次使用（缓存）：

1. 运行 `command --version`（8s 超时），拿版本号；
2. 跑一次最小非交互命令（可选，避免误烧额度）：只验证退出码和首行输出；
3. 按适配器声明的 `minVersion/maxVersion` 判断；不在范围内 → 标记“未验证”，仍允许试跑一次，
   失败就回退内置 DSH，并写 trace；
4. `--help` 特性探测只用于 Tier 1（例如 `--output-format stream-json` 是否存在），避免每次启动加延迟。

**目标不是“永远支持最新版”，而是“坏了不会拖垮整轮”**：探测、回退、trace 三件套。

### 7.5 升级/漂移处理流程

- **契约测试**：每个 Tier 1/2 适配器一个快照用例，钉住“给定权限/模型/参数，生成的 argv 不变”；
  上游改参数时先改快照，再人工确认；
- **灰度**：新版本适配器先只影响新 run；进行中的 run 保持旧 argv；
- **回退开关**：`AT_AGENT_ADAPTER=0` 回退旧 preset；`AT_CLI_FALLBACK=0` 关闭内置回退（不推荐）；
- **错误归一化**：CLI 退出码/错误文本 → 统一错误码（`not-installed` / `auth-failed` / `rate-limited` /
  `bad-args` / `crashed`），UI 直接给可操作提示，而不是“CLI 执行失败”。

### 7.6 执行协议（与 worktree/dispatch 对齐）

```
worktree/<taskId>
  └─ spawn CLI（stdin=任务提示）
       ├─ heartbeat 每 15s → run_dispatches
       ├─ stdout 事件 → 步骤/usage/文本
       ├─ 写文件（worktree 内）
       └─ outbox/<taskId>.json { dispatchId, status, files, summary, verify }
```

- 退出码 0 不等于交付：必须写 outbox 且 deliverable 文件都在（已有逻辑保留）；
- `question` → 负责人 inbox；`blocked` → 任务 blocked；超时 → 杀进程树 + 记 `crashed`；
- 任务被停止时，连带停 CLI 子进程和它的 helper（与 Orca 一致）。

### 7.7 并发与限额

- 并发仍由 `AT_TASK_CONCURRENCY` 控制，但每个适配器可声明 `maxConcurrent`（例如 Claude 账号共享额度，
  默认 2；不同账号/不同 CLI 可调高）；
- 同一 CLI + 同一账号的并发在调度层排队，不把限流错误当成任务失败；
- 检测到 `rate-limited` 时暂停该适配器 60s 再试一次，仍失败则回退内置 DSH。

### 7.8 迁移步骤

1. 先实现 Tier 1 的 Claude/Codex/DSH 适配器，旧 preset 行为不变（快照对比）；
2. 把现有 `memberCli.*` 配置读成适配器 id；`preset=codex` 且未安装时按模型自动建议（qwen/kimi/claude）；
3. 删除旧 Kimi CLI 分支，Kimi 指向新版 Kimi Code；新增 Gemini；
4. 设置页展示“已安装/版本/能力”，未安装的 Tier 2 不再允许保存为 CLI（或保存但提示会回退）。

**验收**：适配器快照用例、假 CLI 端到端（写 outbox/超时/限流/崩溃）、未安装回退、版本不符回退、
UI 检测与版本展示；`verify-member-cli` 扩展为适配器契约测试。

---

## 八、P2：Review/Merge UI、嵌套 worker、远程

- FlowBoard 任务卡：显示 worktree、diff 文件数、[查看 diff] [合并] [丢弃]；
- 合并门：负责人或用户确认；冲突列表可点开文件；
- 嵌套 worker：`worker-start` 的 depth 限制，默认 4，与 Orca 一致；
- 远程/SSH：worktree 在远端创建，合并走 patch 回传（P2 评估，不阻塞 P0/P1）。

---

## 九、开关与回滚

| 开关 | 默认 | 作用 |
|---|---|---|
| `AT_WORKTREE` | 0 | 1=启用任务级 worktree；0=旧的共享工作区 |
| `AT_WORKTREE_KEEP` | 0 | 失败时保留 worktree 供排查 |
| `AT_WORKTREE_SHARE` | `node_modules,.cache` | 共享目录（逗号分隔，必须是 gitignored） |
| `AT_DISPATCH_DB` | 0 | 1=dispatch 落 DB（灰度） |
| `AT_AGENT_ADAPTER` | 0 | 1=走新适配器注册表 |

灰度顺序：本地 → 单团队 → 默认开。任何一项失败都可单独回滚。

---

## 十、风险与对策

| 风险 | 对策 |
|---|---|
| 工作区不是 git 仓库 | 自动降级共享工作区，trace 提示 |
| 未提交改动 | 要求干净；或用 `git stash create` 临时 base，绝不丢改动 |
| 合并冲突 | 不自动解决；任务 blocked、保留 worktree、列冲突文件 |
| 磁盘占用 | 只共享大目录；完成后清理；`AT_WORKTREE_KEEP` 仅失败保留 |
| Windows symlink 权限 | 目录用 junction；失败降级复制/不共享 |
| 测试/日志假设主工作区路径 | 所有 deliverable/verify 显式用 worktree cwd；补测试 |
| CLI 写到 worktree 外 | 不假装是沙箱；审批/权限兜底，文档写明 |
| 清理失败残留 | `worktreeList` + 手动清理入口；启动时 GC 过期 worktree |

---

## 十一、里程碑（按轮次）

| 轮次 | 交付 | 状态 |
|---|---|---|
| R1 | `worktree.ts` + worktree 用例（创建/合并/冲突/清理/降级） | ✅ 2026-12-06，`verify-worktree.mjs` 41 项 |
| R2 | orchestrator cwd 切换 + 合并门 + 开关 + 失败保留 | ✅ 2026-12-06，`verify-worktree.mjs` 51 项 |
| R3 | dispatch 表 + 协议字段 + fence/心跳 | ✅ 2026-12-06，`verify-dispatch-ledger.mjs` 19 项 |
| R4 | Tier 1 适配器（Claude / Codex / DSH）+ 契约快照 + 未安装/版本不符回退 | ✅ 2026-12-06，`verify-agent-adapters.mjs` 29 项 |
| R5 | Tier 2 适配器（Qwen / Kimi Code / Gemini）+ 设置页版本/能力/自定义路径 | ✅ 2026-12-06（`agentAdapters` RPC + 设置页探测展示）；2026-12-07 追加 **MiniMax Code（`mcode`）**、**Crush（GLM）** 两个 Tier 2 适配器，Kimi Code 改为任务文件 + `-p` 接线 |
| R6 | FlowBoard diff/合并 UI + 清理/GC | ✅ 2026-12-06（worktree RPC + FlowBoard 条 + GC，`electron/ui` 已重建） |
| R7 | 嵌套 worker / 远程评估（可选） | ✅ 2026-12-06：委派深度默认 **4**（`AT_DELEGATE_MAX_DEPTH`）；远程/SSH 按非目标只做评估、不实现（见 §14） |

---

## 十二、验收指标

- 并行两个任务修改同一文件：0 次互相覆盖，冲突 100% 被识别；
- 停止/崩溃后：worktree 残留 0（`AT_WORKTREE_KEEP=0`）；
- CLI 不可用：任务失败率 0（回退内置），trace 100% 可定位；
- 全量 `verify-all --fast` 绿；新增用例 ≥ 20；
- 同轮并行吞吐：从“按文件拆”提升到“按任务拆”，不再受写域限制。

---

## 十三、建议的第一步

先做 **P0 的 `worktree.ts` + 临时 git 仓库测试**，不接调度：
证明“两个 worktree 同时改同一文件、合并冲突可识别、清理干净”之后，再切 orchestrator。
这一步独立、可回滚，不会影响现有共享工作区路径。

---

## 十四、落地验收对照（2026-12-06，R1–R7 完成）

| §12 验收指标 | 证据 | 结果 |
|---|---|---|
| 并行改同一文件 0 覆盖、冲突 100% 识别 | `verify-worktree.mjs` 调度段：两个任务同文件并发 → 先到者合并、后到者 `blocked` + 冲突清单、主工作区保留先到版本、下游连坐跳过 | ✅ |
| 停止/崩溃后 worktree 残留 0（KEEP=0） | `verify-worktree.mjs` 失败任务默认清理 / `AT_WORKTREE_KEEP` 保留 / 冲突保留；R2 清理路径在 `execOne` 的 finally 前统一收口 | ✅ |
| CLI 不可用任务失败率 0、trace 可定位 | `verify-agent-adapters.mjs`（未安装/版本不符/错误码）+ server `cli-unavailable` / `cli-adapter` / `cli-adapter-fallback` trace；`AT_CLI_FALLBACK` 可关 | ✅ |
| 全量 `verify-all --fast` 绿；新增用例 ≥20 | `verify-all --fast` 143 通过 / 0 失败 / 3 跳过（共 146）；新增 worktree 55 项、dispatch 19 项、adapter 30 项、worktree RPC 8 项 | ✅ |
| 并行吞吐从“按文件拆”到“按任务拆” | R2：worktree 模式取消写范围串行；同文件任务各自树内并行，冲突交给合并门 | ✅ |

**未做（与方案非目标一致）**

- 远程/SSH worktree：需要远端认证、网络隔离与补丁回传的安全边界，本轮不实现。
  触发条件：本地 worktree 模式连续稳定运行 + 用户确有远端仓库并发需求。
- PR 托管集成、完整 Orca GUI、把 worktree 当安全沙箱：均按 §2 非目标不做。

**与方案文字的偏差（实现后记录，不影响 §12 验收）**

- 任务 worktree 做成 FlowBoard 顶部的独立条（每棵保留树一行），没有嵌进每张工单卡内部；
  按钮与信息（worktree/分支/文件数/diff/合并/丢弃）一致。
- 冲突文件以清单展示在合并结果里，未做"逐文件点开预览"；diff 弹层已带文件列表与 patch。
- `.worktreeinclude`（复制 `.env` 等本地配置）P0 标注为可选，本轮未做；共享目录走 `AT_WORKTREE_SHARE`。
- `worker-start` 在本产品里对应 `delegateCreate`（嵌套派活），深度限制已按 4 层落地。

**灰度开关**：`AT_WORKTREE=1`、`AT_WORKTREE_KEEP=1`、`AT_WORKTREE_SHARE`、`AT_DISPATCH_DB=1`、
`AT_AGENT_ADAPTER=1`、`AT_CLI_FALLBACK=0`（见 [RUNTIME.md](RUNTIME.md)）。
