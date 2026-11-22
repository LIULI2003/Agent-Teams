# own/ —— Agent Teams 自有引擎

这里是我们自己的 AI 引擎。产品默认走它，**运行时不依赖 `vendor/deepseek-harness`**
（2026-11-22 用"把 vendor 目录整个改名后跑完整任务"验证过）。

这不是"抄 DSH 的代码"，而是**按功能重写**：DSH 那套是插件容器 + 5 个包的运行时
（约 16 万行），我们要的只是"发请求 → 拿工具调用 → 执行 → 回填 → 再问"这一条链路，
所以自己写，13 个模块共 3,081 行。

---

## 一轮对话怎么走

```
server.ts 的 runTurn()
  │
  ├─ ownEngineOn()            判断用谁的引擎（设置页开关 / AT_OWN_ENGINE）
  ├─ toChatMessages()         从 messages 表读历史，过滤成"这个成员视角"
  ├─ readHistory + history.ts
  │
  └─ runOwnTurn()             engine.ts
       ├─ compactHistory()    超预算先把老对话摘要（compact.ts）
       ├─ applyMode()         规划/只读模式：摘掉写工具（modes.ts）
       ├─ withApproval()      危险操作套审批闸门（approval.ts）
       ├─ teamTools()         注入 board/mail/task 工具（teamTools.ts）
       ├─ ownMcpTools()       注入外部 MCP server 的工具（mcpClient.ts）
       ├─ fileTools           read/write/edit/glob/grep（tools.ts）
       └─ PersistentShell     bash（pshell.ts，cwd/环境变量跨命令保留）
              │
              └─ runAgent()   agent.ts：循环直到模型不再调工具
                     └─ streamChat()  llm.ts：OpenAI 兼容 + tool calling
```

---

## 模块地图

| 模块 | 行数 | 职责 | 关键点 |
|---|---:|---|---|
| `engine.ts` | 268 | 产品接线点 | 返回结构对齐 `inprocTurn` 的 `TurnResult`，调用方零改动 |
| `agent.ts` | 222 | agent 循环 | 模型不再发 tool_calls 即收尾；步数上限是无人值守的安全气囊 |
| `llm.ts` | 381 | 模型网关 | 五家网关的思考字段写法（全部来自本仓库实测）+ 流式 tool_calls 拼接 |
| `tools.ts` | 363 | 五个文件工具 | `read` 带行号；`edit` 要求唯一匹配；`glob` 跳过 node_modules |
| `pshell.ts` | 224 | 持久 shell | 长驻 PowerShell，用 START/END 标记切输出，超时自重建 |
| `teamTools.ts` | 243 | 团队协作工具 | 走本机 `/cmd` RPC，复用后端 handler 的权限与落库 |
| `mcpClient.ts` | 252 | MCP 客户端 | stdio JSON-RPC；工具名加 `mcp__<server>__` 前缀 |
| `approval.ts` | 197 | 危险操作判定 | 三级：safe / sensitive / destructive；闸门异常 = 拒绝 |
| `modes.ts` | 71 | 规划/只读模式 | **靠摘工具实现**，不靠提示词 |
| `compact.ts` | 133 | 上下文压缩 | 摘要四类信息：目标 / 决策 / 待办 / 文件路径 |
| `history.ts` | 83 | 历史转消息 | 只取"用户说的 + 自己说的"，从最近往前攒预算 |
| `shell.ts` | 384 | 一次性命令执行 | 给 `smoke.ts` 用（不需要状态保留的场景） |
| `dshClient.ts` | 260 | DSH SDK 适配 | sdk 通道用；**只在回退路径上** |

---

## 关键设计决策（都是踩过坑之后定的）

### 1. 模式约束靠**摘工具**，不靠提示词

`planMode` / `readOnly` 下 `write`/`edit`/`bash` 根本不出现在工具列表里。

实测：只写提示词"不要改文件"，模型照样改。摘掉工具之后它会说
"我无法执行，因为当前只有只读工具" —— 这才是真约束。

### 2. 工具结果无论成败都要回填

工具抛异常时也回填 `role:"tool"`，内容是"工具执行失败：xxx"。

否则模型会以为工具没被调用，然后反复重试。

### 3. 思考模型的输出预算必须给足

`compact.ts` 的摘要预算从 800 提到 2000 才正常。

实测：deepseek-v4 / GLM 这类思考模型会把 600 token **全花在思考上，正文 0 字**，
看起来像"压缩失败"。同样的坑在 GLM 的 `reasoning_effort=max` 上踩过一次。

### 4. 持久 shell 的命令必须单行

