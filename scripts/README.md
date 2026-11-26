# scripts 目录

根目录只留一个双击入口 `启动应用.cmd`，其余脚本都在这里。

## 启动 / 开发

| 脚本 | 干什么 |
|---|---|
| `dev-hot-reload.cmd` | 前端热部署：改 `ui-react/src` → 自动构建 → 同步 `electron/ui` → Electron 自动刷新（不用重启 App）。用 `vendor/node`，没装 Node 也能跑 |
| `start-admin.cmd` | 以管理员启动：先清理旧进程（避免 Release 里的文件被占用），再带 UAC 启动。`set AT_DRYRUN=1` 可只看不执行 |
| `kill-agentteams-admin.cmd` | 只结束应用进程，不重启 |
| `kill-backends.ps1` | 只结束后端 node 进程（管理员权限后端占着 47822 时用）。`-WhatIf` 只看不杀 |

## 打包便携版

不需要在新电脑安装 DSH、Node 或项目源码。

```powershell
node scripts/package-portable.mjs --force
```

输出 `dist/AgentTeams-portable/`，包含：

```text
runtime/                  Electron 运行时
app/electron/             main.js / preload.js / ui
app/backend-ts/           TypeScript 后端
app/vendor/node/node.exe
app/Release/data/agentteams.db
start.cmd
```

新电脑把整个 `AgentTeams-portable` 目录拷过去，双击 `start.cmd`（会设置
`AGENTTEAMS_RUNTIME_DIR=<便携目录>\runtime-data` 并用随包 Electron 启动）。

验证输入是否齐全（不复制）：

```powershell
node scripts/package-portable.mjs --dry-run
```

注意：

- 首次启动会使用 `app/Release/data/agentteams.db` 作为可写数据库，会话/沙箱数据在 `runtime-data/`；
- 要保留现有数据，先备份 `Release/data/agentteams.db` 再打包；
- 便携版不再包含 `vendor/deepseek-harness`（运行时只从 `engine/` 加载），只拷 `vendor/node/node.exe`。

## 便携版 UI 冒烟

```powershell
node scripts/sync-portable-ui.mjs        # 把 electron/ui 同步进打包目录
node scripts/e2e-portable-ui.mjs --cdp=9222
```

第二个脚本走 Chrome DevTools Protocol 连真实 Electron 窗口（不是 Playwright），
前置：用 `start.cmd` 启动应用并额外传 `--remote-debugging-port=9222`。

## 启动前自检

| 脚本 | 干什么 |
|---|---|
| `check-backend-imports.mjs` | 按模块真实 import 一遍（跳过会启动服务的 `server.ts`），启动前暴露 missing export / 缺依赖 |
| `check-server-boot.mjs` | 真 spawn `server.ts` 并等 `/health`，抓 `node --check` 抓不到的启动期错误 |

这两个是"改完马上跑"的粗筛；完整回归用 `node backend-ts/verify-all.mjs`。
