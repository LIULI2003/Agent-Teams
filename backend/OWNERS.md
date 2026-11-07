# backend —— Agent Teams 的 Rust 后端

本目录是 Agent Teams 的后端：一个 Rust 工作区（14 个 crate），包含主服务、引擎、
模型客户端、工具集、渲染、RAG 与遥测。代码在本仓库内，随本项目一起构建与发布。

## 来源与许可
- 源自 claw-code（MIT）。原始许可证：LICENSE；安装包附带 THIRD-PARTY-claw-code-LICENSE.txt。
- MIT 义务：保留原始版权与许可声明。这不改变"代码属于本项目后端"的事实。

## crate 清单（包名已是 agentteams-*；库名保留旧名，use 语句无需改）

| 目录 | 包名 | 我们做了什么 |
|---|---|---|
| at-server | agentteams-server | 本项目写的：HTTP 桥、SQLite、DPAPI、群模式、文件面板、备份、MCP 握手、模块状态 |
| claw-analog | agentteams-engine | 引擎入口；改造：dispatch_tool 外包 hooks（pre/post），原函数改名 _inner |
| rusty-claude-cli | agentteams-cli | 终端 CLI；改造：加 [lib] 暴露 render，并在 render.rs 新增 render_markdown_html |
| runtime | agentteams-runtime | 会话/权限/MCP/对话循环；使用 PermissionMode/Policy/Enforcer + session 持久化 |
| api | agentteams-api | 厂商客户端；按 agent 配置选用 |
| tools | agentteams-tools | 55 个工具；由引擎按需调用 |
| commands | agentteams-commands | 142 条斜杠命令；使用 slash_command_specs / suggest_slash_commands / render_slash_command_help |
| plugins | agentteams-plugins | 插件系统；使用：扫描并解析 .claw-plugin/plugin.json |
| telemetry | agentteams-telemetry | 使用：JsonlTelemetrySink + SessionTracer 写 data\telemetry.jsonl |
| claw-render | agentteams-render | 本项目写的：Markdown→HTML（备用；主路径走 render.rs 的新函数） |
| claw-rag-service | agentteams-rag | 独立进程（47830）；后端通过 HTTP 调用 |
| sdk | agentteams-sdk | 保留未使用：对外 SDK，当前后端不调用 |
| mock-anthropic-service | agentteams-mock | 开发工具；at-server --mock 时用于离线演示 |
| compat-harness | agentteams-compat | 与上游 TS 版对拍用的开发工具，不进入运行时 |

## 模块状态（界面：设置 → 模块状态）
- 会话持久化：data\sessions\*.json（按工作区 + 模型分流）
- 插件：扫描 + manifest 解析
- Telemetry：data\telemetry.jsonl 随对话增长
- Hooks：日志 [hooks-run]，工具调用前后各执行一次
- MCP：mcpTools 真握手（initialize → notifications/initialized → tools/list）
- 斜杠命令：142 条列表 / 建议 / 帮助
- mock：--mock 开关
- sdk：保留未使用

## 构建（本机工具链在仓库根 .run）
    cargo build --release -p agentteams-server   # 后端主服务 → at-server.exe
    cargo build --release -p agentteams-rag      # RAG 服务
    cargo build --release -p agentteams-cli      # 终端入口 claw.exe（可选）

## 约定
- 工作区 lint unsafe_code = forbid；唯一例外是 at-server（DPAPI FFI），其 Cargo.toml 不继承并在代码注明。
- 不改 commands → tools 的依赖方向（方向是 tools → commands）。
- at-server 的 dispatch 外层有 catch_unwind：单条命令 panic 不会拖垮进程。
- 子进程一律 stdin = null：他的引擎在"需要批准"时会读 stdin，继承管道会永久阻塞。