PowerShell 的 `-Command -`（stdin 模式）对**跨行 `try {}` 块不会立即执行**，
会一直等更多输入 → 永远等不到 END 标记 → 全部超时。

单行用 `;` 分隔则立刻执行。所以 `pshell.ts` 把用户命令的换行压成 `; `。

### 5. 审批：闸门出错 = 拒绝

```ts
try { allowed = await gate.ask(req) } catch { allowed = false }
```

闸门自己炸了也不能放行危险操作。

另外：同一轮里被拒绝过的操作会记住，模型换写法重试时直接告知"别试了"，
不再弹审批 —— 否则用户会被轰炸。

### 6. 历史只取"自己视角"

别的成员的独白不进上下文。

对齐 DSH 的 session 语义：成员看到的是它自己那轮收到的上下文，
否则上下文会被别人的话淹没。

### 7. token 记账单点累加

`agent.ts` 的 `onUsage` 逐请求回调 → `server.ts` 单点累加。

以前 `onUsage` 和 `own.usage` 两处都加，**同一笔 token 算两遍**，
看板上"自有引擎费 2 倍 token"就是这么来的。

---

## 验证方式

### 单测（不花钱）

各模块都有对应测试脚本，历史上用 `node --experimental-strip-types` 直接跑 `.mjs`：

| 模块 | 用例数 | 覆盖 |
|---|---:|---|
| `shell.ts` | 16 | 前台/后台/超时杀树/增量读/杀树不留孤儿 |
| `shell.ts` logFile | 11 | 直写文件模式 |
| `llm.ts` | 23 | 五家网关思考字段矩阵 / SSE / URL |
| `llm.ts` tool calling | 9 | 含真实网关调用 |
| `tools.ts` | 31 | 读写改查边界 |
| `tools.ts` + agent | 7 | 端到端（读→改→跑） |
| `history.ts` | 17 | 视角过滤 / 预算裁剪 / 去重 |
| `compact.ts` | 24 | 含真实摘要调用 |
| `pshell.ts` | 17 | cwd/环境变量/函数保留 / 超时重建 / 串行 |
| `modes.ts` | 17 | 含端到端"规划阶段改不了文件" |
| `approval.ts` | 35 | 判定矩阵 + 闸门行为 + 端到端拒绝 |
| `mcpClient.ts` | 15 | 连自己的 mcp-delegate.mjs（19 个工具） |
| `agent.ts` | 13 | 循环语义（真实网关） |

### 端到端（真实网关，会花钱）

```bash
# 需要先起后端（隔离 DB + 独立端口）
AT_TS_PORT=47880 AT_DB=/tmp/test/agentteams.db \
  node --experimental-strip-types server.ts
```

关键验证记录：

- **单成员直聊**：14.2s 读到 `note.txt` 里的标记（必须真调 `read` 才知道）
- **团队工具**：22 步 / 176.8s，模型自己 `board_publish → claim → 写 8 个 Java 文件 → mvn compile EXIT=0 → board_update done → task_complete`
- **零 vendor 依赖**：把 `vendor/deepseek-harness` 改名后，跑完整任务（起前后端 + 登录拿 token + 打接口）依然成功
- **和 DSH 对跑**：同任务 own 47.9s / inproc 50.1s，产出与 token 同量级

---

## 和 vendor 的关系

```
默认路径（ownEngineOn() === true）
  own/ 全部模块 —— 完全不碰 vendor

回退路径（设置页关掉 / AT_OWN_ENGINE=0）
  core/inproc.ts → vendor 的 runProfile → DSH 引擎
  core/engine.ts → vendor 的 CLI（headless 通道）
  own/dshClient.ts → vendor 的 SDK（sdk 通道）
```

**vendor 目录当前仍保留**，因为回退路径需要它。等自有引擎在真实使用中稳定一段时间后，
可以整体删掉（释放约 2.5 GB），那时 `inproc.ts` / `engine.ts` / `dsh_home.ts` /
`dshClient.ts` 也一并删除。

---

## 加新工具的步骤

1. 在 `tools.ts` 里加一个 `AgentTool`：
   ```ts
   const myTool: AgentTool = {
     def: { name: 'my_tool', description: '...', parameters: {...} },
     run: async (args) => '结果字符串',
   }
   ```
2. 加进 `fileTools`（或者单独导出，由 `engine.ts` 注入）
3. 如果它可能破坏东西，在 `approval.ts` 的 `DESTRUCTIVE` / `SENSITIVE` 加规则
4. 如果它在规划阶段也能用，加进 `modes.ts` 的 `READ_ONLY_TOOLS`
