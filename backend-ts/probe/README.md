# probe/ —— 一次性探针

这里的脚本**不是测试**（测试在 `backend-ts/verify-*.mjs`，用 `node backend-ts/verify-all.mjs` 跑）。
它们是排查具体问题的"手电筒"：需要真 API key 或真数据库，跑出来的是一段打印，不是断言。

> 已经在 2026-11-25 收编/删除过一批：
> `ticketflow-check.ts` → `verify-ticketflow.mjs`、`enc-check.ts` → `verify-dpapi.mjs`、
> `rs-read-check.ts`（依赖 `.run/rs_key_case.json` 的一次性调试产物）直接删除、
> `gateway-fix-verify.ts`（一次性修复验证，结论已写进 `own/llm.ts` 的注释）删除。

## 网关 / 模型探针（需要真实 key）

这些是当初"某个厂商为什么报错"的现场记录，改 `own/llm.ts` 或 `capability/providers.ts`
之前想先确认厂商行为时用。统一从环境变量或库里读 key，**不要写进仓库**。

| 文件 | 干什么 |
|---|---|
| `gateway-probe.ts` | 绕开引擎直连 GLM / Qwen，看原始 SSE 与错误体 |
| `gateway-compat-probe.ts` | 验证"非标准参数"是否被接受（多厂商兼容性） |
| `gateway-budget-probe.ts` | 额度语义：429 / insufficient balance / quota 的区分 |
| `gateway-thinking-budget.ts` | 思考预算字段能否单独设上限 |
| `gateway-quota-share.ts` | Qwen 额度与并发语义 |
| `glm-effort-probe.ts` | GLM 的 effort 参数实测 |
| `kimi-probe.ts` | kimi 直连 |
| `minimax-probe.ts` / `minimax-models.ts` / `minimax-verify.ts` | MiniMax 端点/模型组合、GET /models |
| `models-endpoint-probe.ts` | 各厂商 `GET /models` 可用性 |
| `qwen-budget-cap-check.ts` | `thinking_budget` 是否硬性封顶 |

## 本地检查

| 文件 | 干什么 | 前置 |
|---|---|---|
| `dpapi-check.ts` | 打印库里每个成员的 key 解密结果（长度/前后缀），确认加密落盘没坏 | 需要 `Release/data/agentteams.db` |
| `gate-integration-check.ts` | 测试关卡端到端：对**数据库副本**跑工单流转，不碰真库 | 同上 |

## 加新探针的规矩

1. 先问自己"这个能不能写成 `verify-*.mjs` 的断言？"—— 能就用例，不要加探针；
2. 探针必须在文件头写清楚：查什么问题、依赖什么 env、跑完看什么；
3. 问题修完、结论写进代码注释后，这个探针就该删了（留着的唯一理由是"厂商行为可能还会变"）。

> 2026-11-25：ackend-ts/probe-dsh-real.mjs（真网关冒烟）原来散在 backend-ts 根目录，
> 已移进本目录并改名 dsh-real-gateway.ts —— 它需要真 key，属于探针而不是测试。
