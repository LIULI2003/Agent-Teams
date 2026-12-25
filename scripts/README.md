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

正式分发形态是 **Windows 安装程序（NSIS，`AgentTeams-Setup-<版本>.exe`）**：
双击安装 → 选目录 → 装完在开始菜单 / 桌面留快捷方式，自带卸载。zip 仍可打，但不是发布形态。

```powershell
cd electron
npm run pack:dir                         # 先验证 win-unpacked
npm run pack:nsis                        # 正式安装程序（= npm run dist）
npm run pack:lite                        # 精简版安装程序（不带 Java 语言服务，文件名带 -lite）
npm run pack:zip                         # 备用：绿色 zip（不走安装流程）
```

产物默认在 `C:\at-build\out\AgentTeams-Setup-<版本>.exe`（`--lite` 走 `C:\at-build\out-lite\`，
文件名 `AgentTeams-Setup-<版本>-lite.exe`）。可用 `AGENTTEAMS_BUILD_SHORT` / `AGENTTEAMS_BUILD_OUT`
改短路径根和输出目录。

**两种包怎么选**：标准版含 Java 语言服务（jdtls + JDK 21，约 390MB）—— 要在本应用里写 Java
就装标准版；只写 TS / JS / 用 AI 协作，装精简版即可，省 40% 体积。

`scripts/package-portable.mjs`、`sync-portable-ui.mjs` 和 `e2e-portable-ui.mjs`
是旧目录结构的本地排障脚本，不再代表发布产物；不要按它们判断当前安装包是否完整。

## 启动前自检

| 脚本 | 干什么 |
|---|---|
| `check-backend-imports.mjs` | 按模块真实 import 一遍（跳过会启动服务的 `server.ts`），启动前暴露 missing export / 缺依赖 |
| `check-server-boot.mjs` | 真 spawn `server.ts` 并等 `/health`，抓 `node --check` 抓不到的启动期错误 |

这两个是"改完马上跑"的粗筛；完整回归用 `node backend-ts/verify-all.mjs`。
