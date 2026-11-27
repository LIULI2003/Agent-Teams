# scripts 目录

根目录只留一个双击入口 `启动应用.cmd`，其余脚本都在这里。

## 启动 / 开发

| 脚本 | 干什么 |
|---|---|
| `dev-hot-reload.cmd` | 前端热部署：改 `ui-react/src` → 自动构建 → 同步 `electron/ui` → Electron 自动刷新（不用重启 App）。用 `vendor/node`，没装 Node 也能跑 |
| `start-admin.cmd` | 以管理员启动：先清理旧进程（避免 Release 里的文件被占用），再带 UAC 启动。`set AT_DRYRUN=1` 可只看不执行 |
| `kill-agentteams-admin.cmd` | 只结束应用进程，不重启 |
| `kill-backends.ps1` | 只结束后端 node 进程（管理员权限后端占着 47822 时用）。`-WhatIf` 只看不杀 |

## 打包正式版

当前正式分发目标是 zip，portable target 已下线。

```powershell
cd electron
npm run pack:dir                         # 先验证 win-unpacked
npm run pack:zip                         # 正式发布 zip
```

产物默认在 `C:\at-build\out\AgentTeams-<版本>-win.zip`，可用
`AGENTTEAMS_BUILD_SHORT` / `AGENTTEAMS_BUILD_OUT` 改短路径根和输出目录。

`scripts/package-portable.mjs`、`sync-portable-ui.mjs` 和 `e2e-portable-ui.mjs`
是旧目录结构的本地排障脚本，不再代表发布产物；不要按它们判断当前安装包是否完整。

## 启动前自检

| 脚本 | 干什么 |
|---|---|
| `check-backend-imports.mjs` | 按模块真实 import 一遍（跳过会启动服务的 `server.ts`），启动前暴露 missing export / 缺依赖 |
| `check-server-boot.mjs` | 真 spawn `server.ts` 并等 `/health`，抓 `node --check` 抓不到的启动期错误 |

这两个是"改完马上跑"的粗筛；完整回归用 `node backend-ts/verify-all.mjs`。
