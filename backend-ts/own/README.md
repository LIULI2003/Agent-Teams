# own/ —— 产品自有的引擎适配层

> 2026-11-24：**自有引擎（agent 循环 / 工具 / 压缩 / 模式）已删除**，产品只跑 DSH。
> 这个目录现在不是"引擎"，而是**把 DSH 接到产品上的适配层** + 几个 DSH 不提供的产品能力。

## 组装方式

```
server.ts 的 callMember()
   └─ runDshTurn()                    dshRuntime.ts：boot + 跑一轮
        ├─ engine/ 的 231 个包        插件容器（cordis / agent-loop / tools / sandbox…）
        ├─ OwnGatewayAdapter           dshLlmAdapter.ts → llm.ts 的 streamChat
        ├─ teamTools()                 团队工具（board / mail / delegate / task / Uiverse）
        ├─ engine mcp-mcp-client       外部 MCP 工具（boot 时按设置挂载；面板动作走 mcpPanel.ts）
        └─ ApprovalGate                approval.ts：DSH 原生审批的产品应答器
```

## 模块地图

| 模块 | 行数 | 职责 | 关键点 |
|---|---:|---|---|
| `dshRuntime.ts` | 1346 | DSH 运行时 | `bootDshRuntime()` 幂等启动（含 MCP / 观察策略 / 审批 / 重复守卫 / 工具超时 / 出站代理 / 沙箱）；`runDshTurn()` 把 DSH 的 `assistant-stream` / `session/event` 转成产品的 onDelta / onUsage / onToolCall / onTool / onLiveWrite；`cancelDshTurn()` 给「停止」用；`resetDshRuntime()` 给 MCP 热更新用 |
| `dshLlmAdapter.ts` | 222 | DSH LlmAdapter | 把 `streamChat` 包成 DSH 的模型接口；必须报 contextWindow（压缩阈值靠它） |
| `llm.ts` | 381 | 模型网关 | 五家网关的思考字段写法（全部来自实测）+ 流式 tool_calls 拼接 |
| `approval.ts` | 47 | 原生审批适配 | 权限模式映射为 ask / never / allow；应答器异常 = fail-closed |
| `teamTools.ts` | 580 | 28 个团队工具 | 走本机 `/cmd`，复用后端 handler 的权限与落库 |
| `mcpPanel.ts` | 183 | MCP 面板动作 | 起最小 cordis Context 挂 DSH `mcp-client`，列工具 / 调工具；设置 → DSH 配置的纯映射（`mcpServersFromSetting`） |
| `shell.ts` | 384 | 一次性命令执行 | 给 `capability/smoke.ts` / `verify.ts` 跑构建与测试用 |
| `toolTypes.ts` | 18 | 工具类型 | `AgentTool`（原来在 `agent.ts` 里，引擎删了但工具还要用它） |

## 关键设计决策（都是踩过坑之后定的）

### 1. 审批：由 DSH 决定是否问，产品只负责应答

```ts
try { outcome = await gate.ask(req) ? 'allowed-once' : 'rejected' }
catch { outcome = 'unavailable' }
```

DSH 只在原生 `approval/request`（例如工具申请更宽的沙箱权限）时询问。
产品不再扫描命令、文件内容或工具参数来判断危险动作；应答器异常按
`unavailable` fail-closed。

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
