# Agent Teams

AI 团队协作桌面应用：**Electron 外壳 + TypeScript 后端 + 内置 DSH 引擎**。
一条 AI 通道（DSH）、一个 HTTP 命令入口（`POST /cmd`）、一个测试入口（`backend-ts/verify-all.mjs`）。

## 目录骨架

| 路径 | 作用 |
|---|---|
| `backend-ts/` | 后端：`server.ts` 入口 + `rpc/`（按域拆的 RPC）+ `core/` + `capability/` + `own/`（DSH 适配层）+ `probe/`（排障脚本） |
| `ui-react/` | React 前端（Vite 构建，产物同步到 `electron/ui`） |
| `electron/` | Electron 主进程、preload 桥、同步后的 UI 与构建脚本 |
| `engine/` | 内置 DSH 引擎（vendored，运行时从这里加载） |
| `scripts/` | 启动 / 打包 / 维护脚本，清单见 [scripts/README.md](scripts/README.md) |
| `docs/` | 文档入口：[docs/README.md](docs/README.md) |
| `vendor/` | 第三方资产：`vendor/node/node.exe`（LSP 与打包要用，**别删**）、`vendor/claw-code-source/`（claw-code 上游源码） |
| `Release/` | 运行时数据（SQLite 主库 `Release/data/agentteams.db` 等，不是源码） |
| `screenshots/` | 界面截图 / 验证留档（本地目录，不入库） |
| `安装包/` | 打好的安装包（本地目录，不入库） |

根目录只留一个人人都点的入口，其余脚本都在 `scripts/`。

## 跑起来

```text
双击 启动应用.cmd                  # 正常启动
scripts\dev-hot-reload.cmd         # 前端热部署：改 ui-react/src 自动刷新
scripts\start-admin.cmd            # 以管理员启动（先清理旧进程，避免文件占用）
```

改后端代码要重启 App —— 后端是 App 启动时拉起的子进程。

## 验证

```powershell
node backend-ts/verify-all.mjs --fast   # 快跑，跳过起真后端的慢用例
node backend-ts/verify-all.mjs          # 全量（含起真后端的 e2e）
node backend-ts/verify-all.mjs --list   # 只列不跑
```

## 文档

- 现在什么状态、怎么验证、剩什么 → [docs/HANDOFF.md](docs/HANDOFF.md)
- 代码在哪、进程拓扑、数据表 → [ARCHITECTURE.md](ARCHITECTURE.md)
- 变更历史 → [PROGRESS.md](PROGRESS.md)
- 全部文档索引 → [docs/README.md](docs/README.md)
