
---

## 可靠性收口：验证门 / 暂存合并 / 重编排 / 自愈 / 里程碑（2026-11-13）

### 已落地

1. **每任务 verify_cmd 由系统执行（P0）**
   - 新增 `backend-ts/verify.ts`：命令探测（显式设置 → package.json build/test → pom.xml → 子模块）、
     异步执行（日志写临时文件，不依赖 pipe）、GBK/UTF-8 自适应解码、环境性失败分类。
   - `orchestrator.ts`：任务收割后在**本轮工作区**跑 `verify_cmd`：
     跑通 → `verified`；命令不存在/被环境拦截 → `verifyUnknown`（不返工、不连坐下游）；
     真失败 → 带命令+输出尾部返工一次。`TaskOutcome` 增加 `verifyCmd/verifyRan/verifyOk`。
   - 规划提示：`verify` 改为**必填**（必须能跑，禁写"人工检查"）。
   - `verifyRun` 命令改为异步，返回结构化报告 + `summary`。

2. **整轮暂存区 + 合并确认（P0）**
   - 新增 `backend-ts/mergegate.ts`：整轮工作副本（round stage）、逐文件 diff（+/- 行数、片段预览、冲突标记）、
     `pending_merges` 表（基线快照随记录落库，重启后仍能判冲突）。
   - 收口顺序改为：任务图 → **暂存区 build && test** → 通过才合并；不过**主目录一个字节都不动**。
   - 默认人工确认（聊天指令）：`合并 / 丢弃本轮 / 查看改动 / 重跑验证 / 打开自动合并 / 关闭自动合并`。
   - 自动模式默认 auto-merge；也可用 `merge.auto.<gid>` 或 `AT_AUTO_MERGE=1/0` 控制。
   - 有未合并改动时，新一轮会被拦下（否则新任务从旧主目录复制，把待合并产出绕过去）。

3. **失败自动重编排（P1）**
   - 新增 `backend-ts/replan.ts`：把 blocked 任务 + 报错证据交给负责人拆**替代任务**（禁止原样重派）。
   - 新任务写回账本（`appendRunTasks`）并开新工单，在同一套 `graphDeps` 上再跑一张图。
   - 默认一轮（`AT_REPLAN_MAX`，上限 2）；无 deliverable 的替代任务直接丢弃。

4. **后端自愈（P1）**
   - `electron/main.js`：TS 后端进程守护 —— 意外退出按 1s/2s/4s… 退避重启（10 分钟最多 5 次），
     重启后更新 bridge 并刷新窗口；主动退出不重启。
   - `server.ts`：`recoverRunsOnBoot()` —— 把重启前 `status='running'` 的轮次标为 `interrupted`，
     给非自动模式会话留"干到哪、怎么继续"的提示，并提醒"还有改动没合并"。

5. **项目/里程碑层（P2）**
   - 里程碑真正接进主链路：`applyMilestoneGates` 此前是死代码，现在会按 M1/M2 补依赖（上一阶段全过才开下一阶段）。
   - 任务上限从写死 4 改为默认 12（`AT_MAX_TASKS`，上限 24），超限硬裁并告知用户。
   - `runProjectAsync` 重写为走 `runTaskGraph`：项目任务共用隔离、每任务 verify、依赖/并发/截止时间与工作模式一致，
     状态回写 `project_tasks`。

### 验证
- `.run/probe-verify-gate.mjs`：探测 / build 失败短路 / missing / GBK / 多模块。
- `.run/probe-orchestrator-verify.mjs`：验收通过 / 真失败返工一次 / 环境性失败不返工 / 无产物返工。
- `.run/probe-merge-gate.mjs`：diff 统计 / 合并 / 冲突保留 / 丢弃 / 待合并记录。
- `.run/probe-replan.mjs`：提示词约束 / JSON 解析 / id 去重 / 无产物丢弃 / 截断抢救。
- `.run/probe-stage-flow.mjs`：主目录隔离 → 任务隔离 → 每任务验收 → 收口门 → 合并/不合并 全链路。
- 后端冒烟：`AT_TS_PORT=47999` 起服务，`verifyRun / mergeList / mergeApply / mergeAuto` 均实测通过。

### 环境变量
```
AT_STAGE=0               关掉整轮暂存（排障用，风险自负）
AT_AUTO_MERGE=1|0        强制自动合并 / 强制人工确认
AT_ROUND_VERIFY_TIMEOUT_MS  收口验证单条命令超时（默认 15 分钟）
AT_TASK_VERIFY_TIMEOUT_MS   每任务验收超时（默认 5 分钟）
AT_REPLAN=0 / AT_REPLAN_MAX / AT_REPLAN_TASKS
AT_MAX_TASKS             规划任务上限（默认 12）
AT_PROJECT_CONCURRENCY / AT_PROJECT_DEADLINE_MS
```

### 已知边界
- 合并确认目前走聊天指令（没有做 UI 按钮）；`mergeList/mergeApply/mergeDiscard/mergeAuto` 命令已就绪，接 UI 只差一层调用。
- 暂存区是全量复制（跳过 node_modules 等重目录，改用目录联接）；超大仓库每轮复制会慢，必要时 `AT_STAGE=0`。
- `.conflict-<成员>` 文件在合并冲突时生成，需要人工看后再决定保留哪份。

---

## 质量关卡改造（2026-11-08 夜）

### 已落地
1. **环境就绪关卡**：测试前真跑 `npm install` + `mvn -DskipTests compile`，失败带报错原文打回开发（`readinessGate`）。
2. **完成判据由系统执行**：任务带 `verify` 时系统真跑一遍，退出码非 0 即判失败并附输出尾部。
3. **verify 必填**：规划提示改为必填，且必须是可执行命令；未填的任务记 `task-no-verify`。
4. **测试要可执行证据**：报告必须含【执行命令】+【命令输出】，否则 PASS 无效。
5. **返工证据包**：打回时带失败命令 + 输出尾部 + 缺陷描述。
6. **收尾边界**：收口阶段禁止改代码/跑构建/调工具，只写结论。

### 待验证（用新工作区跑一轮）
- [ ] 规划里每个任务都有 verify
- [ ] trace 出现 `task-verify ok/fail`
- [ ] 失败真的打回并带输出尾部
- [ ] 测试报告带命令与输出
- [ ] 最后真的启动项目并打开浏览器

### 已知遗留
- `runTrace` 里 `task-verify` 那行有个手误（`res.ok ? '' : ''`），下次改到该处清理。
- 「运行」指令改由负责人执行后，曾出现 300s 超时（需观察是否因模型侧慢）。
- Maven/npm 缓存已重定向到工作区 `.cache/`，避免沙箱写用户目录被拒。
- `Release/data/ts-backend.log` 现已记录 TS 后端启动输出，可定位回退到 C# 的原因。
