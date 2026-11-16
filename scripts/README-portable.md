# AgentTeams 便携版

不需要在新电脑安装 DSH、Node 或项目源码。

## 打包

在项目根目录执行：

```powershell
node scripts/package-portable.mjs --force
```

输出：

```text
dist/AgentTeams-portable/
```

包含：

```text
runtime/                  Electron 运行时
app/electron/             main.js / preload.js / ui
app/backend-ts/           TypeScript 后端
app/vendor/deepseek-harness/
app/vendor/node/node.exe
app/Release/data/agentteams.db
start.cmd
```

## 新电脑启动

把整个 `AgentTeams-portable` 目录拷过去，双击：

```text
start.cmd
```

`start.cmd` 会：

- 切到自身目录；
- 清理 `ELECTRON_RUN_AS_NODE`；
- 设置 `AGENTTEAMS_RUNTIME_DIR=<便携目录>\runtime-data`；
- 用随包 Electron 启动 `app/electron`；
- 带 `--disable-gpu --disable-software-rasterizer`，避免 Electron 44 在部分 Windows 显卡驱动上启动即 `0xc0000005` 崩溃。

## 验证输入

```powershell
node scripts/package-portable.mjs --dry-run
```

检查 Electron runtime、main/preload、ui、backend-ts、DSH vendor、Node、seed DB 是否齐全。

## 注意

- 首次启动会使用 `app/Release/data/agentteams.db` 作为可写数据库；
- 会话/沙箱数据在 `runtime-data/`；
- `vendor/deepseek-harness` 约 2.5GB，打包时间取决于磁盘；
- 如果要保留现有数据，先备份 `Release/data/agentteams.db` 再打包。
