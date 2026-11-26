# own/ —— 产品自有的引擎适配层

> 2026-11-24：**自有引擎（agent 循环 / 工具 / 压缩 / 模式）已删除**，产品只跑 DSH。
> 这个目录现在不是"引擎"，而是**把 DSH 接到产品上的适配层** + 几个 DSH 不提供的产品能力。

## 组装方式

```
server.ts 的 callMember()
   └─ runDshTurn()                    dshRuntime.ts：boot + 跑一轮
        ├─ engine/ 的 231 个包        插件容器（cordis / agent-loop / tools / sandbox…）
        ├─ OwnGatewayAdapter           dshLlmAdapter.ts → llm.ts 的 streamChat
        ├─ teamTools()                 团队协作工具（board / mail / delegate / task）
        ├─ connectMcp()                外部 MCP 工具
        └─ ApprovalGate                approval.ts：三级风险判定
```

## 模块地图

| 模块 | 行数 | 职责 | 关键点 |
|---|---:|---|---|
| `dshRuntime.ts` | 908 | DSH 运行时 | `bootDshRuntime()` 幂等启动；`runDshTurn()` 把 DSH 的 `assistant-stream` / `session/event` 转成产品的 onDelta / onUsage / onToolCall / onTool / onLiveWrite；`cancelDshTurn()` 给「停止」用 |
| `dshLlmAdapter.ts` | 223 | DSH LlmAdapter | 把 `streamChat` 包成 DSH 的模型接口；必须报 contextWindow（压缩阈值靠它） |
| `llm.ts` | 382 | 模型网关 | 五家网关的思考字段写法（全部来自实测）+ 流式 tool_calls 拼接 |
| `approval.ts` | 197 | 危险操作判定 | 三级：safe / sensitive / destructive；闸门异常 = 拒绝 |
| `teamTools.ts` | 244 | 团队协作工具 | 走本机 `/cmd`，复用后端 handler 的权限与落库 |
| `mcpClient.ts` | 253 | MCP 客户端 | stdio JSON-RPC；工具名加 `mcp__<server>__` 前缀 |
| `shell.ts` | 384 | 一次性命令执行 | 给 `capability/smoke.ts` / `verify.ts` 跑构建与测试用 |
| `toolTypes.ts` | 22 | 工具类型 | `AgentTool`（原来在 `agent.ts` 里，引擎删了但工具还要用它） |

## 关键设计决策（都是踩过坑之后定的）

### 1. 审批：闸门出错 = 拒绝

```ts
try { allowed = await gate.ask(req) } catch { allowed = false }
```

闸门自己炸了也不能放行危险操作。同一轮里被拒绝过的操作会记住，
模型换写法重试时直接告知"别试了"，不再弹审批 —— 否则用户会被轰炸。

### 2. 工具结果无论成败都要回填

工具抛异常时也回填 `role:"tool"`，内容是"工具执行失败：xxx"。
否则模型会以为工具没被调用，然后反复重试。

### 3. 思考模型的输出预算必须给足

压缩摘要预算从 800 提到 2000 才正常。实测 deepseek-v4 / GLM 这类思考模型
会把 600 token **全花在思考上，正文 0 字**，看起来像"压缩失败"。
同样的坑在 GLM 的 `reasoning_effort=max` 上踩过一次。

### 4. 流式预览靠 `tool-call-delta`

DSH 的写文件工具是"参数收完才落盘"，界面要实时刷新只能自己从参数增量里抠
（`dshRuntime.partialStringField`）。路径必须等收尾引号到齐才推，
否则会拿着半截路径去 mkdir，工作区里留下一堆垃圾目录。

### 5. 停止按钮

`runDshTurn` 是动态 import 的（DSH 231 个包，不想拖慢启动），
所以 `server.ts` 用模块级引用 `cancelDshTurnRef` 注册「停止」句柄。
首次跑完才填得上 —— 第一次对话的头几百毫秒内点停止不会生效。
