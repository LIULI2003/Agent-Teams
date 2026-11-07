# Agent Teams

Windows WPF（.NET 8）多 AI 协作群聊桌面应用：把多个 OpenAI 兼容协议的 AI（DeepSeek、OpenAI、豆包、自定义站点等）拉进同一个群，一条消息同时发给所有 AI，各自流式回复。

> 详细设计与路线图见 [DEVELOPMENT.md](../DEVELOPMENT.md)。

## 功能

- **Agent 管理**：名称、Provider、Base URL、模型、API Key、系统提示词、头像、采样参数（temperature / max_tokens / top_p）。切换 Provider 自动带出默认配置。
- **群组管理**：勾选拉人、群共享提示词、**协作模式**（并行独立 / 串行接力互相可见 / 主持人汇总）、**成员静音**开关。
- **群聊**：
  - 并行流式回复，逐 token 实时打字 +「正在输入…」动画，可取消；
  - **@ 定向提问**（@名字 只让该 AI 回答，@所有人 广播）；
  - AI 回复 **Markdown 渲染**（代码块高亮 / 表格 / 列表 / 引用）；
  - 消息悬停操作：**复制 / 删除 / 重新生成**；
  - **图片消息**：附加图片随消息发给视觉模型（气泡内显示缩略图）；
  - 聊天记录**搜索**与 **Markdown 导出**，气泡底部显示时间与 token 用量；
  - 「统计」按钮查看**按 Agent 的 token 用量报表**。
- **数据与安全**：SQLite 本地持久化（WAL，旧库自动迁移）；API Key **DPAPI 加密**存储；数据目录自动降级（%LOCALAPPDATA% → 程序目录 data → %TEMP%）。
- **健壮性**：单实例运行、全局异常捕获 + 日志、启动失败友好提示、后台版本检查（需配置清单地址）。
- **界面**：**白色磨砂玻璃**（微微透明 + 背景模糊，桌面若隐若现；默认浅色，可切深色磨砂）、自定义标题栏（拖动 / 双击最大化 / 最小化 / 关闭）、**系统托盘**（最小化到托盘常驻）。

## 构建与运行

需要 .NET 8 SDK（含 Windows Desktop Runtime）。

```powershell
dotnet build AgentTeams.csproj
dotnet run --project AgentTeams.csproj
```

或直接运行 `bin\Debug\net8.0-windows\AgentTeams.exe`。

## 数据存储

SQLite 数据库 `agentteams.db`，按以下优先级选择第一个可写位置：

1. `%LOCALAPPDATA%\AgentTeams`
2. 程序目录下 `data\`
3. `%TEMP%\AgentTeams`

运行日志：程序目录 `logs\app.log`。

## 使用提示

- 输入框 **Enter** 发送，**Ctrl+Enter** 换行；输入 `@AI名字` 定向提问；「📎 图片」附加图片。
- 生成中可点「取消」，已生成的部分内容会保留。
- 群设置里可选协作模式：串行接力（AI 依次发言、互相可见）或主持人汇总。
- 标题栏 ☀️/🌙 切换主题；最小化按钮进入托盘，双击托盘图标恢复。
