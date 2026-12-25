<div align="center">
  <img src="electron/icon/icon-256.png" width="96" alt="Agent Teams 图标" />
  <h1>Agent Teams</h1>
  <p><b>多 AI 团队协作桌面应用</b> —— 一个窗口里同时调度多个 AI 成员干活，并且能随时插话改方向。</p>
</div>

## 这是什么

Agent Teams 是一个**本地运行**的多 Agent 协作桌面应用：**Electron 外壳 + TypeScript 后端 + 内置 DSH 引擎**。

给它一个团队（几个成员，可以是不同模型、不同 CLI 通道）和一句话，它会：

- 把任务拆开**派给多个成员并行执行**，各自领活、互相协作、把结果交回同一条时间线；
- 实时显示每个成员**在干什么、跑到哪一步、产出了什么**（团队实时面板 + 任务单式输出）；
- 让你**在成员正输出时插一句**（插话 / 打断重定向 / 排队三种时机），而不是干等它跑完；
- 需要动手时给足工具：内置终端、文件区、浏览器、Monaco 代码区（LSP + DAP 调试）、看板 / 任务图、外部编辑器。

一条 AI 通道（DSH）、一个 HTTP 命令入口（`POST /cmd`）、一个测试入口（`backend-ts/verify-all.mjs`）。

## 主要能力

| 能力 | 说明 |
|---|---|
| 多成员并行协作 | 成员可以是不同模型（DeepSeek / Qwen / GLM…）与不同通道（DSH 引擎 / CLI），按工单派活、回交、验收 |
| 插话（Steer） | 成员正在输出时，你临时想到一个点子，可以**立刻插给他**：插话 / 打断重定向 / 排队下一轮三种时机，后端回报哪一种真的生效，前端如实显示不美化 |
| 团队实时 | 成员行显示状态、当前动作、耗时、产出；每轮流水与产物汇总成任务单，原始流水默认收起但不丢 |
| 计划审批 | 成员要动手前先把计划交回来审批（通过 / 打回），避免跑偏 |
| 内置工作区 | 真终端（node-pty + xterm）、文件树、浏览器、Monaco 代码区（LSP 语言服务 + DAP 调试器）、工作流程看板与任务图 |
| 多任务隔离 | 每个任务一个 git worktree（`AT_WORKTREE=1`），验收通过再合回主工作区 |
| 应用外壳 | 无边框透明窗口 + 独立原生悬浮活动栏；应用图标自带生成器（`electron/icon/make-icon.mjs`） |

## 技术栈

| 层 | 选型 |
|---|---|
| 后端 | Node.js + TypeScript（`--experimental-strip-types` 直跑 `.ts`，无需构建）、`node:http`（`POST /cmd`）+ `ws`（增量流）、**`node:sqlite`**（内置，不用装数据库）、`node-pty`（真终端） |
| 前端 | React 18 + Vite 5、Monaco Editor 0.58（LSP + DAP）、Shiki / highlight.js（代码高亮）、`vscode-languageclient`（语言服务） |
| 外壳 | Electron 44：无边框透明窗口 + preload 隔离桥 + 独立悬浮活动栏 |
| 引擎 | 内置 DSH（MIT），随仓库一起版本管理并独立验证 |
| 质量 | **165 个自动化用例 + 28 道结构防线**，一个入口全跑 |

## 架构速览

```text
ui-react/     React 前端（Vite 构建，产物同步到 electron/ui）
electron/     主进程 + preload 桥 + 悬浮活动栏 + 应用图标
backend-ts/   server.ts（命令入口）+ rpc/（按域拆的 RPC）+ core/ + capability/ + own/（DSH 适配层）
engine/       内置 DSH 引擎
docs/         文档入口：docs/README.md
```

后端只有一个入口：`POST /cmd { cmd, body }`，前端全部走它；实时流走 WebSocket；运行数据落在本地 SQLite。

## 从克隆到运行

克隆下来是**纯源码**：`node_modules`、`engine/*/lib`（引擎编译产物）、`Release/data/*.db`、`electron/ui` 都被 `.gitignore` 掉，直接启动会报 `Cannot find module ... engine/.../lib/index.js`。一条命令补齐：

```powershell
git clone https://github.com/LIULI2003/Agent-Teams.git
cd Agent-Teams
node scripts/setup-from-clone.mjs
```

它按顺序做 6 件事：确认 Node ≥ 24 → `npm install`（backend-ts / ui-react / engine / electron）→ 给 engine 的 227 个本地包建 `@deepseek-ai/*` 别名（junction）→ `node engine/build.mjs` → `node backend-ts/init-db.mjs` 建库 → `npm run build:electron` 构建前端。

前提：**Node.js 24+**（后端用 `--experimental-strip-types` 直跑 `.ts`，并用内置 `node:sqlite`）、Windows（启动脚本是 `.cmd`）。

只跑后端 / 用例、不装 Electron：

```powershell
node scripts/setup-from-clone.mjs --skip-electron
node backend-ts/verify-all.mjs --fast
```

装完之后 `engine/node_modules` 里会有小一千个包、`ui-react/node_modules` 也不小 —— 整份准备完大概 1.2 GB 磁盘。

克隆版**没有 LSP 语言服务**：`.run/ls`（typescript-language-server / jdtls + JDK 21）跟 `vendor/node/node.exe` 都被 `.gitignore` 掉。前者缺了编辑器里没有补全/诊断（界面会显示「未安装 typescript-language-server」），后者主进程会回退用 Electron 自带的 Node；正式的安装包里这两个都带。

## 跑起来

Windows：

```text
双击 启动应用.cmd                  # 正常启动
scripts\dev-hot-reload.cmd         # 前端热部署：改 ui-react/src 自动刷新
scripts\start-admin.cmd            # 以管理员启动（先清理旧进程，避免文件占用）
```

单独跑后端 / 构建前端：

```powershell
node --expose-internals --experimental-strip-types backend-ts/server.ts
cd ui-react; npm install; npm run build:electron
```

改后端代码要重启应用 —— 后端是应用启动时拉起的子进程。

## 打包安装

```powershell
cd electron
npm run pack:nsis                 # 正式安装程序 AgentTeams-Setup-<版本>.exe
npm run pack:lite                 # 精简版安装程序（不带 Java 语言服务，体积小 40%）
npm run pack:dir                  # 只解包目录，便于本地验证
```

安装程序可自选安装目录，装完在开始菜单 / 桌面留快捷方式，自带卸载。

## 验证

```powershell
node backend-ts/verify-all.mjs --fast   # 快跑，跳过起真后端的慢用例
node backend-ts/verify-all.mjs          # 全量（含真后端的 e2e）
node backend-ts/verify-all.mjs --list   # 只列不跑
```

28 道**结构防线**守住重构成果不倒退（清单见 [docs/HANDOFF.md](docs/HANDOFF.md) 第二节）：文档数字对账、CSS 死规则、IPC 三向对账、死导出、预算不反弹……

## 文档

- 现在什么状态、怎么验证、剩什么 → [docs/HANDOFF.md](docs/HANDOFF.md)
- 代码在哪、进程拓扑、数据表 → [ARCHITECTURE.md](ARCHITECTURE.md)
- 全部文档索引 → [docs/README.md](docs/README.md)

## 许可

[GPL-3.0](LICENSE)。`engine/` 为内置 DSH 引擎（MIT）。
