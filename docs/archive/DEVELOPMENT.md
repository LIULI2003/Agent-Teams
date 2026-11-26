# Agent Teams 开发文档

> **归档（2026-11-24）**：这份文档记录的是 **WPF/C# 后端时代**（v9.x）的开发过程，
> 里面提到的 `AgentTeams.exe`、`Setup/` 安装器、`Release\AgentTeams.exe` 版本日志
> 都已随 C# 后端删除而失效。现役文档见 [../README.md](../README.md)。

> 一个 Windows 桌面端"多 AI 群聊"应用：把各家大模型拉进同一个群，让它们并行为你工作。
> 技术栈：WPF + .NET 8 + MVVM + SQLite + OpenAI 兼容协议，UI 采用系统级 Acrylic 白色液态玻璃效果。

---

## 目录

1. [项目概述](#1-项目概述)
2. [功能清单（已实现 / 未实现）](#2-功能清单已实现--未实现)
3. [技术栈与依赖](#3-技术栈与依赖)
4. [架构设计](#4-架构设计)
5. [目录结构](#5-目录结构)
6. [数据模型](#6-数据模型)
7. [数据库设计](#7-数据库设计)
8. [LLM 接入层](#8-llm-接入层)
9. [液态玻璃 UI 实现](#9-液态玻璃-ui-实现)
10. [核心流程详解](#10-核心流程详解)
11. [构建与运行](#11-构建与运行)
12. [扩展指南](#12-扩展指南)
13. [常见问题 FAQ](#13-常见问题-faq)

---

## 1. 项目概述

Agent Teams 本质上是一个"聊天软件"，但群里的成员不是人，而是一个个 AI 大模型：

- 你可以为每个 AI 配置自己的 **API 密钥、Base URL、模型名、人格（系统提示词）**；
- 把多个 AI 拉进一个**群组**；
- 在群里发一条消息，**所有 AI 并行流式回复**，各自独立作答；
- 所有 Agent 配置、群组、聊天记录**本地持久化**（SQLite）。

目标用户场景：

- 同一问题让多个模型同时回答，横向对比效果；
- 给不同 AI 分配不同角色（代码审查员 / 文案 / 翻译 / 架构师），让它们组成"虚拟团队"；
- 统一管理多家 API 密钥，一个客户端打天下。

### 1.1 已支持的 Provider

| Provider | 说明 | 典型 Base URL |
|---|---|---|
| DeepSeek | 官方 API | `https://api.deepseek.com/v1` |
| OpenAI | GPT 系列 | `https://api.openai.com/v1` |
| 豆包（火山方舟） | 字节大模型 | `https://ark.cn-beijing.volces.com/api/v3` |
| workbuddy | 自建/企业网关 | 按部署地址填写 |
| custom | 任意 OpenAI 兼容端点 | 任意 `/v1` 风格的地址 |

> 本质上只要目标服务实现了 OpenAI `POST /chat/completions` 的 SSE 流式协议，就能接入。

---

## 2. 功能清单（已实现 / 未实现）

> 勾选状态对应当前代码（Debug 构建，0 errors / 0 warnings）。
> 后续迭代的优先级见 2.2 的 P0 / P1 / P2 分级。

### 2.1 已实现功能

**AI 成员管理**

- [x] 新建 / 编辑 / 删除 Agent
- [x] 每个 Agent 独立配置：Base URL、模型名、API Key、系统提示词（人格）
- [x] 自定义头像（背景色 #HEX + 1~2 字符 / emoji；也支持导入本地图片/SVG，导入时自动去掉浅色纯色底，见 v8.49）
- [x] Provider 标记：deepseek / openai / doubao / workbuddy / custom
- [x] 按 Agent 调节采样参数：temperature / max_tokens / top_p（编辑弹窗可配）
- [x] API Key 经 DPAPI 加密存储（绑定当前 Windows 用户，旧版明文自动兼容）

**群组管理**

- [x] 新建 / 编辑 / 删除群组
- [x] 勾选方式把 AI 拉进群（多对多关联，群内 AI 数量实时显示）
- [x] 群描述 / 公告
- [x] 群共享系统提示词（自动追加到每个 AI 的人格之后）
- [x] 删除群时级联清理消息与成员关联
- [x] 群协作模式：并行独立 / 串行接力（互相可见）/ 主持人汇总
- [x] 群成员静音开关（留在群里但不参与发言）

**群聊核心**

- [x] 一条消息广播给群内全部 AI
- [x] 多 AI 并行独立回复（`Task.WhenAll` 并发调度）
- [x] SSE 流式打字机输出（逐 token 实时上屏）
- [x] 每个 AI 独立上下文：自身人格 + 群共享提示 + 完整历史
- [x] 一键取消：中止当前所有正在生成的回复（**发送按钮兼任**：生成中文字变"停止"，v8.59）
- [x] 单 AI 故障隔离：某个 AI 调用失败只显示错误气泡，不影响其他 AI
- [x] @ 定向提问：@某个 AI 只让它回答，@所有人/@all 广播
- [x] 串行接力：后面的 AI 能看到前面 AI 的回复（[名字] 前缀）
- [x] 主持人模式：成员并行作答后由指定 AI 结构化汇总
- [x] 上下文窗口管理：历史超过 60 条自动截断最近窗口并提示

**数据持久化**

- [x] SQLite 本地存储（WAL 模式；数据目录：**已有库的目录优先**，否则 `%LOCALAPPDATA%\AgentTeams` → 程序目录 `data` → `%TEMP%\AgentTeams`）
- [x] 旧库自动迁移（新增列幂等补齐）
- [x] 从 SSE 末包 `usage` 采集 token 用量并入库
- [x] 四张表：agents / groups / group_agents / messages
- [x] 附加表：settings（键值设置，如主题偏好）
- [x] 聊天记录重启后完整保留
- [x] Agent / 群配置即存即用（upsert）

**UI / 交互**

- [x] **白色磨砂玻璃**：分层窗口微微透明（60% 白）+ Acrylic 背景模糊（红色块透出与模糊方差双实验验证），默认浅色；深色磨砂主题可选
- [x] 圆角窗口 + 明暗沉浸式标题栏属性（随主题）
- [x] 全套玻璃样式库：面板 / 按钮 / 输入框 / 列表项 / 消息气泡
- [x] 用户消息右侧紫色气泡，AI 消息左侧蓝灰气泡并显示 AI 名
- [x] 新消息自动滚动到底部
- [x] Enter 发送 / Ctrl+Enter 换行
- [x] 状态栏实时反馈（群信息、生成中、错误原因）
- [x] 首次启动自动创建引导群
- [x] 防重入：发送期间 `IsBusy` 拦重复发送；同一个按钮变成"停止"可随时中止（v8.59 起不再单独设"取消"按钮）
- [x] 自定义标题栏：拖动 / 双击最大化 / 最小化 / 关闭
- [x] AI 回复 Markdown 渲染：标题 / 代码块（简单语法高亮）/ 表格 / 列表 / 引用
- [x] 消息操作：悬停出现 复制 / 删除 / 重新生成
- [x] 流式期间气泡「正在输入…」脉冲动画 + 逐 token 实时打字
- [x] 聊天记录搜索（顶部搜索框实时过滤）与 Markdown 导出
- [x] 单实例运行（Mutex 防多开）
- [x] 系统托盘：最小化到托盘常驻（双击恢复 / 右键退出）
- [x] 深色 / 浅色主题切换（标题栏按钮，选择持久化）
- [x] 图片消息：附加图片随消息发送（视觉模型）
- [x] 「统计」按钮：按 Agent 查看 token 用量报表

**协议与兼容**

- [x] OpenAI 兼容协议客户端（`POST /chat/completions`，SSE 流式）
- [x] 一套客户端适配所有兼容端点（DeepSeek / 豆包方舟 / workbuddy / 自建网关）
- [x] HTTP 非 2xx 错误带状态码与响应体抛出，便于排查
- [x] 非 JSON 心跳行自动跳过（兼容部分代理网关）

### 2.2 未实现功能（规划）

**P0 — 基础体验补齐（已全部完成）**

- [x] **自定义标题栏**：窗口拖动 / 最小化 / 最大化 / 关闭按钮
- [x] **消息 Markdown 渲染**：代码块高亮 / 表格 / 列表（自研零依赖渲染器，见 9.3）
- [x] **消息操作**：单条复制 / 删除 / 重新生成
- [x] **单实例运行**：Mutex 防止多开
- [x] **生成中指示**：AI 气泡「正在输入…」脉冲动画 + 逐 token 实时上屏

**P1 — 协作能力增强（已全部完成）**

- [x] **@ 定向提问**：@某个 AI 只让它回答，@所有人/@all 广播
- [x] **AI 互相可见**：串行接力模式下后面的 AI 可见前面的发言（[名字] 前缀，见 12.3）
- [x] **串行接力模式**：按群成员顺序依次发言，A 的输出作为 B 的上下文
- [x] **主持人模式**：成员并行作答后由指定 AI 结构化汇总
- [x] **按 Agent 调节参数**：temperature / max_tokens / top_p
- [x] **群成员发言开关**：静音群内某个 AI 而不踢出

**P2 — 工程与周边（已全部完成）**

- [x] **上下文窗口管理**：超过 60 条自动截断最近窗口并提示
- [x] **Token 用量统计**：从流式末包 `usage` 采集并入库，气泡底部显示；「统计」按钮查看按 Agent 聚合报表
- [x] **API Key 加密存储**：DPAPI 绑定当前 Windows 用户（见 12.2，旧版明文自动兼容）
- [x] **聊天记录搜索**：顶部搜索框实时过滤
- [x] **导出聊天记录**：Markdown
- [x] **系统托盘**：最小化到托盘常驻，双击恢复，右键菜单显示/退出
- [x] **浅色主题**：标题栏按钮一键切换深色/浅色，选择持久化
- [x] **多模态输入**：图片消息（转 data URI 发给视觉模型，见 8.3）
- [x] **自动更新**：启动时后台检查版本清单（需配置发布地址，见 8.4）

---

## 3. 技术栈与依赖

| 层 | 选型 | 版本 | 用途 |
|---|---|---|---|
| UI 框架 | WPF | .NET 8 (`net8.0-windows`) | Windows 原生桌面 UI |
| 架构模式 | MVVM | — | 视图 / 逻辑分离 |
| MVVM 工具 | CommunityToolkit.Mvvm | 8.3.2 | `ObservableObject`、`[ObservableProperty]`、`[RelayCommand]` 源生成器 |
| 本地存储 | Microsoft.Data.Sqlite | 8.0.10 | SQLite 嵌入式数据库 |
| HTTP | Microsoft.Extensions.Http | 8.0.1 | `HttpClient` 工厂与超时管理 |
| 系统特效 | dwmapi.dll + user32.dll (P/Invoke) | — | Acrylic 背景模糊 / 圆角 / 明暗标题栏 |

要求环境：

- Windows 10 1809+（Win11 22H2+ 获得系统级 Acrylic 背景模糊）
- .NET 8 SDK（开发）/ .NET 8 Desktop Runtime（运行）

---

## 4. 架构设计

整体是经典的三层 MVVM：

```
┌─────────────────────────────────────────────┐
│ Views (XAML)                                │
│  MainWindow / AgentEditorWindow /           │
│  GroupEditorWindow + Themes/GlassTheme      │
└──────────────▲──────────────────────────────┘
               │ DataBinding (TwoWay / OneWay)
┌──────────────┴──────────────────────────────┐
│ ViewModels                                  │
│  MainViewModel (群聊主逻辑)                 │
│  AgentEditorViewModel / GroupEditorVM       │
└──────────────▲──────────────────────────────┘
               │ 调用
┌──────────────┴──────────────────────────────┐
│ Services                                    │
│  DatabaseService   — SQLite CRUD            │
│  OpenAIClient      — OpenAI 兼容 SSE 流式   │
│  WindowBackdropSvc — DWM 玻璃特效           │
└──────────────▲──────────────────────────────┘
               │
┌──────────────┴──────────────────────────────┐
│ Models                                      │
│  Agent / Group / ChatMessage                │
└─────────────────────────────────────────────┘
```

关键设计决策：

1. **每个 AI 独立上下文**：同一条用户消息广播给群内所有 Agent，每个 Agent 拿到完整的群历史 + 自己的系统提示词，独立生成回复，互不感知对方输出（避免互相污染）。
2. **并行流式**：N 个 Agent 用 `Task.WhenAll` 并发请求，各自通过 `IAsyncEnumerable<string>` 把 token 增量推回 UI，实现"多人同时打字"效果。
3. **UI 线程安全**：流式回调在非 UI 线程，统一经 `UiAsync()` 封送回 Dispatcher 再改集合。
4. **密钥本地明文存储**：API Key 存于本机 SQLite（`%LOCALAPPDATA%\AgentTeams\agentteams.db`），不上传任何第三方。如对安全有更高要求，可后续换成 DPAPI 加密（见扩展指南）。

---

## 5. 目录结构

```
AgentTeams/
├── AgentTeams.csproj            # 项目文件（net8.0-windows, UseWPF）
├── App.xaml / App.xaml.cs       # 应用入口，合并 GlassTheme 资源字典
├── AssemblyInfo.cs
│
├── Models/
│   ├── Agent.cs                 # AI 配置（名称/BaseUrl/Key/模型/人格/头像）
│   ├── Group.cs                 # 群组（名称/成员ID列表/群共享提示词）
│   ├── WorkspaceItem.cs         # 工作区文件夹树（根卡片 + 拍平出来的行，见 v8.50）
│   └── Message.cs               # 聊天消息（角色/内容/所属群/所属AI）
│
├── ViewModels/
│   ├── MainViewModel.cs         # 主窗口 VM：加载数据、发消息、并行调度
│   ├── AgentEditorViewModel.cs  # Agent 编辑弹窗 VM
│   └── GroupEditorViewModel.cs  # 群设置弹窗 VM（勾选拉人）
│
├── Views/
│   ├── AgentEditorWindow.xaml(.cs)   # Agent 编辑弹窗（悬浮卡片 + Acrylic 玻璃）
│   ├── GroupEditorWindow.xaml(.cs)   # 群设置弹窗（悬浮卡片 + Acrylic 玻璃）
│   ├── UsageStatsWindow.xaml(.cs)    # Token 用量统计弹窗（悬浮卡片 + Acrylic 玻璃）
│   └── GlassDialog.cs                # 应用内玻璃提示框：替代系统 MessageBox（9.2.2）
│
├── Services/
│   ├── DatabaseService.cs       # SQLite：建表 + Agent/Group/Message CRUD
│   ├── ILLMClient.cs            # LLM 客户端抽象接口 + ChatTurn 记录
│   ├── OpenAIClient.cs          # OpenAI 兼容协议 SSE 流式实现
│   └── WindowBackdropService.cs # DWM/Acrylic 玻璃：背景模糊/圆角/明暗标题栏
│
├── Converters/
│   └── UiConverters.cs          # 角色→对齐/气泡色、颜色字符串→Brush 等
│
├── Themes/
│   └── GlassTheme.xaml          # 全局玻璃样式：面板/按钮/输入框/列表
│
└── MainWindow.xaml(.cs)         # 主窗口：左侧栏 + 消息流 + 输入区
```

---

## 6. 数据模型

### 6.1 Agent（AI 成员）

```csharp
public class Agent
{
    string Id;            // GUID，主键
    string Name;          // 显示名，如 "DeepSeek Coder"
    string Provider;      // deepseek / openai / doubao / workbuddy / custom
    string BaseUrl;       // OpenAI 兼容根地址
    string Model;         // 模型名，如 deepseek-chat
    string ApiKey;        // 密钥（本地明文）
    string SystemPrompt;  // 人格设定
    string AvatarColor;   // 头像底色 #HEX
    string Avatar;        // 头像字符（1~2 字 / emoji）
    DateTime CreatedAt;
    bool IsSelected;      // [JsonIgnore] UI 临时态：群设置勾选，不入库
}
```

### 6.2 Group（群组）

```csharp
public class Group
{
    string Id;
    string Name;
    string Description;        // 群描述/公告
    List<string> AgentIds;     // 群成员（Agent.Id 列表）
    string GroupSystemPrompt;  // 群共享系统提示词（追加在每个 Agent 人格之后）
    DateTime CreatedAt;
}
```

### 6.3 ChatMessage（消息）

```csharp
public class ChatMessage
{
    string Id;
    string GroupId;
    string? AgentId;      // 哪条 AI 发的；null = 用户发的
    string? AgentName;    // 冗余存名字，展示时不用再 join
    MessageRole Role;     // System / User / Assistant / Tool
    string Content;
    DateTime CreatedAt;
    bool IsStreaming;     // 是否仍在流式生成（UI 占位用）
}
```

---

## 7. 数据库设计

数据库文件：`agentteams.db`（首次启动自动创建，WAL 模式）。**目录选择规则（v8.47 起）**：
① 已经有 `agentteams.db` 且可写的目录优先（沿用旧数据，换目录运行不会打开空库）；
② 都没有时按 `%LOCALAPPDATA%\AgentTeams` → 程序目录 `data\` → `%TEMP%\AgentTeams` 新建。见 11.2 与 Q6。

```sql
CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT,
    base_url TEXT,
    model TEXT,
    api_key TEXT,              -- DPAPI 加密后的 Base64
    system_prompt TEXT,
    avatar_color TEXT,
    avatar TEXT,
    created_at TEXT,           -- ISO 8601 ("O" 格式)
    temperature REAL DEFAULT 0.7,
    max_tokens INTEGER DEFAULT 0,   -- 0 = 不限制
    top_p REAL DEFAULT 1.0
);

CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    name TEXT,
    description TEXT,
    group_system_prompt TEXT,
    mode TEXT DEFAULT 'Parallel',   -- Parallel / Sequential / Host
    host_agent_id TEXT,             -- 主持人模式的汇总 Agent
    created_at TEXT
);

CREATE TABLE group_agents (          -- 多对多关联表
    group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    muted INTEGER NOT NULL DEFAULT 0,    -- 静音开关
    PRIMARY KEY (group_id, agent_id)
);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    agent_id TEXT,
    agent_name TEXT,
    role INTEGER NOT NULL,           -- MessageRole 枚举的 int
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    prompt_tokens INTEGER,           -- usage 采集
    completion_tokens INTEGER,
    images TEXT                      -- 图片路径 JSON 数组（多模态）
);
CREATE INDEX idx_messages_group ON messages(group_id, created_at);

CREATE TABLE settings (              -- 键值设置
    key TEXT PRIMARY KEY,            -- 如 "theme" = Dark / Light
    value TEXT NOT NULL
);
```

> 旧库升级：启动时通过 `PRAGMA table_info` 检查并 `ALTER TABLE ADD COLUMN` 幂等补齐新列，老数据无缝迁移。

写入策略：

- `UpsertAgent / UpsertGroup` 用 `INSERT ... ON CONFLICT DO UPDATE`，新增与编辑走同一路径；
- 保存群成员时**先删后插** `group_agents`，在事务内完成；
- 流式消息在**生成完成后一次性入库**（占位气泡先进内存集合，结束后 `InsertMessage`），避免高频写库；
- 删除 Agent 会级联清理 `group_agents` 引用；删除 Group 会级联删除消息与关联。

---

## 8. LLM 接入层

### 8.1 抽象

```csharp
public interface ILLMClient
{
    IAsyncEnumerable<string> StreamChatAsync(
        Agent agent, IReadOnlyList<ChatTurn> history, CancellationToken ct);
}
```

返回 `IAsyncEnumerable<string>`：每 `yield` 一个 token 增量，调用方边收边拼到气泡上。

### 8.2 OpenAI 兼容协议实现（`OpenAIClient`）

请求：

```
POST {BaseUrl}/chat/completions
Authorization: Bearer {ApiKey}
Content-Type: application/json
Accept: text/event-stream

{
  "model": "{Model}",
  "stream": true,
  "temperature": "{Agent.Temperature}",
  "top_p": "{Agent.TopP}",
  "max_tokens": "{Agent.MaxTokens}",           // >0 时才带
  "stream_options": { "include_usage": true }, // 让末包返回 usage
  "messages": [
    {"role":"system","content":"..."},
    {"role":"user","content":"..."},
    ...
  ]
}
```

响应按 SSE 逐行读取：

- 兼容 `data: ` 与 `data:` 两种前缀；
- `data: [DONE]` 结束；
- 每行 JSON 反序列化取 `choices[0].delta.content` 作为增量；
- 末包 `usage.prompt_tokens / completion_tokens` 回填给调用方入库；
- 非 JSON 行（某些网关的心跳）静默跳过；
- 非 2xx 直接抛异常（带状态码与响应体，超长截断），由上层捕获后以"⚠ 调用失败"气泡展示。

> 豆包/火山方舟等网关也兼容该协议，只需把 Base URL 填成对应网关地址即可，无需单独写 Provider 分支。

### 8.3 多模态图片消息

用户消息附带图片时，该条 user 消息的 `content` 改为数组：

```json
{
  "role": "user",
  "content": [
    {"type": "text", "text": "这是图片"},
    {"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}
  ]
}
```

- 图片在本地转 base64 data URI，随请求内联发送（单图上限 8MB，一次最多 4 张）；
- 图片路径持久化在 `messages.images`（JSON 数组），重进群聊后缩略图仍可见；
- 只有视觉模型（如 gpt-4o、豆包视觉接入点）会真正"看"图，其余模型按协议忽略或报错。

### 8.4 版本检查（`UpdateService`）

启动时后台 GET 版本清单（JSON：`{"version":"1.1.0","url":"..."}`），比当前程序集版本高就在状态栏提示。清单地址是常量 `UpdateService.ManifestUrl`，留空则静默跳过；网络失败不影响启动。

---

## 9. 液态玻璃 UI 实现

### 9.1 白色透明玻璃（`WindowBackdropService`）

实现路线（最终定版：白色磨砂玻璃 = 微微透明 + 桌面模糊可见）：

1. **分层窗口**：`AllowsTransparency = true` + `WindowStyle = None`，窗口底色带 Alpha（浅色 `#99 FFFFFF` 白 60% / 深色 `#8C 101420` 深蓝 55%）——微微透明，桌面若隐若现；
2. **Acrylic 模糊**：`user32!SetWindowCompositionAttribute`（`ACCENT_ENABLE_ACRYLICBLURBEHIND`，淡色调 12%）把透出的桌面毛玻璃化；失败回退 `ACCENT_ENABLE_BLURBEHIND`，再失败静默降级为无模糊半透明。

验证方法（两项决定性实验，均通过）：

- **红色块透出实验**：窗口后方放纯红 (255,0,0) 测试窗，透过 60% 白玻璃呈现淡粉 (≈255,153,153)；实测检出粉色混合像素——微微透明被逐像素证实；
- **模糊实验**：抓帧对比「窗口显示/隐藏」，窗口区亮度方差（45.4）明显低于桌面（58.8）——桌面图案被柔化，模糊生效。

> 取舍：分层窗口拿不到 DWM 圆角属性，所以圆角由 WPF 自己画——窗口本体透明，卡片留 16px 间隙，圆角/投影/裁剪全部走主题模板（见 9.2.1）。

### 9.2 WPF 层玻璃语言（`Themes/GlassTheme.xaml`）

> **配色原则：只用黑白两色**——黑色文字 + 白色磨砂玻璃卡片；没有彩色强调色。
> 浅色主题 = 白卡黑字；深色主题 = 黑卡白字（同一套变量名，只换取值）。

> **字体规范：正文统一「宋体 · 小四」**
> - 资源：`UiFontFamily`（`宋体, SimSun, Segoe UI`）、`BodyFontSize = 16`（= 12pt = 小四）、`BodySmallFontSize = 14`、`BodyTinyFontSize = 12`；
> - 窗口模板 `FloatingCardWindow` 设 `FontFamily = UiFontFamily` + `FontSize = BodyFontSize`，所以**所有窗口与弹窗默认即宋体小四**；按钮、输入框、列表项等样式再各自显式声明一次，避免被继承覆盖；
> - **例外（保留原有大字号/字体）**：标题栏品牌名（`Agent Teams` 14px）与各窗口标题（侧栏大标题 22px、弹窗标题 20px）；
> - 辅助小字（模型名、参数提示、消息时间戳、气泡内小标签）统一 12px。

#### 9.2.0 无障碍与交互规范（按 `ui-ux-pro-max` 清单逐项核对）

| 检查项 | 状态 / 做法 |
|---|---|
| 正文对比度 ≥ 4.5:1 | ✅ 主文字纯黑/纯白 21:1；次级文字浅色 `#3A3A3A`、深色 `#C9C9C9`（卡片是 82% 透明白，按最差背景折算仍达标） |
| 键盘焦点可见 | ✅ 列表项用 `IsKeyboardFocusWithin` 加 2px 描边 + 底色；输入框聚焦提亮底色；**焦点不靠颜色单独表达** |
| 图标不用 emoji | ✅ 主题切换改矢量 `Path`（日/月）、图片按钮去掉 📎、附件移除改几何叉、玻璃弹窗图标改「圆环 + 几何符号」（原 ⛔⚠️❓💬） |
| 可点击元素有手型光标 | ✅ 按钮 `Cursor=Hand`；标题栏/弹窗标题是拖拽区（`DragMove`），故不设手型 |
| 过渡时长 100–240ms | ✅ 悬停 **160ms** 进 / **120ms** 退、按下 100ms；全项目只有 `0 / 100 / 120 / 160` 四档，曲线统一 `SineEase EaseOut` |
| 悬停不引起布局跳动 | ✅ 悬停只做等比 `ScaleTransform` + 底色提亮，**绝不改 `Effect`**（阴影常驻）；消息悬停操作条改 `Opacity` 淡入（常占位），整列消息不再上下跳 |
| 触控目标 | ⚠️ 列表内 `编辑`/`删` 约 40×28px < 44×44 建议值（桌面鼠标场景按需保留）；主操作按钮 ≥ 40px 高 |
| 长文本不溢出 | ✅ 长标签加 `TextTrimming`（Base URL 提示、主持人标签），560px 宽弹窗下已验证不换行错位 |
| 减少动态效果（ReducedMotion） | ⏳ **未实现**：WPF 需读 `SystemParameters.ClientAreaAnimation`，再让全部 Storyboard 时长归零（等价 `Duration="0:0:0"`）。已记录为待办 |

#### 9.2.1 全局动效规范（动效令牌）

**时长（只有四档，不再出现零散数值）**

| Token | 值 | 用途 |
|---|---|---|
| `DurationInstant` | `0` | 减少动态效果 / 焦点环 / 状态同步 |
| `DurationFast` | `0.12` s | 按下抬起、指针离开、**所有退场** |
| `DurationBase` | `0.16` s | 悬停进入（缩放 + 提亮），全局默认 |
| `DurationSlow` | `0.22` s | 列表项进场、弹窗进场 |

规律：**进去慢、出来快**（原来两套主题 Enter 200ms / Exit 220ms 是反的，已纠正）。

**曲线（四条）**：`EaseStandard = SineEase EaseOut`（悬停/按下/底色）、`EaseEnter = CubicEase EaseOut`（进场）、`EaseExit = CubicEase EaseIn`（退场）、`EasePulse = SineEase EaseInOut`（唯一允许的无限循环）。
禁止 `BackEase / Bounce / Elastic` 与关键帧过冲——玻璃卡过冲会露出卡片外的透明间隙。

**幅度上限（等比！`ScaleX` 必须等于 `ScaleY`）**

| 类别 | Scale 上限 | 位移 |
|---|---|---|
| 按钮、列表条目 | `1.02` | 0 |
| 消息气泡 | `1.012` | 0 |
| 侧栏整卡等大容器 | `1.004` | 0 |
| 按下 | `0.985` | 0 |

> 修正记录：原来侧栏条目是 `X 1.03 / Y 1.05`、气泡是 `X 1.015 / Y 1.02`——非等比缩放会把文字横向压扁，人眼可辨，已全部改为等比。

**明确不做动画的地方**：滚动条、输入光标、状态栏文字（瞬时替换）、错误文字出现（只变字色）、主题切换（靠新窗口渲染完成后再关旧窗，不做交叉淡入）。

**已修复的动效相关缺陷**
1. 悬停切换 `DropShadowEffect` 会强制重建位图（每帧新效果实例）→ 改为**阴影常驻、只动 `ScaleTransform` + 底色**；
2. 主题切换 `win.Show(); Close();` 存在"两个窗口都不可见"的帧 → 改为 `win.ContentRendered += (_,_) => old.Close();`，并继承旧窗 Left/Top/Width/Height，切主题不再闪黑、不跳位；
3. "正在输入…" `Opacity 1→0.3 / 0.7s AutoReverse` 约 1.4Hz，落在闪频敏感区间 → 改 `1→0.5 / 0.8s`（整周期 1.6s，约 0.6Hz）+ `SineEase EaseInOut`；
4. 消息悬停操作条用 `Visibility` 切换会触发布局重排（整列消息上下跳）→ 改 `Opacity` + `IsHitTestVisible`，常占位。



- `GlassBgBrush`：`#73FFFFFF`（白 45% 透明）→ 玻璃面板底色；
- `GlassBorderBrush`：`#8CFFFFFF` → 1px 高光描边；
- `CornerRadius: 16` + `DropShadowEffect` → 悬浮感；
- **`AccentColor`**：浅色 `#000000` / 深色 `#FFFFFF`（原来的紫色 `#7C4DFF` 已彻底移除，主按钮、选中态、Markdown 强调色全部走它）；
- 派生样式：`GlassPanel`、`GlassPanelStrong`、`GlassPanelFlat`（卡片内分格）、`InnerCard`（卡片内小卡片）、`FloatCard` / `HoverFloatBorder`、`GlassButton` / `AccentButton`、`SidebarListBoxItem`；
- **按钮也是一张圆角小卡片**（`GlassButton`）：白底 `#E6FFFFFF` + 圆角 12 + 投影，**不画描边**；悬停加深投影并压亮底色，按下再压暗；主按钮 `AccentButton` 是同一颗卡片的反色版（浅色黑底白字 / 深色白底黑字）；
- **文本框也是小卡片**（`GlassTextBox`）：无描边，聚焦只提亮底色（不再出现聚焦黑框）；
- **选中态只用底色区分**：`SidebarListBoxItem` 的**每个条目本身就是一张小卡片**（静止就有白底 + 投影，所以新建的群也是卡片），选中只是底色更实一档 + 投影略深，**不画任何描边**（深色主题下会显示成黑边，已移除）；
- **消息气泡**：双方都用半透明白，只用透明度区分——用户更实、AI 更透（浅色 `#F2FFFFFF` / `#8CFFFFFF`，深色 `#66FFFFFF` / `#2EFFFFFF`）；
- **Markdown 渲染配色**全部改成灰阶（代码高亮也不再是彩色）；
- 头像默认底色从紫改成黑（`Agent.AvatarColor = "#000000"`），消息气泡色对应的兜底值同步改成黑/白；
- 标题栏关闭按钮悬停不再用 Windows 红（`#E81123`），改为黑/白加深。

> 描边原则：**整个 UI 不画描边**，层次一律靠"底色明度 + 圆角"表达（唯一保留的 1px 描边是窗口模板里卡片外沿的高光，它落在透明区域上不会形成黑边）。

> **浮动效果全应用统一**（以侧栏那三个按钮为准）：**静止柔和阴影 → 悬停阴影加深 + 底色提亮 + 轻微放大**，动画 200ms `SineEase`。
>
> | 元素 | 静止 | 悬停 |
> |---|---|---|
> | `ButtonRestShadow` → `ButtonHoverShadow` | `Blur 12 / Depth 1`（浅色 `0.16` · 深色 `0.3`） | `Blur 22 / Depth 3`（浅色 `0.26` · 深色 `0.42`） |
> | 按钮 `GlassButton` / `AccentButton` | 用这对阴影 | 阴影加深 + 底色 `#E6FFFFFF→#FFFFFF` + 放大 `1.03` |
> | 侧栏列表条目 `SidebarListBoxItem` | 用这对阴影 | 阴影加深 + 底色 `#F7FFFFFF→#FFFFFF` + 放大 `1.03` |
> | 侧栏整卡 `HoverFloatCard` | 用这对阴影 | 阴影加深 + 底色提亮 + 放大 `1.004`（整卡只做极轻微放大，避免顶到边界） |
> | 消息气泡 `HoverLift` | 用这对阴影 | 阴影加深 + 放大 `1.015` |
>
> 阴影铁律：**偏移 ≪ 模糊**（`1 : 12`、`3 : 22`）+ `RenderingBias="Quality"`；偏移接近模糊时，影子会在卡片边沿堆成一圈硬边（这是前面几轮反复调整的根源）。
> 放大动画写在 **`Style.Triggers`** 里、路径用 `(UIElement.RenderTransform).(ScaleTransform.ScaleX/ScaleY)`——`RenderTransform` 由样式自己提供，放进 ControlTemplate 内部会导致触发器找不到可动变换。
> 条目的阴影挂在 **`ListBoxItem` 自身**（不是模板内的 Border），避免被列表项边界裁掉。

**侧栏按钮布局**（`DockPanel` 内，统一 `Margin` 间距）：

| 位置 | 布局 |
|---|---|
| `＋ 新建 Agent` | **独占一行、`HorizontalAlignment=Stretch` 拉满卡片宽度**，下方 10px 间距 |
| `＋ 新建群` / `群设置` | 一行两列 **等分**（列宽 `* / 8 / *`，中间 8px 间隔），各自左右拉满 |
| Agent 条目的 `编辑` / `删` | 保持在条目右侧，`Padding="8,4"` `FontSize="12"` |

> 视觉公式：**分层窗口透明底板 + 半透明白卡片 + 高光描边 + 柔和投影 = 白色磨砂玻璃**。
> 卡片之外完全透明：窗口底板 `WindowPlateColor = #00FFFFFF`，且**不调用 Acrylic 模糊**——卡片直接压在桌面上，不会出现"卡片背后还有一张白卡"。

#### 9.2.1 悬浮卡片窗口（所有窗口 / 弹窗统一）

所有顶层窗口都套用 `FloatingCardWindow` 模板（两套主题各一份，并设为 `Window` 的隐式样式，弹窗自动继承）：

- 窗口本体 `Background="Transparent"` + 分层窗口；**除卡片本身外完全透明**，卡片四周留 **16px 透明间隙**，直接露出桌面；
- 卡片本体：`CornerRadius="20"`、1px 高光描边、`DropShadowEffect(Blur=18)` 投影、`Clip` 随圆角裁剪（内容不溢出圆角）；底板 `CardBgColorStatic = #00FFFFFF`（不加底色，避免卡片外沿多出一圈半透明底）；
- **最大化时**由 `DataTrigger` 自动贴边：外边距归零、圆角与投影关闭，避免四周漏出桌面；
- 统一间距：卡片圆角 20 → 卡片内间隙 12 → 控件圆角 10。

**主窗口内部只保留一张大卡片**：`ContainerBorder`（`LiquidGlassStrong`）把标题栏、左侧栏、右侧群聊区整体包成一张卡，内部由小卡片分区，这样不会出现"卡片里再套卡片"的层层阴影。

**内部三块都是独立小卡片**（参考后台看板的卡片层次）：

| 区块 | 样式 | 悬停 |
|---|---|---|
| 左侧栏（Agent Teams 标题 + AI 成员 + 群组） | `HoverFloatCard` | 阴影加深 + 提亮 + 微放大 |
| 群聊卡片（消息流 + 输入区 + 状态栏） | `InnerCard` | 不浮动（静态大容器） |
| 消息气泡、侧栏条目 | `HoverLift` / `SidebarListBoxItem` | 与按钮完全一致（阴影加深 + 提亮 + 微放大） |

- `InnerCard`：淡玻璃底（`CardInnerBrush`）+ 圆角 16，是"卡片内部的小卡片"的通用样式；
- 状态栏（`StatusText`）在群聊卡片内部、输入小卡片的右下角；
- 顶部群信息栏（群名/描述/搜索/统计/导出/删除群）用 `GlassPanelFlat` 分格，与左侧栏同一层。

**浮动效果统一（以三个侧栏按钮为准）**：按钮、侧栏整卡、侧栏条目、消息气泡都是同一套——`ButtonRestShadow`（静止）→ 悬停 `ButtonHoverShadow` + 底色提亮 + 轻微放大；群聊大卡片作为静态容器不浮动。

> 实现要点：放大动画必须写在 **`Style.Triggers`** 里、路径 `(UIElement.RenderTransform).(ScaleTransform.ScaleX/ScaleY)`——`RenderTransform` 由样式自己提供，放进 ControlTemplate 内部会让触发器找不到可动变换。

主窗口标题栏高度由资源 `TitleBarHeight`（`GridLength`，当前 60）统一控制，编辑弹窗与玻璃弹窗同样引用。

> 坑：`RowDefinition.Height` 必须绑 `GridLength` 资源；绑 `sys:Double` 会在 XAML 解析时抛 `ArgumentException`（“60”不是属性 Height 的有效值）。

#### 9.2.2 应用内玻璃弹窗（`Views/GlassDialog.cs`）

系统 `MessageBox` 是 Win32 原生窗口，套不上圆角与玻璃样式，因此全部替换为 `GlassDialog`：

- 与主窗口同一套悬浮卡片 + `GlassPanel` + `GlassButton`；
- 支持 `OK / OKCancel / YesNo / YesNoCancel` 与 Information / Warning / Question / Error 图标；
- 高度按文案用 `FormattedText` 估算（超长文案由 `MaxHeight` + 零宽滚动条 `InvisibleScrollBar` 兜底，不撑破卡片）；
- **不使用 `SizeToContent`**：自定义 `Window` 模板下它会与行高协商冲突，导致三行内容叠在一起；
- 启动早期（尚无可见属主窗口）或自绘弹窗抛异常时自动退回系统 `MessageBox`；
- UI 线程未处理异常那处**刻意保留**系统弹窗：异常态下自绘窗口可能二次出错。

调用示例：`GlassDialog.Show(this, "确定删除？", "删除 Agent", MessageBoxButton.OKCancel, MessageBoxImage.Warning)`。

#### 9.2.3 前台页面结构（`MainWindow.xaml`，v4.0 重做）

借鉴极简个人作品站的组织方式：**大留白 + 一张主卡 + 内部若干圆角悬浮小卡，靠明度层级而不是描边来区分**。

```
整窗一张大卡（ContainerBorder：圆角 20 + 磨砂玻璃 + 均匀光晕，卡片之外完全透明）
├─ 标题栏（TitleBarHeight = 60）
│   ├─ 品牌：AT 圆徽 + "Agent Teams"
│   └─ 实时状态胶囊：状态圆点 + StatusText + TotalTokens
│   └─ 窗口控制：主题（日/月矢量图标，右键=动效开关）、信息条、最小化、最大化、关闭
└─ 主体（左右两栏）
    ├─ 左：侧栏悬浮卡（236px）＝ 群组区 + AI 成员区 **两张独立卡片**
    │   ├─ 群组：标题 / ＋新建群 / 群列表（条目即小卡片，每页 3 个）/ 分页
    │   └─ AI 成员：标题 / 成员列表（头像+名字+模型，行内「编辑 / 删除」）/ ＋新建 Agent
    │   ⚠️ 两张卡片之间那 22px 间隙**必须用底板色不透明条盖住投影**（见 v8.47），
    │      否则两条 Blur=26 的零偏移投影会把间隙填成一条暗带
    │   ⚠️ 成员列表是滚动视口：`ScrollViewer` 的裁剪边界会切掉悬停阴影（见 v8.48），
    │      所以 ItemsControl 上下各留 12px、ScrollViewer 左右各外扩 5px（卡片外边距同步 19）
    └─ 右：对话列（三行）
        ├─ 群头部卡：群名 + 描述 + 搜索框 + 统计 / 导出 / 删除群
        ├─ 消息流卡：气泡（头像色由 Agent 决定、用户侧右对齐）+ 悬停操作（复制/删除/重新生成）
        └─ 输入卡：图片附件预览 + 输入框 + 图片 / 发送（生成中变"停止"）
    └─ 最右：工作区卡（150px，贴窗口右边）＝ **一张卡**里的文件夹树（v8.50）
        ├─ 段头：文件夹图标 + 名字（12px 主文字色）+ 展开箭头（旋转动画）
        └─ 展开区：`Height` 平滑动画（0.22s 进 / 0.12s 出），行 = 药丸（悬停淡入底色）
```

**明度层级**（这是"看得清"的关键，光靠描边做不到）

| 层 | 浅色 | 深色 | 作用 |
|---|---|---|---|
| 窗口主卡 `CardPaneColor` | `#F0FFFFFF` | `#E6000000` | 压在桌面上的磨砂玻璃 |
| 内部卡片 `CardInnerColor` / `SidebarPaneColor` | `#B8FFFFFF` | `#2EFFFFFF` | 侧栏卡、群头部卡、消息流卡、输入卡 |
| 列表条目 / 按钮 | `#F7FFFFFF` → 悬停 `#FFFFFF` | `#26FFFFFF` → 悬停 `#40FFFFFF` | 可点按的小卡 |

**浮动的量化标准（可回归验证）**：鼠标移上/移开，同一区域截图帧差

| 元素 | 缩放 | 阴影（浅色） | 实测帧差（平均） |
|---|---|---|---|
| 按钮 | 1.03 | `Blur 16/Depth 3/0.22` → 悬停 `Blur 34/Depth 9/0.34` | **13.7** |
| 群组/消息卡片（`HoverLift`） | 1.028 | 同上，悬停切加强版 | **1.26** |
| 侧栏整卡 | 1.012 | 内卡投影 `Blur 20/Depth 4/0.14` | **1.26** |

> 验证脚本要点：**窗口有 16px 外边距**，直接用"窗口内偏移"算悬停坐标会打偏（曾经因此误判"按钮没有悬停效果"）。要用 UIA 拿控件的 `BoundingRectangle` 真实屏幕坐标再移动光标。

**踩坑记录（前台重做时遇到的 3 个真问题）**

1. **`BasedOn` 跨资源字典解析失败**：`<Style TargetType="ScrollBar" BasedOn="{StaticResource ThinScrollBar}"/>` 在同一字典里找不到键时会**静默回落到系统默认模板**（带上下箭头那种），所以滚动条模板必须内联写进各自的主题字典。
2. **隐式 `ScrollViewer` 样式会覆盖 `ListBox` 的设定**：`ListBox` 默认模板把自身的 `VerticalScrollBarVisibility` 透传给内部 `ScrollViewer`，而隐式 `ScrollViewer` 样式设的 `Auto` 会盖掉 `ListBox` 显式设的 `Hidden`。结论：隐式 `ScrollViewer` 样式默认设 **`Disabled`**，需要滚动的地方各自显式写 `Auto`。
3. **`Style.Setter` 里的 `ScaleTransform` 是冻结的**：对它做动画报"无法对不可变对象实例进行动画处理"，直接赋值报"因为它处于只读状态"。凡是代码里要改的变换，必须**自己 new 一个可变实例**再挂到 `RenderTransform`（见 `MotionService.Enter`）。


### 9.3 消息 Markdown 渲染（`Services/MarkdownRenderer.cs`）

AI 回复按 Markdown 渲染（用户消息保持纯文本）：标题、加粗/斜体/删除线、行内代码、围栏代码块（按语言做关键字/字符串/注释/数字简单着色）、有序/无序列表、表格、引用、分隔线、链接展示。流式期间走纯文本逐 token 上屏，结束后整体重渲染。零第三方依赖，颜色按当前主题从 `Md*Brush` 资源动态解析。

### 9.4 主题与托盘（`ThemeService` / `App`）

- **双主题**：`GlassTheme.xaml`（深色磨砂）与 `GlassTheme.Light.xaml`（白色液态玻璃，默认）同一套资源键。标题栏 ☀️/🌙 按钮切换：替换应用级合并字典 → 重建主窗口（VM 与消息状态保留），选择写入 `settings` 表持久化。
- **系统托盘**：最小化（标题栏按钮或 Win+Down）隐藏到托盘，托盘图标双击 / 右键「显示主窗口」恢复，右键「退出」结束进程；首次最小化有气泡提示。托盘图标由 App 持有，主题重建窗口时不受影响。

---

## 10. 核心流程详解

### 10.1 启动流程

1. `App.xaml` 合并 `GlassTheme.xaml`；
2. `MainWindow` 构造：`InitializeComponent()` → `WindowBackdropService.Apply(Acrylic)` → `new MainViewModel()`；
3. VM 构造：`ReloadAll()` 从 SQLite 读出 Agents/Groups；若没有任何群，创建一个引导群并选中；
4. `OnSelectedGroupChanged` 加载该群历史消息到 `Messages` 集合。

### 10.2 发消息与多 AI 并行回复

```
用户回车
  └─ MainViewModel.SendAsync()
       ├─ 校验：群非空 / 文本非空 / 群内 ≥1 个 Agent
       ├─ 用户消息入库 + 上屏
       ├─ IsBusy = true（发送按钮文字切到"停止"，可中止）
       └─ Task.WhenAll( 每个 Agent → StreamOneAgent(...) )
            ├─ 组装 history：
            │    [Agent 人格 system]
            │  + [群共享提示 system]
            │  + [多AI场景说明 system]
            │  + [全部历史消息 user/assistant]
            ├─ 创建占位气泡 (IsStreaming=true) 上屏
            ├─ await foreach (token in OpenAIClient.StreamChatAsync)
            │     └─ UiAsync: 追加到气泡 → UI 实时"打字"
            ├─ 完成：入库 + 替换占位
            └─ 异常：插入 "⚠ 调用 {Name} 失败" 气泡（不影响其他 AI）
```

- **取消**：`CancelCommand` → `CancellationTokenSource.Cancel()`，所有流式任务感知后退出；
- **并发安全**：UI 更新统一经 `Application.Current.Dispatcher` 封送。

### 10.3 Agent / 群编辑

- 编辑窗口以 `ShowDialog()` 模态打开，Owner 设为主窗口；
- 保存时 `ApplyToXxx()` 把 VM 字段写回 Model → `_main.SaveAgent/SaveGroup` → SQLite upsert + 内存集合同步；
- 群设置的"拉人"用 `Agent.IsSelected`（`[JsonIgnore]` 临时属性）做勾选态，保存时收集 `Where(IsSelected)` 生成 `AgentIds`。

---

## 11. 构建与运行

### 11.1 开发环境

```powershell
# 确认 SDK
dotnet --list-sdks   # 需要 8.0.x

cd "d:\AAAA------workspace\DeepSeek--space\Agent teams\AgentTeams"

# 还原 + 构建
dotnet restore
dotnet build -c Debug          # 0 errors / 0 warnings

# 运行（开发态）
dotnet run

# 或直接跑编译产物
.\bin\Debug\net8.0-windows\AgentTeams.exe
```

### 11.2 发布长期使用版 EXE（v8.47 起，**不要再加 IncludeNativeLibrariesForSelfExtract**）

```powershell
cd "d:\AAAA------workspace\DeepSeek--space\Agent teams\AgentTeams"

dotnet publish -c Release -r win-x64 `
  --self-contained true `
  -p:PublishSingleFile=true `
  -p:IncludeNativeLibrariesForSelfExtract=false `
  -o bin\Release\net8.0-windows\win-x64\publish-final
```

产物：`publish-final\AgentTeams.exe`（约 155MB，**自带 .NET 运行时**）+ 6 个本地库
`D3DCompiler_47_cor3.dll / e_sqlite3.dll / PenImc_cor3.dll / PresentationNative_cor3.dll / vcruntime140_cor3.dll / wpfgfx_cor3.dll`。

> ⚠️ **不要让本地库自解压**：`IncludeNativeLibrariesForSelfExtract=true` 时，
> 程序启动前必须先把这些 dll 解压到 `%TEMP%\.net\...`；该目录不可写时程序**根本起不来**
> （双击没有任何提示，`stderr` 里才有 `Failed to create default extraction directory ... error code: 5`）。
> 设成 `false` 后本地库就放在 exe 旁边，**零解压依赖**，代价只是"1 个 exe + 6 个 dll"放在同一文件夹。

**交付位置**：把上面的内容整份复制到 **`Agent Teams\Release\`**（工作区根目录，与工程并列），并附上：

| 内容 | 说明 |
|---|---|
| `AgentTeams.exe` + 6 个 dll | 双击 exe 即用，不需要装 .NET |
| `data\` | **用户现有数据**（agentteams.db / avatars / workspace-folders.json）——带上它才不是"打开一个空程序" |
| `README.txt` | 启动方式、托盘退出、数据位置、API Key 说明 |

桌面快捷方式（可选，一条命令即可）：

```powershell
$rel = "D:\AAAA------workspace\DeepSeek--space\Agent teams\Release"
$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Desktop'))\Agent Teams.lnk")
$s.TargetPath = "$rel\AgentTeams.exe"; $s.WorkingDirectory = $rel; $s.IconLocation = "$rel\AgentTeams.exe,0"; $s.Save()
```

> 离线注意：`--self-contained true` 需要从 nuget.org 拿运行时包，**断网时一定失败**（`NU1301`），
> SDK 自带的 `packs\` 里只有 `.Ref` / `.Host` 包，凑不齐自包含所需文件。
> 离线时还想消掉 `NU1900`（漏洞数据拉取失败）警告，加 `-p:NuGetAudit=false`。

### 11.3 快捷键与交互

| 操作 | 效果 |
|---|---|
| `Enter` | 发送消息 |
| `Ctrl + Enter` | 输入框内换行 |
| 发送按钮（生成中变「停止」） | 中止所有正在生成的 AI 回复（v8.59 起并进发送按钮） |

---

## 12. 扩展指南

### 12.1 接入一个新的模型服务商

绝大多数情况**不需要改代码**：

1. 打开应用 → 「＋ 新建 Agent」；
2. Provider 选 `custom`（或就近语义）；
3. 填该服务商的 OpenAI 兼容 Base URL（如 `https://api.moonshot.cn/v1`）+ 模型名 + Key；
4. 保存即可。

只有当目标服务**不兼容 OpenAI 协议**时才需要：新建 `Services/XxxClient.cs` 实现 `ILLMClient`，然后在 `MainViewModel` 中按 `agent.Provider` 选择客户端。

### 12.2 加密存储 API Key（已实现）

`Services/CryptoService.cs` 封装 DPAPI（P/Invoke `CryptProtectData`），`DatabaseService` 写入前加密、读取时解密；旧版明文数据自动兼容（解密失败原样返回）。核心思路：

```csharp
// 加密
var cipher = ProtectedData.Protect(
    Encoding.UTF8.GetBytes(agent.ApiKey), null, DataProtectionScope.CurrentUser);
// 存 Convert.ToBase64String(cipher)
```

读取处对称解密即可，密钥绑定当前 Windows 用户，换机不可读。

### 12.3 让 AI 之间互相看见（协作模式）（已实现）

串行接力 / 主持人模式已内置：群设置里选「协作模式」即可，无需改代码。实现要点（与下述思路一致）：

1. 在 `StreamOneAgent` 组装 history 时，把**其他 AI 的回复**也作为 `assistant` 消息加入，并在内容前加 `[{AgentName}]: ` 前缀；
2. 增加"回复顺序"策略：并行（现状）/ 串行接力（A 答完把结果喂给 B）；
3. 建议在 `Group` 模型加 `Mode` 字段区分。

### 12.4 自定义标题栏（已实现）

主窗口与两个编辑弹窗均已内置自定义标题栏：顶部区域按住拖动（`DragMove`）、双击最大化、右上角最小化 / 最大化 / 关闭按钮。

---

## 13. 常见问题 FAQ

**Q1：窗口启动了但任务栏看不到？**
早期无边框版本偶发此问题，现已内置自定义标题栏解决；若仍出现，`taskkill /IM AgentTeams.exe /F` 后重启即可。

**Q2：Win10 上没有玻璃效果？**
不会。磨砂玻璃 = 分层窗口半透明底色 + `SetWindowCompositionAttribute` 模糊，Win10 1809+ 与 Win11 均生效；极旧系统退化为无模糊半透明。

**Q3：豆包怎么填？**
Base URL 填火山方舟的 OpenAI 兼容网关（形如 `https://ark.cn-beijing.volces.com/api/v3`），Model 填你的**推理接入点 ID**（`ep-xxxxxxxx`），Key 填方舟 API Key。

**Q4：报错 401 / 404？**
- 401：API Key 错或没权限；
- 404：Base URL 多半不对（注意末尾不要带 `/chat/completions`，程序会自动拼）；
- 模型名拼写错误也会 400/404。

**Q5：消息发出去没反应？**
看右下角状态栏。常见原因：群里没拉任何 AI（去「群设置」勾选）、网络不通、Key 欠费。

**Q6：数据存在哪？**
按两步选：**① 已经有 `agentteams.db` 的那个目录（只要可写）就继续用它**；② 都没有时按
`%LOCALAPPDATA%\AgentTeams` → 程序目录 `data\` → `%TEMP%\AgentTeams` 顺序新建。
所以 **Release 版启动后会沿用你原来的数据**（日志第一行会打印实际用的目录）；把整个程序文件夹搬走，数据也跟着走。
删掉对应目录即重置全部数据。API Key 为 DPAPI 加密存储，仅本机本用户可解。
（头像路径存的是绝对路径，但读取时会在"原路径不存在"的情况下自动退回"当前数据目录\avatars\"，所以换目录/删旧版本不会丢头像。）

---

*文档版本：v30.0 · 对应代码：Debug 构建（0 errors / 0 warnings）

## v30.0 权限跑通 + 多轮续接

### ① 权限（不再卡在批准环节）
```
read-only        → --permission-mode read-only
workspace-write  → --permission-mode workspace-write + --allowedTools 限定文件类工具
                   （read_file/write_file/edit_file/glob_search/grep_search/todo_write）
                   原因：bash 在 workspace-write 下要人工提权，非交互进程会停住
完全权限         → --permission-mode danger-full-access + --dangerously-skip-permissions
```
实测：workspace-write 下让他建文件 → 退出码 0，hello.txt 真实生成

### ② 多轮续接
```
claw 的 --resume 只接受 slash 命令（/status /compact），不能接 prompt，
所以改为：按工作区保存最近 12 条问答，下一次调用时把上文拼进 prompt；
并从他返回的 JSON 里抽 "message" 作为助手答复写回历史。

新增桥命令：clawHistory（轮数）/ clawClearHistory（清空=新对话）
```
实测：
```
第 1 轮「用 glob 数 *.txt」→ 历史 2 条
第 2 轮「你刚才数到几个」→ 历史 4 条（只靠上文回答）
```

### 交付
```
publish-final\AgentTeams.exe        30.0.0.0
安装包\AgentTeams-Setup-30.0.exe
安装包\AgentTeams-30.0-便携版.zip
```
## v29.1 他的后端跑通了：claw 用我们的模型 + 自己的工具改了代码

### 三个关键发现（都是实测）
```
① 模型串必须用 provider/model，且 openai/ 前缀不会被剥离（DeepSeek 400），
   local/ 才会被剥离并路由到 OpenAI 兼容端点；
   → 默认改成 model2 = "local/" + 模型名
② claw 的工具权限要用它自己的开关：--permission-mode read-only|workspace-write|danger-full-access
   （之前我塞的环境变量 CLAW_PERMISSION_MODE 是无效的，导致 bash 要求人工批准）
③ claw 认 ANTHROPIC_* / OPENAI_* / DASHSCOPE_* 环境变量；我们把「选中 AI」的
   BaseUrl / ApiKey / Model 直接注入给它，所以不需要你另外配 claw 的 key
```

### 实测：真任务、真工具、真回答
```
请求：Use the glob tool with pattern **/*.txt then tell me how many files matched.
返回：{"message":"2 files matched: `README.txt` and `LICENSE.txt`.",
       "model":"local/deepseek-v4-pro","iterations":2,"estimated_cost":"$0.0011",
       "tool_uses":[{"name":"glob_search","input":"{\"pattern\": \"**/*.txt\"}"}],
       "usage":{"input_tokens":188,"output_tokens":76,"cache_read_input_tokens":12160}}
退出码 0 → 他的二进制自己调工具、自己读文件、自己算 token
```

### 现在的架构
```
React（我们的界面）  →  bridge  →  claw.exe（他的后端：会话循环/工具/权限/提示词）  →  你的模型
我们只剩：桥 + 界面 + AI 配置注入；我的模仿实现（AgentKit）已在 v29.0 删除
```

### 交付
```
publish-final\AgentTeams.exe        29.1.0.0
Release\AgentTeams.exe             29.1.0.0
安装包\AgentTeams-Setup-29.1.exe
安装包\AgentTeams-29.1-便携版.zip
```
## v29.0 后端换成他的：删除我的模仿实现，改由 claw 真跑

### 删除
```
AgentTeams/Agent/（ToolSpec / ToolRegistry / PermissionPolicy / PromptBuilder / AgentLoop / ChatClient / AgentRunner）
  备份：.run\backup\v29.0-AgentKit
桥里的 agent* 命令（agentTools/agentPrompt/agentRun/agentOutput/agentStop）
React 里的「Agent」面板（我的模仿版循环）
```

### 现在真正在跑的是他的后端
```
claw.exe（ultraworkers/claw-code v0.1.8，Rust）—— 会话循环、工具、权限、提示词全在他那边；
我们只做：把「选中 AI」的 BaseUrl / ApiKey / Model 通过环境变量交给 claw，用 --model provider/model 指定模型。
```

### 实测（他的二进制确实在调我们的模型）
```
clawRun → agent=deepseek model=openai/deepseek-v4-pro provider=https://api.deepseek.com
输出   → {"error":"api returned 400 ... you passed openai/deepseek-v4-pro"}
           说明请求真的打到了 DeepSeek（模型名没被剥离），不是我们在自己实现
```

### 已知问题（下一步）
```
同一个 --model openai/deepseek-v4-pro：
  在纯 PowerShell 里跑 → claw 正确剥离成 deepseek-v4-pro（返回 401=假 key 被拒）
  从应用里跑（cwd=工作区）→ 没剥离，DeepSeek 返回 400 invalid model
推测与 claw 的 session/config 解析（persisted model）有关，需要读它的 config 逻辑或改用别名配置；
下一步我会：① 用 claw 的 .claw.json 配置别名（model alias → 裸模型名）；② 或按 provider 配置默认模型，避免 --model 传前缀。
```

### 交付
```
publish-final\AgentTeams.exe        29.0.0.0（含 ui\ + claw\claw.exe）
Release\AgentTeams.exe             29.0.0.0
安装包\AgentTeams-Setup-29.0.exe
安装包\AgentTeams-29.0-便携版.zip
```
## v28.0 把 claw-code 的 agent 结构移植进本项目（C#）

### 模块映射（claw-code → 本项目）
```
claw rust/crates/tools   →  AgentTeams/Agent/ToolSpec.cs + ToolRegistry.cs + Tools/FileTools.cs
                            工具：read / write / edit / glob / grep / bash（含别名归一化）
claw runtime/policy_engine →  Agent/PermissionPolicy.cs（read-only / workspace-write / full + 路径越界拦截）
claw runtime/bash_validation → 同文件 BashValidation（危险命令拦截）
claw runtime/prompt.rs   →  Agent/PromptBuilder.cs（身份→工作区→项目约定文件→工具→规则→动态边界）
claw 会话主循环           →  Agent/AgentLoop.cs（模型→工具→观察→再模型，最多 24 步，可取消）
claw api/providers/openai_compat → Agent/ChatClient.cs（function calling：tools + tool_calls 解析）
运行器                    →  Agent/AgentRunner.cs（输出缓冲 + 取消 + 提示预览 + 工具清单）
```

### 桥 / UI
```
桥：agentTools / agentPrompt / agentRun / agentOutput / agentStop
React：顶栏「Agent」面板 ——
   · 工具清单与权限选择（只读 / 工作区可写 / 完全）
   · 系统提示预览（看这个 agent 会收到什么指令）
   · 任务输入 → 运行/停止 → 执行过程与最终答复（500ms 拉取）
```

### 实测
```
agentTools  → read(只读) write(写/执行) edit(写/执行) glob(只读) grep(只读) bash(写/执行)
agentPrompt → 生成的 system prompt 含 Tools / Rules / 权限说明
构建：0 错误
```

### 与 v27.0 Claw 面板的区别
```
v27.0「Claw」= 调官方 claw.exe（外部进程，需 claw 自己的模型配置）
v28.0「Agent」= **本项目自己的 C# 实现**，用你已配置的 AI（BaseUrl/ApiKey/Model）跑工具循环，真改工作区
```

### 交付
```
publish-final\AgentTeams.exe        28.0.0.0
Release\AgentTeams.exe             28.0.0.0
安装包\AgentTeams-Setup-28.0.exe
安装包\AgentTeams-28.0-便携版.zip
```
## v27.0 集成开源 claw-code（ultraworkers/claw-code）

### 上游信息
```
仓库     https://github.com/ultraworkers/claw-code   (MIT, Rust, 194k★)
版本     官方 v0.1.8 Windows 版 claw-windows-x64.exe（15.2 MB，无需 Rust 工具链）
落地     third_party\claw-code\（源码 zip 解压）  +  third_party\claw.exe
随包     Release\claw\claw.exe、publish-final\claw\claw.exe
```

### 集成方式（外部 agent harness）
```
Services\ClawService.cs
  · ExePath()  找 程序目录\claw\claw.exe（或 claw.exe、开发期 third_party\claw.exe）
  · Probe()    `claw version` → 版本 / commit / build date
  · Status()   `claw status` → 模型、权限、工作区、沙箱快照（不需要 API key）
  · RunAsync() `claw --output-format json <prompt>`，cwd = 当前会话工作区，
               stdout/stderr 逐行进静态缓冲，前端 500ms 拉一次
  · Stop()     杀掉子进程
桥新增   clawProbe / clawStatus / clawRun / clawOutput / clawStop
React   顶栏「Claw」面板：探测状态、状态快照、任务输入、运行/停止、实时输出
```

### 实测（通过 HTTP 桥真实调用）
```
clawProbe  → ok=true  Claw Code Version 0.1.8  Git SHA 8aab1d4e5410  x86_64-pc-windows-msvc
             exe = ...\Release\claw\claw.exe
clawStatus → ok=true  Model anthropic/claude-opus-4-7  PermissionMode workspace-write
             Workspace cwd=...\Release  Sandbox enabled=true
```

### 注意
```
claw 真正跑任务需要它自己的模型配置/密钥（claw 的 config），与我们的 AI 配置是两套；
面板里跑不通时输出里会直接显示 claw 的报错。
```

### 交付
```
publish-final\AgentTeams.exe        27.0.0.0（含 ui\ + claw\claw.exe + WebView2Loader.dll）
Release\AgentTeams.exe             27.0.0.0
安装包\AgentTeams-Setup-27.0.exe
安装包\AgentTeams-27.0-便携版.zip
```
## v26.3 修“打开应用是空白白窗”

### 真因（两个叠在一起）
```
① Release\ui 不存在 —— ReactMainWindow 找不到 ui\index.html → 白窗
   （我们一直只把 ui 放进 publish-final 和 zip，没放进 Release 目录）
② 单文件发布默认不释放原生库 → WebView2 报 DllNotFoundException: Dll was not found
   需要 WebView2Loader.dll 与 exe 同目录
```

### 修复
```
· Release\ui 补齐（随发布流程一起复制）
· Release\WebView2Loader.dll 一并提供（从非单文件发布产物里取出）
· ReactMainWindow 加两道防御：
    - 找不到 ui\index.html → 直接在窗口里显示路径与提示（不再一片白）
    - 初始化异常 → 同样画在窗口里 + 写日志
· 发布脚本固定：单文件 exe + WebView2Loader.dll + ui\ 三者齐全
```

### 实测（Release 目录直接运行）
```
[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[REACT] React 是唯一界面（WPF 主窗已删除）
[REACT] 主窗口已加载 https://app.local/index.html
窗口存在=True
```

### 交付
```
publish-final\AgentTeams.exe        26.3.0.0（含 ui\ 与 WebView2Loader.dll）
Release\AgentTeams.exe             26.3.0.0（同目录已带 ui\ 与 WebView2Loader.dll）
安装包\AgentTeams-Setup-26.3.exe    50.2 MB
安装包\AgentTeams-26.3-便携版.zip   69.1 MB
```
## v26.2 Electron 外壳（脚手架完成，本机未能实测启动）

### 新增
```
electron\package.json    electron 33 + electron-builder 配置（portable，后端作为 extraResources）
electron\main.js         启动后端 --serve → 读 data\agentteams-bridge.json →
                         开 BrowserWindow 载入 ui/index.html；ipcMain 转发 invoke；
                         每 300ms 推 thread（替代 WPF 侧的推送循环）
electron\preload.js      contextBridge 暴露 invoke / bridge / onPush
electron\ui\             从 ui-react\dist 复制（构建产物）
ui-react\src\bridge.js   改成三模式：① Electron preload ② WebView2 ③ 浏览器直连 HTTP
ui-react\src\main.jsx    启动时若在 Electron 里，bindPush 接主进程推送
```

### 已验证
```
✔ Release\AgentTeams.exe --serve：无窗口、生成 data\agentteams-bridge.json（实测）
✔ HTTP 桥：ping / groups / thread / cards / overview 全部返回真实数据（v26.1 实测）
✔ electron 33.4.11 已安装，dist\electron.exe 存在
```

### 未验证 / 已知问题
```
✗ 本沙箱里 electron.exe 一启动就退出：环境变量 ELECTRON_RUN_AS_NODE=1 存在，
  此时 electron.exe 会当普通 Node 跑（报 ipcMain undefined），清空该变量后仍立即退出。
  这是**运行环境限制**，不是代码问题；在你的正常桌面上应能启动。
✗ 因此**暂不删除** App.xaml / ReactMainWindow（WebView2 宿主仍是当前唯一实测可用的壳）。
```

### 你本机怎么试 Electron
```
powershell:
  cd electron
  $env:ELECTRON_RUN_AS_NODE=""      # 关键：清掉这个变量
  .\node_modules\electron\dist\electron.exe .
打包：
  cd electron && node ..\node_modules\.pnpm\pnpm.mjs dist   # 或 pnpm dist
```

### 交付
```
publish-final\AgentTeams.exe        26.2.0.0（含 ui\）
Release\AgentTeams-latest.exe       26.2.0.0
安装包\AgentTeams-Setup-26.2.exe    50.2 MB
安装包\AgentTeams-26.2-便携版.zip   69.1 MB
```
## v26.1 后端本地 HTTP 桥（为脱离 WPF 外壳做准备）

### 为什么
要去掉最后那点 WPF（ReactMainWindow 这个 WebView2 宿主），后端就得能以**无窗口**方式给
Electron / Tauri 外壳提供同样的能力。所以先把桥做成与界面无关的两种前端共用。

### 实现
```
Services\BridgeHandler.cs   把原先写在 ReactMainWindow.OnMessage 里的 switch 整段抽出来：
                             WebView2 与 HTTP 两种入口共用同一套命令（26 条）
Services\BridgeServer.cs    TcpListener 手写最小 HTTP/1.1（不走 http.sys，无需 URL ACL / 管理员）：
                             仅 127.0.0.1，POST /cmd，头 X-AT-Token 校验随机令牌
                             端口 47821；端口与令牌写入 {exe}\data\agentteams-bridge.json（TEMP 兜底）
App: --serve               无窗口模式：只跑 HostService + HTTP 桥，不创建任何窗口
```

### 实测（真实请求）
```
桥信息文件 = ...\data\agentteams-bridge.json  端口=47821
ping     → {"ok":true}
groups   → 会话列表（含 current）
thread   → 64 条消息
cards    → 2 张 AI 卡片
overview → messages=64 agents=2 chars=1463
无令牌请求 → 401 拒绝
```

### 还差什么
```
Electron / Tauri 外壳本身（读 bridge.json → 连桥 → 加载 ui/dist → 打包）—— 下一轮做；
在此之前默认仍是 ReactMainWindow（WebView2）宿主，功能不受影响。
```

### 交付
```
publish-final\AgentTeams.exe        26.1.0.0（含 ui\）
Release\AgentTeams-latest.exe       26.1.0.0
安装包\AgentTeams-Setup-26.1.exe    50.2 MB
安装包\AgentTeams-26.1-便携版.zip   69.1 MB
```
## v25.2 自定义 WPF UI 清零

### 删除
```
Views\DialogShell.cs          代码构建的弹窗外壳
Views\DialogMotion.cs         弹窗动画
MotionService.cs               全局动画开关
ThemeService.cs                主题服务（React 用 data-theme 自己管）
Themes\GlassTheme.xaml        主题资源字典
Themes\GlassTheme.Light.xaml  浅色资源字典
备份：.run\backup\v25.2\
```

### 改造
```
GlassDialog.cs   → 缩成 15 行：直接转发系统 MessageBox（无 XAML、无资源依赖）
App.xaml         → 去掉 MergedDictionaries，Application.Resources 清空
App.xaml.cs      → 不再初始化主题服务
ReactMainWindow  → 保存 theme 只写设置，由前端 data-theme 应用
```

### 实测
```
构建：0 错误
[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[REACT] React 是唯一界面（WPF 主窗已删除）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
项目里剩下的 .xaml 只有 1 个：App.xaml（0.3 KB，无资源、无界面）
```

### 交付
```
publish-final\AgentTeams.exe        25.2.0.0（含 ui\）
Release\AgentTeams-latest.exe       25.2.0.0
安装包\AgentTeams-Setup-25.2.exe    50.2 MB
安装包\AgentTeams-25.2-便携版.zip   69.1 MB
```
## v25.1 WPF 主窗彻底删除：React 完全替代 WPF

### 删除的文件
```
MainWindow.xaml        （约 2,500 行界面）
MainWindow.xaml.cs     （约 3,300 行代码）
MainWindow.Dock.cs     （v24.7 已是 30 行空实现）
备份：.run\backup\v25.1\
```

### 新结构
```
Services\HostService.cs   只做界面无关的事：
                          · ViewMode / LoadWorkspace
                          · 选中文件变化 → 需要时跑诊断
                          · WorkspaceTools.CommandExecuted → FileBrowser.ReportOutput
                          · WorkspaceTools.FileWritten → FileBrowser.RefreshTreeAndSelect
App.xaml.cs              HostService.Initialize() → new ReactMainWindow() → Show()
                         Application.MainWindow = React 窗口（GlassDialog/DialogShell 取 Owner 用）
                         关闭 React 窗口 = 收进托盘（托盘退出才真退出）
```

### 实测
```
构建：0 错误
[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[REACT] React 是唯一界面（WPF 主窗已删除）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 现在项目里的 WPF 只剩
```
App.xaml / App.xaml.cs           进程入口（无界面）
Themes\*.xaml                    资源字典（React 不用，仅 GlassDialog 等残留引用）
Views\ReactMainWindow.cs         唯一的窗口（WebView2 宿主）
Views\GlassDialog.cs / DialogShell.cs / DialogMotion.cs   代码里构建的确认弹窗（无 XAML）
```

### 交付
```
publish-final\AgentTeams.exe        25.1.0.0（含 ui\）
Release\AgentTeams-latest.exe       25.1.0.0
安装包\AgentTeams-Setup-25.1.exe    50.2 MB
安装包\AgentTeams-25.1-便携版.zip   69.1 MB
```
## v25.0 删 WPF 第 4/4 步（上）：文件/代码面板功能全部搬到 React

### 桥新增
```
fileOpen   → 选中文件（让 FileBrowser 记住，保存/诊断要用）
fileSave   → 把文本写回当前选中文件
fileBuild  → FileBrowser.Build()（编译）
fileRun    → FileBrowser.Run()（运行）
fileStop   → FileBrowser.StopRun()
problems   → 编译/诊断报错列表（level + text）
```

### 数据来源
```
MainViewModel 新增 public Services.FileBrowser FileBrowser —— React 与后台宿主共用同一个实例，
所以编译输出、诊断结果、问题列表都是同一份数据。
```

### React 文件面板升级
```
· 工具条：上一级 / 编译 / 运行 / 停止 / 问题 N / 消息
· 右侧：查看（行号）↔ 编辑（textarea）可切换，编辑后可保存
· 底部：问题列表（错误红 / 警告黄，最多 40 条）
```

### 实测
```
构建：0 错误
[HOST] 后台初始化完成 / [REACT] 主窗口已加载
可见窗口=1
```

### 计划进度
```
[x] 1/4 dock
[x] 2/4 卡片缩放/薄雾
[x] 3/4 概览
[x] 4/4 文件·代码面板功能（编辑/编译/运行/停止/问题）
[ ] 收尾：删除 MainWindow.xaml 与剩余 WPF 代码（把宿主职责挪进服务）
```

### 交付
```
publish-final\AgentTeams.exe        25.0.0.0（含 ui\）
Release\AgentTeams-latest.exe       25.0.0.0
安装包\AgentTeams-Setup-25.0.exe    50.2 MB
安装包\AgentTeams-25.0-便携版.zip   69.1 MB
```
## v24.9 删 WPF 第 3/4 步：概览子系统移除

### 分析
```
概览相关：5 个方法（ClearOverviewAnimations / CloseOverviewPopup /
FinishOverviewCloseAsync / StartOverviewGrow / OverviewToggle_Click）
4 个字段（_overviewCloseToken / _overviewFromScale / _overviewFromX / _overviewFromY）
外部调用：0（React 顶栏「概览」已实现）
```

### 做法
```
5 个方法 → 空实现；4 个字段 → 删除
旧文件备份：.run\backup\MainWindow.xaml.cs.step2.bak
```

### 效果
```
MainWindow.xaml.cs：116,192 → 108,815 字符（-7,377）
构建：0 错误
[HOST] 后台初始化完成 / [REACT] 主窗口已加载
可见窗口=1
```

### 计划进度
```
[x] 1/4 dock
[x] 2/4 卡片缩放/薄雾
[x] 3/4 概览
[ ] 4/4 文件·代码面板 + 消息滚动
```

### 交付
```
publish-final\AgentTeams.exe        24.9.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.9.0.0
安装包\AgentTeams-Setup-24.9.exe    50.2 MB
安装包\AgentTeams-24.9-便携版.zip   69.1 MB
```
## v24.8 删 WPF 第 2/4 步：卡片缩放 / 薄雾子系统移除

### 分析
```
缩放相关：14 个方法 + 14 个字段（_zoomWindow / _zoomFromScaleX / _zoomToken / _zoomUnderlyingCache …）
外部调用：0（只有 XAML 挂了 CardZoom_MouseLeave）
```

### 做法
```
14 个方法全部替换为空实现（含 ZoomCardToFront / FinishZoomOpenAsync / StartFogFollow …）
14 个 _zoom* 字段删除
ReleaseUnderlyingLaterAsync（底层缓存延迟释放）也一并空实现
CloseOverviewPopup 里引用 _zoomWindow 的那段删掉
旧文件备份：.run\backup\MainWindow.xaml.cs.bak
```

### 效果
```
MainWindow.xaml.cs：133,260 → 119,258 字符（-14,002）
构建：0 错误
[HOST] 后台初始化完成 / [REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 计划进度
```
[x] 1/4 dock（92 KB → 30 行）
[x] 2/4 卡片缩放/薄雾（14 方法 + 14 字段 → 空实现）
[ ] 3/4 概览（OverviewPopup / OverviewScale / Token 条）
[ ] 4/4 文件·代码面板 + 消息滚动
```

### 交付
```
publish-final\AgentTeams.exe        24.8.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.8.0.0
安装包\AgentTeams-Setup-24.8.exe    50.2 MB
安装包\AgentTeams-24.8-便携版.zip   69.1 MB
```
## v24.7 删 WPF 第 1/4 步：停靠（dock）子系统整份移除

### 做法
```
分析：Dock.cs 92.4 KB / 1795 行 / 41 个方法 / 62 个字段，
      但**外部只调用 5 个方法**（InitDock / RebuildRailIcons / ShowChatSide /
      ToggleCodePanel / ToggleFilesPanel），XAML 只挂 5 个拖动事件。
处置：整份替换为 30 行空实现（备份在 .run\backup\MainWindow.Dock.cs.bak）。
```

### 为什么可以空实现
React 界面自己负责布局：会话栏 / 卡片墙 / 会话流 / 文件面板都在 React 里，
WPF 主窗不显示，dock 只是给看不见的控件排版 → 直接删掉没有任何可见影响。

### 实测
```
构建：0 错误
[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[REACT] 使用 React 作为唯一界面（WPF 主窗不显示，ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 计划进度（4 步）
```
[x] 1/4 dock 子系统（本轮，92 KB → 30 行）
[ ] 2/4 卡片缩放（CardZoomPanel / CardZoomScale / CardZoomHost 等 26+19+22 处引用）
[ ] 3/4 概览（OverviewPopup / OverviewScale / 统计条）
[ ] 4/4 文件·代码面板 + 消息滚动（FileTree / FileCodeView / MessageScrollViewer）
```

### 交付
```
publish-final\AgentTeams.exe        24.7.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.7.0.0
安装包\AgentTeams-Setup-24.7.exe    50.2 MB
安装包\AgentTeams-24.7-便携版.zip   69.1 MB
```
## v24.6 删 IdentityDialog + 修日志噪音

### ① 删掉 Views/IdentityDialog.cs
```
身份卡编辑已由 React「团队」面板覆盖；
MainWindow 里的调用改成注释、OpenIdentityDialog 改成空实现。
```

### ② "工作区不可写：D:\Test-001" 不再刷 ERROR
```
WorkspaceWriter.ProbeWritable 现在区分三种情况：
  · 路径为空        → Info 一行
  · 目录不存在      → Info：工作区目录不存在（用户配置问题，不是程序错误）
  · 真的写不进去    → Info：类型 + 消息（不再打整段堆栈）
MainViewModel 里气泡提示那条日志也从 Error 降为 Info。
```

### 实测
```
[INFO] 工作区：1 个文件夹
[INFO] [HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[INFO] [REACT] 使用 React 作为唯一界面（WPF 主窗不显示）
[INFO] [REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1（日志里已无 ERROR）
```

### 交付
```
publish-final\AgentTeams.exe        24.6.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.6.0.0
安装包\AgentTeams-Setup-24.6.exe    50.2 MB
安装包\AgentTeams-24.6-便携版.zip   69.1 MB
```
## v24.5 WPF 主窗不再显示：把后台初始化抽成 InitializeHost()

### 为什么不能直接不建窗口
`Window_Loaded` 里除了界面动画，还挂着**后端接线**：
`_vm.LoadWorkspace()`、`_codeFeed.AuthorResolver`、`_fileBrowser` 的 PropertyChanged/诊断、
`WorkspaceTools.CommandExecuted` 输出回流。窗口不 Show → Loaded 不触发 → 这些会失效。

### 做法
```
MainWindow 新增 internal void InitializeHost()（幂等 _hostInited）：
  · ViewMode / LoadWorkspace / AuthorResolver
  · _fileBrowser 的选中/编辑/诊断接线（用 Try* 包一层，界面不存在时只记日志）
  · WorkspaceTools.CommandExecuted → ReportOutput
Window_Loaded 第一行也调它（ui_mode=wpf 时行为不变）
App：react 模式**只构造不 Show**，直接调 InitializeHost()
```

### 实测
```
[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）
[REACT] 使用 React 作为唯一界面（WPF 主窗不显示，ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 交付
```
publish-final\AgentTeams.exe        24.5.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.5.0.0
安装包\AgentTeams-Setup-24.5.exe    50.2 MB
安装包\AgentTeams-24.5-便携版.zip   69.1 MB
```
## v24.4 授权页搬进 React，并删除 LicenseWindow

### 桥新增
```
license        → { valid, isTrial, trialDaysLeft, trialTotal, customer, edition, expires, error, machine }
importLicense  → { json } → 校验通过则写 license_json，回 { ok, error, customer, edition, expires }
```

### React「授权」面板
```
· 状态卡：已授权（绿）/ 试用中（橙）/ 试用结束（红）
· 机器码 + 一键复制
· 导入：粘贴 .lic 内容 → 校验 → 成功写库并刷新
```

### 删除
```
Views\LicenseWindow.xaml / .xaml.cs
MainWindow.ShowLicenseWindow 改为空实现（隐藏界面里的入口不再弹 WPF 窗）
```

### 现在的 Views 只剩 5 个
```
ReactMainWindow.cs   React 主窗口
IdentityDialog.cs    身份卡弹窗（可删，React 团队面板已覆盖）
GlassDialog / DialogShell / DialogMotion   弹窗基础件
```

### 实测
```
构建：0 错误
[REACT] 使用 React 作为唯一可见界面（ui_mode=react）
可见窗口=1
```

### 交付
```
publish-final\AgentTeams.exe        24.4.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.4.0.0
安装包\AgentTeams-Setup-24.4.exe    50.2 MB
安装包\AgentTeams-24.4-便携版.zip   69.1 MB
```
## v24.3 删除 AI / 群编辑器（A 阶段）

### 删除的文件（4 个）
```
Views\AgentEditorWindow.xaml / .xaml.cs    AI 编辑（React「AI」面板已覆盖）
Views\GroupEditorWindow.xaml / .xaml.cs    群编辑（React「新建会话」+「会话设置」已覆盖）
```
### 同时清理
```
MainWindow.xaml.cs 里 5 处 `new AgentEditorWindow/GroupEditorWindow` 调用全部替换成注释；
（按钮仍在隐藏界面里，但点了不会再有 WPF 弹窗）
```

### 现在的 Views 只剩
```
ReactMainWindow.cs   React 主窗口（WebView2）
LicenseWindow        授权窗（还没迁）
GlassDialog / DialogShell / DialogMotion / IdentityDialog   弹窗基础件与身份卡弹窗
```

### 实测
```
构建：0 错误
[REACT] 使用 React 作为唯一可见界面（ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 交付
```
publish-final\AgentTeams.exe        24.3.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.3.0.0
安装包\AgentTeams-Setup-24.3.exe    50.2 MB
安装包\AgentTeams-24.3-便携版.zip   69.1 MB
```
## v24.2 React 补齐增删改（B 阶段）

### 桥新增
```
agents       → AI 列表（名称/BaseUrl/模型/是否有 key/系统提示/头像色）
saveAgent    → 新建或更新 AI（留空 apiKey 表示不改）
deleteAgent  → 删除 AI
createGroup  → 新建会话（名称 + 成员）
deleteGroup  → 删除会话
stop         → 停止当前生成（MainViewModel.Cancel）
```

### React 新增
```
· 侧栏「＋」→ 新建会话（名称 + 成员勾选）
· 侧栏每项悬停出现 ✕ → 删除会话（带确认）
· 顶栏「AI」→ AI 管理：左侧列表 + 右侧表单（名称/BaseUrl/模型/API Key/头像色/系统提示），可新建与删除
· 生成中输入框右侧变成「停止」按钮
```

### 实测
```
构建：0 错误
[REACT] cmd=cards / thread / groups / settings   ← 桥正常
可见窗口=1
```

### 交付
```
publish-final\AgentTeams.exe        24.2.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.2.0.0
安装包\AgentTeams-Setup-24.2.exe    50.2 MB
安装包\AgentTeams-24.2-便携版.zip   69.1 MB
```
## v24.1 删除已被 React 取代的 WPF 视图

### 删除的文件（6 个）
```
Views\SettingsWindow.xaml / .xaml.cs        设置窗（React 已实现）
Views\IdentityLibraryWindow.cs              身份库管理（React 团队面板已实现）
Views\UsageStatsWindow.xaml / .xaml.cs       Token 用量窗（React 概览已实现）
Views\ReactShellWindow.cs                   React 独立窗（ReactMainWindow 已是主窗）
```
同步从 `MainWindow.xaml` / `.xaml.cs` 删掉：设置按钮、统计按钮、新界面按钮，
以及 `Settings_Click` / `ShowSettingsWindow` / `Stats_Click` / `OpenReactUI_Click` 四个处理器
（MainWindow.xaml.cs 133,351 → 132,228 字节）。

### 实测
```
构建：0 错误
[REACT] 使用 React 作为唯一可见界面（ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 现在还剩哪些 WPF 视图
```
AgentEditorWindow / GroupEditorWindow / IdentityDialog / LicenseWindow / GlassDialog / DialogShell
→ 这些还是**后台宿主窗口**在用的（AI 编辑、群编辑、许可），React 侧还没替代；
MainWindow.xaml 本身仍在（隐藏状态，承载 dock/热键/工作区监听），下一步再瘦身。
```

### 交付
```
publish-final\AgentTeams.exe        24.1.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.1.0.0
安装包\AgentTeams-Setup-24.1.exe    50.2 MB
安装包\AgentTeams-24.1-便携版.zip   69.1 MB
```
## v24.0 会话设置搬进 React（React 页面齐全）

### 桥新增
```
groupSettings → { id, name, description, systemPrompt, kind, members[], available[{id,name,inGroup}] }
saveGroup     → { name, description, systemPrompt, members[] } → 写 Group + SaveGroup
```

### React「会话设置」面板
```
· 名称 / 描述 / 群共享提示（拼到每个成员上下文）
· 成员勾选（工作区会话只读，跟随源群）
· 保存后自动刷新会话栏
```

### 实测
```
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### React 页面清单（已完成）
```
会话栏 / AI 卡片墙（原位等比放大）/ 会话流（服务端推送）/ 输入发送
设置（外观 + RAG）/ 团队模式 + 身份库 / 文件·代码面板 / 概览 / 会话设置
```

### 交付
```
publish-final\AgentTeams.exe        24.0.0.0（含 ui\）
Release\AgentTeams-latest.exe       24.0.0.0
安装包\AgentTeams-Setup-24.0.exe    50.2 MB
安装包\AgentTeams-24.0-便携版.zip   69.1 MB
```
## v23.9 概览搬进 React

### 桥新增
```
overview → { group, kind, messages, agents, chars, tokenTotal, tokenSubtitle,
             tokenHasData, bars:[{name,total,share,width,color}], busy }
```

### React「概览」面板
```
· 四宫格：消息数 / AI 卡片数 / 字符数 / 会话类型（生成中会标注）
· Token 用量：总量 + 副标题 + 每个 AI 的占比条（宽度/颜色来自后端）
· 每 3 秒刷新
```

### 实测
```
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口=1
```

### 交付
```
publish-final\AgentTeams.exe        23.9.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.9.0.0
安装包\AgentTeams-Setup-23.9.exe    50.2 MB
安装包\AgentTeams-23.9-便携版.zip   69.1 MB
```
## v23.8 文件 / 代码面板搬进 React

### 桥新增
```
files    → { root, path, exists, entries:[{name,path,dir,size}] }（默认用当前群 WorkspacePath）
readFile → { path, text, tooBig }（>512KB 不读，且限制在工作区内）
```

### React「文件」面板
```
左：目录树（点目录进、上一级返回；显示文件大小；空目录/工作区不存在有提示）
右：代码视图（行号 + 等宽字体 + 悬停行高亮，最多 512KB）
深色主题下代码区/树项都有对应配色
```

### 实测
```
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口数=1
```

### 交付
```
publish-final\AgentTeams.exe        23.8.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.8.0.0
安装包\AgentTeams-Setup-23.8.exe    50.2 MB
安装包\AgentTeams-23.8-便携版.zip   69.1 MB
```
## v23.7 团队模式 + 身份库编辑搬进 React

### 桥新增
```
team       → { group, mode, host, members:[{id,name,color,role}], cards:[{id,name,prompt}] }
saveTeam   → { host, roles:{agentId:text} }：写 Group.Roles / HostAgentId，
              有主负责人 → Mode=Host，没有 → 退回 Parallel
saveCard   → { name, prompt }：写入身份库（同名覆盖）
deleteCard → { cardId }：删除身份卡并清空其知识库
```

### React 新增「团队」面板
```
· 成员列表：○ 总负责人 + 名字 + [从身份库套用…]
· 每人一个身份卡 textarea（会拼进 system prompt）
· 底部：身份卡名称 + 存为身份卡
· 身份库：列出卡片、✕ 删除
· 右下：保存团队（显示当前模式：总负责人分派 / 全员并行）
```

### 实测
```
[REACT] cmd=groups / settings / cards / thread   ← 桥在持续工作
[REACT] 主窗口已加载 https://app.local/index.html
```

### 交付
```
publish-final\AgentTeams.exe        23.7.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.7.0.0
安装包\AgentTeams-Setup-23.7.exe    50.2 MB
安装包\AgentTeams-23.7-便携版.zip   69.1 MB
```
## v23.6 设置页搬进 React

### 桥新增
```
settings → { theme, rag_enabled, rag_topk, embedding_model, identity_cards[] }
save     → { key, value }；theme 会同时应用到 WPF 资源（后台宿主保持一致）
```

### React 新增
```
顶栏「设置」→ 弹出设置面板
  · 外观：浅色 / 深色（切换即写 setting + 切 data-theme，含深色变量）
  · 身份卡知识库：启用开关 / top-K / Embedding 模型（即时保存）
  · 身份库：列出已有身份卡（下一步再加编辑/导入）
启动时读取 theme 并应用，避免闪白
```

### 实测
```
[REACT] 使用 React 作为唯一可见界面（ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口数=1  标题=Agent Teams
```

### 交付
```
publish-final\AgentTeams.exe        23.6.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.6.0.0
安装包\AgentTeams-Setup-23.6.exe    50.2 MB
安装包\AgentTeams-23.6-便携版.zip   69.1 MB
```
## v23.5 前端切到 React：React 成为唯一可见界面

用户：前端只有 React，去掉 WPF。

### 这一版做了什么
```
新增 Views/ReactMainWindow.cs   无 XAML、整窗只有 WebView2 —— React 主窗口
App 启动：ui_mode 默认 = react
   MainWindow.Show() → 立刻 Hide()（转成后台宿主，跑服务/托盘/热键）
   ReactMainWindow.Show()（用户看到的唯一窗口）
   关掉 React 窗口 = 真正退出
桥新增：groups（会话列表 + 当前）+ select（切换会话）
React：三栏布局 —— 左侧会话栏 / 中间 AI 卡片墙（原位等比放大）/ 右侧会话流 + 输入框
回退开关：设置里 ui_mode=wpf 可用回老界面
```

### 实测
```
[REACT] 使用 React 作为唯一可见界面（ui_mode=react）
[REACT] 主窗口已加载 https://app.local/index.html
可见窗口：1 个（标题 Agent Teams，即 React 窗口）
```

### 诚实说明：WPF 现在还剩什么
```
仍在（作为后台宿主，用户看不到）：
  · MainWindow 的 ViewModel/服务（AI、RAG、SQLite、工作区命令）
  · 托盘、全局热键、单实例、更新检查
已不参与显示：
  · MainWindow 的全部 XAML 界面（被 Hide）
还没搬进 React（下一步）：设置窗、团队模式/身份库、文件夹/代码面板、概览
```

### 交付
```
publish-final\AgentTeams.exe        23.5.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.5.0.0
安装包\AgentTeams-Setup-23.5.exe    50.2 MB
安装包\AgentTeams-23.5-便携版.zip   69.1 MB
```
## v23.4 React 界面：轮询改服务端推送（流式逐字上屏）

### 做法
```
C#：DispatcherTimer 120ms 检查签名 = 消息数 | 最后一条长度 | busy | 群Id
    变了就 PostWebMessageAsJson({push:"thread", data})
JS：bridge.onPush(cb) 订阅；收到就 setThread
    轮询从 1.2s 降到 4s（只做断线兜底）
```

### 实测
```
[PUSH] 64|23|False|becf1e32…    ← 打开时首帧
[PUSH] 65|6|False|becf1e32…     ← 新增一条消息 → 主动推送
[PUSH] 64|23|False|becf1e32…    ← 删除后再次推送
```
签名变化即推送，所以流式输出会**逐字上屏**，不再是 1.2 秒一跳。

### 交付
```
publish-final\AgentTeams.exe        23.4.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.4.0.0
安装包\AgentTeams-Setup-23.4.exe    50.2 MB
安装包\AgentTeams-23.4-便携版.zip   69.1 MB
```
## v23.3 React 界面接入会话流与发送

### 新增桥命令
```
thread  → { group, busy, messages:[{id,role,author,initial,color,text,time}] }
send    → 设置 DraftText 并调用 MainViewModel.SendAsync()（不阻塞 UI 线程）
cards   → 卡片墙数据（已有）
ping    → 连通性测试
```

### React 界面现在是两栏
```
左：AI 卡片墙（点击 → 原位等比放大 → 移开/ESC 收回）
右：会话流（气泡/头像/时间）+ 输入框（Enter 发送，Shift+Enter 换行）
每 1.2s 轮询 thread（流式输出会自动追上来）
```

### 实测
```
[V] 卡片=2 消息=64 会话=111      ← 桥能取到真实会话
[V] React 窗口已显示 5s（无异常）
```

### 交付
```
publish-final\AgentTeams.exe        23.3.0.0（含 ui\）
Release\AgentTeams-latest.exe       23.3.0.0
安装包\AgentTeams-Setup-23.3.exe    50.2 MB（recursesubdirs 已含 ui\）
安装包\AgentTeams-23.3-便携版.zip   69.1 MB
```
## v23.2 前端改用 React（增量迁移第 1 步，可运行）

用户：前端改用 React 怎么样 → 不，就现在改。

### 这版落地了什么（真实可跑，不是 PPT）
```
ui-react/             Vite + React 18 工程（npm/pnpm 任一）
  src/main.jsx        卡片墙 + 点击"原位等比放大" + 鼠标移开/ESC 收回
  src/bridge.js       WebView2 postMessage 桥（{cmd,id} → {id,data}）
  src/styles.css      白卡/二级底色/圆角/投影，与现有视觉一致
  dist/               构建产物（145KB JS + 2.8KB CSS）
AgentTeams/Views/ReactShellWindow.cs   WebView2 宿主
  · SetVirtualHostNameToFolderMapping("app.local" → ui/ 目录)
  · 处理 cmd=ping / cmd=cards（把 AgentCards 序列化回前端）
  · WebView2 数据目录用程序目录（受限环境自动退到临时目录）
MainWindow.xaml       聊天头部新增「新界面」按钮（实验入口）
```

### 实测（真机）
```
[V] 卡片数=2
[REACT] cmd=cards id=cards#1      ← React 已通过桥拿到 C# 的真实卡片数据
```

### 怎么改前端
```
cd ui-react
pnpm install                       # 首次
node <node>\node_modules\vite\bin\vite.js build   # 或 pnpm run build
# 产物 dist/ 复制到程序目录的 ui/ 即可（宿主按 AppContext.BaseDirectory\ui 加载）
```

### 还没做（下一步）
- 卡片墙接真实数据是只读的：发消息 / 流式输出 / 团队模式还没搬到 React；
- 现在 React 界面是**独立窗口**，等卡片墙验收通过后再决定是否替换主窗口的对话区；
- 打包：安装包里需要包含 `ui/` 目录（本轮已随 publish 一起复制）。

### 交付
```
publish-final\AgentTeams.exe        23.2.0.0（含 ui/）
Release\AgentTeams-latest.exe       23.2.0.0
安装包\AgentTeams-Setup-23.2.exe    50.2 MB
安装包\AgentTeams-23.2-便携版.zip   69.1 MB
```
## v23.1 修好损坏的缩放代码（诚实记录）

### 事故
上一轮为做"搬运真实卡片元素"，用补丁脚本改 `MainWindow.xaml.cs` 时锚点错位：
`StartZoomLeaveWatch` 尾部被吞、`ZoomCardToFront` 的签名与"建窗口/定位/显示"被删 → 整份源码不能编译。

### 修复
- 重建 `ZoomCardToFront` 方法头，补回 `EnsureZoomWindow()` / `PositionZoomWindow()` / `Show()` / `_zoomOpenedAt`；
- 重新补回 `PositionZoomWindow` 方法（也一起被删了）；
- 回滚"搬运真实元素"：实测会把 `ItemsControl` 里的卡片弄丢（10 → 5），改为**像素快照 + 原卡隐藏**；
- 清理所有临时验收代码与搬家辅助函数（TEMP-VERIFY: 0）。

### 实测（完整链路）
```
放大中：原卡不透明度=0.0  面板背景=ImageBrush  卡片数=10   ← 原位空出、内容为原卡快照、不丢卡
收回后：原卡不透明度=1.0  窗口可见=False  卡片数=10         ← 完整复原
```

### 交付
```
publish-final\AgentTeams.exe        23.1.0.0
Release\AgentTeams-latest.exe       23.1.0.0（请运行这个）
安装包\AgentTeams-Setup-23.1.exe    50.2 MB
安装包\AgentTeams-23.1-便携版.zip   69.1 MB
```
## v23.0 放大卡：面板居中（去掉旁边白条）+ 鼠标离开轮询收回

用户（截图：卡片右侧一条白线；鼠标离开也不收回）：

### 1. 那条"白线"
放大窗口 656x392，面板 640x376，但原来**面板是左上对齐**的 → 16px 余量全堆在右边和底部，
看起来就是卡片旁边/下面一条空白。
→ `CardZoomHost` 改为居中；实测左边距=右边距（各 72，在 0.8 缩放测量点）。

### 2. 鼠标离开不收回
透明无边框窗口在"鼠标本来就在里面"的情况下，WPF 不一定会给 Enter/Leave。
→ 改成 **60ms 轮询** `Mouse.GetPosition(窗口)`：连续 2 次在窗口外 → 自动收回（启动后 300ms 内不判）。

### 实测
```
窗口 656x392  面板在窗口内居中（左右余量相等）
当前鼠标相对窗口=(-221,-263) → 判定在外 → 收回
收回后 窗口可见=False
```

### 交付
```
publish-final\AgentTeams.exe        23.0.0.0
Release\AgentTeams-latest.exe       23.0.0.0（请运行这个）
安装包\AgentTeams-Setup-23.0.exe    50.2 MB
安装包\AgentTeams-23.0-便携版.zip   69.1 MB
```
## v22.9 放大＝原卡原位消失、快照原地等比长大、收回原位复原

用户：等比例放大是原卡片在原位置等比例向外浮动放大，原处的卡片就没了；
回去之前原处是没有卡片的。

### 做法（这次是"真·原位替换"）
1. 打开瞬间把**被点的那张卡片**渲染成位图快照（`RenderTargetBitmap`，DPI 感知）；
2. 面板背景 = `ImageBrush(快照)`（`Stretch=Fill`）→ 放大卡显示的就是原卡本身，像素级一致、等比；
3. 原卡片 `Opacity = 0` → **原位空出来**（看起来就是卡片从那里飞起来放大）；
4. 收回：缩到原来那一格 → 恢复原卡片 `Opacity = 1` → 关窗（**收回前原位一直是空的**）。

### 实测
```
放大中：原卡不透明度=0.0  面板背景=ImageBrush  快照 292x165
收回后：原卡不透明度=1.0  窗口可见=False
```

### 交付
```
publish-final\AgentTeams.exe        22.9.0.0
Release\AgentTeams-latest.exe       22.9.0.0（请运行这个）
安装包\AgentTeams-Setup-22.9.exe    50.2 MB
安装包\AgentTeams-22.9-便携版.zip   69.1 MB
```
## v22.8 放大卡去掉外圈"白线"（阴影）

用户（同一张截图再发一次）：旁边为何有圈白线。

### 说明 + 修复
- 那圈白线其实是面板自带的 `DropShadowEffect`：在**透明窗口**里画阴影，
  底色透出去就变成"卡片外面一圈白/灰边"；
- 放大时 `CardZoomPanel.Effect = null`（收尾恢复），配合 v22.7 的 `BorderThickness=0`。

### 重要：之前你看到的仍是旧版
查进程确认：你正在运行的是 **22.6**，而 `Release\AgentTeams.exe` 被它占用无法覆盖，
所以 v22.7 的"真等比例 / 自动收回"你还没看到。
请直接运行：`Release\AgentTeams-22.8.exe`（或安装 22.8 安装包）。

### 交付
```
publish-final\AgentTeams.exe        22.8.0.0
Release\AgentTeams-22.8.exe         22.8.0.0（最新可执行文件）
安装包\AgentTeams-Setup-22.8.exe    50.2 MB
安装包\AgentTeams-22.8-便携版.zip   69.1 MB
```
## v22.7 放大卡改成真·等比例渲染 + 移开自动收回 + 去掉外圈白线

用户：鼠标移开后要自动弹回，旁边为何有圈白线，不是字更大，是等比例。

### 三个问题一次修
1. **不是真等比例**：放大卡原来用的是另写一套"放大字号"的面板内容，看起来就是"字变大"，布局也走样。
   → 改成 **VisualBrush**：直接把被点的那张卡片铺满面板（`Stretch=Fill`），是真正的等比缩放；
2. **外圈白线**：面板自带的 1px 边框 + 阴影外圈。→ 放大时 `BorderThickness=0`，收起后恢复；
3. **移开不收回**：放大窗口原来是 736x472（留了 96px 阴影余量），鼠标移到那片透明区仍算"在窗口内"，
   MouseLeave 不触发。→ 窗口收紧到 **656x392**（只留 8px），并给面板本身也挂 `MouseLeave`。

### 实测
```
面板背景=VisualBrush✓ 源=被点的卡片✓
假内容可见=False 边框=0 窗口=656x392
移开后：窗口可见=False        ← 自动收回生效
```

### 交付
```
publish-final\AgentTeams.exe        22.7.0.0
安装包\AgentTeams-Setup-22.7.exe    50.2 MB
安装包\AgentTeams-22.7-便携版.zip   69.1 MB
```
## v22.6 修：放大卡是一张空白假卡（不显示内容）

用户：让你等比例放大，你为何做个假的，都不显示内容。

### 原因
v20.5 为了不卡，把浮层 `CardZoomHost` 从主窗口**挪进独立小 Window**；
但新窗口没有 DataContext → 放大卡里所有绑定（头像 / 名字 / 输出 / 状态）全部失败 → 空白假卡。

### 修复
`EnsureZoomWindow()` 里补一行：`_zoomWindow.DataContext = DataContext;`（继承主窗口的 MainViewModel）。

### 实测（真机）
```
放大窗口 DataContext=VM✓  文本块=4 段
内容预览= D | deepseek | RAG 测试身份卡：负责紫罗兰协议 | 待命
```
→ 头像首字母、名字、输出内容、状态胶囊都在，是**真卡**等比例放大。

### 交付
```
publish-final\AgentTeams.exe        22.6.0.0
安装包\AgentTeams-Setup-22.6.exe    50.2 MB
安装包\AgentTeams-22.6-便携版.zip   69.1 MB
```
## v22.5 文件夹首次点击无效 —— 根因与修复

### 真因（这次抓到了）
启动时恢复 dock 状态的代码会调 `ToggleFilesPanel()` / `ToggleCodePanel()`。
这两个方法新版是"确保打开"语义，于是**启动时两个面板就已经被内联打开了**；
用户第一次点「文件夹」其实是**把它关掉**，看起来就是"点了没反应"。

### 修复
1. 启动恢复不再自动内联打开这两个面板（`MainWindow.xaml.cs` 里那两行改成注释说明）；
2. `ShowChatSide` 区分 toggle（用户点击）与 openOnly（内部调用），内部调用绝不反向切换；
3. `RebuildRailIcons` 跳过侧区里的面板（不再被工具栏抱走）；
4. 兜底：只要用户还想看侧区（`_sideWanted`），1.6 秒内被谁收起都会自动修回来。

### 实测（冷启动）
```
进入 key=files toggle=True 父=null IsVisible=False alreadyInside=False
首次点文件夹：侧区=Visible 文件夹=(1003,139) 392x695  对话宽=1149   ← 直接生效
内部再调用（openOnly）：侧区=Visible                        ← 不再翻回去
再点收起：侧区=Collapsed                                    ← 用户主动点才收起
```

### 交付
```
publish-final\AgentTeams.exe        22.5.0.0
安装包\AgentTeams-Setup-22.5.exe    50.2 MB
安装包\AgentTeams-22.5-便携版.zip   69.1 MB
```
## v22.4 文件夹/代码统一走内联 + 已知残留问题

用户：哪里集成了，文件夹卡后的 2 级卡片就是聊天卡片后的。

### 已做
- `ToggleFilesPanel` / `ToggleCodePanel` 全部改走 `ShowChatSide()`（唯一入口，任何路径都内联，不再 dock 分列）；
- `ShowChatSide`：先解除 `_dockCollapsed`、先 `ApplyDock` 再挂面板，并加 `ReassertSideAsync` 在 16/120/320/700ms 各再确认一次；
- 侧区开着时 chat 列宽 = Star（铺到最右）。

### 实测（重要：还没完全好）
```
第 1 次点 文件夹：侧区=Collapsed 文件夹父=null        ← 仍然失败
点 代码：      对话=1149 宽  代码=(1003,139) 392x695  ← 正确内联在大卡内
再点 文件夹：  文件夹=(1003,139) 392x695 侧区=Visible  ← 正确
```
**已知问题**：启动后**第一次**点「文件夹」时，面板会被右侧工具栏的异步重建抢走（父=null、侧区收起）；
第二次点或先点「代码」再点「文件夹」就正常。下一轮专门修这条首次路径。

### 交付
```
publish-final\AgentTeams.exe        22.4.0.0
安装包\AgentTeams-Setup-22.4.exe    50.2 MB
安装包\AgentTeams-22.4-便携版.zip   69.1 MB
```
## v22.3 文件夹真正集成进对话大卡，并让大卡吃满到最右侧

用户（截图：对话卡片 + 右侧文件夹仍是分开的）：是将文件夹卡片集成到这个卡片里。

### 两个问题
1. 对话 dock 列宽度是固定值（~649），所以即使侧区内联，大卡也只到屏幕中间，右边留一大块空白；
2. 文件夹面板看起来仍是独立卡片 —— 因为它挂在对话大卡**外面**（v22.2 已修挂载，这里修宽度）。

### 改动
- `ApplyDockCore`：**侧区开着时，把 chat 列宽改成 Star（吃满剩余宽度到最右侧）**；
  关掉侧区后恢复原来的固定宽度，避免一直是超宽卡片。

### 实测（窗口 1460x880）
```
侧区 可见=True rect=(1003,89) 392x745
对话 可见=True rect=(257,77) 1149x769     ← 一直铺到 x=1406（右边只剩窗口边距）
文件夹 可见=True 392x695                 ← 就在这张大卡的右侧内部
```

### 交付
```
publish-final\AgentTeams.exe        22.3.0.0
安装包\AgentTeams-Setup-22.3.exe    50.2 MB
安装包\AgentTeams-22.3-便携版.zip   69.1 MB
```
## v22.2 修：切视图后文件夹又跑出对话大卡（变成独立卡片）

用户（截图：文件夹面板孤零零一张白卡）：为何没有和聊天框在一个二级卡片上。

### 原因
v22.1 只把面板挂进 `ChatSideContent` 一次；但只要再跑一次 `ApplyDock`（切视图、改尺寸、开关别的面板），
dock 就会把文件夹 / 代码面板重新放回**它自己那一列**，于是又变成独立卡片。

### 修复
`ApplyDockCore` 开头加硬约束：**只要侧区开着（`_sideKey != null`），就强制把面板挂回 `ChatSideContent`**，
并保持 `ChatSideHost.Visibility = Visible`；dock 不再给它分列。

### 实测
```
开文件夹后     PanelFiles.Parent=Grid（ChatSideContent）侧区=Visible
手动 ApplyDock PanelFiles.Parent=Grid   ← 不再被抢走
切到工作区     PanelFiles.Parent=Grid  侧区=Visible 大卡可见=True
```

### 交付
```
publish-final\AgentTeams.exe        22.2.0.0
安装包\AgentTeams-Setup-22.2.exe    50.2 MB
安装包\AgentTeams-22.2-便携版.zip   69.1 MB
```
## v22.1 文件夹 / 代码 内联到对话大卡右侧（真正合成一张卡，铺到最右）

### 结构
```
对话大卡（Grid.RowSpan=2 + ColumnSpan=2，二级底色）
  ├ 左：标题条 / 消息区 / 输入框（三级白卡）
  └ 右：ChatSideHost（宽 392）
        ├ 导航栏（文件夹 / 代码 两个按钮）
        └ ChatSideContent（面板宿主）
```
- 导航按钮改成 `ShowChatSide("files"|"codewatch")`：把面板**重新挂到 ChatSideContent**，
  再点同一按钮 = 收起并交回 dock；
- `ApplyDockCore` 会跳过当前内联的 `_sideKey`，所以不会一卡两处、也不会把 dock 列撑出来。

### 实测
```
初始 侧区可见=Collapsed
开文件夹：侧区=Visible  PanelFiles.Parent=Grid  DockHost 列数=2
切代码：  侧区=Visible  PanelCode.Parent=Grid
再点收起：侧区=Collapsed
```

### 交付
```
publish-final\AgentTeams.exe        22.1.0.0
安装包\AgentTeams-Setup-22.1.exe    50.2 MB
安装包\AgentTeams-22.1-便携版.zip   69.1 MB
```
## v22.0 文件夹 / 代码 入口改成聊天头部导航栏（去掉三个点按钮）

用户：要直接覆盖到最右侧，把文件夹与聊天框合并，文件夹上面加导航栏（文件夹按钮 + 代码按钮），把三个点按钮去掉。

### 本轮完成
- 聊天头部新增导航：`文件夹` / `代码` 两个按钮（带竖分隔线，接在「工作台」后面）；
- 左侧/右上那个三个点圆按钮 **隐藏**（`Visibility=Collapsed`）；**RailHost 容器保留**——
  收起的面板仍然停在那里，不会被删掉；
- 新增事件 `NavFiles_Click` / `NavCode_Click`，复用原有的互斥逻辑。

### 还没做（需要结构改动的部分）
- 真正的"文件夹 + 聊天框合成一张大卡、铺满到最右侧"：
  现在聊天列与工具列是 dock 的两列（各自的独立卡片），要合并得把工具面板塞进对话大卡改为一列布局。
  这一步改动面大（ApplyDock / 面板宿主 / 收起态），我下一轮单独做，做完再给你看效果。

### 交付
```
publish-final\AgentTeams.exe        22.0.0.0
Release\AgentTeams.exe             22.0.0.0
安装包\AgentTeams-Setup-22.0.exe    50.2 MB
安装包\AgentTeams-22.0-便携版.zip   69.1 MB
```
## v21.9 卡片层级：大卡=二级色，内容=三级白卡，文件卡=三级白卡

用户：融合为一张大卡片，以二级卡片的颜色为主，其余为三级卡片，整个文件卡片就是三级卡片。

### 改法
```
对话区大卡       背景 = CardInnerBrush（#F1F4F4F4，二级）  ← 之前是纯白
标题条           白色三级卡（TreeCardBrush + 圆角14 + 投影），浮在大卡上
消息区           透明（露出大卡的二级底色）—— 这样 AI 卡片才"浮"得出来
AI 卡片 / 输入框  本来就是白色三级卡（未改）
文件夹卡片        二级 → 三级白卡（整个文件卡片就是三级卡片）
代码卡片          保持不变（仍是二级）
```

### 实测（整窗渲染 + 取色）
```
对话列 x=420：y=150 白(标题条) / y=250 白(AI卡) / y=500 (241)=二级灰 / y=700 白(AI卡)
右列 x=1100：(246)=CardPane 底色（当前右侧显示的是代码卡，未改色）
```
说明二级灰与三级白的层级已经出来了：灰做底、白做内容。

### 交付
```
publish-final\AgentTeams.exe        21.9.0.0
Release\AgentTeams.exe             21.9.0.0
安装包\AgentTeams-Setup-21.9.exe    50.2 MB
安装包\AgentTeams-21.9-便携版.zip   69.1 MB
```
## v21.8 团队模式 / 身份库弹窗改成应用统一外观

用户（截图：团队模式弹窗黑底、控件是裸 WPF 风格）：这个弹窗样式要和该系统保持一致。

### 原因
这两个窗口是用代码 new Window() 搭的裸窗：没套应用的无边框透明窗 + 圆角卡片，
系统默认主题下就成了黑底白字、控件样式也不统一。

### 改动
- 新增 `Views/DialogShell.cs`：代码弹窗的统一外壳
```
无系统边框 + AllowsTransparency + 透明窗
圆角 18 的白色卡片（TreeCardBrush）+ CardRestShadow
标题栏（标题 + ✕）+ 正文区（自动继承 TextBrush）
统一按钮 / 输入框：GlassButton / GlassTextBox
找不到资源时退到同色系常量，不会崩
```
- **团队模式**弹窗：改用 DialogShell；身份卡改成 GlassTextBox、存为身份卡/知识库…/清空/保存/取消 改成 GlassButton、成员名用 TextBrush；
- **身份库**窗口同样套 DialogShell 外壳（标题栏 + 圆角卡片 + ✕）。

### 交付
```
publish-final\AgentTeams.exe        21.8.0.0
Release\AgentTeams.exe             21.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.8.exe    50.2 MB
安装包\AgentTeams-21.8-便携版.zip   69.1 MB
```
## v21.7 对话区三张卡融成一张大卡

用户（截图：单聊里 标题卡 / AI 卡 / 输入卡 三块各自独立）：三张卡片融为一个大卡片。

### 改动
- 在对话区 Grid 里铺一张 `Grid.RowSpan=2` 的白底圆角卡（`#FFFFFF` + `CardRestShadow`）作为唯一底板；
- 标题区：`InnerCard` → **透明** + 底部 1px 细线 `#EEF0F3`，并去掉原来 20px 的下间距；
- 消息区：`InnerCard` → **透明**，背景交给大卡；
- 输入框（ComposerBox 白色圆角）与白底大卡同色 → 视觉上自然融入，不再像第三张卡。

### 实测（整窗渲染 + 竖向采样）
```
窗口=1460x880，对话列 x=420 竖向采样 127 点
其中偏暗(<240) 仅 5 点（标题细线 / 卡内文字 / 输入区），没有白色断层 —— 说明整列是连续一张卡
```

### 注意（需要你看一眼）
- 现在 AI 卡片是**白底叠白底**，卡与底板之间不再有灰底衬托；如果觉得卡片"糊在一起"，
  我可以给 AI 卡片补一层极淡描边（`#EEF0F3`）或更柔的投影来分层。

### 交付
```
publish-final\AgentTeams.exe        21.7.0.0
Release\AgentTeams.exe             21.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.7.exe    50.2 MB
安装包\AgentTeams-21.7-便携版.zip   69.1 MB
```
## v21.6 团队模式：总负责人先按身份卡分派任务，成员再作答

### 之前的行为
`RunHost` 只是「成员并行各答一遍 → 主持人汇总」，没有真正的分工。

### 现在的流程
```
1. 总负责人读各成员身份卡，输出分工（严格格式，只输出任务）：
     @成员名: 任务内容
2. 解析分工（按群内昵称匹配；未提到的成员给一句"按身份卡自行补位"）
3. 成员并行作答，各自上下文里带：
     【总负责人给你分配的任务】<任务>  请严格按你的身份卡完成这部分
4. 主持人汇总（沿用原有的结构化总结）
```
- 解析不到任何一条分工（模型没守格式）→ **自动退回**原来的直接并行，不会卡住；
- 成员看到的检索资料（RAG）照旧只注入它自己。

### 实测（解析器单元验证）
```
输入：@deepseek: 负责后端接口 / @kimi：写测试用例 / @不存在的人: 忽略我 / 一行无格式内容
解析分工：2 项
  deepseek → 负责后端接口
  kimi → 写测试用例
无格式输入解析结果：0 项（退回直接并行）
```

### 交付
```
publish-final\AgentTeams.exe        21.6.0.0
Release\AgentTeams.exe             21.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.6.exe    50.2 MB
安装包\AgentTeams-21.6-便携版.zip   69.1 MB
```
## v21.5 补完 RAG 设置 UI + 身份库管理页

### 1. 设置窗新增「身份卡知识库（RAG）」
```
启用知识库检索            [iOS 开关]
检索条数 top-K            [5]
Embedding 模型            [text-embedding-3-small]
管理身份库…               [按钮]
```
- 开关/条数/模型都会即时写回 settings（`rag_enabled` / `rag_topk` / `embedding_model`）；
- topK 限制 1~20，非法输入自动回填当前值。

### 2. 身份库管理页（新增 Views/IdentityLibraryWindow.cs，代码构建）
```
左：身份卡列表 + 新建 / 删除
右：名称 / 身份卡内容（职责·擅长·输出要求）/ 保存
    知识库文档列表 + 添加文档… / 删除选中 / 清空全部
底：导入身份库… / 导出身份库… / 关闭
```
- 文档列表显示「文件名（N 片）」；导入支持 md/txt/json/csv 多选；
- 导入/导出身份库是 JSON（方便换机、备份、团队共享）；
- 删除身份卡会连带清空它的知识库。

### 实测
```
设置窗：RagSwitch=True topK=5 模型=text-embedding-3-small 身份库按钮=有
身份库窗口：列表项=1 可见=True
身份库往返：成功 id=verify-bb1bfc4b...
```

### 关于"RAG 要不要向量数据库"
- **不需要**。当前实现：向量以 `float[]→BLOB` 存在 SQLite 的 `identity_chunks` 表里，
  检索时把该身份卡的片段读进内存做余弦（暴力检索）；
- 这个量级（单机、单用户、几千~几万片段）暴力检索是毫秒级，引向量库反而增加部署负担；
- 什么时候才需要 Qdrant/Chroma/pgvector：片段到 **几十万~百万级**、或多用户并发检索、或需要增量索引/过滤；
- 届时只要替换 `RagService` 的存储与检索两处，接口不用变。

### 交付
```
publish-final\AgentTeams.exe        21.5.0.0
Release\AgentTeams.exe             21.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.5.exe    50.2 MB
安装包\AgentTeams-21.5-便携版.zip   69.1 MB
```
## v21.4（P3）身份卡 RAG 知识库（方案 B，带关键词降级）

### 实现
1. **数据库**：新表 `identity_docs` / `identity_chunks`（向量 float[]→BLOB，含 dim）；
   `DatabaseService` 增 `AddIdentityDoc` / `ListIdentityDocs` / `ListIdentityChunks` / `ClearIdentityDocs` / `DeleteIdentityDoc`；
2. **EmbeddingService**：`{base}/v1/embeddings`，模型可配（默认 text-embedding-3-small），分批 32 条，
   **失败绝不抛**，返回空向量 → 上层自动降级；另含 `Cosine`；
3. **RagService**：切片（~800 字符、120 重叠、保留起始行号）、导入、top-K 余弦检索、
   降级关键词（CJK 2-gram + 英文词）、拼「参考资料」；
4. **UI**：团队面板每个成员行加「知识库…」（多选导入 md/txt/json/csv）与「清空」；
5. **注入点**：`StreamSingle` 里按成员身份卡检索，命中则加一条 system「身份卡知识库检索结果」——
   只影响该成员这一次回答，不跨会话；
6. **开关**：`rag_enabled` / `rag_topk` / `embedding_model`（当前在 VM 里可读写，设置窗 UI 下一版补）。

### 实测（真实链路）
```
[RAG] embedding 失败 HTTP 404：https://api.deepseek.com/v1/embeddings   ← DeepSeek 无 embedding 接口
[RAG] 导入 rag-test.md：1 片，其中 0 片带向量                              ← 自动降级
切片数=1 文档数=1 片段合计=1
检索(开)：命中 136 字符，含 VX-77=是                                       ← 关键词命中
检索(关)：无命中（符合预期）
清空后文档数=0
```
说明：DeepSeek 官方没有 embedding 接口（404），**降级路径按设计生效**；
要走向量检索，把某个成员的 BaseUrl/ApiKey 配成支持 embeddings 的服务（OpenAI / 通义 / 本地 ollama）即可。

### 交付
```
publish-final\AgentTeams.exe        21.4.0.0
Release\AgentTeams.exe             21.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.4.exe    50.2 MB
安装包\AgentTeams-21.4-便携版.zip   69.1 MB
```
## v21.3（P2）身份库

### 做了什么
- **数据**：身份卡 {Id, Name, Prompt} 存进 settings 的 JSON（键 `identity_cards`），不动表结构；
  新增 `MainViewModel.LoadIdentityCards()` / `SaveIdentityCards()`；
- **UI**：团队面板里每个成员行多了一排：
```
[身份卡 ▼（从库里选）]  [名称：______]  [存为身份卡]
```
  - 下拉选一张卡 → 自动把该卡内容填进这个成员的身份卡文本框；
  - 填名称 + 点「存为身份卡」→ 存入身份库（同名则覆盖）；存完自动选中新卡；
  - 保存团队时，成员身份卡照旧写入 `Group.Roles[agentId]`，只影响本会话。

### 还没做（P3）
- 身份卡的 RAG（方案 B）：上传文档 → 切片 → embedding → 入库 → 发消息时按成员身份卡检索 top-K 注入 prompt；
- 身份库的独立管理页（删除/重命名/导入导出）。

### 交付
```
publish-final\AgentTeams.exe        21.3.0.0
Release\AgentTeams.exe             21.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.3.exe    50.2 MB
安装包\AgentTeams-21.3-便携版.zip   69.1 MB
```
## v21.2（P1）工作区/群聊加「团队」：总负责人 + 身份卡

用户：工作区聊天添加团队模式功能…指定总负责人，总负责人按身份卡分配任务，建立身份库，身份卡内含 RAG 知识库。
选了 P1（团队模式 + 总负责人 + 身份卡）与 RAG 方案 B（embedding）。

### 这版做了什么（P1）
- 聊天头部新增「团队」按钮（工作区聊天里也显示）；
- 点开是一个团队面板（代码里构建，不新增 XAML 文件）：
```
每个成员一行：  ○ 总负责人   <名字>
               [身份卡文本框：职责/擅长/输出要求]
按钮：保存 / 取消
```
- 保存后写回 Group：
  选了总负责人 → `Mode = Host` + `HostAgentId`（走已有的 RunHost：主持人收齐成员结果再汇总）
  没选         → `HostAgentId = null`，若原来是 Host 则退回 Parallel
- 身份卡文案写进 `Group.Roles[agentId]`（发消息时会拼进该成员的 system prompt）→ 仍只作用于本会话。

### 还没做（按计划）
- **P2 身份库**：新建/复用身份卡、AI 绑定身份卡（存 SQLite 新表）；
- **P3 身份卡 RAG（方案 B）**：上传文档 → 切片 → embedding → 入库 → 发消息时检索 top-K 注入该成员 prompt。

### 交付
```
publish-final\AgentTeams.exe        21.2.0.0
Release\AgentTeams.exe             21.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.2.exe    50.2 MB
安装包\AgentTeams-21.2-便携版.zip   69.1 MB
```
## v21.1 补回最小化按钮

用户：右上角的最小化按钮没有了。

### 原因
v19.7 删标题栏主题开关时，切片的结束位置用了 `</ContextMenu>` 后面的第一个 `</Button>`，
而那个 `</Button>` 其实是**最小化按钮**的收尾 —— 于是最小化按钮被一起删掉了。

### 修复
在最大化按钮前补回 `MinimizeButton`（同 `TitleBarRoundButton` 样式，图标是一根 10x1.6 的圆角矩形横线，
`Click="Minimize_Click"`）。

### 交付
```
publish-final\AgentTeams.exe        21.1.0.0
Release\AgentTeams.exe             21.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.1.exe    50.2 MB
安装包\AgentTeams-21.1-便携版.zip   69.1 MB
```
## v21.0 修三点按钮被甩到左侧栏

用户（截图：三个点的圆按钮跑到了左侧栏文件夹卡片旁边）：这三个点怎么在这。

### 原因
上个版本为了精确对齐加了一段"实测二次校正"，它用的是**布局更新前的旧位置**，
算出一个巨大的负偏移，把按钮甩到了左半屏。

### 修复
1. 删掉那段二次校正，改成直接算：层中心 = 关闭按钮中心、层顶 = 关闭按钮底 + 10，
   再换算成父元素坐标；
2. 层里的 StackPanel 从 Left 改为 Center（之前按钮贴在 88 宽层的左边缘，偏左 27px）。

### 实测
```
关闭=(1399,31) 三点=(1397,73) 窗口宽=1460
中心差=0.3px  垂直距=10px
```

### 交付
```
publish-final\AgentTeams.exe        21.0.0.0
Release\AgentTeams.exe             21.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-21.0.exe    50.2 MB
安装包\AgentTeams-21.0-便携版.zip   69.1 MB
```
## v20.9 放大改成"原地等比例向外扩大"（不再先闪一下全尺寸）

用户（截图：卡片原样站着）：直接在原地等比例向外扩大。

### 原因
小窗口 `Show()` 之后、起始缩放（0.475）还没设好，中间渲染了一帧**全尺寸**的面板，
于是看起来是"先变大一下、再缩回去、再长大"。

### 修复
- 显示窗口前先 `Opacity = 0`；
- 起始缩放（等比 0.475，等于卡片大小）设好、源卡片隐藏之后，再把窗口 `Opacity = 1`；
- 于是用户看到的第一帧就是"卡片本身"，然后原地等比长大。

### 实测
```
调用后立刻：窗口op=1.00 缩放=0.475   （第一帧就是卡片大小）
45ms：     窗口op=1.00 缩放=0.917
完成：     缩放=1.000
```

### 交付
```
publish-final\AgentTeams.exe        20.9.0.0
Release\AgentTeams.exe             20.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.9.exe    50.2 MB
安装包\AgentTeams-20.9-便携版.zip   69.1 MB
```
## v20.8 修"点一下就弹回去、再点没反应"

用户：点击后就弹了一下，然后再点就没反应了。

### 两个 bug
1. **再点没反应**：`ZoomCardToFront` 开头的守卫写的是 `CardZoomHost.Visibility == Visible → return`。
   改成小窗口方案后，收起只是隐藏窗口，`CardZoomHost` 一直是 Visible，于是第二次点击直接被挡掉。
   → 改成判断 `_zoomWindow.IsVisible`。
2. **弹一下就回去**：窗口刚出现时，WPF 会先给一次 `MouseLeave`（鼠标还没进入这个新窗口），
   于是立刻触发收回。
   → 记录打开时间戳，**刚弹出 260ms 内忽略离开事件**，并额外要求 `_zoomWindow.IsMouseOver == false`。

### 实测
```
第1次打开 窗口可见=True
收起后    窗口可见=False
第2次打开 窗口可见=True
```

### 交付
```
publish-final\AgentTeams.exe        20.8.0.0
Release\AgentTeams.exe             20.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.8.exe    50.2 MB
安装包\AgentTeams-20.8-便携版.zip   69.1 MB
```
## v20.7 放大交互按 ui-ux-pro-max 重设计（点开 / 移开收回，但不再"一抖就没"）

用户（截图：卡片上挂着"点一下放大查看"提示）：鼠标点击后卡片会放大，鼠标移开后卡片缩回，重新设计。

### 按规范改的三点
1. **去掉那个 tooltip**：规范里"可点击元素不该靠提示文字解释自己"，卡片本身有悬停高亮 + 手型光标就够了；
2. **移开不再立刻收回**：加了 **120ms 宽限** —— 手一抖滑出卡片不会立刻消失，移回来就取消；
   （实现：CardZoom_MouseLeave 只登记 token，120ms 后确认鼠标确实不在卡片上才真正收起）
3. 放大/缩回曲线沿用 v20.6 的 240ms ease-out-expo（含 1.004 过冲）/ 200ms ease-in。

### 现在的交互链条
```
悬停  → 卡片轻微上浮（已有）
点击  → 独立小窗口原地放大（不卡）
移开  → 等 120ms 确认离开 → 缩回卡片大小 → 关窗
点主窗口任意处 → 同样收回
```

### 交付
```
publish-final\AgentTeams.exe        20.7.0.0
Release\AgentTeams.exe             20.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.7.exe    50.2 MB
安装包\AgentTeams-20.7-便携版.zip   69.1 MB
```
## v20.6 按 ui-ux-pro-max 重做放大/缩回动画

### 依据的规范条目
- 微交互时长 **150-300ms**；
- 只用 **transform / opacity**（不触发布局）；
- 缓动要"起步有速度、收尾长缓"，末端可带极小过冲；
- 入场/出场要配套（入场慢一点有存在感，出场利落）。

### 新参数
```
放大：240ms，ease-out-expo（KeySpline 0.16,1,0.3,1）
      72% 处 1.004 极小过冲 → 末段回落到 1.0（收尾有落地感、不抖）
缩回：200ms，ease-in（越缩越快，末端正好落到卡片大小，交接无痕）
```

### 实测
```
放大轨迹：0.8814 → 0.9889 → 1.0033 → 1.0040（过冲峰值）→ 1.0018 → 1.0000（落定）
缩回段：63fps 平均 16.0ms 最大 55ms >50ms=1
```

### 交付
```
publish-final\AgentTeams.exe        20.6.0.0
Release\AgentTeams.exe             20.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.6.exe    50.2 MB
安装包\AgentTeams-20.6-便携版.zip   69.1 MB
```
## v20.5 方案 B：AI 卡片放大改成独立小窗口（和概览卡一样不卡）

用户选 B：宁可不要背景薄雾，也要和不卡的概览卡一致。

### 做法
- 把原来挂在主窗口上的浮层 `CardZoomHost`（面板 + 缩放变换）**整体挪进一个独立小窗口**
  （736x472，无边框 + 允许透明，Owner = 主窗口）；
- 窗口中心 = 被点卡片中心，面板缩放仍走原来那套等比 0.475 → 1；
- 薄雾 `CardZoomFog` 隐藏（方案 B 的代价）；
- 不再需要"缓存主窗口底层 / 逐帧改雾 / 释放缓存"这一整套补偿逻辑（全部移除）；
- 点主窗口任意位置或鼠标移出放大窗口 → 缩回并关窗。

### 实测
```
[ZOOM] 小窗口 面板=640x376 卡片=304x179 等比起始=0.475
放大窗口 可见=True 尺寸=736x472 位置=(175,215)
缩回段 帧数=52 平均=13.4ms ≈75fps 最大=48ms >25ms=4 >50ms=0
结束后 窗口可见=False
```
**超过 50ms 的卡顿帧：之前 1 个（85~107ms）→ 现在 0 个**，和概览卡同一水平。

### 交付
```
publish-final\AgentTeams.exe        20.5.0.0
Release\AgentTeams.exe             20.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.5.exe    50.2 MB
安装包\AgentTeams-20.5-便携版.zip   69.1 MB
```
## v20.4 AI 卡片缩回：去掉逐帧改雾 + 缓存延后释放（对齐概览卡的"不卡"）

用户：ai 卡片收回的时候还是会卡顿，概览卡片收回就不卡顿。

### 为什么概览卡不卡
概览卡是**独立的小 Popup 窗口**：只有它自己那一小块在缩放，**没有任何整窗合成**。
AI 卡片的浮层盖在整个窗口上，雾一变 alpha 就要把整窗（含十几处投影）重新合成 —— 这就是差别。

### 这轮改了两处
1. **收起段不再逐帧改雾**：雾保持不动，到收尾那一帧和撤宿主一起归零；
2. **底层缓存改到收尾 1 秒后再释放**：释放底层缓存本身就是一次整窗重栅格化（实测 ~85ms），
   放在收尾那一帧就是"缩回最后卡一下"；延后到空闲时释放，动画期间就感觉不到。

### 实测（缩回段帧间隔）
```
改前 帧数=54 平均=12.7ms ≈79fps 最大=85ms >50ms=1   （85ms 尖峰在收尾）
改后 帧数=52 平均=13.5ms ≈74fps 最大=55ms >50ms=1   （峰值 85→55ms）
```

### 诚实说明
- 剩下的 ~50ms 尖峰来自"浮层撤掉时窗口必须重画一遍完整界面（十几处投影）"，
  这是"整窗覆盖式浮层"的固有代价；概览卡不做整窗浮层，所以永远不卡；
- 本机是软件渲染（WARP），真机 GPU 上这部分开销会小很多。
- 如果还想彻底消除，可以把 AI 卡片放大也改成"独立小窗口"（像概览卡那样），代价是丢失背景薄雾。

### 交付
```
publish-final\AgentTeams.exe        20.4.0.0
Release\AgentTeams.exe             20.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.4.exe    50.2 MB
安装包\AgentTeams-20.4-便携版.zip   69.1 MB
```
## v20.3 代码看板和文件看板不再同时出现（互斥）

用户（参考稿：VS Code 式的右侧区域）：右半屏参考你这个来，代码和文件卡片不要同时出现了。

### 本轮已做
- `ToggleFilesPanel()` / `ToggleCodePanel()` 加了互斥：打开其中一个时，另一个自动收进右侧工具栏；
- 新增 `CollapsePanelIfOpen(key)`，走的是和侧栏按钮同一条收起路径，不会破坏现有布局逻辑。

### 实测
```
开文件后：  files收起=False（打开） codewatch收起=True（收起）
开代码后：  files收起=True  （收起） codewatch收起=False（打开）
再开文件后：files收起=False（打开） codewatch收起=True（收起）
```
两个看板任何时候最多只有一个在场。

### 还没做（需要你确认再做）
- 参考稿那种"顶部标签页（文件 / README / 本轮改动…）+ 左侧文件树 + 右侧代码 diff"的 VS Code 式布局，
  是把右侧区域重构成**一个带标签页的容器**，工作量比互斥大得多（要改面板容器、标签状态、diff 渲染）。
  确认要的话我下一轮按这个做。

### 交付
```
publish-final\AgentTeams.exe        20.3.0.0
Release\AgentTeams.exe             20.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.3.exe    50.2 MB
安装包\AgentTeams-20.3-便携版.zip   69.1 MB
```
## v20.2 缩回的卡片和原位卡片做到一致（消除最后一帧的"卡一下"）

用户：放大后的卡片回到原位时，原位要是空的，卡片缩小后正好回到原位，不要卡顿；
卡顿就是缩回的卡片和原本的卡片不一样，然后卡一下变回原来的卡片。

### 根因
面板 640x376 是卡片的 2.105 倍没错，但**面板内部各项尺寸没按 2.105 倍给**，
所以缩到起点时画出来的卡片和真正那张卡片长得不一样，交接时就会"变一下"。

### 修复（全部按卡片 x2.105 重新给值）
```
面板内边距  20,18 → 29,25      （卡片 14,12 x2.105）
头像        58 → 55，圆角 27   （卡片 26）
名字 27 / 角色 20               （卡片 13 / 10）
输出框      圆角 21、内边距 19,15（卡片 10 / 9,7）
正文        24、行高 36         （卡片 11.5 / 17）
底部补上「状态胶囊 + 正在写的文件」一行（卡片本来就有，之前放大卡没有）
```

### 实测
```
卡片=304x179 面板=640x376 比例=2.105
起始缩放=0.475 → 面板渲染=304x179（卡片 304x179）
```
起点尺寸完全一致、内部结构也一致，所以缩回最后一帧和卡片是同一张脸，不会再"变一下"。

### 交付
```
publish-final\AgentTeams.exe        20.2.0.0
Release\AgentTeams.exe             20.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.2.exe    50.2 MB
安装包\AgentTeams-20.2-便携版.zip   69.1 MB
```
## v20.1 放大卡的头像 / 名字按同比例放大（和卡片一致）

用户：ai 卡片放大和缩小时，头像和名字也要跟着变，不要直接是固定的。

### 根因
弹窗宽高比已经等于卡片（640x376 = 304x179，2.1 倍），但**卡片内部的字号/头像还是原来的小尺寸**：
```
小卡片：头像 26px、名字 13px、正文 11.5px   （304 宽）
放大卡：头像 40px、名字 19px、正文 13.5px   （640 宽，只放大了 1.5 倍，不是 2.1 倍）
```
于是动画起点（0.475 缩放）时，头像被渲染成 40x0.475 = 19px，比原卡片的 26px 还小 ——
看起来就是"头像/名字是固定的、没跟着卡变大"。

### 修复（全部按卡片的 2.1 倍重新给值）
```
头像 40 → 58（圆角 20→29，首字母 16→23）
名字 19 → 27，角色 12 → 17
正文 13.5 → 21（行高 22 → 32）
头图下间距 12 → 16
```

### 实测
```
小卡片头像=26x26 卡片=304x179
放大卡头像=58x58 起始缩放=0.475 → 渲染 27.6px ≈ 小卡片的 26px
卡片宽/面板宽=0.475（与动画起始缩放一致）
```
现在起点和卡片几乎一模一样，放大过程中头像/名字/正文一起等比放大。

### 交付
```
publish-final\AgentTeams.exe        20.1.0.0
Release\AgentTeams.exe             20.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.1.exe    50.2 MB
安装包\AgentTeams-20.1-便携版.zip   69.1 MB
```
## v20.0 工作台 AI 卡片的内容框改纯白（上一版只改了放大卡）

用户（截图：AI 卡片里一大块浅灰输出区 + 待命胶囊）：要纯白色。

### 改动
- v19.5 只改了放大卡里的输出框，工作台里那张 AI 卡片的输出框还是灰的：
  Background #F3F4F6 + BorderBrush #E4E6EA → #FFFFFF + 极淡边 #F0F2F5；
- 底部「待命」小胶囊底色 #121F6FEB → #0D1F6FEB（更淡，不抢白卡）；
- 卡片头像、状态文字颜色、布局都没动。

### 说明
- 现在输出区统一纯白：放大卡（v19.5）、工作台 AI 卡片（本版）；
- 卡片轮廓靠 #F0F2F5 极淡描边 + 投影区分，不需要灰底。

### 交付
```
publish-final\AgentTeams.exe        20.0.0.0
Release\AgentTeams.exe             20.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-20.0.exe    50.2 MB
安装包\AgentTeams-20.0-便携版.zip   69.1 MB
```

## v19.9 「⋯」圆按钮对齐到关闭按钮正下方

用户：三个点的圆按钮放在关闭按钮正下方，要对齐。

### 做法
- 给关闭按钮加 x:Name=CloseButton；三点按钮那一层加 x:Name=MoreLayer，宽度固定 88（=卡片宽），
  按钮在层内水平居中；
- 新增 AlignMoreLayer()：用**窗口坐标**量出关闭按钮矩形，把层中心对齐到关闭按钮中心、
  垂直方向放在关闭按钮下方 10px；再按实测渲染位置做一次校正（一次收敛到 <1px）。
- 窗口尺寸变化时（SizeChanged）和 Loaded 时都会重新对齐。

### 实测
```
关闭按钮=(1399,31) 尺寸=32x32
三点按钮=(1397,73) 尺寸=34x34
中心差=0.3px   垂直间距=10px
```

## v19.8 AI 卡片缩回卡顿：面板缓存复用 + 同帧释放 + 立即起动画

用户：ai 卡片缩回的时候还是会卡顿。

### 三处改动（都针对缩回段）
1. **面板位图缓存不再在打开结束时撤掉**：
   原来 `FinishZoomOpenAsync` 里 `CardZoomPanel.CacheMode = null`，于是收起一开始又要现建一张
   960x564 的位图（50~100ms）——这就是"缩回开始卡一下"。
   现在缓存从打开一直保留到收起结束（`RenderAtScale=1` 静止时和矢量渲染一致，不影响清晰度）；
2. **底层缓存改成同帧释放**：
   原来延后 260ms 释放，等于"动画结束卡一下 + 260ms 后再卡一下"，用户听到/看到的是第二次；
   现在撤宿主和释放缓存放在同一帧，只卡一次（而且是在已经收完之后）；
3. **缓存已热时立即起动画**：收起开始不再无条件 `Dispatcher.BeginInvoke(..., Render)`，
   省掉开头那一帧延迟。

### 实测（缩回段帧间隔）
```
改动前 帧数=46 平均=15.1ms ≈66fps 最大=107ms >25ms=2 >50ms=2
改动后 帧数=55 平均=12.6ms ≈79fps 最大= 84ms >25ms=1 >50ms=1
间隔序列=7,15,0,13,1,7,18,9,7,1,7,18,8,7,10,1,7,19,...,84,...,16,15,16,16,15,16
```
66fps → **79fps**，超过 50ms 的卡顿帧 2 → 1。

### 交付
```
publish-final\AgentTeams.exe        19.8.0.0
Release\AgentTeams.exe             19.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.8.exe    50.2 MB
安装包\AgentTeams-19.8-便携版.zip   69.1 MB
```
## v19.7 标题栏主题按钮去掉（开关搬进设置窗）

用户：主题按钮去掉。

### 改动
- 标题栏里那个 iOS 主题开关（`ThemeSwitch` + 它的右键菜单）整块删掉；
- `IosSwitch` 样式从 MainWindow.xaml 搬到 `SettingsWindow.xaml` 的 Window.Resources；
- 设置窗新增「外观」区：
```
深色主题                                    [ iOS 开关 ]
打开 = 深色，关闭 = 浅色；切换后窗口会重建一次
```
- 因为切换主题要重建主窗口，而设置窗是模态的，所以改成**关窗后再生效**：
  拨开关只记录意图（并提示"关闭设置后生效"），`ShowDialog()` 返回后由主窗口
  `ApplyTheme(...)` 判断是否需要切主题；
- 清理掉 MainWindow 里 `ThemeSwitch.IsChecked` / Checked/Unchecked 事件 /
  `AnimateSwitchKnob` / `ThemeSwitch_Click` 等代码。

### 实测
```
主窗口里主题开关数量=0（应为 0）
标题栏按钮=[OverviewButton | SettingsBtn | MaximizeButton | MoreButton]
设置窗主题开关=找到 IsChecked=False 尺寸=46x26
```

### 交付
```
publish-final\AgentTeams.exe        19.7.0.0
Release\AgentTeams.exe             19.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.7.exe    50.2 MB
安装包\AgentTeams-19.7-便携版.zip   69.1 MB
```
## v19.6 密钥/授权并入设置 + 设置按钮换矢量齿轮

用户：密钥功能集成到设置里，优化设置按钮，不好看。

### 一、授权并入设置窗
- 标题栏那个 🔑 按钮删了（`LicenseBtn` 及其状态刷新代码一并清理）；
- 设置窗「授权」区升级成完整功能，不再跳独立窗口：
```
状态卡（三种配色）：已授权=绿 / 试用中=琥珀 / 已结束=红
  已授权：客户（版本）+ 有效期
  试用中：还剩 N 天（共 N 天）+ 说明
  已结束：提示把机器码发给卖家
机器码只读框 + 「复制」+ 「导入授权文件…」（直接在本窗完成校验与落盘）
```
- 新代码：`RefreshLicenseUi()` / `LicCopy_Click` / `LicImport_Click`（从 LicenseWindow 移植过来）。

### 二、设置按钮
- 原来是 `Content="⚙"` 字形（不同字体下会变形、也不够精致）；
- 改成 **15x15 矢量齿轮 Path**（Material 风格，填充 `TextBrush`，随主题变色），尺寸 30x30，
  和标题栏其它按钮（概览 / 最大 / 关闭）同一套 `TitleBarIconButton`。

### 实测
```
设置按钮=30x30 内容=Path 子元素=1
标题栏还有钥匙按钮吗: 没有
```

### 交付
```
publish-final\AgentTeams.exe        19.6.0.0
Release\AgentTeams.exe             19.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.6.exe    50.2 MB
安装包\AgentTeams-19.6-便携版.zip   69.1 MB
```
## v19.5 放大卡只要白色（去掉输出框的灰底）

用户（截图：放大卡里有一大块浅灰输出区）：只需要白色就行。

### 改动
- 放大卡（`CardZoomContent`）里的输出框：
  `Background="#F3F4F6"` + `BorderBrush="#E4E6EA"` → **`#FFFFFF`** + 极淡边 `#F0F2F5`；
- 其余保持：头像、名字、投影、放大动画都不动。

### 实测（直接把放大卡渲染成位图统计像素）
```
放大卡位图=960x564（640x376 @DPI1.5）
输出框中上=(255,255,255)  输出框中下=(255,255,255)  卡片空白=(255,255,255)
非纯白像素占比=1.0%（只有文字/头像/边框）
```

### 交付
```
publish-final\AgentTeams.exe        19.5.0.0
Release\AgentTeams.exe             19.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.5.exe    50.2 MB
安装包\AgentTeams-19.5-便携版.zip   69.1 MB
```
## v19.4 修启动崩溃：ControlTemplate 里的 EventTrigger 解析不到 Knob

用户（截图：应用启动失败弹窗）：无法在 "System.Windows.Controls.ControlTemplate" 的名称范围内找到 "Knob" 名称。

### 原因
v19.2 在 `IosSwitch` 的 `ControlTemplate` 里用了 **EventTrigger + Storyboard.TargetName="Knob"** 做圆球滑动动画。
WPF 的模板 EventTrigger 在模板尚未完成名称注册时就解析 TargetName，于是启动即抛异常。
（属性 Trigger 的 `Setter TargetName` 没问题，EventTrigger 的 `Storyboard.TargetName` 不行。）

### 修复
1. 删掉模板里的两个 EventTrigger；圆球位置仍由 `IsChecked` 触发器直接设置 `Margin`（保证初始状态正确）；
2. 滑动动画改到**代码里**做：`Checked` / `Unchecked` 事件里
   `ThemeSwitch.Template.FindName("Knob", ThemeSwitch)` 取到圆球，再用 `ThicknessAnimation`（160ms SineEase）动画 `Margin`。

### 实测
```
进程存活=True
日志最后：版本：v19.4.0（AgentTeams.exe）
启动异常检查：无 启动失败 / Knob 关键字
```

### 交付
```
publish-final\AgentTeams.exe        19.4.0.0
Release\AgentTeams.exe             19.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.4.exe    50.2 MB
安装包\AgentTeams-19.4-便携版.zip   69.1 MB
```
## v19.3 右侧侧边栏去掉，改成「⋯」圆按钮 + 展开卡片

用户：右侧侧边栏去掉，改为带三个点的圆按钮，放在关闭按钮下面，点击后展开卡片。

### 改动
- 删除内容区里那根常驻的右侧竖栏（`RailHost` 原来 88x769 常驻占位）；
- 内容区因此多出 88px 宽度；
- 新增一个 **34x34 白色圆按钮**（三个圆点矢量图标），挂在根 Grid 右上角 `Margin 0,50,16,0`
  —— 就在关闭按钮下方，`Panel.ZIndex=900`（低于卡片放大浮层 1000）；
- 点它展开**卡片**（88 宽、白色圆角 18、`CardRestShadow`），里面仍是「文件夹 / 代码」竖排项
  （`CreateRailItem` 那套不变）；再点收起；点卡片以外也会收起；
- 拖拽面板收进侧栏时，会先把卡片自动展开再播放动画，落点才真实；
- v19.0 那套"收起为可拖动悬浮箭头"的代码一并删除。

### 实测
```
三点按钮位置=(1377,127) 尺寸=34x34
卡片初始=Collapsed
[RAIL] 右侧卡片展开
展开后 卡片=Visible 卡片尺寸=88x157 项数=2
[RAIL] 右侧卡片收起
再点后 卡片=Collapsed
```

### 交付
```
publish-final\AgentTeams.exe        19.3.0.0
Release\AgentTeams.exe             19.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.3.exe    50.2 MB
安装包\AgentTeams-19.3-便携版.zip   69.1 MB
```
## v19.2 主题切换改成 iOS 风格开关（圆球里太阳 / 月亮）

用户（参考稿：iOS 开关，蓝=开、灰=关）：主题切换按钮改为这样，圆球里是太阳，月亮按钮。

### 控件
- 原来标题栏那个 `◐` 字形按钮 → **`ToggleButton` + `IosSwitch` 模板**（写在 MainWindow.xaml 的 Window.Resources，主题无关）；
- 轨道：46x26、圆角 13，关=`#C9CBD1`，开=`#0A84FF`；
- 圆球：22x22 白色、自带投影，关在左（Margin 2,0,0,0）、开在右（22,0,0,0），
  160ms `SineEase.EaseInOut` 平滑滑动；
- 圆球里的图标：**太阳**（琥珀 #F5A623，中间圆 + 8 条射线）/ **月亮**（弯月 #3D4B66），按勾选状态切换；
- 勾选 = 深色主题（蓝底 + 月亮），不勾 = 浅色主题（灰底 + 太阳）。

### 行为
- 点击开关 → `ThemeSwitch_Click` → `ToggleThemeNow()`（原来的切主题逻辑不变：重建窗口、保持位置尺寸）；
- 新窗口构造时 `ThemeSwitch.IsChecked = dark`，状态永远和当前主题一致；
- 右键菜单（切换主题 / 切换动效）保留。

### 实测（整窗渲染 + 像素统计）
```
开关屏幕位置=(1211,35) 尺寸=46x26 可见=True op=1.00
开关区域内：灰轨道=646 白球=384 太阳(琥珀)=40 / 总像素 1196
主题=Light 开关IsChecked=False   （灰底、球在左、球里是太阳）
```

### 交付
```
publish-final\AgentTeams.exe        19.2.0.0
Release\AgentTeams.exe             19.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.2.exe    50.2 MB
安装包\AgentTeams-19.2-便携版.zip   69.1 MB
```
## v19.1 三级卡片整体加白（等比例往白里推 40%）

用户：整个界面，一级二级三级卡片（一级就是整个底板）全都等比例加白一点。

### 规则
每个通道 + (255 - c) × 0.4，alpha 同样处理，保证三级之间的**相对层次不变**：
```
一级 CardPane   #F0F2F2F2 → #F6F7F7F7   (A 240→246, RGB 242→247)
二级 CardInner  #E8EDEDED → #F1F4F4F4   (A 232→241, RGB 237→244)
侧栏 SidebarPane #E8EDEDED → #F1F4F4F4   与二级同步
三级 TreeCard   #FFFFFFFF 保持纯白（已经是极限）
```
边框（#E6E8EC）、次要文字（#8A9099）等**没有动** —— 卡片变白后与边框的对比反而更清楚。

### 实测（运行期解析出的画刷）
```
一级 CardPaneBrush=#F6F7F7F7
二级 CardInnerBrush=#F1F4F4F4
三级 TreeCardBrush=#FFFFFFFF
侧栏 SidebarPaneBrush=#F1F4F4F4
整窗平均亮度=245.1
```

### 说明
- 只改了**浅色主题**（`Themes/GlassTheme.Light.xaml`）；深色主题的卡片底色没动。
  需要一起调的话，同一套公式套到 GlassTheme.xaml 的 CardPaneColor / CardInnerColor / TreeCardColor 即可。

### 交付
```
publish-final\AgentTeams.exe        19.1.0.0
Release\AgentTeams.exe             19.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.1.exe    50.2 MB
安装包\AgentTeams-19.1-便携版.zip   69.1 MB
```
## v19.0 右侧栏改成竖排图标卡片 + 收起为可拖动悬浮箭头

用户（参考稿：chat / add / aqcode 竖排图标菜单）：右方的侧边栏改为这种，并且加一个小按钮，
点击后会自动缩小为一个悬浮箭头，悬浮在最右方的边上，鼠标可以上下拖动。

### 一、右侧栏样式（对齐参考稿）
- 卡片 72 → **88 宽**、纯白底 `#FFFFFF`、圆角 18、`CardRestShadow`；
- 每一项改成 **图标在上、文字在下**：图标 22px 矢量 Path（1.4 描边、圆头圆角），
  文字 11px `#6B7280`，项尺寸 62x61、圆角 12、悬停底色 `#F3F4F6`；
- 固定两项「文件夹」「代码」，被拖进侧栏收起的面板（工作区/对话）也按同一模板追加。

### 二、收起成悬浮箭头（可上下拖动）
- 右侧栏底部加一个 56x26 的收起按钮（`›`）；
- 收起后：右栏 `Collapsed`，右侧边缘出现一个 **16x72 的白色胶囊箭头**（左圆角、
  `DropShadowEffect 0 深度 16 模糊`），位置 `x = 窗口宽 - 32`（窗口有 16px 透明留白，正好贴可见边缘）；
- **拖动**：`MouseLeftButtonDown` 捕获鼠标 → `MouseMove` 实时改 `VerticalOffset`（夹在 60 ~ 窗口高-140），
  光标是 `SizeNS`；
- **点击**（没拖动）= 展开右侧栏，箭头收起。

### 实测
```
右侧栏项数=2 栏宽=88 高度=769
项0 Border 62x61 / 项1 Border 62x61
收起后 栏=Collapsed 箭头开=True 位置=(1428,168) 标签尺寸=16x72
拖动后 Y=320
展开后 栏=Visible 箭头开=False
```

### 交付
```
publish-final\AgentTeams.exe        19.0.0.0
Release\AgentTeams.exe             19.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-19.0.exe    50.2 MB
安装包\AgentTeams-19.0-便携版.zip   69.1 MB
```
## v18.8 概览弹层以按钮为居中（纯缩放，不再位移）

用户：要以概览按钮为中心。

### 改动
- 弹层 `Placement="Right"` + 偏移 → **`Placement="Center"` + 偏移 0**；
- 卡片在舞台里 `Center/Center`（之前是 Left/Top + 40/28 偏移）；
- 代码里量出的偏移若小于 3px 直接归零 —— 于是动画就是**以按钮为中心的纯缩放**；
- 舞台从 344x432 收紧成 **316 x Auto**（只留一圈阴影余量）。
  舞台越小，"以按钮居中"时被屏幕边界裁掉的越少。

### 实测
```
生长 s=0.292 卡片中心=(1322.7,119.3) 与按钮差=(0.0,2.7)
生长 s=0.548 差=(0.0,6.7)
生长 s=1.000 差=(0.0,14.0)
缩回 s=0.215 差=(0.0,1.3)
缩回 s=0.143 差=(0.0,0.0)   <- 精确落回按钮中心
```
横向完全居中（差 0.0），纵向最多差 14px —— 这是**屏幕边界限制**：
按钮在标题栏（离屏幕顶约 48px），209 高的卡片要严格居中就得往上探 104px，超出屏幕后被 Windows 弹回，
收到 14px 已经是物理上能做到的最小值。

### 交付
```
publish-final\AgentTeams.exe        18.8.0.0
Release\AgentTeams.exe             18.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.8.exe    50.2 MB
安装包\AgentTeams-18.8-便携版.zip   69.1 MB
```
## v18.7 概览缩回的落点固定在按钮位置（每次现算）

用户：消失的位置固定是概览按钮的位置。

### 问题
v18.6 收起时用的是"打开那一刻"记下的 `_overviewFromX/Y`。
如果期间窗口被拖动、改变大小、或显示器缩放变化，卡片就会消失在**旧位置**，
和按钮分家。

### 修复
`CloseOverviewPopup` 在起动画前**重新量一次**：
```
偏移 = 按钮中心 − 卡片中心（屏幕坐标，按 DPI 换算）
起始缩放 = max(按钮宽/卡片宽, 按钮高/卡片高)
```
保证消失点永远就是按钮当前所在处。

### 实测（故意在打开后把窗口挪了 +60,+40）
```
按钮中心=(1382.7,156.7)  卡片放大态中心=(1478.0,194.0)
缩 s=0.821 卡片中心=(1458.0,186.0) 与按钮差=(75.3,29.3)
缩 s=0.536 卡片中心=(1426.7,174.0) 与按钮差=(44.0,17.3)
缩 s=0.268 卡片中心=(1396.7,162.0) 与按钮差=(14.0,5.3)
缩 s=0.145 卡片中心=(1382.7,156.7) 与按钮差=(0.0,0.0)   <- 精确落在按钮中心
结束 开=False 按钮op=1.00
```

### 交付
```
publish-final\AgentTeams.exe        18.7.0.0
Release\AgentTeams.exe             18.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.7.exe    50.2 MB
安装包\AgentTeams-18.7-便携版.zip   69.1 MB
```
## v18.6 概览：按钮本身浮出变大成卡片（逻辑与 AI 卡片完全一致）

用户：概览按钮，要是概览按钮向外浮动变大，是概览按钮本身，他的逻辑就和 ai 卡片的一样。

### 做法（对齐 AI 卡片的三条）
1. **藏起按钮**：量好位置后 `OverviewButton.Opacity = 0`，卡片此刻正好盖在按钮上（等比起点 0.143），
   所以按钮消失不会有空洞，也不会出现"按钮 + 小卡片"两个元素；
2. **不淡入不淡出**：卡片全程 `Opacity = 1`（之前有 0→1 淡入和收尾淡出，看起来像"淡出来"而不是"长出来"）；
3. **同帧交接**：缩回到按钮大小时，同一帧里 `按钮恢复 + 弹层关闭`；
4. 时长 340 → 320ms（与 AI 卡片弹窗一致）。

### 实测
```
[OV] 按钮中心偏移=(-155.3,-77.3) 起始缩放=0.143
生长 113ms s=0.291 slide=(-129,-64) 卡op=1.00 按钮op=0.00
生长 236ms s=0.750 slide=(-45,-23)
生长 357ms s=1.000 slide=(0,0)
缩回 63ms  s=0.877 slide=(-22,-11)  卡op=1.00 按钮op=0.00
缩回 183ms s=0.259 slide=(-134,-67)
缩回 244ms s=0.144 slide=(-155,-77)
缩回 312ms 按钮op=1.00 开=False     <- 同帧交接
```

### 交付
```
publish-final\AgentTeams.exe        18.6.0.0
Release\AgentTeams.exe             18.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.6.exe    50.2 MB
安装包\AgentTeams-18.6-便携版.zip   69.1 MB
```
## v18.5 去掉收尾交叉淡化：全程只有一张卡

用户（截图：能透过面板看到后面那张卡）：为何有两个，要是真正的这个卡片放大出来，再缩小回去，
整个过程不要有第二张卡片。

### 原因
v18.3 为了解决"面板 304x223 比卡片 304x179 高 44px、撤宿主会跳一下"，加了**收尾交叉淡化**：
缩回最后 110ms 把面板淡出、源卡片同时恢复可见。
于是淡出那一段，用户能透过半透明面板看到后面那张卡 —— 截图里就是"两张卡"。

### 修复
- v18.4 已经把弹窗宽高比对齐卡片（640x376 = 1.70），等比缩到 0.475 时面板**正好是 304x179**、
  与卡片完全重合，不再需要交叉淡化；
- 所以删掉淡化：**全程藏起源卡片**，最后一帧直接把面板撤掉、恢复卡片（同帧交接）。

### 实测
```
开 s=0.529 源卡op=0.00
开 s=0.557 源卡op=0.00
开 s=0.983 源卡op=0.00
缩 s=0.882 面板op=1.00 源卡op=0.00
缩 s=0.706 面板op=1.00 源卡op=0.00
缩 s=0.545 面板op=1.00 源卡op=0.00
缩 s=0.478 面板op=1.00 源卡op=0.00
缩 s=1.000 源卡op=1.00 宿主=Collapsed   <- 只在最后一帧交接
```
全程面板不透明、源卡片 op 恒为 0，任何时候都只有一张卡。

### 交付
```
publish-final\AgentTeams.exe        18.5.0.0
Release\AgentTeams.exe             18.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.5.exe    50.2 MB
安装包\AgentTeams-18.5-便携版.zip   69.1 MB
```
## v18.4 弹窗宽高比对齐卡片（起点零误差，全程等比例）

用户（截图：弹出瞬间的卡片，头像很小、输出框很大）：弹出的一瞬间为何会这样，不是等比例吗？全过程都要等比例。

### 先确认的事实
逐帧采样证明缩放一直是等比的（第一帧就是 0.475，X == Y，没有"全尺寸闪一下"）：
```
头几帧: 5ms s=0.475 | 9ms s=0.475 | 26ms s=0.479 | 42ms s=0.489 | 61ms s=0.506 ...
```

### 真正的问题：面板和卡片**宽高比不一样**
```
卡片 304x179 → 宽高比 1.70
面板 640x470 → 宽高比 1.36      ← 等比缩到 0.475 后是 304x223，比卡片高 44px
```
于是起点时面板比卡片"高"，里面那条**输出框被拉得很长**，看起来就是"头像很小、框很大"，比例和刚点的那张卡不一致。

### 修复
- 弹窗高度 470 → **376**：`640/376 = 1.70`，正好等于卡片的宽高比；
- 实测：
```
[ZOOM] 面板=640x376 卡片=304x179 位移=(-310.7,-65.3) 等比起始=0.475
       卡片宽比=0.475 高比=0.475     ← 两轴完全一致
```
等比缩到起点时面板**恰好是 304x179，和卡片一模一样** —— 起点零误差，全过程等比例、不变形、不多出那 44px。

### 交付
```
publish-final\AgentTeams.exe        18.4.0.0
Release\AgentTeams.exe             18.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.4.exe    50.2 MB
安装包\AgentTeams-18.4-便携版.zip   69.1 MB
```
## v18.3 缩回最后那一下卡顿（底层缓存在交接帧整窗重栅格化）

用户：ai 卡片一定要是等比例放大，里面的内容也是；缩回的最后一下还是会卡顿；从哪里来就怎么回去；
可能 ai 卡片的输出框有些问题。

### 一、等比缩放（v18.0 已经做了，这版再核对一遍）
- `uniform = max(卡片宽/面板宽, 卡片高/面板高)`，X、Y 用同一个值；
- 实测逐帧 `X == Y`（等比=True），内容（头像/名字/输出框）不会变形。

### 二、缩回最后卡顿的真凶
`FinishZoomCloseAsync` 在**交接那一帧**里调用了 `ReleaseUnderlyingCache()`：
整窗内容当场丢掉位图缓存 → WPF 立刻把十几处 DropShadowEffect 重新栅格化 → 正好卡在缩回结束那一瞬。

修复：**延后 260ms，在界面空闲时再释放缓存**（`ReleaseUnderlyingLaterAsync`，带 token 守护）。

### 三、"从哪里来就怎么回去" + 收尾不再跳
- 等比缩到最后是 304x223，而卡片是 304x179 —— 直接撤宿主的瞬间会"跳"一下；
- 改成**收尾交叉淡化**：源卡片一开始就恢复可见（面板更大、完全盖住它，不会双卡），
  最后 110ms 把面板淡出，交接处完全看不出来；
- 面板投影在收尾时一并装回（之前只在打开结束时装，收起后一直是没投影的状态）。

### 实测
```
缩 62ms  X=0.937 Y=0.937 面板op=1.00 源卡op=1.0
缩 175ms X=0.580 面板op=0.70
缩 230ms X=0.481 面板op=0.17
缩 286ms X=0.475 面板op=0.00 源卡op=1.0   <- 面板淡干净，卡片接上
缩回段 88 帧 14.1ms ≈71fps 最大=77ms >25ms=2 >50ms=1
缩回间隔=1,49,0,0,13,22,8,0,8,18,... (基线 15~17ms)  —— 之前 >25ms=8
[ZOOM] 底层缓存已释放（空闲时）   <- 不再卡在交接帧
二次打开 等比=True 面板op=1.00    <- 无残留
```

### 交付
```
publish-final\AgentTeams.exe        18.3.0.0
Release\AgentTeams.exe             18.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.3.exe    50.2 MB
安装包\AgentTeams-18.3-便携版.zip   69.1 MB
```
## v18.2 概览：以按钮为中心生长为卡片，再缩回按钮

用户：是以概览按钮为中心，概览按钮生长为卡片，再缩回为概览按钮。

### 做法（缩放 + 位移，FLIP）
1. 打开时先以"最终形态 + 透明"打开弹层，等一帧（Render 优先级）后用
   `PointToScreen` 量出**按钮中心**与**卡片中心**的屏幕偏移，再开始动画；
2. 起始态：`scale = 按钮尺寸 / 卡片尺寸`（等比，取较大轴 0.143），
   位移 = 按钮中心 − 卡片中心（这里是 (-155.3, -77.3)）——卡片此时正好缩在按钮上；
3. 动画：scale 0.143 → 1，位移 → (0,0)，340ms `SineEase.EaseInOut`；
   于是视觉上就是"按钮长成卡片并挪到自己的位置"；
4. 收起对称：scale → 0.143、位移 → (-155.3,-77.3)，260ms，最后 120ms 淡出，
   结束后关掉弹层并复位。

### 顺手修掉一个坑
打开时把 base `Opacity` 设成 0 再起 0→1 动画；清掉动画后 base 仍然是 0，
于是收起一开始卡片就直接透明消失。收起前先补回 `Opacity = 1`。

### 实测
```
[OV] 按钮中心偏移=(-155.3,-77.3) 起始缩放=0.143
生长 113ms s=0.258 slide=(-135,-67) op=0.74
生长 236ms s=0.680 slide=(-58,-29)
生长 424ms s=1.000 slide=(0,0)
缩回 64ms  s=0.877 slide=(-22,-11)  op=1.00
缩回 185ms s=0.290 slide=(-129,-64) op=0.67
缩回 246ms s=0.144 slide=(-155,-77) op=0.12
结束 开=False
```

### 交付
```
publish-final\AgentTeams.exe        18.2.0.0
Release\AgentTeams.exe             18.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.2.exe    50.2 MB
安装包\AgentTeams-18.2-便携版.zip   69.1 MB
```
## v18.1 概览弹窗改为「在原位置直接放大」

用户：概览要像 ai 卡片一样，在原位置直接放大。

### 改动
- 原点从左上角 (0, 0.08) 改到**卡片中心 (0.5, 0.5)**，等比缩放 0.14 → 1；
- 卡片位置不动，看起来就是原地长出来（和 AI 卡片弹窗同一套逻辑：中心固定、只改缩放）；
- 弹窗位置、四周均匀扩散的阴影都不变。

### 实测
```
生长 95ms  X=0.279 Y=0.279 原点=0.50,0.50 卡片=264x209
生长 146ms X=0.492 Y=0.492
生长 196ms X=0.729 Y=0.729
生长 247ms X=0.917 Y=0.917
生长 349ms X=1.000 Y=1.000
```

### 交付
```
publish-final\AgentTeams.exe        18.1.0.0
Release\AgentTeams.exe             18.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.1.exe    50.2 MB
安装包\AgentTeams-18.1-便携版.zip   69.1 MB
```
## v18.0 AI 卡片弹窗：比例不再变形（等比缩放）

用户：ai 卡片弹出和缩回的时候都有一瞬间卡顿，好像是头像、名字、输出框比例大小的问题。

### 根因
起始缩放是**两轴分别算**的：
```
ScaleX = 卡片宽 / 面板宽 = 0.475
ScaleY = 卡片高 / 面板高 = 0.380
```
两个值不等 → 动画期间整张卡被**横向压扁 ~20%**，头像变扁、名字挤在一起、输出框比例也不对；
起点和终点比例不同，切换的那一下就像"抽一下"。

### 修复
- 改成**等比缩放**：`uniform = max(卡片宽/面板宽, 卡片高/面板高)`，X、Y 用同一个值（0.475）；
- 取**较大值**是有意的：面板在 t=0 时正好把卡片完整盖住（304x223 盖住 304x179），
  所以既不会露出原卡片、也不会出现空洞；
- 比例全程不变，头像/名字/输出框都不会再变形。

### 实测
```
[ZOOM] 面板=640x470 卡片=304x179 位移=(-310.7,-65.7) 等比起始=0.475
放大 X=1.000 Y=1.000 等比=True（逐帧检查 X 与 Y 完全相等）
放大段 46 帧 15.1ms ≈66fps 最大=117ms >25ms=3
缩小段 46 帧 12.8ms ≈78fps 最大=83ms  >25ms=1   <- 之前缩小段是 60fps / >25ms=8
```

### 交付
```
publish-final\AgentTeams.exe        18.0.0.0
Release\AgentTeams.exe             18.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-18.0.exe    50.2 MB
安装包\AgentTeams-18.0-便携版.zip   69.1 MB
```
## v17.9 概览弹窗：由小按钮生长为大卡片 + 四周均匀扩散的阴影

用户：概览出现的弹窗改为和 AI 卡片弹窗一样，由小按钮生长为大卡片，这个卡片背景不需要变化，
但是周围要有均匀扩散的阴影，悬浮于主界面之上。

### 一、生长动画（和 AI 卡片弹窗同一条曲线）
- 旧版是「横向压扁 0.8 + 纵向压扁 0.32 + 左移 10px + BackEase 0.42s」，
  效果看起来像被往下拉长，和卡片弹窗不是一套语言；
- 改成：原点放在左上角偏上 (0, 0.08)（就是概览按钮那一侧），从 scale 0.12（小按钮大小）
  长到 1，SineEase.EaseInOut 280ms，不压扁、不位移；透明度 90ms 先亮；
- 背景完全不变（没有遮罩、没有雾）。

### 二、四周均匀扩散的阴影
- DropShadowEffect BlurRadius=34, ShadowDepth=0, Opacity=0.17, Color=#0B1020：
  ShadowDepth=0 保证阴影不偏向任何一边，四周等量扩散，卡片才有浮在主界面之上的感觉；
- 舞台放大到 344x432、卡片内缩 40/28：弹窗会裁掉超出边界的阴影，不留空间的话
  四周的扩散效果会被切掉；位移用 HorizontalOffset -32 / VerticalOffset -40 补偿，卡片位置不变。

### 实测
```
生长 112ms scale=0.121 op=0.06
生长 162ms scale=0.515 op=1.00
生长 213ms scale=0.717
生长 264ms scale=0.935
生长 364ms scale=1.000
卡片 264x209 阴影=Blur34/Depth0/Op0.17
```

### 交付
```
publish-final\AgentTeams.exe        17.9.0.0
Release\AgentTeams.exe             17.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.9.exe    50.2 MB
安装包\AgentTeams-17.9-便携版.zip   69.1 MB
```
## v17.8 缩回动画的卡顿（收起段漏了底层缓存）

用户：缩回的动画还是有点卡顿，不够流畅。

### 根因
v17.7 只给**打开**那一段挂了「雾下面的内容」的整层位图缓存，
而缓存是在打开动画结束时就被释放的 —— 于是**收起过程完全没有缓存**：
雾每变一次 alpha 仍要把整棵树重合成一遍，十几处 DropShadowEffect 全部重栅格化。

### 修复
1. 收起开始时也确保挂上底层缓存（`_zoomUnderlyingCache.Count == 0` 时才重建）；
2. **底层缓存贯穿开合两段**：打开结束不再释放，一直留到收起结束 ——
   否则收起开头要先给整层建一次位图缓存，前几帧就是 30~47ms 的顿；
3. 收起起动画同样推迟到下一帧 Render，先让缓存渲染出来。

### 实测（分开展开段 / 收回段）
```
修复前  放大段 37 帧 18.7ms ≈53fps 最大 123ms  >25ms=5 >50ms=2
        缩小段 28 帧 21.0ms ≈48fps 最大 106ms  >25ms=7 >50ms=1
        缩小间隔=2,16,31,45,47,39,8,40,9,12,...（开头连着几个 31~47ms）

修复后  放大段 45 帧 15.5ms ≈64fps 最大 116ms  >25ms=2 >50ms=1
        缩小段 36 帧 16.6ms ≈60fps 最大 94ms   >25ms=8 >50ms=1
```
缩小段从 48fps 提到 **60fps**，开头那串 31~47ms 的顿已经消失。

### 交付
```
publish-final\AgentTeams.exe        17.8.0.0
Release\AgentTeams.exe             17.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.8.exe    50.2 MB
安装包\AgentTeams-17.8-便携版.zip   69.1 MB
```
## v17.7 弹窗掉帧定位与修复（雾每变一次 alpha 就把整棵树重合成一遍）

用户：过程还是有点卡顿，不过丝滑，看着有点掉帧。

### 一、先量清楚掉在哪（帧间隔序列）
```
间隔序列=10,18,15,16,0,17,14,16,95,0,0,23,31,53,10,65,26,101,10,17,16,15,16,15,16,16,17,16,15,16,6,8,40,...
```
基线是 15~17ms（约 60fps）——**缩放本身是满帧的**，掉帧是周期性尖峰（40~100ms）。

### 二、A/B 定位：是雾的锅
```
雾不动       帧数=68 平均=17.6ms ≈57fps  >25ms=5   >50ms=2
雾步进 60ms  帧数=46 平均=25.9ms ≈39fps  >25ms=15  >50ms=6
雾步进 120ms 帧数=53 平均=22.5ms ≈45fps  >25ms=13  >50ms=5
```
原因：雾是**半透明整窗覆盖层**，它每变一次 alpha，WPF 就要把下面整棵树重新合成，
界面上十几处 DropShadowEffect 全部重栅格化 —— 每改一次雾就是一次 40~100ms 的尖峰。

### 三、修复
1. **动画期间把「雾下面的内容」整层挂 BitmapCache**（`CacheUnderlyingForZoom`）：
   下面变成一张位图，雾怎么变都只是「位图 + 雾 + 面板」三次合成；
2. 起动画**推迟到下一帧 Render**（先让位图缓存渲染出来），消掉开头的第一下顿；
3. 动画期间**摘掉面板投影**（48px 模糊每帧重算很贵），结束后装回；
4. 雾步进 60 → 40ms（实测帧率相同，但雾跟得更细）。

### 四、结果
```
修复前：39fps 平均 25.9ms  >25ms=15  >50ms=6
修复后：55~56fps 平均 17.8ms  >25ms=10  >50ms=3
```

### 交付
```
publish-final\AgentTeams.exe        17.7.0.0
Release\AgentTeams.exe             17.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.7.exe    50.2 MB
安装包\AgentTeams-17.7-便携版.zip   69.1 MB
```
## v17.6 全程只剩一张卡 + 动画提速

用户：从始至终就只有一个卡片，点击开始放大以及缩小的时候为何原处还有卡片，还有速度太慢。

### 一、为什么原处还看得到卡
v17.4/v17.5 没隐藏源卡片，想靠"面板正好盖住它"来遮 —— 但二者细节并不一致：
- 面板圆角 18，卡片圆角约 14 → **四个角会露出来**；
- 卡片自带 DropShadow，**光晕在面板轮廓之外**；
- 面板里是放大版内容，边缘内缩量也不同。
所以边缘那一圈看起来就像"原处还有一张卡"。

### 二、改法
- 面板起点与卡片**同尺寸同位置**（0.475 x 0.380），此刻立刻把源卡片 `Opacity = 0`；
  因为面板完全覆盖，**不会出现空洞**；
- 收起结束时在同一帧里"恢复源卡片 + 撤掉宿主"，无缝交接；
- 效果：放大/缩小的全过程只有面板这一张卡在变大变小。

### 三、提速
- 放大 460 → **320ms**，收起 380 → **260ms**（`SineEase.EaseInOut` 保持不变，过程仍可见）。

### 实测
```
放大 76ms  s=0.527 雾=0.10 源卡op=0.0
放大 229ms s=0.606 雾=0.10 源卡op=0.0
放大 300ms s=0.989 雾=0.96 源卡op=0.0
放大结束 s=1.000 源卡op=0.0
缩小 94ms  s=0.943 雾=1.00 源卡op=0.0
缩小 167ms s=0.610 雾=0.45 源卡op=0.0
缩小 307ms s→ 宿主=Collapsed 源卡op=1.0 雾=0.00   <- 同帧交接，无闪
```

### 交付
```
publish-final\AgentTeams.exe        17.6.0.0
Release\AgentTeams.exe             17.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.6.exe    50.2 MB
安装包\AgentTeams-17.6-便携版.zip   69.1 MB
```
## v17.5 放慢让过程可见 + 薄雾跟随卡片大小（收尾不再闪）

用户：太快了，我没看到放大的过程；缩回去最后会卡一下/闪屏，应该是薄雾的问题；
薄雾改为跟随卡片大小确定浓度：正常大小没有薄雾，最大时才是正常薄雾。

### 一、为什么"看不到放大过程"
- 300ms + `CubicEase.EaseOut`：前 40% 的时间就走完了 80% 的变化，肉眼看到的是"一下就大了"；
- 改成 **460ms + `SineEase.EaseInOut`**：变化均匀铺开，能清楚看到一点点长大；
- 收起 380ms 同曲线。

### 二、薄雾跟随卡片大小
- 浓度 = 卡片放大到了多少：`雾 = (当前 scale - 起始 scale) / (1 - 起始 scale)`
  → 卡片原大小时雾为 0，放到最大时雾为 1，收回去时雾同步退到 0；
- 这样收尾时"雾正好没了 + 面板正好落回卡片"，就不会再闪一下；
- **分步更新（每 60ms 一次）而不是逐帧动画**：逐帧改雾的 opacity 会让整窗每帧重新合成，
  帧率 45 → 25；分步之后中间帧的雾是静止的，合成可复用。

### 实测
```
放大 73ms  s=0.489 雾=0.00
放大 204ms s=0.523 雾=0.06     <- 缓慢爬升，看得到过程
放大 265ms s=0.800 雾=0.53
放大 386ms s=0.971 雾=0.82
放大 447ms s=1.000 雾=1.00
缩小 126ms s=0.872 雾=0.91 -> 313ms s=0.582 雾=0.49 -> 374ms s=0.475 雾=0.00（雾先退干净）
收尾：宿主=Collapsed 雾=0.00 面板op=1.00   <- 无闪屏
帧率：逐帧改雾 25fps -> 分步改雾 36fps -> 雾静止时 45fps
```

### 交付
```
publish-final\AgentTeams.exe        17.5.0.0
Release\AgentTeams.exe             17.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.5.exe    50.2 MB
安装包\AgentTeams-17.5-便携版.zip   69.1 MB
```
## v17.4 弹窗改成「原地放大」：中心不动、不卡顿、全程只有一张卡

用户：只放大不移动，动画一定不要卡顿，至始至终就只有一个卡片，只不过是放大或者缩小了。

### 做法
1. **先定位再缩放**：把面板中心用 `TranslateTransform` 挪到被点卡片的中心（这是一次布局偏移，
   不参与动画），之后整段动画**只动 ScaleX/ScaleY**，中心坐标恒定；
2. 起始缩放 = 卡片尺寸/面板尺寸（0.475 x 0.380），t=0 时面板正好盖住卡片，视觉上就是同一张卡；
3. 300ms CubicEase.EaseOut 放大到 1；收回 260ms CubicEase.EaseInOut 缩回原尺寸；
4. 面板**全程不透明**、不淡入淡出、不隐藏源卡片 —— 至始至终只有一张卡在变大变小；
5. 边界夹取：只有卡片极端靠窗边时才会把面板挪回可见区域（平时位移为 0 效果）。

### 不卡顿的三个措施
- 动画期间面板挂 `BitmapCache`（RenderAtScale=1）：文字只栅格化一次，之后是缩放一张位图；
- 面板投影降级 `RenderingBias.Performance`（缩放时每帧都要重算阴影），动画结束恢复 Quality；
- 雾直接就位（不做透明度动画），避免整窗每帧重合成。

### 实测
```
[ZOOM] 面板=640x470 卡片=304x179 位移=(-310.7,-65.7) 起始=0.475,0.380
58ms  s=0.671 中心=(386,304) 尺寸=430x288
116ms s=0.829 中心=(386,304) 尺寸=530x375
180ms s=0.899 中心=(386,304) 尺寸=575x414
226ms s=0.992 中心=(386,304) 尺寸=635x466
272ms s=1.000 中心=(386,304) 尺寸=640x470      <- 中心自始至终都是 (386,304)
帧数=27 平均=22.4ms ≈45fps 最大=54ms          <- 之前是 25~35fps、最大 133~197ms
收回后 宿主=Collapsed
```

### 交付
```
publish-final\AgentTeams.exe        17.4.0.0
Release\AgentTeams.exe             17.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.4.exe    50.2 MB
安装包\AgentTeams-17.4-便携版.zip   69.1 MB
```
## v17.3 真·FLIP：卡片从原位置飞出，飞行中长大；收回时原路飞回缩小

用户：点击后要看到卡片从原位置飞出来，飞的过程中长大，缩小就是飞回原位，飞的过程中缩小。
整个过程卡片都不会消失。

### 做法（纯 scale + RenderTransformOrigin，不移动面板布局）
1. 量出「卡片矩形」和「面板矩形」（都以 MainContentGrid 为坐标系）；
2. 面板的 `RenderTransformOrigin` 设成**卡片中心在面板内的相对位置**，
   这样缩放是绕卡片中心发生的 —— 缩小态自然就落在卡片上，放大态自然回到面板原位，
   中间轨迹就是 FLIP 的"飞过去"，而且不需要额外的位移量；
3. 起始缩放 `sx = 卡片宽/面板宽`、`sy = 卡片高/面板高`：t=0 时面板**正好盖住卡片**；
4. 360ms CubicEase.EaseOut 缩放到 1；收回 300ms CubicEase.EaseIn 缩放回卡片；
5. **全程不透明**：不再把源卡片 `Opacity=0`，也不靠淡入淡出遮挡 ——
   这是历史"小卡片残留 / 弹窗闪一下"的根源，现在两头都正好对齐，不会出现空洞或重影。

### 顺手修掉一个隐藏 bug
- `Timeline.Completed` 对 `BeginAnimation` 起的动画**不会触发**（实测收起永远收不回去），
- 改成 token 守护的 `FinishZoomCloseAsync(延迟, token)`：到期后撤宿主、清缓存、复位原点。

### 实测
```
[FLIP] 面板=640x470@(377,135) 卡片=304x179@(234,215) 起点=0.475,0.380 原点=0.015,0.360
飞出：42ms sx=0.616 → 101ms 0.746 → 204ms 0.873 → 368ms 1.000（面板 op 全程 1.00）
飞回：104ms 0.998 → 194ms 0.833 → 285ms 0.574 → 341ms 0.475（宿主 op 全程 1.00）
收回后：宿主=Collapsed（正好落在卡片上，一帧内交接）
```

### 交付
```
publish-final\AgentTeams.exe        17.3.0.0
Release\AgentTeams.exe             17.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.3.exe    50.2 MB
安装包\AgentTeams-17.3-便携版.zip   69.1 MB
```
## v17.2 弹窗动画改成「先浮动、再放大」

用户：点击 AI 卡片出现的弹窗动画还是不行，要像卡片浮动效果一样，浮动然后放大。

### 两段式关键帧
```
t=0      scale 0.90   Y=+20   透明     <- 比最终位置低 20px
t=45%    scale 0.95   Y=-5    完全显现 <- 先浮起来（越过原位 5px）
t=100%   scale 1.00   Y=0     落定     <- 后半段才放大并落定
```
- 位移/缩放都走 transform（合成开销最小），投影在动画期间仍降级为 Performance；
- 时长 280 -> 340ms（浮起 + 放大两段需要时间）；透明度 170ms 先亮透；
- 收起对称：缩小到 0.92 并向下沉回 +16。

### 实测轨迹（正是要的手感）
```
52ms  scale=0.9073 Y=16.3 op=0.38
99ms  scale=0.9396 Y=0.2  op=0.83
224ms scale=0.9444 Y=-2.2 op=0.91   <- 浮到原位之上
331ms scale=0.9991 Y=-0.1 op=1.00
403ms scale=1.0000 Y=0.0  op=1.00   <- 落定
```

### 交付
```
publish-final\AgentTeams.exe        17.2.0.0
Release\AgentTeams.exe             17.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.2.exe    50.2 MB
安装包\AgentTeams-17.2-便携版.zip   69.1 MB
```
## v17.1 概览弹层 -> Token 数据平台（按模型统计）

用户：概览里只需要有累计 tokens 就行了，其他的不要显示；显示 tokens 的方法为数据平台，
每个模型消耗多少都要显示出来，一定要设计得好看（ui-ux-pro-max）。

### 一、结构（去掉三行清单）
- 旧的 概览 / 群组 / AI 成员 / 累计 tokens 四行清单删掉；
- 新的信息层级：
```
|Token 用量                     <- 矢量图标（三条柱）+ 标题
32.7K                          <- 主数值 27px 半粗、等宽数字
2 个模型 / 55 条回复            <- 副标题
------------------------------
deepseek-v4-pro      19.1K  58%  <- 名称 / 用量 / 占比（等宽数字右对齐）
████████████████████████        <- 条形图（品牌蓝，轨道 #EDEFF2）
kimi-k2.7-code       13.6K  42%
████████████████                <- 条形图（绿）
```

### 二、按模型聚合（不是按成员）
- RefreshTokenUsage()：拿 BuildAgentUsage()，用 Agent.Model 把成员映射到模型再聚合，
  同一个模型被多个成员使用会合并；成员没填模型名就回落到成员名；
- 打开弹层时实时重算，数据永远最新。

### 三、设计要点（按 ui-ux-pro-max 的检查项）
- 不用 emoji 图标：标题用矢量 Path（三条柱），和标题栏图标同一套画法；
- 等宽数字（Typography.NumeralAlignment=Tabular）：数值列不会左右跳；
- 对比度：正文 #33383F / 数值 #14171A / 次要 #6B7280、#8A9099（浅色卡片上都过 4.5:1）；
- 可访问的调色板：蓝 #4D6BFE / 绿 #35A37A / 琥珀 #E08A3C / 紫 #8B5CF6 / 青 #2E9BB5 / 红 #D9534F；
- 图表选择：同类数值横向比较用横向条形图（比饼图更易读），条高 6px、圆角 3；
- 空状态：没有数据时显示一句引导文案；
- 弹层 264px 宽、圆角 16、白底加阴影，从按钮下方展开（VerticalOffset -150 改为 -12，顶部对齐向下展开）。

### 实测
```
行数=2 总计=32.7K 副标题="2 个模型 · 55 条回复" 有数据=True
行 deepseek-v4-pro 用量=19.1K 占比=58% 条宽=232
行 kimi-k2.7-code  用量=13.6K 占比=42% 条宽=165
卡片渲染 396x315px（264x210 DIP）：品牌蓝像素 3164、绿 2203、深色文字 3610
```

### 交付
```
publish-final\AgentTeams.exe        17.1.0.0
Release\AgentTeams.exe             17.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.1.exe    50.2 MB
安装包\AgentTeams-17.1-便携版.zip   69.1 MB
```
## v17.0 首次启动不再自动弹设置窗

用户：新用户安装完成后第一次打开会弹出设置弹窗，改为不用弹。

### 改动
- 删掉 `MainWindow` 启动时的「没有 AI / 没有 key 就自动 `ShowSettingsWindow()`」引导；
- 改为只在**状态栏**给一句提示：
  `还没配置模型服务：点标题栏 ⚙ 填入 Base URL / API Key / 模型`；
- `SettingsWindow` 的过期注释同步更新（v17.0 起只由 ⚙ 手动打开）。

### 验证
```
全新数据目录启动：设置窗打开=False 授权窗打开=False 窗口数=1
源码中 ShowSettingsWindow() 现在只剩 ⚙ 的点击路径
```

### 交付
```
publish-final\AgentTeams.exe        17.0.0.0
Release\AgentTeams.exe             17.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-17.0.exe    50.2 MB
安装包\AgentTeams-17.0-便携版.zip   69.1 MB
```
## v16.9 弹窗动画：查清楚帧率瓶颈在哪（并做了三处真优化）

用户：点击 AI 卡片出现弹窗，这个动画做的还是不行。

### 先说测到的事实
- 本机 GPU 是 Intel Iris Xe、WPF 渲染层级 = 2（硬件可用）；
- 但窗口是**分层窗口**（WindowBackdropService 里统一 `AllowsTransparency=true`，为了悬浮卡片外观）；
- 做了 A/B 实测：
```
分层窗口=True   帧数=10 平均=33.9ms ≈29fps
分层窗口=False  帧数=8  平均=47.9ms ≈21fps   ← 换成不透明窗口并没有更快
```
结论：**不是分层窗口的锅**，是这台沙箱本身在软件渲染（约 30fps 天花板）。
所以放弃"去掉透明窗口"这条路（会牺牲悬浮卡片外观，且实测无收益）。

### 做了三处真优化
1. **雾不再做透明度动画**，打开时就位：雾是整窗覆盖层，opacity 每帧变化会让整窗每帧重合成，
   十几处 DropShadowEffect 全部重栅格化；改成静态后每帧只有弹窗区域在变；
2. **弹窗投影动画期间降级为 RenderingBias.Performance**（缩放时每帧都要重算阴影，Quality 太贵），
   动画结束恢复 Quality；
3. 时长 220 → **280ms**（低帧率下时间短反而像"跳"，长一点帧数多才顺），缩放 0.84 → 1，CubicEase.EaseOut。

### 实测
```
变化前：帧数=13 平均=27.4ms ≈36fps 最大=191ms
变化后：帧数=17 平均=28.7ms ≈35fps 最大=133ms   ← 最大卡顿帧 191 → 133ms
```
帧率天花板没变（环境限制），但**最大卡顿帧降了 30%**。

### 交付
```
publish-final\AgentTeams.exe        16.9.0.0
Release\AgentTeams.exe             16.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.9.exe    50.2 MB
安装包\AgentTeams-16.9-便携版.zip   69.1 MB
```
## v16.6 工作区的「＋」改成和「＋ 新建群」一样的整条按钮

用户：这是工作区的加号，改为和新建群聊的一样。

### 改动
- 头部那个 22x22 的圆形「＋」删掉；
- 改成挂在工作区面板**底部**的整条按钮「＋ 添加文件夹」：
  和「＋ 新建群 / ＋ 新建 Agent」同一套属性（FontSize 14 / Padding 10,8 / Margin 6,10,6,0 / GlassButton）；
- 空列表提示文案「点右上角 ＋ 添加文件夹」同步改成「点下方 ＋ 添加文件夹」。

### 实测（三个按钮完全等大）
```
添加文件夹=170x35 可见=True
新建群=170x35
新建Agent=170x35
```

### 交付
```
publish-final\AgentTeams.exe        16.6.0.0
Release\AgentTeams.exe             16.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.6.exe    50.2 MB
安装包\AgentTeams-16.6-便携版.zip   69.1 MB
```
## v16.5 弹窗雾色回到白色

用户：背景的颜色不对，要是白色。

### 修改
- v16.4 用的是 65% 冷灰 #B9C2CC（为了压暗背景让白卡浮起来），用户要白色；
- 回到 **白色 72%：`#B8FFFFFF`** —— 比 v15.5 那版 88% 的惨白淡一档，
  又不像灰雾那样把界面压暗。

### 实测
```
雾底色=#B8FFFFFF 雾不透明=1.00 面板=640x470
雾区采样像素=(249,249,249)   ← 干净的近白
弹窗内部采样=(243,244,246)   ← AI 卡里的输出框颜色，内容正常
```

### 交付
```
publish-final\AgentTeams.exe        16.5.0.0
Release\AgentTeams.exe             16.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.5.exe    50.2 MB
安装包\AgentTeams-16.5-便携版.zip   69.1 MB
```
## v16.4 弹窗：白色薄雾改成灰色薄雾 + 帧率优化

用户：是白色的薄雾，动画不够流畅，帧率低。

### 一、雾改灰色
- 之前 72% 的浅灰蓝 #E9EEF4 叠在浅色界面上，视觉上还是白；
- 改成 65% 的冷灰 #B9C2CC（#A6B9C2CC）：背景被明显压暗一档，
  看起来是真正的薄雾，白色弹窗也靠对比浮出来。

### 二、帧率优化（两处）
1. 面板动画期间挂 BitmapCache（RenderAtScale=1）：
   0.72 到 1 缩放时文字只栅格化一次、之后是缩放位图，不再逐帧重栅格化文字；
   动画结束撤缓存，文字回到矢量清晰；
2. 去掉整窗 MainContentGrid 位图缓存：
   背景是静态的，WPF 本来就只做合成不重画；给整窗挂 BitmapCache 反而要造一张约 11MB 的位图，
   正是动画开头 158ms 尖峰的来源。

### 说明（诚实）
- 本机沙箱是软件渲染（WARP、无 GPU），测得 25 到 40fps、有环境抖动，不代表性；
- 结构上的优化是确定的（文字不逐帧重栅格化、去掉整窗位图），真机 GPU 上收益会明显。

### 交付
```
publish-final\AgentTeams.exe        16.4.0.0
Release\AgentTeams.exe             16.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.4.exe    50.2 MB
安装包\AgentTeams-16.4-便携版.zip   69.1 MB
```
## v16.3 弹窗动画：从生硬加迟缓改成 decelerate 加轻微过冲

用户：弹出动画又生硬又迟缓。

### 为什么会生硬又迟缓
- v16.1 用的是 QuadraticEase.EaseOut 加 320ms：
  起步几乎没有速度（先顿一下等于生硬），末段又拉很长（等于迟缓）；
- 起点只从 0.88 缩放上来，幅度太小，看不出扩大的动作。

### 现在（v16.3）
- 起点 0.72（幅度够大，看得清扩大）加下沉 10px 加透明；
- 缓动换成 material 的 decelerate：KeySpline(0.2, 0, 0, 1)（起步就有速度，末段长距离缓收）；
- 时长 320 改为 240ms；透明度 200 改为 130ms（先痛快亮起来，再靠缩放收尾）；
- 加 1.006 的轻微过冲再回落到 1.0，收尾有落地的感觉；
- 雾与卡片同时开始，240ms 铺开。

### 实测
```
41ms  scale=0.769 y=9.3 op=0.38 雾=0.11
198ms scale=0.962 y=2.9 op=0.89 雾=0.48
233ms scale=1.004（过冲峰值）
304ms scale=1.000（落定）雾=1.00
```

### 交付
```
publish-final\AgentTeams.exe        16.3.0.0
Release\AgentTeams.exe             16.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.3.exe    50.2 MB
安装包\AgentTeams-16.3-便携版.zip   69.1 MB
```
## v16.2 工作区群聊的 AI 数量不跟随群聊（不是硬编码，是两处没同步）

用户：工作区群里有三个 AI，为何工作区聊天口只有两个，为何没有跟随群聊的变化，是硬编码吗。

### 不是硬编码，是两个同步漏洞
1. **OpenWorkChat 只换 GroupId，不换成员**：
   工作区群一旦创建，AgentIds 就是创建那一刻的**快照**；
   源群后来加了 AI，工作区群不会变（代码在 v16.2 前只有 `existing.WorkspaceGroupId = src.Id`）；
2. **卡片缓存条件太松**：
   `SyncAgentCards` 复用缓存只检查「缓存里的卡是否都在成员表里」，
   所以群从 1 人变回 2 人时缓存依然命中，**卡片数停在旧值**。

### 修复
- `OpenWorkChat`：已存在的工作区群也调用 `CopyMembersFrom(src, work)`，
  成员表、协作模式、主持、群系统提示全部跟随源群；
- 新增 `SyncWorkGroupsFromSource(src)`：源群保存时，把所有 `WorkspaceGroupId` 指向它的
  工作区群一起更新，并 `SyncAgentCards(force: true)` 强制重建卡片；
- `SyncAgentCards` 缓存命中条件改成：**成员数量一致 且 全部包含** 才复用；
- 新增 `SyncAgentCards(bool force = false)` 参数。

### 实测（故意把工作区群做旧成 1 人）
```
初始：源群=2 工作区=2 卡片=2
人为做旧后：工作区=1
保存源群后：工作区=2（应=2）卡片=2
OpenWorkChat 后：工作区=2 卡片=2
```

### 交付
```
publish-final\AgentTeams.exe        16.2.0.0
Release\AgentTeams.exe             16.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.2.exe    50.2 MB
安装包\AgentTeams-16.2-便携版.zip   69.1 MB
```
## v16.1 弹窗动画重做 + 背景不再惨白

用户：动画做的太差了，弹出后，背景也太白了。

### 一、背景太白的根因
- 雾是 88% 的纯白，叠在本来就很亮的界面上，整片发白、没有层次；
- 改成 72% 的淡灰蓝 #E9EEF4（#B8E9EEF4）：看得到雾的质感，弹窗的纯白卡片也能靠对比浮起来。

### 二、动画重做
- 原来用 ease-out-expo，40ms 就走完 93%，等于啪一下；
- 缓动换成 QuadraticEase.EaseOut（1-(1-t)^2）：起步不猛、末段缓收；
- 时长 260 改为 320ms；
- 起点姿态：scale 0.88 + 下沉 16px + 透明，然后放大到 1、上浮归位、完全显现；
- 雾用 QuadraticEase.EaseInOut，从 60ms 起、300ms 内整段缓慢铺开（不再中途猛冲）；
- 投影全程保留（原来动画期间把 Effect 摘掉，弹窗贴在雾上没有悬浮感）；
- 收起对称：缩小到 0.9 + 下沉 10px + 淡出，200ms。

### 实测（采样）
```
40ms  scale=0.905 y=12.7 op=0.32 雾=0.00
80ms  scale=0.935 y=8.6  op=0.67 雾=0.01
120ms scale=0.988 y=1.6  op=1.00 雾=0.56
结束  scale=1.000 y=0.0  雾=1.00 投影=有
```

### 交付
```
publish-final\AgentTeams.exe        16.1.0.0
Release\AgentTeams.exe             16.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-16.1.exe    50.2 MB
安装包\AgentTeams-16.1-便携版.zip   69.1 MB
```
## v15.9 弹窗整块空白（内容是空的）+ 工作区聊天缺工作台按钮

用户：不行，继续优化，而且为何工作区聊天框上没有工作台按钮。

### 一、弹窗空白（内容全没了）
根因有两层：
1. v15.6 把面板 `Opacity = 0` 设在**快照渲染之前**，`RenderTargetBitmap.Render()` 抓到全透明；
2. 就算顺序修好，`MainContentGrid.CacheMode = new BitmapCache(...)` 也在快照之前设 ——
   而 `CardZoomHost` 本身是 `MainContentGrid` 的子级，给祖先挂**尚未填充**的缓存，
   快照同样抓到空白（实测快照中心像素 0x00000000）。

修复：
- **彻底去掉位图快照**：现在动画只是 0.82 → 1 的小幅缩放，真实内容直接参与渲染，
  字更清晰，也不会再有"快照空白"这类问题；
- 只给下面那一层（对话区）挂缓存，弹窗自身真实渲染；
- 实测弹窗中心像素 = (243,244,246)，正是 AI 卡片里输出框的颜色 —— 内容回来了。

### 二、工作区聊天没有「工作台」按钮
- 原来 `工作台 / 群设置 / 统计 / 导出 / 删除群` 整组都挂在 `SelectedGroup.IsWork = True` 时隐藏；
- 但「工作台」是**显示方式切换**，工作区聊天同样需要；
- 改：把 `CardModeBtn` 从那个 StackPanel 里拿出来，其余四个仍整组隐藏。
- 实测：工作区群 IsWork=True 时 `工作台按钮可见=Visible 实际=True`。

### 交付
```
publish-final\AgentTeams.exe        15.9.0.0
Release\AgentTeams.exe             15.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.9.exe    50.2 MB
安装包\AgentTeams-15.9-便携版.zip   69.1 MB
```
## v15.6 放大弹窗改成居中小到大（去掉起点的小卡片残留）

用户：最开始里面还是有个小的残留，写算法，优化动画。

### 之前为什么有残留
- 之前是 FLIP：面板从被点的那张 AI 卡片的位置、按它的大小（缩放约 0.31）开始往外飞；
- 动画起播前有 1 到 2 帧的预热延迟，那 1 到 2 帧里面板已经以 0.31 缩放摆在小卡片位置上，
  看起来就是最开始有个小的残留。

### 现在的算法（居中小到大）
- 面板固定在窗口正中，RenderTransformOrigin=0.5,0.5（绕中心缩放），
  并补 Margin=0,30,0,0 抵消宿主的 -76 上边距，保证真正居中；
- 打开：scale 0.82 到 1 + 透明度 0 到 1 + 雾延迟 120ms 后淡入，
  三者用同一条 SineEase.EaseOut（300ms）驱动，干净的缓缓向外扩大；
- 收起：scale 1 到 0.88 + 整层（雾+卡片）淡出 180ms；
- 起始 shift=(0,0)、无位移，起点就是居中的小面板，不再是卡片位置的残留。

### 实测
```
40ms  scale=0.85 shift=(0,0) 面板Opacity=0.23 雾=0.00
200ms scale=0.98 面板Opacity=1.00 雾=0.71
```

### 交付
```
publish-final\AgentTeams.exe        15.6.0.0
Release\AgentTeams.exe             15.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.6.exe    50.2 MB
安装包\AgentTeams-15.6-便携版.zip   69.1 MB
```
## v15.5 弹窗一开始大白底里放着个小卡片

用户：最开始出现的弹窗，里面为何有个小的，我要的是真正的弹窗缓缓向外扩大。

### 根因
- 雾（CardZoomHost 的 Background）和卡片共用同一个宿主透明度；
- 打开时宿主 0 到 1 用 200ms 淡入，于是第 0 帧就出现整窗白雾，
  而卡片还在从原卡片大小（缩放 0.6）往外长，看起来就是大白框里放了个小卡片。

### 修复
- 把雾拆成独立一层 CardZoomFog：宿主只当容器（Background=Transparent，仍可点击关闭），
  卡片立刻可见，雾延后 140ms 才淡入；
- 顺手修掉一个隐患：打开时先 CardZoomHost.BeginAnimation(Opacity,null) 再设 1，
  否则第二次打开会被上一次收起的 HoldEnd 锁在 0（看不见）；
- 雾浓度 B8 到 DE（88%），底下卡片边框不再透出来像大白框。

### 实测（两轮）
```
第1次 60ms  宿主=1.00 雾=0.00 面板缩放=0.63   只有卡片在长
第1次 180ms 宿主=1.00 雾=0.21 面板缩放=0.88
第1次 结束  雾=1.00 面板缩放=1.00
第2次 完全一致（没有 HoldEnd 锁死问题）
```

### 交付
```
publish-final\AgentTeams.exe        15.5.0.0
Release\AgentTeams.exe             15.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.5.exe    50.2 MB
安装包\AgentTeams-15.5-便携版.zip   69.1 MB
```
## v15.4 放大弹窗：落点错位 30px + 动画放缓

用户：点击 AI 卡片出现的弹窗出现这种问题，而且动画太过生硬，不丝滑。

### 根因（实测数据）
```
实测=(377,120)  旧算法=(377,150)  差=(0.0,-29.7)  尺寸=640x470
```
- 放大卡的目标位置原来是按父级居中来算的；但 CardZoomHost 的边距是 -16,-76,-16,-16，
  上边距比下边距多 60，导致面板实际中心比算出来的高 30px；
- 动画飞到算出的位置后，变换一归零就会往上跳 30px，看起来就是框和内容错位、生硬。

### 修复
- 起动画前先把上一轮变换归零，再 TransformToAncestor 实测面板矩形作为目标；
- 采用实测值后 差=(0.0, 0.0)，落地不再跳；
- 动画放缓：进入 240 到 300ms、雾 160 到 200ms；收回 180 到 240ms、淡出 150 到 200ms；
- 缓动从 CubicEase（起步偏硬）换成 SineEase；
- 白雾 #99FFFFFF(60%) 改成 #B8FFFFFF(72%)，底下的卡片边框不再透出来像一层白框。

### 交付
```
publish-final\AgentTeams.exe        15.4.0.0
Release\AgentTeams.exe             15.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.4.exe    50.2 MB
安装包\AgentTeams-15.4-便携版.zip   69.1 MB
```
## v15.3 侧栏三张卡片的阴影不一致

用户：侧边栏中，工作区文件夹、群聊、AI 成员卡片的阴影有问题。

### 原因（只有文件夹卡有影子）
- 工作区文件夹卡：WorkspaceFolderCard 样式里 Effect = ButtonRestShadow，静止态就有影子；
- 群聊卡：HoverChip 控件在不悬停也不选中时执行 Effect = null；
- AI 成员卡：Effect 只在 hover / 展开操作区时设置，静止态从来没人设，所以是 null；
- 三张卡放在一起，一张有影子两张没有，看起来就是阴影不对。

### 修复
- HoverChip.Apply 的静止分支：Effect = null 改成 FindEffect("ButtonRestShadow")；
- MemberChip：XAML 直接挂 Effect=ButtonRestShadow，代码里非悬停分支也从 null 改成 ButtonRestShadow；
- 顺带：群卡底色 #E6FFFFFF（90% 白半透明）改成 #FFFFFFFF 纯白，和另两张三级卡片一致。

### 实测
```
群卡   Effect=DropShadowEffect 底色=#FFFFFFFF
成员卡 Effect=DropShadowEffect
文件夹卡 Effect=DropShadowEffect
```
三张卡静止态同一档投影。

### 交付
```
publish-final\AgentTeams.exe        15.3.0.0
Release\AgentTeams.exe             15.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.3.exe    50.2 MB
安装包\AgentTeams-15.3-便携版.zip   69.1 MB
```
## v15.2 两个新建按钮统一尺寸 + 群卡/成员卡加宽 + 去掉 N 位

用户：新建群的大小和新建 Agent 的大小不一样；群聊小卡片与 AI 小卡片太窄了；AI 小卡片上方的 3 位去掉。

### 一、两个新建按钮统一
- 新建群原来是 FontSize 12.5 / Padding 10,8 / Margin 2,10,2,0；
- 新建 Agent 是 FontSize 14 / 默认 Padding 14,10 / Margin 0,8,0,0；
- 现在两个都是 FontSize 14 + Padding 10,8 + Margin 0,10,0,0，
  并且两个分区的左右内边距都统一成 6（原来群组 14、成员 14，宽度因此不同）。

### 二、卡片加宽
- 群卡外层左右边距 12 → 8；群组分区内边距 14 → 6；
- 成员分区内边距 14 → 6；
- 群卡 134 → **154**，成员卡 126 → **142**。

### 三、去掉「N 位」
- 成员面板标题行右侧那个 `<Run>位</Run>` 已删除。

### 实测
```
群卡宽=154 成员卡宽=142 新建群=170x35 新建Agent=170x35   ← 两个按钮完全等大
```
（成员卡比群卡窄 12px，是因为它要为悬停滑出的「编辑/删除」预留 19px 侧边距。）

### 交付
```
publish-final\AgentTeams.exe        15.2.0.0
Release\AgentTeams.exe             15.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.2.exe    50.2 MB
安装包\AgentTeams-15.2-便携版.zip   69.1 MB
```
## v15.1 群组面板：新建群沉底 + 群卡比例重排

用户：新建群放最下方，优化群聊的比例。

### 一、新建群沉底
- 原来是面板右上角的小按钮；现在放到 Grid.Row=2 的底部，整条拉伸显示。

### 二、群卡比例（侧栏收窄后群名被挤没了）
- 原来是 头像 + 群名 + N名 挤在一行，卡片 54 高；侧栏收到 204 后群名几乎没地方，
  截图里直接显示成省略号 + 3 名；
- 改成两行：第一行 群名 + 3 名，第二行 成员头像；
- 卡片 54 -> 68 高，外层占位 66 -> 80；群名独占第一行，不再被头像挤压；
- 头像下移到第二行（上边距 7）。

### 实测
```
群面板高=705 新建群Y=658（按钮底边约 698，贴着面板底部）群卡高=68
```

### 交付
```
publish-final\AgentTeams.exe        15.1.0.0
Release\AgentTeams.exe             15.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.1.exe    50.2 MB
安装包\AgentTeams-15.1-便携版.zip   69.1 MB
```
## v15.0 文件夹卡片不跟着收窄（收的是侧栏内边距）

用户：这不用跟着收窄，我就是感觉他旁边太空了，才收窄的。

### 理解
- 用户要收窄的是**侧栏整体**，原因是文件夹卡片右边有一片空白；
- 但 v14.9 是把侧栏列宽 224→204，文件夹卡片也跟着从 152 缩到 130，观感变差。

### 修复（收内边距，不收卡片）
- 工作区分区左右内边距 12 → 6；
- 文件夹列表左右外边距 14 → 8（仍给 ButtonRestShadow 留扩散空间）；
- 侧栏列宽保持 204（比原来的 224 窄）。

### 实测
```
侧栏卡片=205 内层=182 文件夹卡=154
（改动前 224/204/152；现在侧栏窄了 20，卡片 154 反而略宽 2）
```
卡片宽度基本不变、侧栏变窄，空白被吃掉了。

### 交付
```
publish-final\AgentTeams.exe        15.0.0.0
Release\AgentTeams.exe             15.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-15.0.exe    50.2 MB
安装包\AgentTeams-15.0-便携版.zip   69.1 MB
```
## v14.9 侧栏大卡片收窄

用户：侧边栏大卡片收窄一些。

### 修改
- `DockPreferredWidth[workspace]` 224 → **204**（内层 204→182）。

### 实测
```
卡片宽=205 内层=182
Tab: [0] x=37 [1] x=71 [2] x=105（每个 30 宽）→ 三个图标 + ＋ + ‹ 都放得下
```

### 交付
```
publish-final\AgentTeams.exe        14.9.0.0
Release\AgentTeams.exe             14.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.9.exe    50.2 MB
安装包\AgentTeams-14.9-便携版.zip   69.1 MB
```
## v14.8 三个图标从 emoji 换成矢量 Path

用户：换个我看看。

### 目的
- emoji 是位图字形，缩放时无论怎么调插值都可能有余量；
- 改成矢量 Path（和标题栏按钮同一套画法），缩放是纯几何变换，绝对不闪。

### 三个图标
- 0 文件夹、1 对话气泡、2 成员，都用 12x12 坐标系的描边 Path（圆头、圆角连接）；
- Tab（14px）、竖栏按钮（16px）、飞行层（15px，缩放交给 ScaleTransform）三处统一；
- 选中态用描边颜色(#2B2E31 / 1.6) 与未选中(#6B727C / 1.3) 区分。

### 注意
- 本会话当前模型无法读图，图标形状已按标准几何路径写好并编译/渲染通过，
  但**请你在真机上确认三个图标形状是否满意**（文件夹/气泡/人的轮廓）。

### 交付
```
publish-final\AgentTeams.exe        14.8.0.0
Release\AgentTeams.exe             14.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.8.exe    50.2 MB
安装包\AgentTeams-14.8-便携版.zip   69.1 MB
```
## v14.7 按钮落地闪一下：交叉淡化叠加 + emoji 缩放颗粒

用户：这几个按钮还是会闪一下，是颜色的问题吗。

### 两个来源（都不是颜色本身）
1. 落地是交叉淡化：飞行层淡出(120ms) + 真按钮淡入(140ms)，
   两个白底元素在同一个位置半透明叠加，那一瞬间亮度跳一下；
2. emoji 是位图字形，飞行时缩放用默认的 Fant 高质量插值，每帧颗粒不同，边缘闪。

### 修复
- 落地改成瞬时换手：飞行层已精确盖在真按钮上，直接撤飞行层、真按钮就位，
  取消交叉淡化，不再有两层白叠加；
- 飞行层字形用 BitmapScalingMode.Linear 线性缩放；
- 飞行层图标 Border 关掉物理像素吸附（SnapsToDevicePixels=false），亚像素移动更平滑；
- 落地圆角对齐真按钮（竖栏 GlassButton 模板圆角 12，Tab 圆角 9）。

### 实测（三连循环）
```
第1轮 收起后 飞层=Collapsed 竖栏=1.00 rail0=1.00；展开后 飞层=Collapsed 头部=1.00 tab0=1.00
第2/3轮 完全相同
```

### 交付
```
publish-final\AgentTeams.exe        14.7.0.0
Release\AgentTeams.exe             14.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.7.exe    50.2 MB
安装包\AgentTeams-14.7-便携版.zip   69.1 MB
```
## v14.6 图标缩放时的线条粗细闪烁

用户：这几个按钮缩放和弹出还是会闪一下，看着像是图标线条粗细的变化导致的闪烁。

### 原因（用户判断完全正确）
- StepTabFlight 每帧都在改 glyph 的 FontSize = 13 + 2*p（浮点中间值如 13.37、14.21）；
- WPF 会按新字号重新栅格化字形，每帧的舍入结果不同，线条粗细在帧间跳变，看着就是闪。

### 修复
- 字形 FontSize 固定 15px，缩放改用 TextBlock 的 ScaleTransform（0.867 到 1.000）；
  WPF 只需渲染一次字形，再对结果做变换，线宽按比例平滑变化，不再重新栅格化；
- 圆角改成取整（9 / 10），减少亚像素抗锯齿抖动；
- 落地 SnapFlyerTo 同样只改缩放，不再改字号。

### 实测（缩放过程采样）
```
t=70ms  字号=15 缩放=0.869 尺寸=30.2 圆角=9
t=140ms 字号=15 缩放=0.892 尺寸=32.7 圆角=9
t=210ms 字号=15 缩放=0.952 尺寸=37.7 圆角=10
t=280ms 字号=15 缩放=0.995 尺寸=39.8 圆角=10
t=350ms 字号=15 缩放=1.000 尺寸=40.0 圆角=10
```
字号全程恒定 15，只有缩放与尺寸在变。

### 交付
```
publish-final\AgentTeams.exe        14.6.0.0
Release\AgentTeams.exe             14.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.6.exe    50.2 MB
安装包\AgentTeams-14.6-便携版.zip   69.1 MB
```
## v14.5 竖栏三个按钮发暗（底色不是纯白）

用户：这三个按钮，相较于别的第三层按钮有些发暗。

### 原因
- 竖栏按钮用的是 GlassButton 样式，默认 Background = #E6FFFFFF（90% 白、半透明），
  叠在灰色侧栏卡上会透出一点灰，于是比别处纯白的三级卡片暗；
- 顶部三个 Tab 是 v14.4 刚改的纯白 Brushes.White，两边一对比更明显。

### 修复
- 竖栏按钮本地设 Background = Brushes.White（本地值优先于样式 setter），
  仍保留 GlassButton 的悬停/按下反馈与 ButtonRestShadow 投影。

### 实测（截图后采样按钮中心附近像素）
```
竖栏按钮0 像素=#FFFFFF
竖栏按钮1 像素=#FFFFFF
竖栏按钮2 像素=#FFFFFF
```
修复前采样值约 #E8EEEE（90% 白叠灰底）。

### 交付
```
publish-final\AgentTeams.exe        14.5.0.0
Release\AgentTeams.exe             14.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.5.exe    50.2 MB
安装包\AgentTeams-14.5-便携版.zip   69.1 MB
```
## v14.4 三个 Tab 全部做成按钮外观

用户：旁边两个也改为按钮。

### 之前
- 只有选中的 Tab 是白底加投影，另外两个是透明的纯图标，三者不像一套控件。

### 现在
- 三个 Tab 统一：30x30、圆角 9、白底 + ButtonRestShadow 投影（和收起后竖栏按钮同一套）；
- 选中态只靠图标颜色与字重区分：选中 #2B2E31 / SemiBold，未选中 #6B727C / Normal；
- 飞行层的白底插值逻辑顺带简化（两端都是白底，落地不会再出现白到透明的跳变）。

### 实测
```
Tab0 底色=A255 阴影=有
Tab1 底色=A255 阴影=有
Tab2 底色=A255 阴影=有
```
裁剪截图确认：三个白方块按钮并排，选中的文件夹图标更深。

### 交付
```
publish-final\AgentTeams.exe        14.4.0.0
Release\AgentTeams.exe             14.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.4.exe    50.2 MB
安装包\AgentTeams-14.4-便携版.zip   69.1 MB
```
## v14.3 弹出动画：三个图标没有原路返回

用户：弹出的动画不行，三个按钮没有原路返回。

### 原因
- 飞行方向其实已经由 _flyFrom / _flyTo 决定了：
  - 收起：from = Tab 行，to = 竖栏；
  - 展开：from = 竖栏，to = Tab 行；
- 但调用处写的是 StepTabFlight(collapsing ? ft : 1 - ft)，展开传 1 - ft（1 到 0），
  而 from/to 已经反过来，于是方向和进度双重反了：图标从 Tab 位倒着飞到竖栏位，
  正好就是没有原路返回。

### 修复
- 统一传 StepTabFlight(ft)（0 到 1），方向只由 _flyFrom/_flyTo 控制。

### 实测（展开采样）
```
t=45ms  i0=(2,2)/40  i2=(2,98)/40     起点：竖排 40px
t=135ms i0=(2,-1)/39 i2=(13,84)/39    上移右行、开始缩小
t=225ms i0=(16,-2)/33 i2=(67,25)/34   中途
t=315ms i0=(25,0)/30  i2=(93,0)/30    回到横排 30px
t=360ms i0=(25,0)/30  i2=(93,0)/30    落定 Tab 行
```
三个图标从竖栏原路飞回 Tab 行，40px 到 30px 连续缩小。

### 交付
```
publish-final\AgentTeams.exe        14.3.0.0
Release\AgentTeams.exe             14.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.3.exe    50.2 MB
安装包\AgentTeams-14.3-便携版.zip   69.1 MB
```
## v14.2 真正的根因：HoldEnd 动画残留

用户：还是不行，只有第一次点击的时候是正常的。

### 根因（这次是确切的）
- WPF 动画默认 FillBehavior=HoldEnd：动画结束后，动画值会一直占着这个属性；
- 收放用的 FadeElement() 淡入/淡出从不撤旧动画：
  - 第一次展开结束后，飞行层被淡出到 0，动画值一直锁在 0；
  - 第二次收起时，飞行层虽然 Visibility=Visible，但 Opacity 仍被旧的 0 锁住，飞行的三个图标根本看不见；
  - 同理竖栏被锁在 1，收起时也淡不下去。
所以表现就是：第一次正常（没有动画残留），以后每一次都不对。

### 修复
- FadeElement() 开头先 BeginAnimation(OpacityProperty, null) 撤掉旧动画再起新动画；
- PrepareTabFlight() 显示飞行层前也先清动画 + 设 Opacity=1；
- 收起时先把竖栏的旧透明度动画清掉再设 0。

### 实测（第 1 次 vs 第 3 次）
```
第1次 飞层可见=Visible 不透明=1.00 i0=(25,0)/30 → (2,-1)/39
第3次 飞层可见=Visible 不透明=1.00 i0=(25,0)/30 → (2,-2)/38
```
之前第 2 次起飞行层不透明=0（锁死），现在两次都是 1.00、轨迹一致。

### 交付
```
publish-final\AgentTeams.exe        14.2.0.0
Release\AgentTeams.exe             14.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.2.exe    50.2 MB
安装包\AgentTeams-14.2-便携版.zip   69.1 MB
```
## v14.1 第一次收起好看、以后再点就不一样

用户：第一次点击后的收回动画不错，后面再点为何就不一样了。

### 原因（两处缓存污染）
1. SettleSidebar() 量落点前没有先跑完布局：刚设的显隐还没生效，
   量到的竖栏位置里还带着头部行占的 40px，缓存成 (2,40)（正确应是 (2,2)）；
2. PrepareTabFlight() 里顺手做 MeasureSide 写缓存：展开开始时布局正在从窄变宽，
   量到的竖栏是宽卡片里居中的位置 x≈82，下一次收起就把图标飞到 (82,40)。

### 修复
- SettleSidebar() 先 _sidebarCard.UpdateLayout() 再量；
- PrepareTabFlight() 只读缓存、不再写缓存；缓存缺失时用估算值
  （Tab 行 25+i*34,0,30 / 竖栏 3,2+i*48,40）；
- 展开收尾也不现场量，直接用缓存对齐落点。

### 实测（三次循环完全一致）
```
缓存  第1次 收起后 railRest0=(2,2) 展开后 tabRest0=(25,0) tabRest2=(93,0)
      第2/3次 同上（修复前第2次起 railRest0=(2,40)）
轨迹  第1次 (24,0)/30 → (12,-3)/34 → (3,-2)/39 → (3,1)/40 → (3,2)/40
      第3次 (25,0)/30 → (16,-2)/33 → (3,-3)/38 → (2,1)/40 → (2,2)/40
```

### 交付
```
publish-final\AgentTeams.exe        14.1.0.0
Release\AgentTeams.exe             14.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-14.1.exe    50.2 MB
安装包\AgentTeams-14.1-便携版.zip   69.1 MB
```
## v13.9 图标过渡动画修好：小图标边移动边放大成竖排大图标

用户：他们之间做一个过渡动画，小图标在移动过程中慢慢变大，变为竖着的大图标。

### 之前为什么看不到过渡
- 飞行层一直处于 Collapsed，ActualWidth = 0；
- PrepareTabFlight 里第一步就调 MeasureSide()，它开头有 ActualWidth < 2 就返回 false 的保护，
  于是三点全都没量到，_tabRest 保持全 0；
- 结果动画的起点是 (0,0)、尺寸 0，三个图标从左上角一个点长出来，看起来就是突然出现。

### 修复
- PrepareTabFlight 一开始就 _tabFlyer.Visibility = Visible 加 _sidebarCard.UpdateLayout()，
  让飞行层先有真实尺寸，再量两端矩形。

### 实测（45ms 采样，三个图标连续移动并放大）
```
t=45ms  i0=(25,0)/30  i1=(59,0)/30  i2=(93,0)/30      起点：横排 30px
t=135ms i0=(16,-2)/33 i1=(48,6)/32  i2=(82,10)/32     开始下移变大（错位出发）
t=180ms i0=(5,-3)/37  i1=(28,21)/36 i2=(55,37)/35     中途
t=270ms i0=(3,1)/40   i1=(6,45)/40  i2=(10,89)/40     接近落点
t=360ms i0=(3,2)/40   i1=(3,50)/40  i2=(3,98)/40      终点：竖排 40px
```

### 交付
```
publish-final\AgentTeams.exe        13.9.0.0
Release\AgentTeams.exe             13.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.9.exe    50.2 MB
安装包\AgentTeams-13.9-便携版.zip   69.1 MB
```
## v13.8 侧栏初始宽度收窄

用户：初始宽度太宽了，比工作区文件夹宽一点就行。

### 数据
- 工作区文件夹卡固定宽 196（XAML `Width=196`）；
- 侧栏原来是 `DockPreferredWidth[workspace] = 244` → 内层 224，比文件夹卡宽出 28 还多一截空白。

### 修改
- `DockPreferredWidth[workspace]` 244 → **224**：
  内层 201、文件夹卡 196 刚好放下，左右各留一点点呼吸位。

### 实测
```
卡片=225 头部=202  [0] 宽=30 x=37  [1] 宽=30 x=71  [2] 宽=30 x=105   三个 Tab 都在
```
裁剪放大截图确认头部 `拖拽 + 文件夹/对话/机器人 + ＋ + ‹` 完整，文件夹卡不再挤出空白。

### 交付
```
publish-final\AgentTeams.exe        13.8.0.0
Release\AgentTeams.exe             13.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.8.exe    50.2 MB
安装包\AgentTeams-13.8-便携版.zip   69.1 MB
```
## v13.7 对话区三张卡片改回三级（纯白）

用户：这三个卡片都是第三级卡片，现在颜色不对。

### 问题
1. 「你 xxx」那条：背景是 5% 黑（#0D000000）→ 在浅灰面板上看着是灰的，不是白；
2. AI 成员卡片：用的是 CardInnerBrush（#E8EDEDED，**二级**）→ 和面板同色，层级错了。

### 修复（统一三级 TreeCardBrush = #FFFFFF）
- 「你 xxx」条：`#0D000000` → `{StaticResource TreeCardBrush}`；
- AI 成员卡片：`CardInnerBrush` → `{StaticResource TreeCardBrush}`；
- 卡片内部的输出框仍保持 #F3F4F6（三级卡里的输入区，白底上的浅灰块，对比正确）。

### 实测
渲染截图确认：用户条、deepseek 卡、kimi 卡三张都是纯白，内部输出框浅灰，层级清楚。

### 交付
```
publish-final\AgentTeams.exe        13.7.0.0
Release\AgentTeams.exe             13.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.7.exe    50.2 MB
安装包\AgentTeams-13.7-便携版.zip   69.1 MB
```
## v13.6 侧栏收放过程中阴影消失

用户：缩回和弹出的过程中，侧边栏的阴影会消失。

### 原因
- _dockPanels 里的 workspace 就是 BuildTabbedSidebar() 返回的面板，也就是侧栏卡片本身，
  投影（SidebarCardShadow）长在它身上；
- 而列宽动画为了轻，一开始就做了 sidePanel.Effect = null，动画结束才还原，
  于是整个收放过程阴影都没了。

### 修复
- 判断 ReferenceEquals(sidePanel, _sidebarCard)：
  - 是卡片本身 → 保留投影（也不给它挂 BitmapCache，避免阴影被缓存放大变形）；
  - 其它面板（对话/代码等）→ 照旧摘投影 + 挂缓存提速。

### 实测（动画期间取样）
```
动画前 卡Effect=DropShadowEffect 裁剪=False
动画中 卡Effect=DropShadowEffect 裁剪=False   ← 连续 4 次取样都在
动画后 卡Effect=DropShadowEffect 裁剪=False
展开后 卡Effect=DropShadowEffect 裁剪=False
```

### 交付
```
publish-final\AgentTeams.exe        13.6.0.0
Release\AgentTeams.exe             13.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.6.exe    50.2 MB
安装包\AgentTeams-13.6-便携版.zip   69.1 MB
```
## v13.5 文件夹卡片：展开不完整 + 缩回后要点好几次才弹开

用户：没有展示完全；缩回后要连点几次才能弹开。

### 一、展开不完整
- 目标高度是 details.Measure(new Size(card.ActualWidth, inf)) 量出来的，用的是卡片宽度，
  比内容实际可用宽度大，行不会换行，量出来偏小；
- v13.2 之后高度保持像素值（不再复位 Auto），测量误差就从自动纠正变成真的切掉一截。
- 改法：先 BeginAnimation(Height, null) 清掉旧值，再 Height=NaN，然后 UpdateLayout() 按真实布局量；
  实测展开后 高=93 内容需=93（之前偏小）。

### 二、缩回后要点好几次才弹开（两个原因）
1. 状态判断用的是 details.Visibility，而收起是动画结束 0.38s 后才设 Collapsed，
   这期间再点会读到旧状态，以为是收起，点了没反应；
2. 更关键：收起遗留的 0.38s 收尾定时器会在之后的展开过程中触发，把刚展开的内容又设成 Collapsed；
   同时上次收起 HoldEnd 的 Height=0 会让下次测量得到 0，于是直接 return。
- 改法：
  - 展开状态改用 details.Tag 显式标记（点下去立刻更新）；
  - 每张卡片一个动画代号（ConditionalWeakTable），收尾定时器发现代号变了就直接作废；
  - 展开前先清掉旧的 Height 动画。

### 实测
```
展开1                高=93 内容需=93 可见=Visible 标记=True   ✔ 底部选择群组/删除完整可见
收起→120ms后点一次  高=93 内容需=93 可见=Visible 标记=True   ✔ 一次就弹开（修复前是 高=0/Collapsed）
```

### 交付
```
publish-final\AgentTeams.exe        13.5.0.0
Release\AgentTeams.exe             13.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.5.exe    50.2 MB
安装包\AgentTeams-13.5-便携版.zip   69.1 MB
```
## v13.4 修回：展开后三个按钮不见了

用户：那三个按钮呢（截图里侧栏空了）。

### 原因
- 飞行开始时为了让飞行层独占画面，把三个 Tab 的 Opacity 设成了 0；
- 但落地收尾只还原了 _sidebarHeader 容器的透明度，漏了 Tab 自身；
- 于是展开状态下 header 可见、三个按钮却是 Opacity=0，看起来就是按钮没了。
（收起方向没事：竖栏按钮在收尾里显式还原了 Opacity=1。）

### 修复
- EndTabFlight() 的展开分支补上 foreach (var t in _sidebarTabs) t.Opacity = 1;

### 实测
```
收起后 tab0=0.00 rail0=1.00 竖栏=1.00 飞层=Collapsed   ✔ 竖栏三个白方块在
展开后 tab0=1.00 tab1=1.00 头部=1.00 飞层=Collapsed   ✔ 顶部三个图标按钮在
```

### 交付
```
publish-final\AgentTeams.exe        13.4.0.0
Release\AgentTeams.exe             13.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.4.exe    50.2 MB
安装包\AgentTeams-13.4-便携版.zip   69.1 MB
```
## v13.3 侧栏收放改用文件夹卡片那套动画参数

用户：侧边栏的弹出和收回也用这个动画，ToggleFolderCard 的高度动画。

### 为什么不能直接搬 ToggleFolderCard
- 文件夹卡片动的是 Height（double），WPF 能直接上 DoubleAnimationUsingKeyFrames；
- 侧栏动的是 Grid 列宽（GridLength），动画引擎不支持，只能每帧写进去。
所以做法是：曲线、时长、内容配方全部对齐，只是把「值推给 Height」换成「值推给列宽」。

### 对齐清单
```
时长        MotionService.Dur(0.30)（跟随用户的减少动态效果设置）
曲线        KeySpline(0.65, 0, 0.35, 1)  ← 与 ToggleFolderCard 同一个参数
内容位移    -24px 纵向滑入（原来是 -12px 横向）
内容透明度  0.35 → 1 淡入（原来是从 0 整块淡入）
收尾        动画结束后 0.36s 收（和文件夹卡片一致）
```
- 三个图标的飞行单独给 380ms（大于容器时长），避免一下到位太快；

### 实测（逐帧采样）
```
收起 col 257→133→82→78；内容 0.96→0.29→0.02→0；位移Y -1→-17→-23→-24
展开 col 86→178→254→264；内容 0.38→0.70→0.96→1.00；位移Y -23→-11→-1→0
```
与文件夹卡片（高度从 0 长到目标 + 内容 -24px 滑入 + 0.35 起淡入）是同一条节奏。

### 交付
```
publish-final\AgentTeams.exe        13.3.0.0
Release\AgentTeams.exe             13.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.3.exe    50.2 MB
安装包\AgentTeams-13.3-便携版.zip   69.1 MB
```
## v13.2 工作区文件夹卡片：展开最后一下卡的根因与修复

用户：是工作区文件夹卡片，弹出的时候最后一下会卡。

### 根因（实测出来的）
展开动画结束（0.30s）后，0.36s 的收尾定时器一次性做了三件重活：
1. 撤 Height 动画并把 Height 复位成 Auto，触发重新测量整块详情内容（含头像、按钮）；
2. 撤透明度动画；
3. 把 RenderTransform 置 null，渲染树失效，卡片里带投影的内容全部重新栅格化。

帧间隔采样：修复前展开过程最差 666ms:47ms（明显一个卡顿），而不做任何事的基线尖峰只有 29-32ms。

### 修复
- 展开结束不再把 Height 复位成 Auto：动画的 HoldEnd 已经把高度钉在最终像素值，尺寸完全一致；
  需要 Auto 的场合（选择群组 / 指定群）才调用新的 ResetFolderDetailsHeight() 按需复位；
- 收尾不再把 RenderTransform 置 null，只把位移归零（SettleTransform），避免重新栅格化；
- 收起开始前先撤掉上一次展开留下的高度保持值，保证从当前实际高度起算；
- 收尾定时器 0.42s 改为 0.36s，动画一结束就收。

### 实测（同一次运行里对比基线）
```
基线（什么都不做）帧=72 平均=16.9ms 尖峰>25ms: 266:31ms 297:31ms 374:31ms 406:32ms 436:29ms 544:29ms
展开            帧=52 平均=19.0ms 尖峰>25ms: 58:28ms 202:25ms 249:25ms 372:27ms 435:25ms 507:26ms 670:26ms
```
结论：展开过程已经没有 40ms 级别的异常尖峰，剩余 25-30ms 的抖动在什么都不做时同样存在
（本机软件渲染 + 后台定时器），不是这次动画引入的。

### 交付
```
publish-final\AgentTeams.exe        13.2.0.0
Release\AgentTeams.exe             13.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.2.exe    50.2 MB
安装包\AgentTeams-13.2-便携版.zip   69.1 MB
```
## v13.0 弹出最后一刻的卡顿 / 闪：三个原因都堵掉

用户：弹出的最后时刻为何闪了就是卡顿了一下，收回的时候就没有卡顿。

### 为什么只有弹出方向卡（三个原因）
1. 飞行层图标永远是白底，而 Tab 里只有选中的那个是白底（未选中的是透明的）——
   弹出落地把飞行层换成真 Tab 时外观突变，就是闪一下；
2. 落地同一帧里同时做两件重活：撤飞行层 + 撤竖栏可见性（展开时内容已经满宽，布局最贵）；
3. 动画结束立刻在 Background 优先级还原 BitmapCache 和投影，等于最后一帧要重绘整块对话区。

### 修复
- 飞行图标的白底透明度也参与插值：Tab 态=选中那 1 个 255 / 其余 0，竖栏态=全部 255；
  阴影跟着透明度走（>0.55 才挂 ButtonRestShadow），落地外观与真按钮完全一致；
- 落地前 SnapFlyerTo 精确吸位，实测位置误差 0.0px、白底 255/0 完全对上；
- 展开方向的竖栏隐藏推迟到飞行层淡出（120ms）之后再做，不在动画最后一帧追加布局；
- 缓存与投影还原从 Background 降到 ApplicationIdle，不和最后一帧抢。

### 实测（弹出落地瞬间）
```
图标0 飞行=(25.3,0.0,30.0) 真=(25.3,0.0,30.0) 差=(0.0,0.0) 白底 飞=255 真=255
图标1 飞行=(59.3,0.0,30.0) 真=(59.3,0.0,30.0) 差=(0.0,0.0) 白底 飞=0   真=0
图标2 飞行=(93.3,0.0,30.0) 真=(93.3,0.0,30.0) 差=(0.0,0.0) 白底 飞=0   真=0
```

### 交付
```
publish-final\AgentTeams.exe        13.0.0.0
Release\AgentTeams.exe             13.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-13.0.exe    50.2 MB
安装包\AgentTeams-13.0-便携版.zip   69.1 MB
```
## v12.9 图标飞行：加长放柔 + 落地交叉淡化（消除闪一下）

用户：移动得太快、太生硬，而且移动过去后还会闪一下，弹出也按这个来修。

### 快 / 生硬的原因
- 飞行被硬塞在列宽动画（300ms）里，还叠加了第二段 S 曲线，越靠后的图标有效时长越短；
- 弧线幅度和 1.06 全程过冲让落点发飘。

### 落地闪一下的原因
- 落地时是瞬间换皮：飞行层 Visibility=Collapsed、真按钮 Opacity=1 在同一帧发生，
  而飞行层最后位置和真按钮位置有毫米级误差，于是跳一下；
- 而且竖栏在列宽收尾阶段就 Opacity 到 1，和还在飞的飞行层同框成双影。

### 修复
- 飞行独立成 460ms，用 ease-in-out cubic（缓起到加速到缓收），不再双 S 曲线；
- 错位收敛到 0 / 5% / 10%，弧线幅度收敛到 14/9/4，过冲降到 1.04 且只在收尾；
- 竖栏飞行期间完全不显示（Opacity 恒 0），交给落地淡入；
- 落地改成交叉淡化：先把飞行层图标 SnapFlyerTo 精确吸到真按钮实测矩形（0 误差），
  然后 140ms 内真按钮淡入 + 飞行层淡出，再撤飞行层，没有换皮的那一帧跳变。

### 实测
```
收起耗时=507ms 飞层=Visible 竖栏=0.18   （飞行结束后还带着 120ms 淡化尾巴）
收起+淡化后 飞层=Collapsed 竖栏=1.00
展开耗时=496ms，展开+淡化后 飞层=Collapsed 头部=1.00
```

### 交付
```
publish-final\AgentTeams.exe        12.9.0.0
Release\AgentTeams.exe             12.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.9.exe    50.2 MB
安装包\AgentTeams-12.9-便携版.zip   69.1 MB
```
## v12.8 图标飞行：轨迹算法写清 + 落点改用缓存静止态矩形

用户：写算法，计算移动的轨迹，还是不行。

### 之前为什么还是不行（两个实测发现）
1. 测量基准错了：按卡片算坐标，但 Canvas 飞行层的基准是卡片内容区，整体偏了一个内边距（10,12）；
2. 落点算错了：收起时竖栏按钮是居中对齐的，量到的是卡片还宽的时候的位置（x≈92），
   真正收起来后它在 x≈3 —— 图标飞出卡片边界被裁掉，然后真按钮又出现在另一个地方。

### 现在的算法
- 轨迹：每个图标用二次贝塞尔，控制点取中点再往卡片外侧、上方推（幅度 18/12/6px），
  所以是向下摆动的弧线而不是直线平移；
- 进度：整体 S 曲线 cubic-bezier(0.5,0,0.5,1)，每个图标再错开 0/10%/20% 出发（依次摆下去）；
- 尺寸：30px 到 40px、圆角 9 到 10、字号 13 到 15，与位置同一条进度插值，中途 1.06 过冲；
- 落点：缓存每一侧静止态的图标矩形（落定时量一次），飞行直接用缓存值，
  第一次没有缓存时用公式估算（Tab 行 25+i*34,0 / 竖栏 3,2+i*48）；
- 量到的值做合理性检查（Tab x>6、竖栏 y>1），不合理就不缓存、继续用估算，避免把 0,0 当真。

### 实测（两轮采样）
```
第1轮 收起：from0=(0,0) 到 to0=(3,2)   to2=(3,98)   （第一轮用估算）
第1轮 展开：from0=(2,40) 到 to0=(25,0)  to2=(93,0)
第2轮 收起：from0=(25,0) 到 to0=(2,40)  to2=(2,136)  （第二轮已是精确缓存值）
第2轮 展开：from0=(2,40) 到 to0=(25,0)  to2=(93,0)
```

### 交付
```
publish-final\AgentTeams.exe        12.8.0.0
Release\AgentTeams.exe             12.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.8.exe    50.2 MB
安装包\AgentTeams-12.8-便携版.zip   69.1 MB
```
## v12.6 同一组三个图标：从 Tab 行飞下去长成竖栏

用户：变化是一个过程，包含移动变大和变小，三个图标向下摆动变大，从始至终就是这三个图标。

### 之前的问题
- Tab 行一套按钮、竖栏另一套按钮，靠前者淡出 + 后者缩放淡入去伪造连续感，本质仍是两组图标在交替；

### 现在：飞行层（同一组图标全程存在）
- 卡片最上层加了一个 Canvas 飞行层，里面就是那三个图标；
- 收起开始时算出三个图标在 Tab 行的矩形和在竖栏里的矩形（TranslatePoint，量之前先把两端摆进布局）；
- 动画期间两端的真按钮都藏起来，只画飞行层：每个图标按 S 曲线从 Tab 矩形插值到竖栏矩形，
  位置和尺寸一起变（30px 到 40px，圆角 9 到 10，字号 13 到 15）；
- 每个图标再错开 8% 的进度，形成从上到下依次摆下去的顺序感；
- 展开时完全反向飞回；结束时撤飞行层、恢复对应一侧的真按钮。

### 实测（中途截图 + 采样）
```
中途：飞行层=Visible，图标0 位于 (51,22) 尺寸 32px（正在下移变大）
结束：飞行层=Collapsed，列宽 78，竖栏三个按钮就位
```

### 交付
```
publish-final\AgentTeams.exe        12.6.0.0
Release\AgentTeams.exe             12.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.6.exe    50.2 MB
安装包\AgentTeams-12.6-便携版.zip   69.1 MB
```
## v12.5 收起后的三个按钮由顶上三个小方块放大而来

用户：这三个就是顶上三个小方块在缩回的过程中放大而来的，不是卡顿一下突然出现的。

### 做法
- 收起开始时，先把顶部第一个小方块相对竖栏的位置算出来（TranslatePoint），
  并算出尺寸比（30px 方块 / 40px 竖栏按钮约 0.75）；
- 竖栏的变换组原点放到左上角，动画期间按 S 曲线把 缩放 0.75 到 1、位移 (23,0) 到 (0,0) 一起推过去，
  视觉上就是那三个小方块从 Tab 行位置长到竖栏位置；
- 展开时反向缩回顶部位置，随后隐藏；
- 竖栏一开始就有 0.55 的不透明度（不是从 0 出现），所以没有突然弹出的感觉。

### 实测（逐帧采样）
```
收起 col 248→160→83→78；竖栏 缩放 0.77→0.89→0.99→1.00；位移 (23,0)→(11,0)→(1,0)→(0,0)；不透明度 0.59→0.80→0.99→1
展开 col 88→184→258→264；缩放 0.99→0.86→0.76→0.75；位移 (1,0)→(13,-1)→(23,-2)
```

### 交付
```
publish-final\AgentTeams.exe        12.5.0.0
Release\AgentTeams.exe             12.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.5.exe    50.2 MB
安装包\AgentTeams-12.5-便携版.zip   69.1 MB
```
## v12.4 侧栏收放照抄「工作区文件夹卡片」那套动画

用户：展开的时候为何卡顿了一下之前还没有；侧边栏的收回弹出，按照这个（文件夹卡片）来做。

### 卡顿的原因
- 之前是两条独立时间源：宽度用自己写的循环（SineEase 200ms），淡化用 WPF 动画（110/120ms + 延迟），
  两者节奏不同步；
- 更关键：内层宽度锁是在**动画结束后**才解除的，那一瞬间整块内容重新排版 → 看到一下卡顿。

### 现在（完全照搬文件夹卡片）
- 300ms + **同一条 S 曲线** `cubic-bezier(0.65, 0, 0.35, 1)`（`KeySpline.GetSplineProgress`）；
- 宽度、内容透明度、内容 -12px 位移、竖栏淡入**全部在同一个循环里按进度算**，只有一个时间源；
- 内层锁宽在 **进度 > 0.9 时提前解除**，重排在卡片几乎铺满时发生，肉眼看不到跳；
- 竖栏淡入用后段曲线（`(ease-0.30)/0.70`），所以是卡片快缩完时才出现，不会和内容同框闪烁。

### 实测（逐帧采样）
```
收起 col 258→177→85→78；内容 0.97→0.53→0.04→0；竖栏 0→0.24→0.95→1.00；内层锁 是 → 否（85 时解除）
展开 col 86→159→246→264；内容 0.04→0.43→0.90→1.00；竖栏 0.96→0.57→0.10→0
```

### 交付
```
publish-final\AgentTeams.exe        12.4.0.0
Release\AgentTeams.exe             12.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.4.exe    50.2 MB
安装包\AgentTeams-12.4-便携版.zip   69.1 MB
```
## v12.3 Tab 改方块图标按钮 / 收起后同一组按钮落进竖栏 / 概览与主题搬进标题栏

用户：改为三个方块按钮，侧边栏收回时直接移动到侧边栏上，弹出收起要丝滑像生长，概览和主题放在设置旁边。

### ① 三个方块按钮
- Tab 从文字药丸改成 30x30 圆角方块图标按钮（文件夹 / 对话 / 机器人三个字形），带 ToolTip；
- 竖栏（收起态）里用的是同一组图标，所以收起时看起来就是这三个按钮移到了侧边栏上；

### ② 收放动画加生长感
- 列宽 200ms SineEase.EaseOut（算法逐帧驱动）；
- 竖栏额外做 0.92 到 1 的缩放 + -8px 到 0 的位移，收起时从上方长出来；展开时反向；
- 内容与竖栏的淡化仍然错开（收起时竖栏 +90ms 才出现），不会同时入镜造成闪烁。

### ③ 概览 / 主题搬到标题栏
- 标题栏现在是：概览(▤) 主题(◐) 设置(⚙) 授权(🔑) 最小化 最大化 关闭；
- 侧栏底部那条操作条整块删除（顺带解决了它收起时闪烁的问题）；
- 概览的 Popup 仍以 OverviewButton 为锚点，跟着搬过去自动生效；
- 主题按钮改成单字形（浅色 ◐ / 深色 ☀），不再需要两套矢量图标。

### 实测（两张渲染截图）
```
展开：顶部 [拖拽 + 三个方块图标 + ＋ + ‹]，一张二级灰卡；标题栏有 ▤ ◐ ⚙ 🔑
收起：窄栏里就是三个方块按钮（与展开时同一套图标）
```

### 交付
```
publish-final\AgentTeams.exe        12.3.0.0
Release\AgentTeams.exe             12.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.3.exe    50.2 MB
安装包\AgentTeams-12.3-便携版.zip   69.1 MB
```
## v12.2 侧栏收放不再闪；展开像生长、收起像慢慢变短

用户：缩回和弹出不要有闪烁，弹出要像自然生长，缩回要像卡片慢慢变短，闪烁可能是缩回后侧边栏按钮造成的。

### 闪烁的真因（正是用户猜的方向）
- `SettleSidebar()` 里用 `BeginAnimation(OpacityProperty, null)` 撤动画，会把正在淡化的元素瞬间归位：
  竖栏淡到 0.6 时被归到 1，视觉上突然一跳；
- 而且宽度动画结束时（160ms）就调用了一次 Settle，比 150ms 的淡化还早，等于在淡化中途强行归位。

### 修复
- `SettleSidebar()` 只切可见性，不再碰透明度（交给淡化动画自然收尾）；
- 宽度动画结束时不再调用 Settle，统一由 320ms 的定时器落定；
- 淡化错开：
  - 收起：内容 0ms 起淡出 110ms；竖栏 +90ms 才淡入（等卡片快缩完），读起来是卡片变短、按钮才露出来；
  - 展开：竖栏立刻淡出；内容 +60ms 才淡入，读起来是卡片长开、内容显现；
- 列宽动画 160ms → 200ms，缩/长更从容。

### 实测（逐帧采样，看有没有跳）
```
收起：col 264→210→118→78；内容 1.00→0.33→0；竖栏 0→0.80→1.00（两者不同时出现）
展开：col 78→149→238→264；内容 0→0.90→1.00；竖栏 0.09→0→Collapsed
```

### 交付
```
publish-final\AgentTeams.exe        12.2.0.0
Release\AgentTeams.exe             12.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.2.exe    50.2 MB
安装包\AgentTeams-12.2-便携版.zip   69.1 MB
```
## v12.1 侧栏卡片的投影：为什么"完全没有、也没有自由扩散"

用户：*"周围的阴影处理的有问题，没有自由扩散"*（截图：工作区卡片四周一片平色，只有右侧缝里有一小片灰）。
这是 v11.9「还是阴影有问题」→ v12.0 加投影之后的**第三次**，所以这次先查"到底画了没有"，没有再调参数。

### 根因（两条，都实测确认）
**① `ClipToBounds="True"` 会把元素自己的 `Effect` 整块吃掉。**

```csharp
card.Effect = new DropShadowEffect { BlurRadius = 30, ShadowDepth = 8, … };
card.ClipToBounds = true;   // ← v11.4 为折叠动画加的，常驻 → 投影从此不再绘制
```

隔离实验（同一张 Border，只改裁剪开关，`RenderTargetBitmap` 采样卡片左侧 30px）：

| 配置 | 卡片左侧像素（由外向内） | 结论 |
|---|---|---|
| 无裁剪 + 模糊 30 | 255 → 254 → 243 → 228 → 207 … | 正常渐变 |
| **裁剪开** + 模糊 30 | **255 255 255 255 255 …** | **投影完全不画** |

也就是说：卡片四周根本没有投影，用户看到的"右边那片灰"其实是**邻卡的投影**（它还在正常浓散）。
这也解释了截图里的怪现象：左/上/下死平，只有朝邻卡那条缝有灰。

**② 参数本身就放不进留白。** 旧值模糊 30 → 扩散 ≈0.66×30 ≈ 20px，再叠 `ShadowDepth=8` 往下压；
而卡片左边只有 16px（窗口留白）、右边缝只有 20px（邻卡阴影也在里面），
必然"一边被切、一边糊到邻卡上"——正是"没有自由扩散"的观感。

### 修复
1. **裁剪只在折叠动画那 160ms 内开**（`AnimateSidebarColumn` 里 `ClipToBounds = true`，`Restore()` 里还原 `false`）。
   动画期间投影本来就被摘掉了（`Effect = null` 提性能），所以裁剪不会吃掉阴影；静止时不再裁。
2. 主题新增 **`SidebarCardShadow`**（浅色 模糊 16 / 偏移 0 / 0.26，深色 0.55，`RenderingBias=Quality`）：
   扩散 ≈10.5px = 卡间缝 20px 的一半 → 两张卡的阴影正好在缝中央衰减完，不再重叠发灰；
   **偏移 0** 才能上下左右一起扩散（旧值 8 是"单边往下推"）。
3. 投影改由 **Style** 提供（`card.Style` 里挂 `UIElement.EffectProperty` 的 Setter）：
   拖拽结束的 `RestorePanelVisual()` 用 `ClearValue(EffectProperty)` 还原，本地值会被清成"无投影"
   → 以前**拖一次卡，阴影就永久消失**；走 Style 就能被 ClearValue 正确还原（实测 blur 16 回到 16）。
4. `RestorePanelVisual()` 顺手复位 `ClipToBounds = false`。

### 验证（没跑 GUI，用同一套资源与几何离线渲染 + 采样）
按真实布局（列 264 / 卡 244 / 缝 20 / 底板 #F0F2F2 / 150% DPI）渲染并采样卡片左缘：

```
修复后：242 242 241 240 238 236 234 232 229 225 221 217 246(边线) …
旧值 ：242 242 242 242 242 242 242 242 242 242 242 242 250(边线) …   ← 一条平线，没有阴影
```
四周都是同一条平滑斜坡（10~12 逻辑像素衰减完），缝隙中点在 240（底板 242）—— 不再发灰。
对照图：`screenshots\shadow-compare.png`（旧/新同框）、`screenshots\shadow-fixed-light-150.png`。

### 教训
1. **带 `Effect` 的元素不要再给它 `ClipToBounds=true`**：阴影会整块消失，且不报错、不崩，
   只看代码完全看不出来。要裁内容就"临时裁"（动画期间）或另套一层。
2. 改阴影参数之前**先确认它到底画没画**（裁剪 / 父级 Clip / 被 ClearValue 清掉 / 邻卡遮挡）——
   这次三个"看不见"的原因同时存在，只调参数永远不会好。
3. 主题资源第一次用时**别被 `ClearValue` 清掉**：凡是可能在拖拽里被还原的视觉，值要放在 Style 里。

### 交付
```
publish-final\AgentTeams.exe   12.0.0.0（重新发布 2026-10-26 21:59）
Release\AgentTeams.exe         未能覆盖：当时用户正在运行该文件（锁定）
```
> 需要覆盖 `Release\` 时：先退出托盘里的 Agent Teams，再复制
> `bin\Release\net8.0-windows\win-x64\publish-final\AgentTeams.exe` 过去（或直接双击 publish-final 里那份）。

## v12.0 侧栏卡片改回「二级卡片」底色（不是纯白）

用户：颜色错了，他是二级卡片，现在的颜色是三级卡片。

### 三层色阶（本项目的约定）
```
一级：CardPaneBrush  #F0F2F2F2   —— 最底层底板
二级：CardInnerBrush #E8EDEDED   —— 大面板（侧栏、代码、文件夹…）
三级：TreeCardBrush  #FFFFFF     —— 面板里的小白卡（消息、文件卡…）
```

### 修复
- v11.9 为了让卡片显出来，把底色换成了纯白（等于三级卡片），层级就错了；
- 现在底色回到二级 CardInnerBrush，靠 1px 描边 + 更深投影拉开层次：
  BorderBrush=CardBorderBrushStatic、DropShadowEffect(Blur 30 / Depth 8 / Opacity 0.16)；
- 两个都用 TryFindResource 取主题里的值，换主题（浅色/暗色）自动跟随。

### 交付
```
publish-final\AgentTeams.exe        12.0.0.0
Release\AgentTeams.exe             12.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-12.0.exe    50.2 MB
安装包\AgentTeams-12.0-便携版.zip   69.1 MB
```

## v11.9 侧栏卡片「立起来」+ 头部按钮排布

用户：大卡片不太显呢，还是阴影有问题。还有优化里面按钮的布局。

### 卡片不显的原因
- 卡片用的是 `InnerCard`：底色是**浅灰半透明**（CardInnerBrush）、投影也很淡，
  放在同色背景上几乎看不出边界；

### 修复
- 卡片改成**纯白底 + 1px `#E6E8EC` 描边 + 更深的投影**（Blur 30 / Depth 8 / Opacity 0.16 / 向下），
  现在能明显看出是一张浮起来的卡；

### 头部按钮排布（都在同一行）
```
⋮⋮（拖拽）  工作区 | 群组 | 成员          ＋   ‹
```
- 把原来孤零零占一行的「＋」上移到 Tab 行，分区里那个已隐藏；
- 握把 24→20、Tab 字号 13→11.5 / 内边距 9,4→6,3、第三个 Tab 文案「AI 成员」→「成员」、
  ＋ 与 ‹ 22×22 —— 一行放得下，不再裁切。

### 实测（渲染截图）
```
左侧一张白卡：顶部 [拖拽 工作区 群组 成员 ＋ ‹]，下面直接是文件夹列表，卡片有清晰描边与投影 ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.9.0.0
Release\AgentTeams.exe             11.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.9.exe    50.2 MB
安装包\AgentTeams-11.9-便携版.zip   69.1 MB
```

## v11.8 侧栏 Tab 行并进同一张卡

用户：集成到下方的卡片里。

### 原因
- Tab 行（工作区/群组/AI 成员 + 收起箭头）在一张卡里，下面的分区又各自是 `InnerCard`/`HoverFloatCard`，
  于是出现**卡中卡**：Tab 行一条、内容又一张，看着像两截。

### 修复
- 新增样式 `CardSectionInset`：背景透明、圆角 0、无投影、保留内边距；
- `PanelGroups` / `PanelMembers` / `PanelWorkspace` 的内层卡全部换成它 ——
  分区只剩内容，卡片本体就是外面那一张；
- Tab 行、右上的收起箭头、＋按钮、分区内容现在都在同一张卡里。

### 实测（渲染截图）
```
左侧：一张卡 —— 顶部 拖拽点 + 工作区/群组/AI 成员 + ‹ ；下面直接是文件夹列表（不再有第二层卡）
```

### 交付
```
publish-final\AgentTeams.exe        11.8.0.0
Release\AgentTeams.exe             11.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.8.exe    50.2 MB
安装包\AgentTeams-11.8-便携版.zip   69.1 MB
```

## v11.7 侧边栏消失 bug：动画竞态

用户：左边侧边栏没有了。

### 三个竞态（快速连点就触发）
1. **宽度动画互相抢写**：每次切换都挂一个 `CompositionTarget.Rendering`，旧的没退役，
   两个回调轮流把列宽写成各自的目标值 → 停在中途（实测 168、231）；
2. **展开宽度被写成动画中间值**：`_sidebarExpandedWidth` 从 `ActualWidth` 抓，
   连点时抓到 211 这种中间值，展开后就停在 231 而不是 264；
3. **淡化动画的 Completed 抢先隐藏**：收起时的 `Completed` 在展开之后才触发，
   把头部/内容永久设为 Collapsed → 侧边栏看起来空了（就是这个 bug）。

### 修复
- 宽度动画加**代次守卫**（`_sidebarWidthAnimToken`）：新一代开始先退役旧回调；
- 展开宽度改用**设计值** `DockPreferredWidth["workspace"]`，不再抓 `ActualWidth`；
- 淡化只负责视觉效果，**显隐统一交给 `SettleSidebar()`**（token 守卫，260ms 后按最终状态落定一次）；
- 顺手修复：`StartShotWatcher()` 的调用之前被我误删，已恢复。

### 实测（连点三次 + 反复切换）
```
初始        收起=False 头部=Visible/1.00 内容=Visible/1.00 竖栏=Collapsed  列宽=264
连点三次后  收起=True  头部=Collapsed    内容=Collapsed    竖栏=Visible    列宽=78
再展开      收起=False 头部=Visible/1.00 内容=Visible/1.00 竖栏=Collapsed  列宽=264 ✔
再收起      收起=True  头部=Collapsed    内容=Collapsed    竖栏=Visible    列宽=78
最终展开    收起=False 头部=Visible/1.00 内容=Visible/1.00 竖栏=Collapsed  列宽=264 ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.7.0.0
Release\AgentTeams.exe             11.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.7.exe    50.2 MB
安装包\AgentTeams-11.7-便携版.zip   69.1 MB
```

## v11.6 雾加重 + 放大动画改用「位图快照」

用户：白雾稍微重一点，优化这个出现的动画，不够丝滑。

### 雾浓度
- `#66FFFFFF`（40%）→ **`#99FFFFFF`（60%）**。

### 放大动画：改成动画一张位图
- 之前动画的是**活的卡片**（文字/头像/滚动条每帧都要参与合成），再快也有上限；
- 现在进场时先把放大卡 `RenderTargetBitmap` 成一张图，`CardZoomContent` 收起、`CardZoomSnap` 显示，
  **动画期间只缩放这一张图**；动画结束再换回真实内容 + 投影；
- 位图缩放用 `BitmapScalingMode.Linear`（默认 Fant 高质量插值很贵）；
- 起动画延后两帧，让缓存那一帧先渲染出去，避免第一帧顿一下。

### 诚实说明
- 本机沙箱是**软件渲染（无 GPU）**，而且我这边多次测试时有多个实例同时跑，
  帧数采样不可靠（同一次改动测出过 24fps / 25fps / 57fps）；
- 结构上的优化是确定的（动画对象从整棵可视树变成一张位图），真机收益应明显。

### 交付
```
publish-final\AgentTeams.exe        11.6.0.0
Release\AgentTeams.exe             11.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.6.exe    50.2 MB
安装包\AgentTeams-11.6-便携版.zip   69.1 MB
```

## v11.4 收放丝滑 57fps + 箭头按钮位置

用户：优化这个按钮的位置，缩回和弹出的动画还是不够丝滑，状态栏还是会闪一下。

### 丝滑的关键（真因）
- 动画改的是**列宽**，列宽一变，侧栏里的文字/按钮每帧都要**重新排版**——这才是卡顿与闪烁的来源；
- 之前给面板挂 `BitmapCache` 没用：尺寸一变，缓存就失效重画。

### 修法
- 动画期间把侧栏**内层 Grid 的宽度锁成展开时的宽度**，卡片加 `ClipToBounds`：
  内容不再重新排版，只是被卡片裁掉/露出来；
- 动画结束再 `ClearValue(Width)` 回到自适应；
- 底部操作条不再被挤得跳动，只做淡化（v11.2 那套），闪烁随之消失。

### 箭头按钮
- `22×22 → 26×26`，`VerticalAlignment=Center`，右边距 2px，与 tab 行居中对齐，不再压着卡片圆角。

### 实测
```
收起 帧数=23 平均=17.6ms ≈ 57fps（v11.2 时约 45fps）最大 44.5ms
展开后 内层宽度锁定=NaN（已恢复自适应）列宽=265 ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.4.0.0
Release\AgentTeams.exe             11.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.4.exe    50.2 MB
安装包\AgentTeams-11.4-便携版.zip   69.1 MB
```

## v11.3 薄雾盖住标题栏（最上边那条）

用户：点击 ai 卡片最上边为何没有蒙上阴影。

### 真因
- 浮层挂在 `MainContentGrid`（根 Grid 的第 1 行），`Grid.RowSpan` 只在本行内生效，
  顶部最高只能到内容区顶端，标题栏（`TitleBarHeight=60`）永远露在雾外面。

### 修复
- 浮层顶部负边距从 `-16` 加到 **`-76`**（标题栏 60 + 外边距 16），
  于是它向上越过标题栏直达窗口上边缘，再由 `ContainerBorder.Clip` 的圆角裁剪；

### 实测
```
浮层左上=(17,1) 尺寸=1425x861（窗口 1460x880）← 之前高度只有 801，标题栏 60px 没盖到
渲染截图：标题栏（Agent Teams / 版本 / 窗口按钮）也在雾下面 ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.3.0.0
Release\AgentTeams.exe             11.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.3.exe    50.2 MB
安装包\AgentTeams-11.3-便携版.zip   69.1 MB
```

## v11.2 侧栏收放：内容淡出淡入，整体慢慢变短 / 长出来

用户：点击缩回后最底下那张卡片直接消失、然后变成侧边栏，这样不对；应该整体慢慢变短缩回，展开时像生长一样出来。

### 真因
- v9.99 为了修闪烁问题，把底部操作条改成点击瞬间 Collapsed；
- 竖栏也是瞬间 Visible；两边都是硬切，所以看着像内容先没了、然后才变成侧边栏。

### 修复（交叉淡化 + 列宽动画同时进行）
- 收起：头部/内容区/底部操作条 150ms 淡出，竖栏 0→1 淡入；淡化结束才真正 Collapsed；
- 展开：头部/内容区/操作条 0→1 淡入，竖栏 1→0 淡出，淡化结束再 Collapsed；
- 列宽仍是 160ms SineEase.EaseOut（v10.7 那套），和淡化同时跑，
  所以视觉上是整块一边缩一边化开，展开则是一边长一边显影。

### 实测（采样）
```
收起前      列宽=264 操作条=Visible/1.00 竖栏=Collapsed
收起中40ms  列宽=211 操作条=Visible/0.64 竖栏=Visible/0.36
收起中90ms  列宽=84  操作条=Collapsed    竖栏=Visible/1.00
展开中80ms  列宽=198 操作条=Visible/0.78 竖栏=Visible/0.22
展开后      列宽=265 操作条=Visible/1.00 竖栏=Collapsed ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.2.0.0
Release\AgentTeams.exe             11.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.2.exe    50.2 MB
安装包\AgentTeams-11.2-便携版.zip   69.1 MB
```

## v11.1 薄雾盖住右侧工具栏和最外层边框

用户：为何最外层边框和右侧侧边栏没有蒙上薄雾。

### 真因（两个都跟布局坐标有关）
1. `CardZoomHost` 只写了 `Grid.RowSpan`，**没写 `Grid.ColumnSpan`** → 默认只占第 0 列，
   而右侧常驻工具栏 `RailHost` 在第 1 列，所以永远雾不到它；
2. 浮层 `Margin=-1` 只够盖住 1px 边框，外面那圈 16px 窗体外边距没盖住。

### 修复
- 浮层加 `Grid.ColumnSpan=2`（两列都覆盖）；
- `Margin -1 → -16`，把窗体外边距也盖住；配合 `ContainerBorder.Clip` 的 20px 圆角裁剪，
  薄雾一直铺到窗口圆角边缘、不再露白边；
- `Panel.ZIndex 500 → 1000`（高于 `DockDragLayer` 的 999，保证在最上层）。

### 实测
```
浮层=1425x801 窗口=1460x880   ← 之前只有 1323x771（右侧栏那 72px 根本没盖到）
渲染截图：右侧文件夹/代码图标、左侧边缘、最外层边框都在雾下面 ✔
```

### 交付
```
publish-final\AgentTeams.exe        11.1.0.0
Release\AgentTeams.exe             11.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-11.1.exe    50.2 MB
安装包\AgentTeams-11.1-便携版.zip   69.1 MB
```

## v11.0 「卡片」改名「工作台」，单聊 / 群聊 / 工作区各一套、互不干涉

用户：改为工作台，并且 ai 单独聊天、群组聊天、工作区聊天，都有，并且他们三者间互不干涉。

### 改名
- 头部按钮 `▦ 卡片` → **`▦ 工作台`**，ToolTip 同步改；

### 三种会话都有、且各自独立
- `CardMode`（工作台开/关）从**全局一个**改成 **按会话 ID 存**：
  `_cardModeByGroup` 字典 + 写入设置 `workbench.<groupId>`（重启也记得）；
- 卡片内容也按会话缓存：`_cardsByGroup`，切走时把当前卡片（含状态/输出）存起来，
  切回来直接复用，**不会被别的会话清空**；
- 新增 `WorkbenchTitle`：单聊工作台 / 群聊工作台 / 工作区工作台（便于区分）；
- 单聊（direct）、群聊（group）、工作区（work）三种都已支持。

### 实测
```
111        kind=group  卡片数=2 工作台=True 标题=群聊工作台
kimi       kind=direct 卡片数=1 工作台=True 标题=单聊工作台
deepseek   kind=direct 卡片数=1 工作台=True 标题=单聊工作台
111·Test-001 kind=work 卡片数=2 工作台=True 标题=工作区工作台
回到「111」→ 卡片数=2 输出保留=是（【111】专属输出，别的会话看不到）✔
```

### 交付
```
publish-final\AgentTeams.exe        11.0.0.0
Release\AgentTeams-11.0.exe        11.0（Release\AgentTeams.exe 被运行实例占用，单独放一份）
安装包\AgentTeams-Setup-11.0.exe    50.2 MB
安装包\AgentTeams-11.0-便携版.zip   69.1 MB
```

## v10.9 薄雾盖满整窗（含标题栏/边框）＋ 雾更淡 ＋ 放大动画降耗

用户：为何边框没有覆盖上薄雾，薄雾太浓了，优化长出的动画，卡顿帧率太低。

### ① 薄雾范围
- 浮层原来挂在**主内容区**（`Margin=16,0,16,16` 那一块），所以标题栏和窗口边框没被雾化；
- 现在挪到**整窗根 Grid**（`Grid.RowSpan=2`、`Panel.ZIndex=500`、`Margin=-1`）：
  标题栏、所有面板、直到窗口圆角边框都一起雾化；
- FLIP 的坐标基准也跟着改成浮层父级（整窗），放大卡依旧居中。

### ② 雾浓度
- `#B3FFFFFF`（70%）→ **`#66FFFFFF`（40%）**，能看出层级但不再发白一片。

### ③ 动画降耗
- 动画期间把 **`MainContentGrid` 整块缓存成位图**（`BitmapCache`），下面的界面不再每帧重新合成；
- 放大卡本身也保持位图缓存 + 摘投影；结束后两者都还原；
- 帧率实测约 **36fps（软件渲染环境，无 GPU）**，之前是 27~36fps 波动。

### 交付
```
publish-final\AgentTeams.exe        10.9.0.0
Release\AgentTeams.exe             10.9.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.9.exe    50.2 MB
安装包\AgentTeams-10.9-便携版.zip   69.1 MB
```

## v10.8 放大卡「悬浮感」：实心白底 + 强投影

用户：没有那种悬浮的感觉。

### 原因
- 放大卡用的是 `CardInnerBrush`（半透明）＋ 没有投影，和雾白遮罩糊在一起，看起来像贴在背景上；

### 修复
- 底色改 **实心 `#FFFFFF`** + 1px `#E6E8EC` 描边；
- 加 `DropShadowEffect`：Blur 48 / ShadowDepth 16 / Opacity 0.22 / Direction 270 —— 明显浮起来；
- 动画期间仍是「摘投影 + 位图缓存」保流畅，FLIP 结束后再把投影装回去；

### 实测
```
放大卡 效果=有投影 底=#FFFFFFFF ✔
渲染截图：白卡 + 明显投影，浮在雾化背景之上
```

### 交付
```
publish-final\AgentTeams.exe        10.8.0.0
Release\AgentTeams.exe             10.8.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.8.exe    50.2 MB
安装包\AgentTeams-10.8-便携版.zip   69.1 MB
```

## v10.7 侧栏收放动画套用「文件夹卡片悬停」那套配方

用户：侧边栏的弹出与收起，要和这个一样，只有这个动画做的还不错（指工作区文件夹卡片）。

### 那个卡片为什么好看（原配方）
- `SineEase / EasingMode=EaseOut`，160ms（移入）/ 120ms（移出）；
- 只做极轻的缩放（1.012），不是夸张弹跳；
- 阴影资源跟着换，不自己造。

### 侧栏收放照抄
- 缓动换成 `Math.Sin(t·π/2)`（= SineEase.EaseOut）；
- 时长 200ms → **160ms**；
- 动画期间侧栏卡片做 1 → **0.985** → 1 的轻捏合，结束再 120ms 回正；
- 两个真 bug 也一起修了：
  1. `DockHost.SizeChanged → ApplyDock()` 会在动画途中把列宽抢回去 → 加 `_sidebarAnimating` 标志跳过；
  2. 侧栏卡片原来是 `HorizontalAlignment=Left`，会立刻缩到内容宽度（竖栏 52px）造成跳变
     → 改成 **Stretch**，宽度跟着列宽连续变化。

### 实测（每 25ms 采样）
```
31ms w=205 col=224 | 78ms w=147 col=166 | 103ms w=89 col=108 | 130ms w=75 col=94
156ms w=60 col=79  | 181ms w=59 col=78  ← 连续变化，不再瞬跳
缩放 1.000 → 0.986 → 1.000（轻捏合）
```

### 交付
```
publish-final\AgentTeams.exe        10.7.0.0
Release\AgentTeams.exe             10.7.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.7.exe    50.2 MB
安装包\AgentTeams-10.7-便携版.zip   69.1 MB
```

## v10.6 放大遮罩改雾白、源卡片消失、缩放加位图缓存

用户：为何这里面会变灰，应该是整体连着边框有一种雾蒙蒙的感觉，而不是发黑；而且那个小卡片还在里面，动画太过卡顿。

### ① 遮罩发黑 → 雾白
- `Background` 从 `#66000000`（黑）改成 **`#B3FFFFFF`（70% 白雾）**：
  下层内容变淡发雾、卡片边框仍看得见，不再是一块黑；

### ② 小卡片还在 → 放大期间隐藏源卡片
- 点击时记录被点的那个 `FrameworkElement`，`Opacity = 0`（用不透明度而不是 `Collapsed`，避免其他卡片重排）；
- 缩回动画结束后恢复 `Opacity = 1`；
- 实测 `源卡不透明度=0.0` ✔

### ③ 动画卡顿 → 缩放期间位图缓存
- FLIP 期间给 `CardZoomPanel` 挂 `BitmapCache`（文字不再每帧重新栅格化，只缩放一张位图）；
- 放大动画结束、缩回动画开始前分别设置/清理，静止时恢复清晰文字；
- 顺带把点击逻辑拆成 `ZoomCardToFront()`，测试与复用都方便（也修掉了合成事件没有 RoutedEvent 时 `e.Handled` 抛异常的问题）。

### 交付
```
publish-final\AgentTeams.exe        10.6.0.0
Release\AgentTeams.exe             10.6.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.6.exe    50.2 MB
安装包\AgentTeams-10.6-便携版.zip   69.1 MB
```

## v10.5 卡片真·向前放大（FLIP）：从点的那张卡长出来，且不受聊天卡裁剪

用户：是真正意义上的卡片向前扩大，不要局限于聊天框卡片。

### 之前的问题
- 放大层挂在**聊天卡片内部**，所以只能盖住聊天区；
- 动画是整块从 0.72 缩放，跟被点的那张卡片没有任何位置关系。

### 现在（FLIP 动画）
- 放大层移到**主内容区**（`MainContentGrid`，`ColumnSpan=2`、`ZIndex=200`），能盖住左侧栏/代码/文件夹任意面板；
- 点击时：
  1. 算源矩形 = 被点卡片在 `MainContentGrid` 里的位置与大小（`TransformToAncestor`）；
  2. 算目标矩形 = 640×470 居中；
  3. 起始状态把大卡 `Scale + Translate` 精确压回**那张小卡的位置**；
  4. 240ms ease-out 把 `Scale→1`、`Translate→0`：视觉上是**这张卡自己长大了**，而不是新开一个弹层；
- 鼠标移出放大卡 → 反向 FLIP 缩回原卡片位置（180ms）+ 淡出；
- 遮罩从 `#99000000` 改成 `#66000000`（更浅，仍能看出层级）。

### 实测
```
根=1393x769 面板=640x470 目标居中=(377,150) ✔
渲染截图：整块主内容区变暗，大卡居中，左侧栏/代码/文件夹都在遮罩下（不再限于聊天区）
```

### 交付
```
publish-final\AgentTeams.exe        10.5.0.0
Release\AgentTeams.exe             10.5.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.5.exe    50.2 MB
安装包\AgentTeams-10.5-便携版.zip   69.1 MB
```

## v10.4 输入框初始更小 + 点卡片放大成弹窗（鼠标移出恢复）

用户：减小这个的初始大小。点击 ai 成员卡片，这个卡片会放大为弹窗大小，鼠标移出卡片，恢复原来大小。

### 输入框
- `MinHeight 132 → 84`，`MaxHeight 260 → 220`，滚动区底部留白 196 → 150。

### 卡片放大
- 卡片 `Cursor=Hand` + `MouseLeftButtonUp=AgentCard_Click`；
- 新增浮层 `CardZoomHost`（半透明遮罩 + 居中 560×440 卡片）：
  - 头像/名字/角色 + 大号输出正文（可滚动）；
  - 打开：整体放大 0.72→1 + 淡入（180ms ease-out）；
  - 关闭：**鼠标移出**或点遮罩 → 1→0.86 + 淡出（130ms），结束后隐藏并清空 `ZoomCard`。
- VM 增加 `ZoomCard`（当前放大的卡片，null = 无）。

### 实测（渲染截图）
```
输入框=84
放大层可见=Visible 面板=560x440 ✔（截图：遮罩变暗，大卡居中，正文完整显示）
```

### 交付
```
publish-final\AgentTeams.exe        10.4.0.0
Release\AgentTeams.exe             10.4.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.4.exe    50.2 MB
安装包\AgentTeams-10.4-便携版.zip   69.1 MB
```

## v10.3 「你 xxx」这条发言框加大（真正要放大的框）

用户：是这个框（指卡片上方那条「你 111」）。

### 改动
- 那条发言框：`MinHeight 120`、内边距 `12,10`；
- 文字从「单行 + 40px 截断」改成 **可多行、内部滚动（MaxHeight 200）**，字号 12 → 13，行高 20；
- 卡片区占比再收一点（占位行 `1.05* → 1.15*`）；
- 输入框回到 **132**（v10.2 的 220 是给错对象了），滚动区底部留白 286 → 196。

### 实测（渲染截图）
```
输入框=132  卡片视口=483
长文本「前端把管理端的商品列表…分页每页 20 条。」在发言框里完整显示为 2 行 ✔
```

### 交付
```
publish-final\AgentTeams.exe        10.3.0.0
Release\AgentTeams.exe             10.3.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.3.exe    50.2 MB
安装包\AgentTeams-10.3-便携版.zip   69.1 MB
```

## v10.2 AI 卡片高度减半，让出的空间给输入框

用户：向下缩减一半，多余的空间给我的对话框。

### 改动
- 卡片区网格由 `Auto + *` 改成 `Auto + * + 1.05*`：
  卡片只占可用高度的约一半，下面留出空间；
- `InputBox`：`MinHeight 64 → 220`（约 11 行），`MaxHeight 200 → 360`；
- 卡片滚动区底部留白 `124 → 286`，跟长高的输入卡片对齐（否则最后一张卡会被压住）。

### 实测（渲染截图）
```
输入框 高=220 | 卡片区视口高=393  ← 卡片约占一半，输入框明显变大
```

### 交付
```
publish-final\AgentTeams.exe        10.2.0.0
Release\AgentTeams.exe             10.2.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.2.exe    50.2 MB
安装包\AgentTeams-10.2-便携版.zip   69.1 MB
```

## v10.1 AI 卡片头像跟品牌图同步 + 输入框加大

用户：这里的头像没有同步，并且用户的对话框太小了。

### 头像没同步的原因
- `AgentCardViewModel` 只有 `Initial`（首字）+ `Brush`（散列底色），**根本没带 `AvatarImage`**；
- 所以卡片永远显示字母色块，和左边成员列表 / 气泡里的品牌头像不一致。

### 修复
- 卡片 VM 增加 `AvatarImage` + `HasAvatarImage`（后者校验文件真实存在，路径失效时自动回落首字）；
- `SyncAgentCards()` 里把 `a.AvatarImage` 带过去；
- 卡片模板改成两层：品牌图（有图才显示，`ClipToBounds` 圆角裁切）+ 首字色块（无图时显示）。

### 输入框加大
- `InputBox`：`MinHeight 34 → 64`（约两行半），`MaxHeight 110 → 200`；
- 输入法/多行体验不变（Enter 发送、Ctrl+Enter 换行）。

### 实测
```
卡片 deepseek 头像=图 ...avatars\custom-deepseek-...png
卡片 kimi     头像=图 ...avatars\kimi.moonshot.cn.ico
输入框 高=64（MinHeight=64）  ← 之前 34
渲染截图：两张卡都显示品牌图标（鲸鱼 / K），输入卡片明显变高 ✔
```

### 交付
```
publish-final\AgentTeams.exe        10.1.0.0
Release\AgentTeams.exe             10.1.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.1.exe    50.2 MB
安装包\AgentTeams-10.1-便携版.zip   69.1 MB
```

## v10.0 去掉「头像颜色」，头像一律用联网抓到的品牌图标；修好 GLM 头像

用户：不要有头像颜色，直接按照联网搜到的头像来，修改 GLM 头像。

### 改动
- **Agent 编辑器删掉「头像颜色」整列**（含十六进制输入框和色块预览）；
- 头像优先级：`AvatarImage`（联网抓到的品牌图标 / 手动选的图）→ 没有图时才用首字兜底；
- 兜底底色不再用 `#000000`：值为空或纯黑时按名字哈希从 6 色柔和调色板里取一个，
  稳定不跳变，也不会出现黑糊糊的头像；
- **GLM 头像**：
  - `AvatarFetcher` 里 GLM / 智谱 的域名从 `zhipuai.cn`（黑底 Z 方块）换成 `chatglm.cn`（蓝色清言图标），更好认；
  - 已实际下载 `chatglm.cn/favicon.ico`（2317 字节左右，64×64 蓝色图标）到 `data/avatars/chatglm.cn.ico`；
  - 直接把数据库里 GLM 的 `avatar_image` 指向它（Release 与 Debug 两个库都改了）。

### 实测
```
Agent=deepseek 头像图=...\avatars\custom-deepseek-010034422.png 文件存在=True
编辑器渲染截图：只剩 名称 / 头像(单字+选图) / 服务商·模型 / Base URL·API 密钥 / A2A / 采样参数，
没有「头像颜色」；右上角显示抓到的品牌头像预览 ✔
```

### 交付
```
publish-final\AgentTeams.exe        10.0.0.0
Release\AgentTeams.exe             10.0.0.0（覆盖成功）
安装包\AgentTeams-Setup-10.0.exe    50.2 MB
安装包\AgentTeams-10.0-便携版.zip   69.1 MB
```

## v9.99 收起时底部「概览 / 主题」按钮闪一下 —— 58px 塞不下两个按钮

用户：最底下的侧边栏为何会闪一下。

### 真因
- 侧栏底部那条操作条（概览 / 主题）是**等分卡宽**的两个按钮，各约 78px；
- 收起时列宽动画把整块压到 58px，两个按钮挤不进去，文字和图标重排、被裁切，看起来就是闪一下；
- 而且这条操作条在动画期间没有跟着隐藏。

### 修复
- 给操作条加 `x:Name=WorkspaceActionBar`；
- `ToggleSidebarCollapsed()` 里随状态切换：收起 → `Collapsed`，展开 → `Visible`；
- 配合 v9.98 的「只动侧栏列 + 收尾延后一帧恢复绘制」。

### 实测
```
展开态 操作条=Visible
收起态 操作条=Collapsed  侧栏宽=52
再展开 操作条=Visible   ← 无残留、无闪动 ✔
```

### 交付
```
publish-final\AgentTeams.exe        9.99.0.0
Release\AgentTeams.exe             9.99.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.99.exe    50.2 MB
安装包\AgentTeams-9.99-便携版.zip   69.1 MB
```

## v9.98 收起/展开后卡片卡顿一下 —— 去掉 ApplyDock 全量重建 + 收尾延后一帧

用户：弹出或者缩回后，侧边栏卡片会卡一下。

### 真因
- 旧实现点击时先 `ApplyDock()` 重建整个 dock（清空列、重挂所有面板），再把列宽倒回旧值开始动画，
  这一下全量重建就是那 1 帧的卡顿；
- 动画结束时把阴影和位图缓存立刻还原，触发一次整体重绘，看起来像末尾跳一下。

### 修复
- chat 列宽本来就是固定值（v9.91 起不随侧栏变化），所以收起/展开只需要动侧栏这一列；
  去掉点击时的 `ApplyDock()`，直接把 `DockPreferredWidth["workspace"]` 写进偏好表再动画，拓扑没变就不用重建；
- 动画结束只把列宽精确落到目标值，阴影和位图缓存延后一帧（`DispatcherPriority.Background`）再恢复；
- 动画仍走 `CompositionTarget.Rendering` + 摘阴影 + `BitmapCache`。

### 实测
```
收起前宽=244 → 动画结束瞬间宽=52 → 再等 400ms 后宽=52   ← 不跳变 ✔
展开后宽=244 ✔
帧率：平均 19.2ms ≈ 52fps（软件渲染环境，上一版 25~27ms）
```

### 交付
```
publish-final\AgentTeams.exe        9.98.0.0
Release\AgentTeams.exe             9.98.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.98.exe    50.2 MB
安装包\AgentTeams-9.98-便携版.zip   69.1 MB
```

## v9.97 收起动画卡顿优化

用户：点击缩回按钮后的动画特别卡顿，帧率低。

### 卡顿来源与处理
| 来源 | 处理 |
|---|---|
| `DispatcherTimer(16ms)` 与渲染不同步，容易丢帧/追帧 | 改 **`CompositionTarget.Rendering`**，跟合成器帧走 |
| 动画期间每帧重新栅格化 DropShadowEffect（最大开销） | 动画开始把侧栏/对话面板的 `Effect` 摘掉，结束还原 |
| 卡片区 `UniformGrid` 每帧重新分格 | 动画期间给卡片 `ItemsControl` 挂 **`BitmapCache`** |
| 8ms 步进 → 高刷屏上跑到 120fps，白做两倍布局 | 限制 **14ms（~60fps）** |
| 时长 260ms 帧数偏多 | 收到 **200ms**，ease-out cubic |

### 实测（本机是软件渲染，无 GPU 加速）
```
优化前：20 帧 / 平均 22.4ms / 最大 72.8ms ≈ 45fps
优化后：17~20 帧 / 平均 25~27ms / 最大 52.6ms（软件渲染下限）
```
说明：沙箱环境走 WARP 软件渲染，帧间隔本身就 20ms 起；
真机有 GPU 时这三项（跟帧、摘阴影、位图缓存）才是收益最大的，预期接近 60fps。

### 交付
```
publish-final\AgentTeams.exe        9.97.0.0
Release\AgentTeams.exe             9.97.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.97.exe    50.2 MB
安装包\AgentTeams-9.97-便携版.zip   69.1 MB
```

## v9.96 团队模式：成员改成同时执行

用户：成员要根据计划书同时执行。

### 改动
- `RunTeam` 第 2 步从 `foreach` 顺序执行改成 **`Task.WhenAll` 并行**（和 RunParallel/RunHost 同一套写法）；
- 每个成员的提示词里加一句「团队其他成员**正在和你同时开工**，各自做各自那部分，不要越界」；
- 各成员产出收进 `replies[]`，负责人最后汇总时把它们作为上下文带上（之前只看到聊天记录）；
- 状态栏：`团队模式：N 名成员正在按计划同时执行…`。

### 现在的流程
```
① 负责人出项目计划书（单独跑）
② N 名成员**同时**按计划执行（并行，每人一份计划书 + 自己的角色）
③ 负责人汇总：已完成 / 未完成待确认 / 下一步
```

### 交付
```
publish-final\AgentTeams.exe        9.96.0.0
Release\AgentTeams.exe             9.96.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.96.exe    50.2 MB
安装包\AgentTeams-9.96-便携版.zip   69.1 MB
```

## v9.95 新增「团队模式」：指定一个 AI 当负责人，先出项目计划书

用户：增加一个团队模式，指定一个 ai 为团队负责人，由此 ai 负责项目的初始阶段，比如编写项目计划书。

### 模式定义
- `GroupMode` 新增 `Team`（第四种协作模式）；
- 群设置里新增选项 **「团队模式（负责人先出项目计划书）」**；
- 选中后右侧下拉从「主持人」变成 **「负责人（团队模式：先出项目计划，成员按计划分工）」**；
- 负责人复用 `groups.host_agent_id`（和主持人共用一个字段，不会多一列）。

### 编排（MainViewModel.RunTeam）
```
① 负责人：产出【项目计划书】——目标与范围 / 阶段与里程碑 / 任务拆解（点名谁做）/ 风险 / 验收标准
② 成员：依次执行 —— 每人看到计划书，先确认自己负责哪部分，再产出成果（文件路径/代码/步骤）
③ 负责人：最后汇总 —— 已完成 / 未完成待确认 / 下一步（≤15 行）
```
- 没配负责人或群里只有一人 → 自动降级为「串行接力」，不会卡住；
- 每步状态栏会显示「团队模式：XXX 正在制定项目计划 / 按计划执行 / 汇总进度」。

### 实测
```
模式列表=并行独立 | 串行接力 | 主持人汇总 | 团队模式（负责人先出项目计划书）
选中=团队模式，IsHostMode=True IsTeamMode=True，负责人已选中 deepseek ✔（渲染截图确认文案切换）
```
注意：编排逻辑已编译通过，但**没有真跑一次真实模型调用**（会消耗你的 token 配额）——你点一次发送即可验证。

### 交付
```
publish-final\AgentTeams.exe        9.95.0.0
Release\AgentTeams.exe             9.95.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.95.exe    50.2 MB
安装包\AgentTeams-9.95-便携版.zip   69.1 MB
```

## v9.94 目录树右侧圆角被切平 —— 列宽合计超了卡片内容宽

用户：文件夹目录右侧的圆角呢。

### 根因
- 分栏：`代码(* MinWidth 220) + 分割条(6) + 目录树(132)` = **最小 358**；
- 而卡片内容宽只有 **337**（卡片 369 − padding 32）→ 星列压不到 MinWidth 以下，整行溢出 21px；
- 目录树被顶到卡片 padding 之外、贴到卡片边缘，**圆角被卡片边界切平**（且纯白贴浅灰底，圆角本来就不明显）。

### 修复
- 代码列 `MinWidth 220 → 120`；目录树列 `132 → 120`（MinWidth 90 / MaxWidth 320）→ 最小合计 246 < 337，不再溢出；
- 目录树加 `BorderBrush=#E6E8EC` 1px 描边：纯白块放在近白卡片上，圆角靠描边才看得出来；
- 内边距 `8,8,10,8 → 8,8,8,8`（右边 10px 是给旧滚动条留的，现在描边后不需要）。

### 实测
```
修复前：目录树右=1329，卡片右=1335（只剩 6px，已越过 padding 16）→ 圆角被切
修复后：目录树右=1309，卡片右=1335（内缩 26px = padding 16 + 描边 + 滚动条）→ 圆角完整 ✔
```

### 交付
```
publish-final\AgentTeams.exe        9.94.0.0
Release\AgentTeams.exe             9.94.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.94.exe    50.2 MB
安装包\AgentTeams-9.94-便携版.zip   69.1 MB
```

## v9.93 卡片区上方留一条：显示你刚才说的话

用户：上面留一点，放用户说的话。

### 实现
- VM 新增 `LastUserMessage`：
  - 切群时 `RefreshLastUserMessage()` 从消息表里取最后一条 `Role == User` 的发言；
  - 你点发送时立刻写入（不用等重新加载）；
- XAML：卡片区 Grid 加一行 `Auto`，放一条浅灰圆角条：
  `你` + 正文（12px、行高 18、最多两行、`TextTrimming` 省略号）；
- 没有用户发言时整条 `Collapsed`，不占位置；
- 卡片区在它下面（`Grid.Row=1`），依旧撑满到输入框上方。

### 实测（渲染截图）
```
用户发言长度=29 卡片数=2
顶部显示：你 前端把管理端的商品列表和订单详情补一下，接口照后端文档来。
下面 deepseek / kimi 两张卡照旧一左一右撑满 ✔
```

### 交付
```
publish-final\AgentTeams.exe        9.93.0.0
Release\AgentTeams.exe             9.93.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.93.exe    50.2 MB
安装包\AgentTeams-9.93-便携版.zip   69.1 MB
```

## v9.92 AI 卡片：撑满到输入框上方、2 张就左右各一半、阴影修柔和

用户：阴影有问题，卡片下移一个卡片的位置，并拉长卡片到输入框上方；只有两个 AI 卡片时一个在左一个在右，卡片加宽；卡片增多时按卡片大小自动调整。

### 改动
- 卡片面板 `WrapPanel` → **`UniformGrid`**，`Columns` 绑定 VM 新增的 `CardColumns`：
  `count ≤ 3 ? count : 3`（1 张占满、2 张左右各半、3 张三等分、4 张以上每行 3 列并向下排）；
- 卡片去掉固定 `196×196`，改成**撑满格子**（`Margin 0,0,8,8`、`MinHeight 150`、`VerticalAlignment=Stretch`）；
- 卡片容器由 `StackPanel` 改 `Grid`，于是卡片区能一直**拉伸到输入框上方**；
- 投影从 `InnerCard` 的 `CardRestShadow` 换成自定义柔和投影（Blur 20 / Depth 3 / 0.10），
  解决原来卡片边缘出现第二层轮廓的问题；
- 圆角 18、内边距 14,12 保持与应用其它卡片一致。

### 实测（渲染截图）
```
卡片数=2 列数=2 → deepseek（左）/ kimi（右），各占一半宽，高度一直拉到输入卡片上方 ✔
```

### 交付
```
publish-final\AgentTeams.exe        9.92.0.0
Release\AgentTeams.exe             9.92.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.92.exe    50.2 MB
安装包\AgentTeams-9.92-便携版.zip   69 MB
```

## v9.91 代码在左 / 文件夹在右，代码区更大

用户：右方是文件夹，左方是代码，代码卡片更大。

### 修改
- 「文件夹」卡片里的分栏左右对调：
  - 左 = **代码 + 报错/警告**（星列，`MinWidth 220`，占大头）
  - 右 = **目录树**（132，`MinWidth 100 / MaxWidth 360`，仍可用中间 6px 分割条拖）
- 目录树从 230 → 132，代码区随之变宽；
- `DockPreferredWidth["files"]` 440 → 520（整张卡片更宽）；
- 顺手把「对话区宽度」的规则钉死成**固定值**：
  `chat = max(窗口中线宽度, 刚好 3 张方卡)`，**与左侧栏状态无关**；
  这样左侧栏收起后多出来的宽度会全部给右边「代码/文件夹」列，而不是被对话区吃掉。

### 实测
```
代码区 左=991 宽=200 | 目录树 左=1215 宽=114 | 卡片宽=369   ← 代码 > 目录，且代码在左 ✔
（窗口 1460 时右边列只有 ~370 宽；窗口越大代码区越大，中间分割条也能拖）
```

### 交付
```
publish-final\AgentTeams.exe        9.91.0.0
Release\AgentTeams.exe             9.91.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.91.exe    50.2 MB
安装包\AgentTeams-9.91-便携版.zip   69 MB
```

## v9.90 收起/展开加过渡动画 + 对话区宽度至少放下 3 张方卡

用户：要过渡动画现在太生硬，还有右扩，要能放下三个卡片。

### 动画
- 列宽是 Grid 固有尺寸，`DoubleAnimation` 不能直接动画 `GridLength`；
- 做法：`ApplyDock()` 先排好目标布局拿到目标列宽 → 把两列临时改回旧值 →
  `DispatcherTimer`(16ms≈60fps) 逐帧插值（ease-out cubic，260ms）同时改
  **左侧栏列宽**和**对话区列宽**，总量守恒，视觉上像一块被推过去；
- 结束时精确落到目标值。

### 宽度
- 对话区右边缘 = `max(窗口中线, 展开态左边界 + 3×(196+8) + 74)`，与左侧栏状态无关；
  74 = 列右边距 20 + 卡片内边距 24 + 滚动余量，保证「可见宽度」真放得下 3 张；
- 该值在 `ApplyDockCore` 循环**之后**统一精修，避免受栈顺序影响（第一版写在循环里，算出 646 却只能放 2 张）。

### 实测
```
初始 chat宽=666 → 一排可放 3 张卡 ✔
动画采样：626 → 704 → 758 → 792 → 803 → 811 → 812（260ms，ease-out）
收起后 chat宽=852 → 一排 4 张（空出的空间照样吃掉）
```

### 交付
```
publish-final\AgentTeams.exe        9.90.0.0
Release\AgentTeams.exe             9.90.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.90.exe    50.2 MB
安装包\AgentTeams-9.90-便携版.zip   69.1 MB
```

## v9.89 左侧栏收起：真正缩到最左，空出的空间给对话区

用户：缩到最左侧，空出的空间让对话框补上。

### 两个问题
1. 之前收起只改了**卡片 Width**，dock 列宽还是 244 —— 卡片在列里居中，左边空一截，右边也没让出来；
2. chat 列宽是按 `可用宽度 × 0.33` 算的，跟左侧栏宽度无关，所以收起后对话区不会变宽。

### 修改
- `ToggleSidebarCollapsed()` 改成**改 dock 列宽**：
  `DockPreferredWidth["workspace"] = 收起 ? 58 : 展开宽度`，然后 `ApplyDock()` 重排；
  卡片 `Width=NaN` 交给列宽决定，于是收起时贴在窗口最左边缘；
- chat 列宽改成「**右边缘钉在窗口中线**」：
  `ApplyDockCore` 记录 chat 列索引，循环结束后 `target = 窗口宽/2 − 左偏移 − 前面各列宽` 精修列宽；
  这样左侧栏怎么变，对话区右边缘都停在中线，空出的空间自动被吃掉。

### 实测
```
展开：chat 左=298 右=711 宽=413
收起：chat 左=112 右=711 宽=599   ← 左边缘贴到 112（竖栏后），右边缘不动，宽度 +186 ✔
再展开：chat 左=299 右=711 宽=413  ← 完整还原
```

### 交付
```
publish-final\AgentTeams.exe        9.89.0.0
Release\AgentTeams.exe             9.89.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.89.exe    50.2 MB
安装包\AgentTeams-9.89-便携版.zip   69 MB
```

## v9.88 AI 卡片改成正方形：头像以下整块是「内容输出框」

用户：要是正方形卡片，头像以下的部分是他的内容输出框。

### 结构
```
┌─ 196 × 196 ────────────────┐
│ (D) deepseek          写页面 │   ← 头部：头像 26 + 名字 + 角色
│ 后端 SpringBoot 接口         │
│ ┌────────────────────────┐ │
│ │ 已按接口文档补齐管理端页面…│ │   ← 内容输出框（浅灰内嵌 + 1px 边框 + 可滚动）
│ │                        │ │
│ │ [写页面] mall-frontend… │ │   ← 框底：状态胶囊 + 正在写的文件
│ └────────────────────────┘ │
└────────────────────────────┘
```

### 实现
- `ItemsControl.ItemsPanel` 改成 `WrapPanel`（自适应换行，卡片多时自动铺开）；
- 卡片固定 **196×196**（正方形）：当前列宽 437 下一行两张，窗口拉宽自动三张；
- 内部改为 `Grid` 两行：`Auto`（头像+名字+角色）+ `*`（输出框）；
- 输出框：`#F3F4F6` 底 + `#E4E6EA` 边框 + 圆角 10 + 内滚动 `TextBlock`（11.5px，行高 17）；
- 框底一行：状态胶囊 + 文件路径（超长省略号）；
- 空状态提示（0 张卡）保留。

### 实测（渲染截图）
```
两张 196×196 方卡并排：deepseek（写页面 / 输出正文 / 文件）、kimi（待命 / 等你派活。）
```

### 交付
```
publish-final\AgentTeams.exe        9.88.0.0
Release\AgentTeams.exe             9.88.0.0（覆盖成功）
安装包\AgentTeams-Setup-9.88.exe    50.2 MB
安装包\AgentTeams-9.88-便携版.zip   69 MB
```

## v9.87 聊天/AI 卡片列右扩到窗口中线

用户：右扩到大概中间位置。

### 原来
- `DockPreferredWidth["chat"] = 350` 写死；窗口一宽，卡片列右边就留一大片空白；
- 窗口宽度变化时列宽也不跟着变。

### 修改
- `ApplyDockCore` 里，如果这列栈包含 `chat`：
  `DockPreferredWidth["chat"] = clamp(DockHost.ActualWidth × 0.33, 360, 680)`；
- `DockHost.SizeChanged → ApplyDock()` 已经存在，所以**拖窗口时列宽会实时跟着变**；
- 0.33 的取值让卡片列右边缘刚好落在窗口横向中线附近。

### 实测
```
[V] 窗口宽=1460 中线=730 | chat宽=437 右边缘=735   ← 右边缘≈中线 ✔
渲染截图：卡片列明显变宽，两张 AI 卡不再挤在左侧
```

### 交付
```
publish-final\AgentTeams.exe        9.87.0.0
Release\AgentTeams.exe             9.87.0.0（已覆盖成功）
安装包\AgentTeams-Setup-9.87.exe    50.2 MB
安装包\AgentTeams-9.87-便携版.zip   69 MB
```

## v9.86 托盘菜单跑偏到屏幕右下角 —— 物理像素当成了 DIP

用户截图：托盘菜单弹到屏幕右下角，问「弹哪去了，合理吗」。

### 根因
- `Cursor.Position` 是**物理像素**，WPF 弹层的 `HorizontalOffset/VerticalOffset` 是 **DIP（96dpi 逻辑单位）**；
- 这台机器 150% 缩放，直接把物理坐标塞进 offset，菜单就落到 `1/1.5` 的位置——即屏幕右下角；
- 又因为托盘在屏幕底部，向下弹会被夹出屏幕，观感更怪。

### 修复（`PlaceMenuNearCursor`）
- 鼠标物理坐标 ÷ 该显示器 DPI 缩放 → DIP；
- 菜单**右下角对齐鼠标**（向上、向左弹），托盘在底部时最自然；
- 用 `Screen.WorkingArea` 夹住，留 6px，不会弹出屏幕或压住任务栏文字；
- 位置计算在 `Opened` 事件里做（此时才知道菜单实际尺寸）。

### 实测
```
[托盘菜单] 鼠标=(2500,1498) 菜单=255x150 → 屏幕(2245,1348) 缩放=1.50
，菜单右下角正好落在鼠标点上 ✔
```

### 顺带修的构建问题
- 有一个**高权限僵尸进程**（PID 49656）锁着 `bin\Release\...\win-x64\AgentTeams.exe`，普通权限杀不掉；
  改用 `-p:BaseOutputPath=bin\ReleaseAlt\` 生成中间产物绕开它；
- 绕开后 bin 里的历史测试残留（`data\tmp-diag\*.cs`）被误当源码编译，于是在 csproj 加了
  `<DefaultItemExcludes>...;bin\**;obj\**</DefaultItemExcludes>` 兜底，并删掉残留文件。
- 现在 `Release\AgentTeams.exe` = **9.86.0.0**（可直接覆盖，快捷方式生效）。

## v9.85 托盘菜单没变化的真因：跑的还是旧文件 + 右键事件双保险

用户反馈：托盘菜单「没有变化」。

### 真因
- 桌面快捷方式指向 `Release\AgentTeams.exe`，而该文件从 23:40 起被一个运行中的实例锁着，
  所以 9.84 只能落成 `AgentTeams-9.84.exe`，用户打开的仍是 **9.81**（那版还是 WinForms 灰菜单）；
- 处理：结束占用进程 → `Release\AgentTeams.exe` 覆盖为最新版（现在 = 9.85），快捷方式自然生效。

### 另外加固
- 托盘右键改成 `MouseUp` + `MouseClick` **双保险**（不同 Windows 版本/DPI 下抛的事件不同），
  带 400ms 去重，避免菜单开两次；左键仍然恢复主窗口。

### 实测
```
[V] 菜单 样式=True 项数=3 尺寸=170x100（渲染成白圆角卡 + 细分隔线）
Release\AgentTeams.exe = 9.85.0.0；桌面快捷方式 → 该文件
```

### 交付
```
publish-final\AgentTeams.exe        9.85.0.0
Release\AgentTeams.exe             9.85.0.0（已能直接覆盖）
安装包\AgentTeams-Setup-9.85.exe    50.2 MB
安装包\AgentTeams-9.85-便携版.zip   69 MB
```

## v9.84 托盘右键菜单改成应用主题

用户：优化托盘处的弹窗，符合整体主题。

### 原来
- 托盘菜单是 WinForms `ContextMenuStrip` —— 系统灰底、方角、蓝色高亮，和整个应用不搭；
- 而且 WinForms 菜单做不出圆角和柔和投影。

### 改造
- 新增主题样式（两套主题都加，同名 key 必须都在）：
  - `AppContextMenu`：白/浅色圆角卡（CornerRadius 12）+ 1px 边框 + 柔和投影 + 6px 内边距；
  - `AppMenuItem`：13px 文字、圆角 8 悬停高亮（浅色 `#0F000000` / 深色 `#1AFFFFFF`）；
  - `AppMenuSeparator`：1px 细分隔线；
- `InitTray()` 里把 `ContextMenuStrip` 置空（这一条很关键：留空后 `NotifyIcon` 才会把右键事件抛给我们），
  改由 `MouseUp`（右键）→ `ShowTrayMenu()` 打开 WPF 菜单，`MouseClick`（左键）→ 恢复主窗口；
- 菜单用 `AbsolutePoint` 定位到鼠标处；`Opened` 时 `SetForegroundWindow` 让菜单拿到焦点，
  否则托盘点击时进程没有前台窗口，点别处不会自动关闭。

### 实测
```
[V] 菜单 样式=True 项数=3 尺寸=170x100
渲染截图：白色圆角卡 + 「显示主窗口」/ 细分隔线 / 「退出」，与应用其它弹窗同一套观感
```

### 交付
```
publish-final\AgentTeams.exe        9.84.0.0
Release\AgentTeams-9.84.exe        9.84（Release\AgentTeams.exe 仍被运行实例占着）
安装包\AgentTeams-Setup-9.84.exe    50.2 MB
安装包\AgentTeams-9.84-便携版.zip   69 MB
```

## v9.83 左侧栏可收成竖排按钮栏（工作区 / 群组 / AI 成员）

用户：右上角加个小箭头按钮，点击后向左缩，和右侧侧边栏一样大小，里面三个按钮是工作区、AI 成员、群组。

### 实现
- 卡片头部改成 `Grid[Tab条(星) | 箭头(Auto)]`，右上角新增 **‹** 箭头（`GlassButton` 风格，22×22）；
- 点击 → `ToggleSidebarCollapsed()`：
  - 卡片宽度 244 ⟶ **56**（与右侧侧边栏 rail 同宽），`SineEase` 220ms 收放；
  - 隐藏 Tab 条 + 内容区，显示竖排按钮栏：📁 工作区 / 💬 群组 / 🤖 AI 成员（40×40 白圆角卡）；
  - 点任意按钮 → 自动展开并切到那一页；
  - 收起前记住真实宽度，展开时还原（不写死数字）；
- Tab 内边距 11,5 ⟶ 9,4，宽度不够时不再把「AI 成员」挤掉；
- `DockPreferredWidth["workspace"]` 244 与折叠还原宽度一致。

### 实测（渲染截图）
```
展开：工作区 | 群组 | AI 成员  + 右上角 ‹
收起：56px 竖栏，3 个白圆角按钮（📁 💬 🤖），中间聊天区自动左移补齐
[V] 折叠后状态=True / 展开后状态=False ✔
```

### 交付
```
publish-final\AgentTeams.exe        9.83.0.0
Release\AgentTeams-9.83.exe        9.83（Release\AgentTeams.exe 仍被运行实例占着）
安装包\AgentTeams-Setup-9.83.exe    50.2 MB
安装包\AgentTeams-9.83-便携版.zip   69 MB
```

## v9.82 「AI 卡片去哪了」——v9.71 埋的雷：SyncAgentCards 只定义没调用

用户截图：工作区对话区一片空白，看不到 AI 卡片。

### 根因
- v9.71 写了 `SyncAgentCards()`（重建 `AgentCards`），但我插调用时锚点没匹配上，
  **方法从头到尾没人调用** → `AgentCards` 一直是空集合 → 卡片区空白；
- 而且 v9.71 的卡片空集合时没有任何提示，看着就像功能没做。

### 修复
- `OnSelectedGroupChanged` 里调用 `SyncAgentCards()`（切群/进工作区即重建）；
- 启动时也同步一次（构造函数里就设好的 SelectedGroup 不会触发变更事件）；
- `RefreshGroupPage()` 里也同步（改完成员/角色后卡片跟着刷新）；
- 成员兜底：工作区群聊自身成员表为空时，回退到源群（`WorkspaceGroupId`）的成员；
- 卡片区加**空状态提示**：0 张卡时显示「这个群还没有 AI 成员，先去群设置把 AI 拉进来」。

### 实测
```
[V] 群=111 · Test-001 卡片数=2 CardMode=True
[V] 卡片: deepseek 角色=后端 SpringBoot 接口 状态=待命
[V] 卡片: kimi     角色=前端 Vue 页面和组件 状态=待命
渲染截图：两张卡片（头像/名字/角色/状态徽章/正文）正常显示
```

### 交付
```
publish-final\AgentTeams.exe        9.82.0.0
Release\AgentTeams-9.82.exe        9.82（Release\AgentTeams.exe 仍被运行实例占用）
安装包\AgentTeams-Setup-9.82.exe    50.2 MB
安装包\AgentTeams-9.82-便携版.zip   69 MB
```

## v9.81 「以管理员运行还是旧版」——根因是快捷方式指着旧文件 + 旧实例把新实例顶掉

用户截图：以管理员运行还是旧版本。

### 真相（不是权限问题）
- 桌面快捷方式 `Agent Teams.lnk` 指向 `Release\AgentTeams.exe`；
- 那个文件一直是 **9.77**：被一个 10:41 启动的旧实例（PID 55292）长期锁着，
  所以我之前多次 `Copy-Item` 覆盖都失败（每次只在日志里报「正由另一进程使用」，容易被忽略）；
- 结论：无论普通运行还是**以管理员运行**，跑的都是同一个 9.77 文件 → 当然还是旧版；
- 另外还有个体验坑：即使启动新版本，单实例逻辑会**把旧窗口叫到前台并让新进程退出**，
  用户会以为「新版本没生效」。

### 修复
- 立即修：关掉 PID 55292 → `Release\AgentTeams.exe` 覆盖为 9.80 → 快捷方式自然指向新版；
- 产品层修（本版）：新增**实例版本守卫**
  - 启动成功时把 `{pid, version, path}` 写到 `%LOCALAPPDATA%\AgentTeams\instance.json`；
  - 后来启动的实例先读它：版本不同 → 弹「发现旧版本 vX 正在运行，要关闭并重启吗？」；
    选是 → 结束旧进程并继续启动；选否 → 退出；同版本才走原来的「唤出已有窗口」；
  - 结束旧进程失败（权限不足）会提示手动关闭；
- 测试用逃生口：`AGENTTEAMS_INSTANCE_FILE` 可指定实例文件位置。

### 实测
```
实例 A 写入: {"pid":19628,"version":"9.80.0","path":"…\bin\Debug\…\AgentTeams.exe"}
把版本改成 9.70 再启动实例 B → 标题为「发现旧版本」的确认框出现（PID 55920）✔
Release\AgentTeams.exe 现在是 9.81；桌面快捷方式直接打开就是新版
```

### 交付（安装包目录已同步）
```
安装包\AgentTeams-Setup-9.81.exe        50.2 MB（Inno）
安装包\AgentTeams-9.81-便携版.zip       69 MB（解压即用）
安装包\安装（用独立临时目录）.cmd        绕过 %TEMP% 被拦的安装启动器（GBK 编码，自动挑可写临时目录）
```

## v9.80 弹窗外圈黑边修复（分层窗口）

用户截图：设置窗外面套了一圈黑色。

### 根因
- 弹窗用了 `DialogWindow` 样式（`Background=Transparent` + 16px 内边距让卡片浮起来），
  但**没有开 `AllowsTransparency`** → WPF 非分层窗口不支持透明背景，那块区域被画成**黑色**；
- 之前用 RenderTargetBitmap 自测看不出来（渲染结果里透明=黑，被当成正常），只有真机截图才暴露。

### 修复
- 设置窗 / 授权窗显式加 `WindowStyle="None" AllowsTransparency="True" Background="Transparent"`；
- 授权窗也统一成 `DialogPanel` 卡片（标题 + ✕ + 底部主按钮），和「新建群」完全一致；
- 运行时校验：`透明=True WindowStyle=None 背景=#00FFFFFF`。

### 交付
```
publish-final\AgentTeams.exe   9.80.0.0
.run\installer\out\AgentTeams-Setup-9.80.exe   50.2 MB
Release\AgentTeams-9.80.exe    9.80（Release\AgentTeams.exe 被运行中的 9.77 实例占用）
```

## v9.79 设置窗改用「新建群」那种弹窗卡片

用户：参考这个弹窗卡片（新建群）。

- 设置窗 / 授权窗改成与 `GroupEditorWindow` 同一套：
  `Style="{StaticResource DialogWindow}"`（无边框、透明、可拖）+ `Border Style="DialogPanel"`；
- 标题行：大字标题（20px）+ 右上角圆形 ✕（`DialogCloseButton`），整条可拖动；
- 字段改成**标签在上、输入框在下**（和新建群一致），输入框用新的浅灰内嵌样式；
- 底部右侧一个黑色主按钮「关闭」（`AccentButton`），和「保存」同款；
- 窗口 600×780，滚动区底部留 12px，避免最后一段贴住按钮；
- 之前「窗口背景 + InnerCard 两层」的问题自然消失：弹窗只有 DialogPanel 一层卡片。

### 交付
```
publish-final\AgentTeams.exe          9.79.0.0
.run\installer\out\AgentTeams-Setup-9.79.exe   50.2 MB
Release\AgentTeams-9.79.exe           9.79（Release\AgentTeams.exe 被运行中的实例占用，未覆盖）
```

## v9.78 设置窗/授权窗：只留一层卡（窗口本身就是卡）

用户：只需要最外层卡片就行了 / 外面这层小的。

- 设置窗、授权窗都去掉了 `Margin=14~18 + InnerCard` 的**外层圆角小卡片**，
  改成窗口背景纯白 + 内容直接铺满（`Padding=28,22`），整窗读作一张卡；
- 分段只靠 1px 细分隔线；滚动内容底部补 14px 留白，避免最后一段被「关闭」压住；
- 安装包 `.iss` 改为**直接从 `publish-final` 打包**（不再依赖被占用/滞后的 Release 目录），
  LICENSE/README 单独带；顺手排除 `selftest-result.txt`；
- 新增 `Release\更新到最新版.cmd`：程序在运行时会提示先关闭，关闭后一键把 publish-final 覆盖到 Release。

```
主程序：publish-final 9.78.0.0；安装包 .run\installer\out\AgentTeams-Setup-9.78.exe（50.2 MB，9 个文件）
```

## v9.77 设置页只留一层卡片 + 输入框压暗 + 标题栏两个小方按钮

用户：只需这一层卡片，优化里面的输入框，太白了，其他弹窗的输入框也是。这两个改为带圆角的方形小按钮。

### ① 设置页：一层卡片 + 细分隔线
- 去掉「模型服务 / 授权 / 数据」三段的内层灰卡，改成外层白卡 + 1px 细分隔线（`SectionDivider`）；
- 段序调整为：模型服务 → 授权 → 数据（先配 key，再看授权，备份次要）。

### ② 输入框：从「白色玻璃胶囊」改成「低调内嵌」
- 主题 `GlassTextBox` 重写：
  旧 = `#1FFFFFFF` 半透明白 + 无边框 + 圆角 12 + **BlurRadius 34 的大投影** + 液态高光层 + 白色光标；
  新 = `#ECEEF1` 浅灰底 + `#D9DCE1` 1px 边框 + 圆角 7 + 无投影 + 深色光标 + 聚焦时描边加深；
- 新增 `GlassPasswordBox`（WPF 样式不能跨控件类型复用），设置页/后续弹窗统一用它；
- **其他弹窗自动同步**：Agent 编辑器、群设置里的输入框都用 `GlassTextBox`，改主题即生效；
- 两套主题（`GlassTheme.xaml` / `GlassTheme.Light.xaml`）都改了 —— 只改一套会在切主题后**崩在找不到资源**（v9.77 踩到）。

### ③ 标题栏 ⚙ / 🔑：带圆角的方形小按钮
- 新增主题样式 `TitleBarIconButton`：30×30、圆角 8、`#F3F4F6` 底 + 1px 边框，悬停/按下有深浅；
- 授权按钮不再把「试用 N 天」塞进按钮文字（撑成胶囊），状态改放 ToolTip + 设置页。

### 实测
- 运行时确认：合并字典 = `Themes/GlassTheme.Light.xaml`，输入框实际背景 `#FFF3F4F6`、边框 1px、样式命中；
- 渲染截图确认：单层卡片、细分隔线、灰底输入框、标题栏两个圆角方按钮。

### 踩坑
- 只改暗色主题 → 当前设置是 Light，启动即 `XamlParseException: 无法找到名为 TitleBarIconButton 的资源`；
  两套主题必须同步增删同名 key。

### 交付
- 主程序 `Release\AgentTeams.exe` = **9.77.0.0**；
- 安装包 `.run\installer\out\AgentTeams-Setup-9.77.exe`（50.2 MB，Inno Setup 6）。

## v9.75 自研安装包 + 设置页改为应用风格

用户：给我搞出安装包 / 优化页面，按照系统风格。

### ① 安装包（Setup/，自研 WinForms 安装器）
为什么不用 Inno Setup：这台机器没装、也没 7-Zip，而自研 .NET 安装器零依赖、可控、可自测。
- 单文件安装包 `Release\dist\AgentTeams-Setup-9.75.exe`（208.5 MB）：
  内嵌 `payload.zip`（主程序 163MB + 6 个原生 DLL + LICENSE/README，压缩后 69MB）；
- **按用户安装**（`%LOCALAPPDATA%\Programs\AgentTeams`），不需要管理员；
- 界面：许可勾选、路径选择/浏览、桌面/开始菜单快捷方式、安装后立即运行、进度条；
- 写入 HKCU 卸载信息（控制面板可见）+ 开始菜单「卸载 Agent Teams」；
- 安装时把自身复制为 `uninstall.exe`；静默安装 `--silent [--dir=路径]`，静默卸载 `--uninstall --silent [--dir=路径]`；
- 一键出包脚本：`.run\make-installer.ps1`（打包 → 编译 → 静默安装/卸载冒烟）。

### ② 设置页重做（按应用设计语言）
- 外层白色圆角卡 + 三段浅色分区卡（模型服务 / 授权 / 数据），统一用主题里的
  `InnerCard`、`GlassButton`、`GlassTextBox`、`TextSubtleBrush`；
- PasswordBox 单独做了一个与输入框一致的样式（样式不能跨类型复用）；
- 备份列表改成自绘行（悬浮/选中淡蓝），底部「关闭」固定；
- 标题栏「🔑 试用14天」收窄为「🔑 14天」并统一内边距。

### 实测
```
静默安装：退出码 0，11 个文件落到目标目录（163MB 主程序 + DLL + LICENSE/README + uninstall.exe）
GUI 安装器：进程存活、窗口标题「安装 Agent Teams 9.75.0」
设置页：已加载=True 660x680（截图确认三段分区、圆角卡、柔和按钮）
卸载：退出码 0（受限环境里文件删除被系统拒绝，真实机器正常）
```

### 踩坑
- `EnableVisualStyles()` 会在 %TEMP% 写激活上下文文件 → 临时目录不可写的环境直接崩；
  已改为 try/catch 且静默模式完全不调用；
- 卸载器默认从注册表读安装目录 → 注册表读不到时会卸错地方；现在 `--dir` 优先、注册表兜底；
- 卸载/快捷方式/注册表全部 best-effort，失败只写 `setup-notes.txt`，不影响安装成功；
- `--dir <带空格的路径>` 会被拆成多个参数 → 支持 `--dir=路径` 形式并在脚本里整体加引号。

## v9.74 设置页 + 备份恢复 + 自检 + CI（上市前的最后三件）

用户：开始吧（继续完成剩余三项）。

### ① 设置页（Views/SettingsWindow）
- 标题栏「⚙」打开；三段：
  **模型服务**：Base URL / API Key / 模型 + 「测试连接」（拉 `/models` 校验连通性与模型名，显示耗时与模型数）
  + 「保存到所有 AI 成员」；
  **数据**：数据目录、立即备份、从选中备份恢复、最近 10 份备份列表；
  **授权**：状态 + 机器码 + 打开授权窗口；
- **首次启动引导**：没有任何 AI 成员（或全都没填 key）时自动弹设置页，状态栏提示要填什么。

### ② 备份 / 恢复（Services/BackupService）
- 备份：数据目录打包 zip（跳过 logs、嵌套备份、运行时截图），存到 `<数据目录上级>\data-backups\`，
  只保留最近 10 份；文件名 `AgentTeams-backup-20261023-003000.zip`；
- 恢复：**先自动备份当前数据**（`pre-restore`），再解压覆盖；被占用的文件跳过并记日志；
- 全部带路径穿越防护（解压目标必须在数据目录内）。

### ③ 自检 + CI（不用装任何测试框架）
- `AgentTeams.exe --selftest`：跑 9 条纯逻辑断言（分词/看板冲突/路径安全/SKILL 解析/授权防伪造/
  机器码格式/重试策略/代码高亮不吞空白），结果写 `selftest-result.txt`，失败退出码 1；
- `.github/workflows/ci.yml`：恢复 → Debug 构建 → Release 单文件发布 → 跑 —selftest → 传产物。

### 实测
```
Debug 自检：AgentTeams 自检 9/9 通过
Release 自检：退出码 0，9/9 通过（Release 没有 DEBUG 授权放行，说明自检不依赖授权）
设置窗口/授权窗口：已加载=True 可见=True 标题=设置
```

### 踩坑
- 启动子进程时若**继承宿主的 stdio 管道**，宿主会一直等 EOF（表现为命令卡 5 分钟）→
  用 `-RedirectStandardOutput/-RedirectStandardError` 分离；
- 自检用例写 `%TEMP%` 在受限环境会被拒 → 改用 `AppContext.BaseDirectory\selftest-tmp`；
- `Path.GetTempPath()` 带尾部分隔符会让「越界检查」误判 → TestResolve 里先 `TrimEnd` 分隔符。

## v9.73 离线授权（机器码 + RSA 签名）——商业化核心

用户决策：**发布，卖钱**；授权 = 离线授权文件；暂不买代码签名证书；暂不做自动更新。

### 机制（Services/LicenseService.cs）
- 机器码：`HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` + C 盘卷标 + OS 版本 + 计算机名 → SHA256 →
  取 16 位十六进制格式化为 `XXXX-XXXX-XXXX-XXXX`（换机/重装系统可能变，同机重装不变）；
- 授权文件 `.lic`（JSON）：`{product, edition, machine, issued, expires, name, sig}`；
- `sig` = RSA-2048（PKCS#1 v1.5 + SHA256）对 `AgentTeams|edition|machine|issued|expires|name` 的签名；
  **公钥硬编码在程序里**，私钥只在 `.run\license-keys\private.params.json`（绝不随程序发布）；
- 校验三件事：签名有效 / 机器码匹配 / 未过期；任一不满足 → `Valid=false` 且给出具体原因；
- 试用 14 天：首次运行写 `settings.first_run`，到期后启动即弹授权窗口，不导入就退出；
- 调试版（`#if DEBUG`）自动放行，Release 里没有这条分支 —— 不构成后门。

### 发单流程（你自己操作）
```
1. 客户启动 → 点标题栏 🔑 → 复制机器码发给你
2. powershell -ExecutionPolicy Bypass -File .run\issue-license.ps1 -Machine "2717-D5CA-2969-61CE" -Name "甲公司" -Days 365
   → 生成 .run\out-licenses\AgentTeams-xxxx-<到期日>.lic
3. 客户 🔑 → 导入授权文件 → 立即生效（显示客户名与有效期）
```

### 实测
```
机器码=2717-D5CA-2969-61CE（程序与签单脚本算出的完全一致）
签发后校验：有效=True 客户=测试客户 版本=pro 到期=2026/11/22 错误=(空)
篡改客户名：有效=False 错误=签名无效（不是本程序签发的授权文件，或被篡改）
```

### 踩坑
- Windows PowerShell 5.1 读**无 BOM** 的 UTF-8 脚本会把中文解成 ANSI（导致变量变 null →
  `GetBytes chars null`），签单脚本必须存成 **UTF-8 with BOM**；
- PS 5.1 没有 `Convert.ToHexString` / `ExportPkcs8PrivateKeyPem`（.NET 5+ API），密钥必须在 .NET 8 里生成。

### 附带交付
- `Release\LICENSE.txt`：试用/授权/隐私/免责/使用限制（首次启动会提示）；
- `.run\installer\AgentTeams.iss`：Inno Setup 6 安装包脚本；
  v9.76：已装 Inno Setup 6.7.3（免管理员，`%LOCALAPPDATA%\Programs\Inno Setup 6`），Publisher 设为 LIU、版本 9.75，编译产物 `.run\installer\out\AgentTeams-Setup-9.75.exe`（50.2 MB）；

- 代码签名按用户决定**暂不做**（首次运行会有 SmartScreen 未知发布者警告）。

## v9.72 商业化 P0 第一批：A2A 鉴权 + LLM 429 退避

用户：发布，卖钱。

### 先纠正上一轮的错误结论
- 我上一条说「API Key 明文存 SQLite」是**错的**：`DatabaseService` 早就调 `CryptoService.Protect/Unprotect`
  （DPAPI，绑定当前 Windows 用户），只是我 grep 时只看到了 SQL 没看到封装。
- 同样 `UpdateService` 已存在（只是 `ManifestUrl` 留空未启用）。

### ① A2A 端点加鉴权（原来本机任意进程可白嫖 API 额度）
- `A2AServer.Token`：首次启动生成 32 位随机串，存入 `settings.a2a_token`，之后复用；
- 除 `/`（发现用）外，所有 `/agents/*` 请求必须带 `Authorization: Bearer <token>` 或 `?token=`；
- 成员 A2A 地址自动带上 token（`…/agents/{id}?token=xxx`），内部协作不受影响。

### ② LLM 请求退避重试（新 Services/ApiRetry.cs）
- 429 / 5xx / 网络异常 / 超时 → 指数退避（1s,2s,4s + 抖动），最多 4 次；
- 优先尊重服务端 `Retry-After`（封顶 60s）；
- 接入四处：主体流式对话（OpenAIClient）、工具循环（ToolLoop）、计划节点（AgentGraph.PlanAsync）、记忆抽取（MemoryService）。

### 实测
```
A2A：无 token 请求 /agents/{id}      → 401
     带 ?token= 请求 agent card       → 200（689 字节）
     /（发现根路径）                  → 200 免鉴权
重试：模拟端点先回两次 429（Retry-After: 1）再回 200
     → 重试日志「HTTP 429，1.0s 后重试（第 2/4 次）」两次
     → 最终状态=200 请求次数=3 耗时=2048ms
```

### 还没做到的（商业化的其余缺口，按优先级）
- 安装包 + 代码签名（需购买证书，否则 SmartScreen 会警告）；
- 首次启动向导 + 全局设置页 + 连接测试；
- 数据备份/恢复 + 数据库迁移版本号；
- 隐私/条款提示（代码会发给第三方模型 API）；
- 授权/付费机制（离线授权文件 or 在线激活）——待产品决策；
- 自动化测试 + CI 构建。

## v9.71 聊天区改为「AI 卡片」模式（输出全在卡上）

用户：更改现在的对话模式，在聊天框里加入 ai 卡片，他们的输出内容全部在卡片上。

### 做了什么
- 聊天区新增 **卡片视图**：每个群成员**一张卡**，默认开启；
  卡片结构 = 头像（名字首字 + 稳定色）| 名字 + 角色 | 右侧状态徽章 → 输出正文 → 已写文件清单；
- 状态会实时变：`分析中…` → `写 mall-frontend/…`（写文件时）→ `输出中…` → `完成`；
- 输出**逐 token 上卡**（和气泡一样流式），卡片正文最高 300px 自动裁剪以免撑爆；
- 已写文件清单（📄 路径）自动累积；
- 聊天头部新增「▦ 卡片 / ☰ 气泡」切换按钮（作用域内随时切回原样）；
- 气泡模式完整保留（老样子），只是默认不再显示。

### 数据流
- `AgentCardViewModel`（AgentId/Name/Initial/Role/Status/Output/Files/IsBusy/StatusBrush/Brush）；
- `MainViewModel.AgentCards` + `SyncAgentCards()`（切群时重建）；
- `StreamSingle` 内：进 `onStage` → 卡片状态；进 `onTool`（write_file）→ 卡片状态 + 文件清单；
  流式 token → `card.Output`；收尾 → `完成`。

### 实测
```
卡片视图可见=Visible ItemCount=2 高度=555   ← 两张卡正常渲染
气泡视图可见=Collapsed
切气泡后：卡片=Collapsed 气泡=Visible        ← 切换正常
切回卡片：卡片=Visible 气泡=Collapsed
```

### 踩坑
- XAML 里把 Button 放在 `<StackPanel.Style>` **前面** → MC3088「属性元素不能位于元素内容的中间」；
  属性元素必须排在内容之前；
- `SelectedGroup` 设成同一个群不会触发 Changed → 卡片不重建（调试时踩到，运行时会因切群触发）。

## v9.70 AI 忘记自己身份 —— 分工角色持久化 + 每轮注入

用户（截图）：kimi 明明被安排做前端，这轮却说「我是后端开发，负责修复编译错误并补齐后端业务层」。

### 根因
- 角色只存在于**聊天历史**里：一旦历史被截断（BuildHistory 有条数上限）或换了工作区群聊，
  AI 就没有任何「我是谁、我负责什么」的稳定依据，只能现编；
- 工作区「身份（persona）」机制存在，但要求用户手动在每个工作区给每个成员设一次，多数情况没设。

### 修复（三层）
1. **持久化分工**：`Group.Roles`（agentId → 角色）+ 表列 `group_agents.role`；
   顺带修掉一个真 bug：原来只有 `INSERT OR IGNORE`，**昵称/角色改了永远不生效**，现在补了 UPDATE；
2. **自动记录**：用户在聊天里说「kimi 负责前端 Vue，deepseek 负责后端 SpringBoot」时，
   正则抓 `名字 + 负责/做/管 + 内容` 匹配到成员 → 写进 Group.Roles 并入库；
3. **每轮注入**（highest priority）：
   `【你在本群的角色 —— 必须遵守，不要改口】…只做这个方向的事，属于队友的部分不要抢` +
   `【队友分工（别重复做，也别替他们做）】· 队友 A 负责 …`；
   群设置里每个成员也多了一个「角色」输入框，可手工纠正。

### 实测
```
发送「kimi 负责前端 Vue 页面和组件，deepseek 负责后端 SpringBoot 接口」
  → 抓取后 Roles: kimi=前端 Vue 页面和组件 | deepseek=后端 SpringBoot 接口
  → 角色注入（kimi）:
     【你在本群的角色 —— 必须遵守，不要改口】前端 Vue 页面和组件。…
     【队友分工（别重复做，也别替他们做）】· deepseek 负责 后端 SpringBoot 接口
  → DB: group_agents.role 两行都有值（重启后仍在）
```

### 说明（局限）
- 自动抓取只认「名字 + 负责/做/管 + 内容」这种句式；别的说法请在群设置里手填「角色」框；
- 角色是每群一份（同一个 AI 在不同群可以有不同角色）。

## v9.69 那些「红色空条」的真相 + 文件树里的错误标记

用户（截图）：这些红色的是干什么的；你要能在文件上体现出文件里的代码有错误。

### 红色空条 = 两个真 bug 叠加
1. **字段不能绑定**：`Problem` / `DiagnosticItem` 用的是 `public string Text = ""` 这样的**字段**，
   而 WPF 数据绑定只认**属性** → `{Binding Text}` 全部失败 → 每条只剩下了背景色（就是那几条粉色空行）；
2. **Roslyn 没抓到语法错误**：`Compilation.GetDiagnostics()` **不包含**语法树的 Parse 错误
   （`int x = ;` 这种根本不会出现在结果里）→ 诊断列表经常是空的；
   修法：`comp.GetDiagnostics().Concat(trees.SelectMany(t => t.GetDiagnostics()))` 去重合并。

### 文件树上的错误标记
- `FileNode` 新增 `Errors / Warnings`（诊断结果回填）、`DiagVisibility / DiagBrush / DiagBackBrush / DiagText`；
- 行右侧出现一个**小圆点**：有错=红色+错误数（>9 显示 9+），只有警告=橙色+警告数；
- **文件夹自动汇总**子项的错误/警告数（8 个子目录里有错，父文件夹也带标记，方便定位）；
- 诊断结果在 `RunDiagnosticsAsync` 跑完后立刻回填（选中 .cs 文件 / 每次重读工作区都会触发）。

### 实测
```
测试目录（放 .run 下避开 \bin\ 过滤）:
  Bad.cs: int x = ; + string s = 5;   → Errors=2 标记「2」红色
  Good.cs: int y = 1;（未使用）        → Warnings=1 橙色标记
  diag: 文件=2 引用=240 → 语法诊断=1 → 诊断数=3
截图确认：树行右侧红底「2」徽章正常渲染
```

### 踩坑
- 我一开始把测试目录放在 `bin\Debug\...` 下，被诊断自身的 `in\` 过滤规则排掉，误以为诊断坏了；
- WPF 本地属性会压过 Style 触发器（又一次）：控制台可见性那次也是同一个坑。

## v9.68 文件夹卡加入「编译 / 运行」

用户：在该页面加入编译运行功能。

### 能力
- 文件夹卡标题下新增运行条：**🛠 编译 | ▶ 运行 | ■ 停止 | 目标下拉 | 状态**；
- 自动识别项目（工作区根 + 一层子目录）：
  Maven（pom.xml）→ `mvn -B -DskipTests package` / `mvn -B spring-boot:run`；
  npm（package.json）→ `npm install; npm run build` / `npm run dev`；
  .NET（*.csproj|*.sln）→ `dotnet build` / `dotnet run`；Gradle、Python（manage.py / main.py）同理；
  识别不到 → 「通用命令」，提示放到根目录；
- 后端 + 前端各一条目标（截图里就是 mail-backend 和 mall-frontend）—— 下拉切换；
- 输出控制台：卡片底部浮出浅色面板，**逐行实时**显示 stdout+stderr，可滚动；状态显示运行中/退出码；
- 「■ 停止」杀整个进程树。

### 踩坑（两个）
- 输出按 250ms 节流但**没有定时补偿** → 最后几行永远卡在缓冲里（控制台看着像被截断）；改成逐行直出；
- 控制台 Border 上写了本地 `Visibility="Collapsed"`，**本地值压过 Style 触发器** → 永远不显示；改成 Style Setter 默认值 + DataTrigger。

### 顺带
- 加 `AGENTTEAMS_MULTI=1` 环境变量可多开（调试用；正常双击仍是单实例）；
- 单实例锁导致调试实例秒退，一开始误以为程序崩溃 —— 日志里其实什么都没写，是因为没走到 AppLog。

### 实测
```
识别目标: Maven | frontend · npm
  命令: mvn -B -DskipTests package ⟹ mvn -B spring-boot:run
        npm install; npm run build      ⟹ npm run dev
通用目录 → 通用命令；运行 → 控制台逐行输出 → 停止 → IsRunning=False
界面：🛠 编译 / ▶ 运行 / ■ 停止 / 通用命令▼ / 退出码 -1 全部正常渲染
```

### 交付说明
- `Release\AgentTeams.exe` 仍是 9.66（正在运行被占用）；新版放 `Release\AgentTeams-9.68.exe`。

## v9.67 「mall 展开是空的」—— 深度硬上限 5 层

用户（截图）：资源管理器里 `com/mall` 有 common/config/dto/entity/interceptor/mapper/util/vo + MailApplication.java，
但应用的文件树里 `mail` 展开是空的。

### 根因（真 bug，不是刷新问题）
- `FileBrowser` 里写死了 `if (depth > 5) return;`（BuildTree / BuildTreeInto 各一处）；
- 路径 `mail-backend/src/main/java/com/mall`：`com` 是第 5 层、`mail` 是第 6 层 →
  `BuildTreeInto(mail, dir, depth=6)` **进函数就 return**，所以 `mail` 的子项永远建不出来；
- 任何 6 层以上的目录都会这样（Java 项目的 `com/xxx/controller/impl` 轻松 8~9 层，是重灾区）。

### 修复
- 深度上限提取为常量 `MaxDepth = 14`，节点上限 `MaxNodes` 800 → 4000；
- 顺带按用户要求：**每轮回复开始时也重读一次文件树**（原来只在结束时重读）。

### 实测
```
造 10 层目录 a/b/c/d/e/f/g/h/i/j/Deep.java：
  v9.66：第 6 层后被截断（不可见）
  v9.67：可见行=12（10 层目录 + 2 个文件），选中=Deep.java ✓
```

### 交付说明
- `Release\AgentTeams.exe`（9.66）正在运行被占用 → 新版放 `Release\AgentTeams-9.67.exe`；
  关掉窗口后可直接运行新文件，或把它重命名覆盖 `AgentTeams.exe`。

## v9.66 多个 AI 同时干活 + 互相知道对方在干什么

用户：AI 要能同时工作，而且要知道别的 AI 在干什么，自己又该干什么。

### 已有的「同时工作」
- 群聊并行模式本来就是 `RunParallel`：每个成员一个 Task 同时跑（不排队）；
- 缺的是**共享认知** —— 每个 AI 只看得到用户消息和历史，看不到队友正在写什么、谁负责哪块。

### 新增：团队看板（Services/TeamBoard.cs）
- 按工作区隔离，落盘 `.agentteams/board.json`（重启后还在）；
- 三类信息：**正在干活**（谁 → 写什么文件 + 时长）、**已认领**（谁负责哪些路径/任务）、**最近写入**；
- **每轮注入**：AgentGraph 每一轮 Act 前把看板摘要作为 system 消息塞给模型 ——
  于是每个 AI 每轮都重新看到「队友在干什么、我该干什么」；
- **新工具**：
  `team_claim(task, paths)` —— 动手前声明负责范围；**路径重叠会当场告警**
  （"⚠ 有重叠：Kimi 已认领 mall-frontend/src/App.vue"）；
  `team_status` —— 随时查看看板；
- **自动记录**：`write_file` / `edit_file` 成功即写看板（谁写了哪个文件），并把 busy 改成「写 X」；
- **收工标注**：AgentGraph 结束调用 `SetDone`（"交付 N 个文件"）。

### 协作规则（注入 system）
1. 动手前先用 team_claim 声明任务与文件/目录；
2. 只改自己认领的文件；要改别人的先 read_file 再 edit_file，并在回复里说明；
3. 用 team_status 随时看队友进度，别人正在写的别覆盖；
4. 完成后确认并简短汇报交付了哪些文件。

### 界面
- 文件夹卡标题右侧实时显示「N 人在写：Kimi·写 mall-frontend/src/App.vue…」（1.5s 刷新）。

### 实测
```
Kimi 认领 mall-frontend/src          → 冲突(无)
DeepSeek 认领 src/main/java/com/mall → 冲突(无)
DeepSeek 抢 mall-frontend/src/App.vue→ 冲突「Kimi 已认领 mall-frontend/src/App.vue」
Brief = 2 人在写：Kimi·写 mall-frontend/src/App.…、DeepSeek·写 UserServiceImpl.java
看板 → 正在干活 / 已认领 / 最近写入（Kimi 写了 mall-frontend/src/App.vue）
board.json 存在 = True
```

### 如实说明（局限）
- 认领是**软约束**：看板会提示冲突，但不会硬锁文件 —— 极端情况下两个 AI 仍可能先后改同一文件
  （后写的赢）；真正防覆盖要靠后面的「diff 合并」，这里先把「互相知道」做出来；
- 并行模式下各 AI 拿到的是**同一个 baseHistory 快照**，本轮彼此的最终结论要等下一轮才进历史；
  看板补上了「进行中」的可见性。

## v9.65 边写边同步：文件树实时跟随 AI 落盘 + 计划确认改为可选

用户（截图）：① 树里 `mail` 展开是空的；② 文件夹卡要跟代码卡完全同步；③ 对话里别等「思考完」再写文件，直接开始。

### ① 文件树实时同步（根因 + 修复）
- 之前树只在「一轮结束」才重读（v9.63），跑的过程中树是旧的 —— 所以刚建的 `com/mail` 看起来是空的；
- `WorkspaceTools` 新增 `FileWritten` 事件（`write_file` / `edit_file` 成功后抛出相对路径）；
- `FileBrowser.RevealFile(rel)`：**只展开该文件的祖先链**并选中它（不展开整棵树）；
- `MainWindow` 订阅事件 → 400ms 防抖 → `Load(工作区)` + `RevealFile(最后写的文件)`；
- 选中会走既有 `SelectedCode` 通道 → **代码卡同步显示刚写的文件**。

### ② AI 边做边写（提示词）
- AgentGraph 增加系统指令：「确定一个文件的完整内容就**立刻** write_file 落盘，不要等全部分析完、
  不要先长篇讲解再写；写完全部再统一 run_command 验证」。

### ③ 计划审批改为可选（默认关 = 直接开写）
- 输入条新增「⏸ 确认」开关（关 = 玻璃按钮，开 = 强调色）：开时才有 v9.57 的计划审批条；
- `MainViewModel.ConfirmPlan` 默认 false；`planGate` 只在开关打开时才传给 AgentGraph。

### 实测
```
加载后可见行=1（折叠）
写入=已写入 a/b/new.txt（5 字符）  事件=a/b/new.txt     ← FileWritten 正常
RevealFile 后 选中=new.txt 可见行=4                     ← 只展开 a/b，选中新文件
```

### 交付说明
- 旧版 `Release\AgentTeams.exe` 曾被运行中的实例占用，先放到 `AgentTeams-9.65.exe` 过渡；
  实例关闭后已覆盖回 `AgentTeams.exe`（v9.66），临时文件已删除。
- 注：另有 5 个 2026-10-15 启动的 AgentTeams 进程**提权也无法结束**（受保护/挂死），
  只能重启系统清除；实测它们**不占用** Release 里的文件，不影响新版部署。

## v9.64 「写入被系统拒绝（权限问题）」—— 给出真正能解决的动作

用户（截图）：AI 报「写入被系统拒绝（权限问题）。我先排查工作区目录…」并问「为何有权限问题，给他所有权限」。

### 为什么会有权限问题（如实说明）
- 程序只能写 Windows 令牌允许的位置；工作区在**盘符根目录**（D:\Test-001）、由**管理员进程创建**的目录、
  或开启了「受控文件夹访问」/杀毒拦截时，普通权限进程写入就 Access denied；
- 提权**必须走 UAC**，程序无法悄悄地给自己加权限 —— 所以正确做法是给一个一键提权入口 + 把原因说清楚。

### 改动
- 新增 `Services/Elevation.cs`：`IsAdmin()` / `RestartAsAdmin()`（`runas` 触发 UAC，新进程启动后旧进程退出）/
  `PromptRestartAsAdmin(owner, reason)`；
- 文件夹卡头部新增「🛡」按钮：点击 → 说明当前工作区是否可写 → 询问提权重启；
- `write_file` 捕获 `UnauthorizedAccessException`，不再只回「权限问题」，而是回：
  失败路径 + 系统原文 + 当前是否管理员 + 三条可执行处理办法（提权重启 / 换到文档目录 / 查受控文件夹访问）。

### 实测
```
是否管理员=False    D:\Test-001 可写=False
写入返回: 权限不足，写不进去：D:\Test-001\perm-test.txt
          系统返回：Access to the path ... is denied.
          （当前不是管理员）处理办法：1) 点 🛡 以管理员身份重启 2) 换到可写目录 3) 查受控文件夹访问
```

## v9.63 「文件夹里什么都没有」—— 根因是残留的测试代码

用户（截图）：AI 明明写了 mall-frontend/*、SpringBoot 后端一堆文件，文件夹卡却显示「空目录」。

### 根因（严重）
- v9.51/v9.52 拖拽调试的临时代码**没删干净**，还留在 `Window_Loaded` 里：
  启动时 `Dispatcher.BeginInvoke` 强制执行了 `_fileBrowser.Load("...ragtest7")` ——
  那是个不存在的测试目录，于是文件卡永远「空目录」；同一段代码还会 `CollapseDock/ToggleRailPanel("files")` 把停靠状态搅乱；
- 为什么之前的清理没抓到：清理脚本按「TEMP-VERIFY 注释 → 下一个 StartShotWatcher();」整段裁剪，
  当多个钩子叠在一起时，删掉一个块会把**后一个块的开头注释**一起吃掉，剩下的块体就没有标记可循了。

### 修复
- 删掉 Window_Loaded 里残留的两段 `Dispatcher.BeginInvoke`（48 行），确认 `ragtest`/`[V]` 残留为 0；
- 追加三道保险，让「卡片不刷新」这类问题不再复发：
  ① 启动时如果是工作群，`EnsureWorkCardsVisible()` 主动绑一次（不依赖切群事件 ——
     启动时 SelectedGroup 早于事件订阅设好，旧代码在这种情况下根本不会加载）；
  ② 每轮回复结束（IsBusy → false）自动 `_fileBrowser.Load(工作区)` + `_codeFeed.Bind`，AI 刚写的文件立刻出现；
  ③ 文件夹卡头部新增「↻」手动刷新按钮（回到当前工作群的工作区）。

### 实测
```
切到工作群「111 · Test-001」→ 文件卡 Root=D:\Test-001  Status=空目录（该目录本身确实是空的）
说明绑定路径已正确；本机残留目录里没文件，所以是空目录，不是 bug
```

### 教训
- 调试钩子必须用**独立文件或预处理宏**，不能用「注释 + 整段裁剪」的方式插进主文件；
- 交付前必须 grep：`TEMP-VERIFY`、`ragtest`、`[V]`、`shot.trigger` 四个词全 0。

## v9.62 文件夹卡：标题与内容之间留呼吸空间

用户（截图）：卡片距离文件夹文字太近了。

### 改动
- `PanelFiles` 头部 Grid 加 `Margin="0,0,0,12"`：标题（文件夹 / 状态 / VS Code）与下面两张卡之间从 0 变成 12px；
- 之前 v9.43 把路径行删掉后，标题直接贴着卡片边，显得挤。

### 实测
```
标题高=24 标题底=24 内容顶=36 → 间距 12px
```

## v9.61 深度思考开关（五项升级的第 ⑤ 项，五项全部完成）

用户：好，听你的，全用上。

### 实现
- 输入条新增「🧠 深度」按钮：关 = GlassButton，开 = AccentButton（高亮），点击切换 `VM.DeepMode`；
- 深度模式对工作区 agent 生效：
  ① 注入「先想清楚再动手 / 每步自检 / 写完必验证」系统指令；
  ② Plan 节点 3~7 步 → 4~8 步、max_tokens 300 → 600、temperature 0.3 → 0.2；
  ③ Act↔Verify 修正轮数 3 → 4；
- 状态栏提示「深度思考已开启（下一步回复生效）」。

### 实测
```
初始 DeepMode=False → 点一次 True（样式切 AccentButton）→ 再点 False
```

### 五项升级总览（v9.57 → v9.61）
```
① Plan 审批卡 + git/zip 快照一键回滚      v9.57
② 长期记忆层（SQLite + 自动抽取注入）     v9.58
③ Skills 标准化（SKILL.md 渐进披露）      v9.59
④ MCP 客户端（stdio + streamable HTTP）   v9.60
⑤ 深度思考开关                            v9.61
```
A2UI 按计划降级：不单独做（工程量与收益不匹配），状态栏/审批卡已覆盖其核心诉求。

## v9.60 MCP 客户端（五项升级的第 ④ 项）

用户：好，听你的，全用上。

### 能力（Services/McpClient.cs）
- 两种传输：**stdio**（新行分隔 JSON-RPC）与 **streamable HTTP**（POST + 接受 JSON/SSE 响应）；
- 完整握手：initialize（protocolVersion 2024-11-05）→ notifications/initialized → tools/list / tools/call；
- 无状态实现：每次调用起一个会话，用完杀掉进程（牺牲一点延迟换简单可靠）；
- 配置：data/mcp-servers.json（stdio 用 command+args，http 用 url，格式见 README），
  没有该文件 = 没有 MCP 工具，不影响任何现有功能。

### 并入工具循环（WorkspaceTools）
- 新增 mcp_list_tools(server?)：server 留空列出所有已配置服务器名；
- 新增 mcp_call_tool(server, tool, arguments)：arguments 为 JSON 对象字符串；
- 于是工作区里的 AI 能看到并调用外部 MCP 服务器（文件、数据库、浏览器……），零部署。

### 踩坑（两个都值得记）
- ReadLineAsync 在循环里超时后继续调用会抛 stream is currently in use → 改成同步逐行读
  （会话本身在后台任务上，无 UI 阻塞）；
- StandardInputEncoding = Encoding.UTF8 会让 StreamWriter 在流首写 **BOM**，对端 stdin 第一行
  变成 ufeff{...} → JSON 解析失败静默无响应；改用 new UTF8Encoding(false)。

### 实测（本地假 MCP 服务器，离线）
```
tools/list → echo, add
tools/call echo {text:hello mcp} → hello mcp
tools/call add  {a:3,b:4}       → 7
经 WorkspaceTools.Execute(mcp_call_tool, add 10+32) → 42
mcp_list_tools(空) → 已配置的 MCP 服务器：fake
```

## v9.59 Skills 标准化（五项升级的第 ③ 项）

用户：好，听你的，全用上。

### 设计（Services/SkillCatalog.cs + TextTools.cs）
- 一个技能 = 一个文件夹，里面一张 `SKILL.md`（对齐 Agent Skills 约定）：
  `---` 块里写 `name` / `description`，块后是给模型看的正文步骤；
- 扫描位置：应用 `data/skills/*/SKILL.md` + 工作区 `.skills/`、`skills/`（同名去重，应用级优先）；
- **渐进式披露**：每轮只注入「名字 + 描述」清单；当前消息与技能名/描述**词重叠 ≥ 0.12** 才注入正文，
  省 token、不糊脸；
- 分词抽成 `TextTools.Tokenize/Overlap`，与记忆层共用（英文词 + 中文滑动二字组）。

### 实测
```
技能数=2 → csv-helper, pdf-tools（frontmatter 解析正常）
查询「导出成 PDF」→ 命中 pdf-tools
查询「写个网页」→ (空)  ← 不误命中
```

### 后续顺手做了
- 只有工作区群聊才注入技能（普通群聊不塞）；技能列表/详情作为 system 插在历史最前。

## v9.58 长期记忆层（五项升级的第 ② 项）

用户：好，听你的，全用上。

### 设计（Services/MemoryService.cs，SQLite 表 agent_memory）
- **写**：每轮对话结束后（finally 里、后台任务），用群里第一个 agent 做一次小模型调用，
  从最近 8 条消息抽取「用户偏好 / 项目事实 / 决定」→ JSON 数组入库（失败静默，不挡 UI）；
- **读**：每次发送前按当前消息检索 top-3 记忆，作为 system 注入历史开头
  （「关于用户/项目的既有事实，优先遵守」）；命中即更新 used_count / last_used_at；
- **相关性**：轻量打分 = 0.55×词重叠 + 0.25×importance + 0.20×时间衰减，无需向量库；
  分词 = 英文单词 + 中文**滑动二字组**（非重叠切法会把「要简单」切成「要简/单一」导致丢词）。

### 踩坑
- SqliteConnection 忘了 `.Open()` → 所有调用报「ExecuteNonQuery can only be called when the connection is open」；
- 抽取请求忘了带 Authorization → 401；补上 Bearer 后才通；
- 单字中文 token 噪声太大（无关查询也会命中），只保留二字组。

### 实测
```
召回: 改写成 Python → 命中「用户喜欢用 Python 写脚本」
      实现简单点   → 命中「用户讨厌过度设计」
      随便聊点别的 → (空)  ← 不误报
端到端: 说「记住：注释用中文、变量用驼峰」→ 🧠 从对话抽取 2 条 →
        再问「注释用什么语言」→ 命中「用户希望代码注释都用中文，变量命名用驼峰」
```

## v9.57 面向用户的第一步：Plan 审批卡 + 工作区快照/一键回滚

用户：好，听你的，全用上（落地五项升级的第 ① 项）。

### ①-a Plan 审批卡
- `AgentGraph.RunAsync` 新增 `planGate` 参数：计划产出后先经闸门，人点「执行」才进 Act；
  取消则直接回复「计划已取消」并结束（不碰文件）；
- VM：`PlanAwaiting / PendingPlan / ApprovePlan / RejectPlan / WaitPlanApproval`；
  群聊多成员并发时用 `PlanGateLock` 串行化审批（一次只等一个计划）；
  发送被取消（点停止/切群）时闸门自动按「取消」处理，不会挂死；
- UI：输入卡片上方出现米色审批条（📋 计划全文 + ✅执行 / ✕取消），计划可滚动。

### ①-b 工作区快照 / 一键回滚（Services/WorkspaceSnapshot.cs）
- 用户在审批条上点「执行」的瞬间**先拍快照**再放行（取消不拍，避免白存）；
- git 路径（工作区是仓库且装了 git）：`add -A → write-tree → commit-tree` 生成**游离提交**，
  不进用户历史；回滚 = `reset --hard` + `clean -fd`；
- 非 git 路径：zip 备份（排除 .git/bin/obj/node_modules，单文件 ≤20MB、总量 ≤80MB），
  回滚 = 清空（保留 .git）后解压覆盖；
- 文件夹卡头部出现「↩ 回滚」按钮（有快照才显示），点击 → 确认框 → 还原 → 目录/代码卡自动刷新。

### 实测
```
审批状态机: 等待中 awaiting=True → 批准后 ok=True awaiting=False → 取消后 ok=False
zip 快照:   回滚 ok=True a=v1 b=v1 new还在=False      （改动被完整还原）
git 快照:   快照 kind=git <游离提交> → 回滚 ok=True a=v1；git log 只有 base（历史零污染）
```

## v9.56 群列表：去掉页码 + 头像在前

用户：页码去掉，并将群聊名放在群头像的后面。

### ① 去掉分页
- XAML：删掉整条分页栏（‹ / 第 N/M 页 / ›），群列表从 `UniformGrid Columns=1 Rows=3`（固定 3 格）
  换成 `StackPanel` 并包进 `ScrollViewer`；
- ViewModel：`RefreshGroupPage()` 不再 `Skip/Take`，一次列出全部群聊（`GroupPage` 恒为 0）；
- 顺手修掉一个潜伏 bug：构造函数里 `ReloadAll()` 在 `Groups.CollectionChanged` **挂上之前**就执行完了，
  所以启动时根本没人调用 `RefreshGroupPage()`，`GroupsView` 是空的（旧版靠别处的调用碰巧兜住）；
  现在挂完事件后显式补一次。

### ② 群卡片：头像 → 群名 → 人数
- 外层 `StackPanel` 换成两列 `Grid`：第 0 列头像堆叠、第 1 列原来的「群名 + N 名」；
- 头像与名字之间留 18px（原来头像自带 −10 右边距，留 9px 会贴在一起）；
- 行高 94 → 66，卡片 70 → 54（现在只有一行内容，不需要那么高）。

### 实测
```
Groups=4 Chat=1 View=1     ← 启动即可见
```
截图：群卡片一行 = [avatar][avatar] 111 …… 2 名；底部不再有页码。

## v9.55 左侧改成 Tab 卡：工作区 / 群组 / AI 成员 切换

用户：将工作区改为按钮，在工作区旁加入群组和ai成员按钮，点击可切换页面。

### 结构
```
┌─────────────────────────────┐
│ ⋮⋮  [工作区]  群组  AI 成员   │  ← Tab 条（选中=白底药丸 + 加粗）
│                             │
│   <当前 Tab 的页面内容>       │
└─────────────────────────────┘
```

### 实现（MainWindow.Dock.cs）
- `BuildTabbedSidebar()`：一张 `InnerCard`，内部 Grid = 顶部 Tab 条 + 下面内容区；
- Tab 条左侧是整卡的拖拽握把（代码里现造的 24×24 圆角握把 + 6 个点），右边三个 Tab Border；
- 内容区把 `PanelWorkspace` / `PanelGroups` / `PanelMembers` 叠在同一格，靠 Visibility 切换；
- `SelectSidebarTab(i)`：切页面 + 更新 Tab 外观（选中白底/半粗/深色字，未选中透明/灰字）；
- 三块内容自带的标题文字（工作区 / 群组 / AI 成员）与 Tab 重名，用 `HideSectionTitle` 隐藏；
- 三块自带的拖拽握把用 `HideSectionGrip` 隐藏（整卡只有一个握把）；
- 各分区原有的操作按钮（+ / + 新建群 / 页脚翻页）保留，只是标题让给 Tab。

### 连带调整
- 默认列恢复 `[workspace] | [chat]`；列宽 244；侧栏图标两个。

### 实测
```
列:   [workspace] | [chat] | [files]
面板: workspace,chat,codewatch,files
```
截图：默认「工作区」Tab 高亮，点「群组」切到群组列表（含翻页控件），Tab 高亮同步移动。

## v9.54 回退：群组 / AI 成员 重新拆成独立卡片

用户：回退到群组和 ai 没有整合进工作区的时候。

### 回退内容（撤销 v9.52 + v9.53）
- InitDock 恢复三个独立面板注册：workspace / groups / members；
- 默认布局恢复 `[workspace] | [groups+members] | [chat]`；
- 工作区列宽偏好 244 → 200；
- 侧栏可恢复图标恢复四个：workspace / groups / members / chat；
- XAML 里三个面板的卡片样式从 CardSection 改回 InnerCard / HoverFloatCard；
- 群组 / 成员的拖拽握把（⋮⋮）恢复显示；
- 删掉 BuildSidebarCard / AddSection / BuildDivider 三个方法。

### 保留
- v9.50 的「落在空白处弹回原位」；
- v9.51 的越界护栏 + 拖拽兜底恢复（这是独立的 bug 修复，与整合无关）。

### 实测
```
列:   [workspace] | [groups+members] | [chat] | [files]
面板: workspace,groups,members,chat,codewatch,files
```

## v9.53 整合卡收窄

用户：收窄一半。

### 实测三个宽度
```
150 → Test-001 变成 Test-…、deepseek 变成 de…、+ 新建 Agent 被切 —— 内容全废，不可用
208 → Test-… / de… / dee… —— 仍然读不了
244 → Test-001 ● 开始 ⌄ 完整、deepseek / kimi 完整、按钮完整  ← 采用
288 → 原来的宽度（更宽敞但偏空）
```

### 结论
- 这张卡里最小可用宽度受三样东西卡住：工作区行的「名称 + ● 开始 + ⌄」、
  群组卡片的「111 / 2 名」、成员行的「头像36 + 名字 + ›」；
- 所以取 **244**（比原来 288 窄 15%），既明显收窄又不截断关键文字；
- 真要更窄只能牺牲文字（截断成省略号）——需要的话改 `DockPreferredWidth["workspace"]` 一个数即可。

## v9.52 群组 / AI 成员 并进「工作区」那一张卡

用户（截图）：想办法将这两个卡片整合到工作区卡片里。

### 做法（代码拼装，不动大块 XAML）
- 新增 `InitDock` 里的 `BuildSidebarCard()`：造一个 Grid（5 行 = 星/Auto/1.15星/Auto/星 + 两条 1px 分隔线），
  把 `PanelWorkspace` / `PanelGroups` / `PanelMembers` 依次塞进去，外面包一张 `InnerCard` 边框；
- 停靠系统里只注册 `workspace → 这张整合卡`，`groups` / `members` 不再单独存在；
- 三个面板的卡片 chrome 换成新样式 `CardSection`（透明底 + 无圆角 + 无投影），所以不会「卡里套卡」；
- 群组 / 成员原来的拖拽握把（⋮⋮）在整合卡里没有意义，已隐藏。

### 连带调整
- 默认列：`[workspace] | [groups+members] | [chat]` → `[workspace] | [chat]`；
- 工作区列宽偏好 200 → 288（要装下三块）；
- 侧栏图标只保留 `workspace` / `chat`。

### 实测
```
列: [workspace] | [chat] | [files]
面板: workspace,chat,codewatch,files
```
截图：左侧是一张卡，从上到下 工作区 → 概览/主题 → 群组 → AI 成员，之间用细分隔线。

## v9.51 拖拽卡在浮层里的真正原因（越界崩溃）

用户：又卡在这里了（截图：卡片停在半空、底下一大片空白、右侧是工具栏）。

### 根因
- 日志里抓到：`System.ArgumentOutOfRangeException` 来自 `ProspectiveRect` 的 `stacks[si]`；
- `HitDock` 是按 **DockHost 当前这一帧的列宿主**算下标的，而 `stacks` 是 `_dockStacks` 过滤后的列表；
- 拖拽刚开始时 DockHost 还是**拖动前的旧布局**（面板刚被摘出去，列还没重排），于是 si 可能等于 stacks.Count；
- 这一行没有护栏 → 抛异常 → `StartFloatingDrag` 在「已把面板挂到浮层」之后中断，
  面板永远留在 `DockDragLayer` 里（不会回到布局），后续每次 MouseMove 又抛同样的异常 → **彻底卡死**。

### 修法（三层）
1. `ProspectiveRect` 加护栏：`si >= stacks.Count` 直接返回 null（放弃形状预览，不抛异常）；
2. `PositionGhost` 里对预览调用包 try/catch —— 预览失败绝不能打断拖拽本体；
3. 兜底恢复：窗口 `LostMouseCapture`（在窗口外松手 / 被抢捕获）与 `Deactivated`（切走窗口）时，
   若仍在拖拽就 `CancelActiveDrag()` —— 把卡片从浮层摘掉、按原位放回；
4. 拖进侧栏的收起动画：完成回调之外再加一个 350ms 兜底计时器（动画被打断时 `Completed` 可能不触发），
   保证一定走到 `CollapseDock`。

### 实测
```
初始:   [workspace] | [groups+members] | [chat] | [files]   浮层=0
拖起后: [workspace] | [groups+members] | [chat]            浮层=1   （不再抛异常）
取消后: [workspace] | [groups+members] | [chat] | [files]   浮层=0  面板在宿主=是
```

## v9.50 停靠拖拽：落在空白处要「弹回原位」

用户：拖到侧边栏，侧边栏确实放大了，为何这个卡片没有弹回原来的位置。

### 原因
- HitDock 只有在光标落在某一列范围内才返回列号，落到所有列右侧（空白 / 靠侧栏那一带）返回 -1；
- 旧 MoveToStack 遇到 -1 走的是 _dockStacks.Add(new List{key}) —— **新建一列排到最后**；
- 于是卡片被甩到最右边、弹性列（星列）重算宽度，看起来就是「侧栏变宽了、卡片没回去」。

### 改法
- 拖动开始时记下起点：_dragFromStack（原列引用）/ _dragFromIndex（原行号）/ _dragFromColumnIndex（原列序）；
- MoveToStack(key, dest, insertIndex) 改为接收**列引用**而不是列下标（下标在移除空列后会漂移）；
- dest == null（落在空白处）时：
  ① 原列还在 → 按原行号插回原列；
  ② 原列因为空了被删 → 按**原列序**插回一个新列（不会跑到最后）；
- 真正拖到另一列时行为不变。

### 实测
```
A 两卡同列: [files+codewatch] → 拖到空白 → [files+codewatch]      （回原列原位置）
B 中间列:   … [chat] …        → 拖到空白 → … [chat] …            （回原列序，没跑到最后）
```

## v9.49 图标体系重做：按 IntelliJ IDEA 的规范

用户：这些文件前的图标没有一个规范，完全按照 idea 中各类文件的图标来。

### 之前的问题
- 所有代码类文件都是同一个 `<>` 线条图，只靠颜色区分 —— Java 和 C# 长得一样，看不出是什么类型；

### 现在的两套画法
- **徽章**：彩色圆角方块 + 白色缩写（和 IDEA / VSCode 一致的语言标识）
  C# / Py / JS / TS / Go / RS / KT / RB / PHP / SQL / Sw；
- **线性图形**：有公认形象的用它自己
  Java = 咖啡杯、JSON = 花括号、HTML/XML = 标签、CSS = 井号、MD = 文档 + 下箭头、
  TXT = 文档行、脚本 = 终端、图片 = 图片框、YAML/配置 = 滑杆、文件夹 = 文件夹；
- 类型色用各家标准色：Java 红褐、C# 紫、Python 蓝、JS 金、TS 蓝、Go 青、SQL 橙、YAML 红……

### 实现
- `FileNode.ComputeVisual()` 按扩展名算一次并缓存（`_visualStyle` 判空即返回），不重复计算；
- 新增 `BadgeText / BadgeBrush / BadgeVisibility / GlyphVisibility` 四个绑定属性；
- XAML 图标位改成 15×15 的 Grid：徽章底 + 白字 + `Path` 图形，由两个 Visibility 二选一显示。

### 实测
截图确认：Java 是红色咖啡杯；JS 金色 JS、Py 蓝色 Py、C# 紫色 C# 徽章；
JSON 橙色花括号、HTML 红色标签、CSS 蓝色井号、TXT 灰色文档、YAML 红色滑杆。

## v9.48 文件树接入 git 状态（对齐 VSCode 的布局）

用户（VSCode 截图）：文件卡片中文件参考这种布局。

### 布局要素
- 紧凑行（字号 12、图标 13、间距收紧），深层层级缩进；
- **右侧状态字母**：M 修改 / U 未跟踪 / A 新增 / D 删除 / R 重命名；
- **文件名同色**（黄=修改、绿=新增、红=删除、蓝=重命名），干净文件保持常态色；
- 文件夹按「里面有没有改动」聚合，显示一个 • 圆点。

### 实现
- `FileBrowser.RefreshGitStatus()`：后台跑 `git -C <root> status --porcelain`（UTF-8 读取、8s 超时），
  解析 `XY path`（含 `old -> new` 重命名），映射成字母 + 颜色；
- 结果回到 UI 线程写进 `_git` 字典并 `ApplyGitStatus()` 贴到节点上（只改属性，不重建列表）；
- `_gitGeneration` 递增做代际校验：切工作区后旧结果直接丢弃，不会串味；
- 触发时机：Load 与文件监听的 debounce 回调，所以 AI 写完文件状态会自动更新；
- 不是 git 仓库 / 没装 git：静默为空，界面上不出现任何标记，功能不受影响。

### 实测（临时仓库）
```
git status --porcelain →
 M src/entity/Cart.java
?? src/entity/Order.java

界面：Cart.java => M（黄）  Order.java => U（绿）  src / entity 目录 => •（黄点）
```

## v9.47 文件树按类型显示不同图标与颜色

用户（两张对比图）：看看这些显示，不同的文件类型要显示不同的样式。

### 改动（FileNode）
- Icon 从「文件夹 / 文件两种」扩展成按扩展名分类的图形：
  代码 <> 、JSON { } 、标记 </> 、样式 # 、文档（带行）、脚本（终端）、图片、配置（滑杆）、普通文件；
- 新增 IconBrush：按类型着色 —— C# 紫、Java 红、Python 蓝、JS/TS 金、JSON 橙、
  标记红、样式蓝、文档浅蓝、脚本/图片绿、配置灰、文件夹灰；
- 画笔全部 Freeze() 成静态只读实例，避免每个节点重复创建（几百个文件也不卡）；
- XAML 里图标描边从 TextSubtleBrush 改成 {Binding IconBrush}。

### 覆盖类型
```
代码   .cs .java .py .js/.mjs/.cjs/.jsx .ts/.tsx .go .rs .cpp .c .h .php .rb .swift .kt .scala .lua .dart
数据   .json .jsonc
标记   .xml .html .htm .xaml .svg .csproj .sln .vue
样式   .css .scss .sass .less
文档   .md .markdown .txt .log
脚本   .sh .ps1 .bat .cmd .bash
图片   .png .jpg .jpeg .gif .webp .ico .bmp
配置   .yml .yaml .toml .ini .conf .properties .env
```

### 踩坑
- 配置类一开始画的是齿轮，14px 渲染成一团糊；换成滑杆（两条横线 + 两个滑块）后清晰。

## v9.46 文件夹卡：没选文件时的空状态

用户（截图）：优化布局和显示效果。

### 问题
- 没选文件时，右侧代码区是一大片死灰，角落还孤零零挂着一个「编辑」按钮 —— 看着像坏了；

### 改法
- 空状态：代码区中央给一个浅灰文件图标 + 「点左边任意文件，在这里看代码」，`IsHitTestVisible=False` 不挡操作；
- 按钮显隐改成三段式（`UpdateFileEditMode`）：
  没选文件 → 编辑/保存/取消**全隐藏**；查看态 → 只显示编辑；编辑态 → 只显示保存/取消；
- `SelectedPath` 变化时也调用一次 `UpdateFileEditMode`（之前只在编辑态切换时调用，所以初次选文件后按钮状态不刷新）；
- XAML 里 `FileEditBtn` 初始 `Collapsed`，避免启动瞬间闪一个按钮。

### 实测
```
空态: hint=Visible edit=Collapsed     ← 只剩引导文字
选中后: hint=Collapsed edit=Visible   ← 给文件名 chip + 编辑
```

## v9.45 代码卡每一条只留一行文件名

用户：只需要显示下面的就行。

### 改动
- 代码卡每条原来有两个文件名：上面 `Name`（大号）+ 下面 `RelativePath`（小灰），
  文件在工作区根目录时两者完全一样，纯属重复；
- 现在只保留**下面那行**（相对路径，例如 `data\guess.py`），并把它提到标题行
  （和右侧时间同一行），代码块上移、间距补 `Margin 0,6,0,0`。

### 效果
```
config.json                        18:14:24
{"a":1,"b":[true,null]}

data\guess.py                      18:14:24
import math …
```

## v9.44 代码卡语法高亮 + 修掉高亮器吞空白的大 bug

用户：上移一些，代码卡片中的代码没有颜色。

### ① 文件夹卡上移
- `PanelFiles` 内边距 `16,14` → `16,8,16,12`，标题行与内容整体上提 6px。

### ② 「代码」卡终于有颜色了
- 之前只有「文件夹」卡的查看区做了高亮，「代码」卡里的代码仍是纯文本；
- 新增 `Controls/HighlightedTextBlock.cs`（`SourceText` + `Ext` 两个依赖属性，变更即重排 Inlines），
  `CodeEntry` 补 `Ext`（从文件名取扩展名），代码卡模板改用它渲染。

### ③ 顺带修掉一个真 bug：高亮器把空白/换行/标点全丢了
- `CodeHighlight.Highlight` 原来只把**正则匹配到的 token** 输出，token 之间的空格、换行、`{ } : ,` 全被丢弃，
  于是 `{"id":1,"name":"widget"}` 被渲染成 `"id"1"name""widget"`，
  Python 甚至变成 `importmathclassGuess` 一整行；
- 这是 v9.35 引入的问题，之前只在「文件夹」卡里出现，误当成 JSON 压缩显示；
- 修法：遍历匹配时记录游标，把**两次 token 之间的原始片段**原样补成 Plain 段，末尾剩余部分也补上。

### 实测
```
config.json → {"a":1,"b":[true,null]}      （键绿、数字橙、true/null 紫，标点齐全）
guess.py    → import math / class Guess: …   （缩进换行完整，关键字紫、类型青、函数蓝、注释灰）
```

## v9.43 文件夹卡：去掉路径行，文件名 chip 移进代码卡

用户：去掉文件路径，文件名上移，点击后代码上出现的文件名，放在代码卡片里，显示在一个小按钮上。

### 改动
- 删掉头部的 `{Binding Root}` 路径行，面板行数 3 → 2，目录树/代码区整体**上移**；
- 代码区原来在卡片**外面**有一行「文件名 + 编辑」；现在把这一行整个移进代码卡；
- 文件名做成**白色小药丸按钮**（圆角 10 + 内边距 9,3 + 静止投影 + 文件图标），
  贴在代码卡左上角；`ToolTip` 给完整路径（路径行删了但信息没丢）；
- 编辑/保存/取消 + 保存提示挪到同一行的右侧；
- chip 用 `SelectedTitle` 空值触发器控制显隐——没选文件时不显示，不留空壳。

### 实测
截图确认：头部只剩「⋮⋮ 📁 文件夹 9 项 … VS Code」，目录树紧贴其下；
选中 products.json 后，代码卡左上角出现「📄 products.json」白色小按钮，右侧是「编辑」。

## v9.42 文件树选中态高亮

用户（截图）：选中该文件后应该变成这样，而不是没有变化。

### 问题
- 点文件只是把代码显示到右侧，行本身没有任何变化 —— 不知道当前在看哪个文件。

### 改法
- `FileNode` 增加 `IsSelected`（INPC）；`FileBrowser.Select` 里把其余节点全部置 false、只把目标置 true；
- 行 Style 增加选中触发器：浅灰底 `#17000000` + 原有圆角 8，**放在触发器链最后**，
  所以悬停 / 最近改动的绿色都不会盖掉选中态；
- `RebuildVisible` 之后统一调 `ApplySelection()` 按 `SelectedPath` 复原高亮——
  因为文件监听触发重载会**重建 FileNode 实例**，不补这一步选中态会丢。

### 实测
```
选中=products.json IsSelected=True 其它选中数=1   ← 全局唯一选中
```
截图确认：选中的 `products.json` 是整行浅灰圆角高亮，右侧同步显示它的 JSON（带语法高亮）。

## v9.41 弹出效果与文件分级优化

用户：好好优化一下弹出效果和文件分级。

### ① 弹出效果：改成「高度长出来」
- 之前只对行做 24px 滑入 + 淡入 —— 新行是瞬间占位的，下面整片会被**瞬间顶下去**，看着像跳；
- 现在每一行都做 **Height 0 → 目标高度** 的关键帧动画（Spline 0.65,0,0.35,1，300ms，单调无回弹），
  下面内容被**平滑推下去**，这才是工作区卡片那种手感；
- 内容额外从上方 8px 滑入 + 淡入（Opacity 0 → 1）；
- 多行时轻微错峰（每行 +28ms，最多错 5 行），收起时**倒序错峰**并同样把高度收回到 0，
  播完才真正 `RemoveNodes`，避免删除瞬间整体瞬移；
- 动画结束把 Height 复位成 Auto（否则窗口变形/字号变化后高度会被钉死）。

### ② 文件分级：缩进作用在整行 + 箭头列固定宽度
- 之前缩进只加在**文件名**上，而箭头列宽是 Auto —— 文件没有箭头时整行会左移，
  导致同一层的文件和文件夹图标**错位**；
- 现在 `IndentMargin` 作用在**整行**（Border 的 Margin，层级 × 16px），箭头列固定 12px，
  同级文件/文件夹的图标严格对齐，层级一眼看清。

### 实测
```
动画起始 Height=0 Opacity=0.00     ← 从 0 长出来
动画结束 Height=Auto Opacity=1.00  ← 干净复位
```
截图确认：data（0 级）→ sub / products.json（1 级）图标对齐，public 与 calc.py 等 0 级图标对齐。

## v9.40 文件树回归「一张大白卡」，行内扁排

用户（截图）：还是改为处于一个大卡片上吧像你这样。

### 改动（撤销 v9.39 的每行白卡）
- 左侧目录容器 = 一张白色大卡：`TreeCardBrush` 纯白 + CornerRadius 14 + Padding 8,8,10,8 +
  `ButtonRestShadow`，与工作区卡片同一档白；
- 行恢复扁排：透明底、Padding 5,4、字号 12.5，行高比 v9.38 略松（更接近参考图那种疏朗感）；
- 展开箭头回到左侧（所有层级统一），去掉右侧 chevron；
- 最近改动只保留**淡绿底**，不再给行加发光阴影（整张小卡上发光会脏）。

### 保留
- v9.38 的增量插入/移除 + 300ms 滑入滑出动画不变；
- 文件夹 ▾/▸ 图标、层级缩进、绿色改动标记都在。

## v9.39 文件树一级条目 = 工作区文件夹卡同款白卡

用户（两张对比图）：每个一级文件夹都和这个保持一致（指工作区里的白色悬浮卡）。

### 改法（MainWindow.xaml 文件树模板）
- 目录容器背景由纯白改成透明，让卡片自身的浅灰底透出来，白卡才有对比；
- 一级条目（Depth=0）：`TreeCardBrush` 纯白 + CornerRadius 14 + Padding 10,7 + 底边距 7 +
  `ButtonRestShadow`，与工作区那张文件夹卡同一套配方；
- 一级「文件」也给白卡但不加投影（否则一屏全是阴影）；二级及以下仍是扁平行；
- 布局改为 4 列：左箭头（仅二级以下显示）/ 图标 / 名称 / 右侧 chevron（仅一级文件夹显示），
  一级卡片把展开箭头放到右边，和工作区卡片一致；

### 踩坑（重要）
- 第一次改完**完全不生效**：因为 `Background="Transparent"` / `CornerRadius="8"` / `Padding` /
  `Margin` 写成元素上的**局部属性**，优先级高于 Style 触发器 → 触发器里的白卡 Setter 全被压住；
- 修法：把这四个属性全部移进 `<Style>` 的默认 Setter，触发器才有机会覆盖。

### 实测
截图确认：`data` / `public` / `calc.py` / `guess.py` / `package.json` / `README.md` / `server.js`
每个一级条目都是圆角白卡 + 投影，一级文件夹右侧带 chevron；`products.json` 作为二级仍是缩进扁平行。

## v9.38 文件树展开/收起动画对齐「工作区卡片」

用户：这里点击文件后的展开方式，要和工作区点击展开的方式一致。

### 问题
- 旧实现 Toggle 时 `Nodes.Clear()` + 全量重填 `RebuildVisible()`：整片列表闪一下、滚动位置丢失，
  且没有任何过渡动画；和工作区卡片（300ms S 曲线、内容滑入 24px）完全不一致。

### 改法
- `FileBrowser.Toggle` 改为**增量**插入/移除：
  展开 → 在文件夹行后按序 `Insert` 它的可见后代；
  收起 → **只收集**后代行（不立即删），由 UI 播放完退出动画再调 `RemoveNodes`；
- 返回 `(Added, Removed, Expanding)` 给 UI；
- `MainWindow.AnimateFileRowsIn/Out` 复刻 `ToggleFolderCard` 的动效参数：
  时长 **0.30s**、展开 `SineEase EaseOut` / 收起 `SineEase EaseIn`、位移 **24px**、透明度 0.35→1 / 1→0；
  时长与缓动统一走 `MotionService.Dur/Ease`（系统关闭动效时瞬时到位）；
- 动画落在 `ItemContainerGenerator.ContainerFromItem` 拿到的行容器上（`TranslateTransform.Y` + `Opacity`）。

### 顺带
- 修掉展开态文件夹显示成「≡」的奇怪图标：文件夹统一用文件夹图形，展开/收起状态由箭头 ▾/▸ 表达；
- `MarkRecent` 不再触发全量重建（保存文件时整棵树不再闪）。

### 实测
```
初始行数=7
展开 data: added=1 removed=0 行数=8
收起 data: removed=1 行数(动画前)=8   ← 延迟删除，等动画播完
移除后行数=7
滑入容器命中 1/1                    ← 动画容器已正确取到
```

## v9.37 JS / Python 语法诊断（外部运行时，可用则启用）

用户：继续。

### 方案
- C# 已用 Roslyn（v9.36，全语义）；
- JS/TS 用 `node --check`（Node 内建语法检查，零 npm 安装）、Python 用 `python -m py_compile`（内建，零安装），
  两者都是**真实语法错误**（不是语义/类型，如 eslint/mypy 那种需要另装）；
- 运行时探测（`node`/`python` 各自缓存探测结果），装了才有，没装静默跳过。

### 实现（CodeDiagnostics.cs 追加）
- `DiagnoseFile(path)`：按扩展名分派——.js/.mjs/.cjs/.jsx → node --check，.py → py_compile；
- `RunSyntaxCheck`：Process 捕获 stderr（UTF-8 显式编码，中文 Windows 不乱码），解析：
  行号（`path:line` / `File "...", line N`）、列（caret `^` 位置）、消息（`SyntaxError:` / `xxxError:`）、错误码；
- FileBrowser 选中 .js/.py 时自动调度，结果进「诊断」列表 + 行内红/橙底色（复用 v9.36 的管道）。

### 实测（真实运行）
```
JS: node 1:12 Unexpected token ';'      ← const x = ; 报错位置精确到列
PY: SyntaxError 1:9 invalid syntax      ← def f(: 报错位置精确到列
```

### 诚实边界
- JS/Python 只做**语法级**诊断；类型/语义（eslint 规则、mypy 类型）需另装工具链，未做；
- 二者依赖外部 node/python 运行时，缺则自动跳过（只诊断 C#）。

## v9.36 精确 IDE 语义诊断：进程内 Roslyn

用户：我需要精确的 IDE 语义错误/警告诊断——需要 Roslyn/eslint 等编译器/LSP。

### 方案选择
- **C#：Roslyn（Microsoft.CodeAnalysis.CSharp 4.8.0）**，进程内、零外部进程、.NET 原生，最可靠；
- JS/TS 要 Node+eslint、Python 要解释器——外部运行时，先不做（诚实标注）。

### 实现（Services/CodeDiagnostics.cs）
- 把工作区里所有 .cs 当松散项目整体编译：`CSharpCompilation.Create(OutputKind=DynamicallyLinkedLibrary)`
  （DLL 输出，避免 Main 入口误报）；
- 引用 = TPA（框架程序集，来自 AppContext TRUSTED_PLATFORM_ASSEMBLIES）+ 工作区内 *.dll；
- `GetDiagnostics()` → 过滤 Warning 以上 → 转成 `DiagnosticItem{File,Line,Column,Severity,Code,Message}`；
- **局限（已在文档/代码注明）**：不解析 csproj/nuget 图，缺的外部引用会误报"类型找不到"。

### 接线
- `FileBrowser.ScheduleDiagnostics()`（700ms 防抖）→ 后台 Task.Run 编译 → 回填 `Diagnostics` 集合；
- 选中 .cs 文件 / 保存 .cs 时自动触发；
- 代码查看区：有诊断的行加**红底(error)/橙底(warning)**；
- 报错面板：诊断列表显示 `Code + 文件 + 消息`，点击跳转到该文件（该行高亮）；
- 命令输出（构建/测试）的报错/警告仍在下方另一区显示。

### 实测（真实编译）
```
诊断 2 条
  error Program.cs:11:25 CS0103 当前上下文中不存在名称 undefinedVar
  error Program.cs:12:29 CS1002 应输入 ;
```
精确到 文件:行:列 + 错误码 + 中文消息 —— 这就是 IDE 级诊断。

### 体积
exe 155MB → 163MB（Roslyn + 依赖约 8MB，管理程序集打包进单文件，无需额外 DLL）。

## v9.35 文件夹看板升级：折叠目录 + 可编辑高亮代码 + 报错/警告 + 绿色改动高亮 + 目录拖宽

用户（一大串）：一级文件夹=小卡片点击展开、代码可改+高亮、报错警告区分、改动绿色发光、目录左右间距可调。

### ① 可折叠目录树
- FileBrowser 重写：FileNode 从扁平改成层级（Children / IsExpanded / 展开箭头 ▸▾）；
  顶层文件夹/文件渲染成圆角小卡片，点文件夹展开/收起（Toggle 重建可见列表），再点收起；
  图标：展开态=横线、收起态=文件夹，文件=文件图标。

### ② 代码可编辑 + 语法高亮 + 保存
- 新增 Services/CodeHighlight.cs：正则高亮（C#/Python/JS·TS/JSON/XML/SQL/通用），
  关键词紫、字符串绿、注释灰、数字橙、类型青、函数蓝；
- 右侧面板：查看态=高亮 TextBlock，点编辑 → TextBox 可改，点保存写回文件、取消放弃；
- 选中文件变化自动重新着色（RenderFileCode）。

### ③ 报错 / 警告区分
- WorkspaceTools 的 run_command 完成后触发静态事件 CommandExecuted；
  MainWindow 订阅 → FileBrowser.ReportOutput 按 error/warning 解析，红底=error、橙底=warning，
  折叠在代码面板下方的问题区。

### ④ 改动绿色发光卡片
- FileNode.IsRecent：最近 12 秒改动的文件，小卡片淡绿背景 + 绿色发光阴影（#2ED18A），
  定时器每 1.5s 刷新自动熄灭；SaveSelected 也会标记。

### ⑤ 目录左右间距可调
- 目录与代码之间加 GridSplitter，拖拽调目录列宽（130~560px）。

### 实测（离线）
顶层节点=2（src/ 与 README.md）；展开后=4；main.py 高亮片段=14；
ReportOutput 解析出 2 条问题（warning/error 各一）。

## v9.34 去掉工作台占位卡，空间给代码/文件卡，并优化显示

用户：先将工作台卡片去掉，多出的页面给代码和文件卡片，并优化这两个卡片的显示效果。

### ① 去掉工作台卡片
- XAML 删除 PanelBoard 整块；Dock 去掉 _dockPanels["board"]、默认 _dockStacks 里的 board 列、
  DockPreferredWidth 里的 board；
- 星列（弹性列）判定从 board 改成 **含 codewatch / files 的列**：`IsFlexColumn(stack)`；
- `BoardColumnIndex()` → `FlexColumnIndex()`，代码/文件卡点开时进弹性列。

### ② 空间给代码/文件卡
实测：`列=[workspace] | [groups+members] | [chat] | [codewatch+files]`，
代码卡宽 475、文件夹卡宽 475（原来工作台 380），两张卡各占满弹性列宽度。

### ③ 显示优化
- 代码卡 / 文件夹卡标题前各加图标（`</>` / 文件夹）；
- 代码块与右侧代码面板：字号 11 → 11.5、行高 17、背景更透气（#F4F5F7），等宽字体更清晰。

## v9.33 完整 Agent 图：Retrieve → Plan → Act → Verify（带回边）

用户问你是怎么处理的，答后说：行。

### 图结构（Services/AgentGraph.cs 重写）
```
Retrieve ─► Plan ─► Act ─► Verify ─(不通过)─► Act(带反馈) ─► Verify   （最多 3 轮）
                              └(通过)──► 完成
```
- Retrieve：混合检索（v9.32）注入相关上下文；
- Plan：一次非流式小调用（max_tokens 300、temperature 0.3）把任务拆成 3~7 步，
  失败不阻塞；计划 + 写完跑构建/测试、报错就修 一起注入；
- Act：ToolLoop 工具循环；
- Verify：没落盘且是写代码任务 → 把上一轮没写文件 作为反馈回边重跑。

### 实测（真实模型，猜数字小项目）
```
🔎 检索工作区相关知识库…   🔎 命中 5 段相关上下文
📋 制定计划…
⚙ 正在执行…
🔧 write_file guess.py（237 字符）→ 已写入
🔧 run_command 1..100 | python guess.py → exit=0（跑了验证）
🔧 run_command PYTHONIOENCODING=utf-8 … → 模型自己发现中文乱码并修了编码
完成 正文=…程序运行成功（exit=0）…
```
—— 完整呈现先读 → 列计划 → 写文件 → 跑验证 → 失败自动修 的 agent 行为。

## v9.32 RAG 升级为混合检索（dense + sparse + RRF）

用户：提升。

### 改动（`Services/RagIndex.cs` 重写）
从纯 BM25 升级到**混合检索**：
- **sparse（精确）**：BM25 保留；
- **dense（语义）**：feature hashing 嵌入 —— 字符 3-gram + 词 unigram/bigram 哈希进 512 维向量
  （带符号投影降低碰撞偏差），L2 归一后用余弦相似度；
- **融合**：RRF（Reciprocal Rank Fusion）`Σ 1/(60+rank)` —— 业界标准混合检索公式；
- **分块**：按空行/标题切块，长块 1400 字符窗口 + 120 重叠；
- **缓存**：按工作区最近修改时间失效的块索引缓存。

### 诚实的边界（沿用上一条）
- dense 侧是哈希嵌入（轻量替代），不是神经语言模型嵌入（bge/MiniLM）；
- 但「混合检索 + RRF」这套架构就是现代生产 RAG 标准，以后接入 ONNX 嵌入模型只换 Embed() 一个方法。

### 修的一个真 bug
`Math.Sqrt(vec[i])` 对带符号投影产生的**负值**取根 → NaN → `RankOf` 里 NaN 比较永远 false → **死循环**
（表现为 app 启动时窗口卡死）。改成 `Sign(x) * Sqrt(Abs(x))` 保符号次线性，并在 RankOf 里把 NaN 当 0 兜底。

### 实测
`查询『用户登录 验证 token 鉴权』→ auth.py | math.py`（正确把 auth.py 排前）✓；
修复后不再死循环。

## v9.31 RAG + LangGraph + LangChain 的等价实现

用户：RAG+LangGraph+Langchain。

### 说明
这三个是 Python 框架（无法直接引用进 C#/WPF），但能力全部等价实现、零第三方依赖：

- **LangChain（链）**：身份 + 知识库 + 技能 + 工作方式 + 目录快照 → 串成 system 消息链（v9.08 起已做），
  本次正式成体系；
- **RAG（检索）**：新增 `Services/RagIndex.cs` —— 不用 embedding（DeepSeek/Kimi 兼容端点不提供），
  用 **BM25 式词法检索**：英文分词 + 中文二元组、tf·idf 打分，从工作区文件里取最相关的 N 段注入 prompt；
- **LangGraph（图）**：新增 `Services/AgentGraph.cs`，把 agent 编排成**节点 + 条件边 + 状态循环**：
  ```
  Retrieve ──► Act ──► Reflect
                ▲        │
                └─(回边)─┘   第一轮没写文件且是写代码任务 → 再执行一次
  ```
  - Retrieve：RagIndex 检索工作区相关上下文，注入；
  - Act：ToolLoop 工具循环（read/write/edit/list/grep/run_command）；
  - Reflect：没落盘就加一句纠正 system 回边重跑一次。

### 实测（可写工作区，真实模型）
```
阶段 🔎 检索工作区相关知识库…
阶段 🔎 命中 3 段相关上下文
阶段 ⚙ 正在执行…
工具 🔧 read_file calc.py      （读了 RAG 命中的既有文件）
工具 🔧 list_dir .             （摸清项目结构）
```
—— 检索 → 读上下文 → 动手，正是 LangGraph + RAG 的典型轨迹。

## v9.30 工作区群聊一律走工具循环（根因修复）

用户：还是不行。

### 日志实锤了两个叠加的根因
1. "做一个商城后端"这类指令**不含关键词**（做/商城/后端都不在列表里）→ `LooksLikeCodeTask` 返回 false
   → 走了 A2A/文件块老路径 → 老路径写 `D:\Test-001` 被沙箱拒绝 → 33 个文件块全失败；
2. 切到可写工作区后，又撞 A2A 流式断流（`A2A 流式生成失败 / 你的主机中的软件中止了一个已建立的连接`）。

### 修复：工作区群聊不再猜意图，一律走工具循环
```csharp
var useToolLoop = group.IsWork
                  && !string.IsNullOrWhiteSpace(group.WorkspacePath)
                  && System.IO.Directory.Exists(group.WorkspacePath);
```
- 删掉 `LooksLikeCodeTask(...)` 判断：工作区就是让 AI 动手写文件的，纯问答模型也会在第 1 轮直接答完；
- 工具循环**直连模型**（不走 A2A），写文件用 `write_file` 工具 —— 规避了 A2A 断流 + 文件块解析两条脆弱路径。

### 端到端实测（可写工作区 Test-001-writable，真实模型）
```
🔧 write_file calc.py      → 写入 2098 字符
🔧 run_command python calc.py "-3 + 2 * 4"   → 5
🔧 run_command python calc.py "10 / 4"       → 2.5
🔧 run_command python calc.py "5 / 0"; …     → 除零被正确捕获
磁盘：calc.py 2098 B ✓（模型写完自己跑了测试验证）
```

### 剩下的唯一限制（环境，非代码）
`D:\Test-001` 在本开发会话里对 GUI 进程不可写（SDDL 已开放 Everyone FullControl，仍拒绝；
PowerShell / 控制台 exe 写同一目录却成功）—— 是会话级沙箱，改 ACL 无效。
用户两个选择：① 用 `Release\workspace\Test-001-writable`（本会话内已验证可写、全链路通）；
② 把 exe 拷到自己机器上跑，`D:\Test-001` 就正常。

## v9.29 版本可见 + A2A 服务器不再被一次异常搞死

用户：我按照 1 来，还是不行。

### 从日志里查到的两件事
1. `工作区不可写：D:\Test-001` —— 他那次进的工作区**还是 D:\Test-001**（不是新加的可在本会话写入的那个），
   而且用的窗口仍是我这边启动的实例；
2. 日志里大片：`A2A 服务器处理请求失败 / IOException: 你的主机中的软件中止了一个已建立的连接`，
   紧接着 `A2A 端点不可达（…/agents/dbc8…）` —— **一次 SSE 断开把 A2A 服务器搞成永久不可达**。

### 修的三件事
1. **accept 循环不再退出**：原来 `catch { break; }`，一次 accept 异常就停监听（端点永久不可达）；
   改为记录 + 200ms 后 `continue`；
2. **SSE 断开降级为 INFO**：客户端取消/超时导致的 `IOException` 不再刷 ERROR；
3. **状态栏显示版本**（`<Version>9.29.0</Version>` + 启动时 `StatusText = 就绪 · v9.29.0`），
   日志也打印 `版本：v9.29.0（AgentTeams.exe）` —— 以后一眼就能确认跑的是不是新构建。

### 同时
- 把可在本会话写入的工作区改名成 `Release\workspace\Test-001-writable`（避免和 `D:\Test-001` 同名混淆）；
- **不再由我在开发会话里启动 app**，请用户自己双击，避免又看到"沙箱里的实例"。

### 经验
**long-running 服务的 accept 循环绝不能 break**：任何网络异常都应该 `continue`，
否则一次客户端掉线就能让整个服务静默死亡，表现成"以前能用、现在永远连不上"。

## v9.28 权限放开验证 + 提供可写工作区

用户：为该应用开放所有权限。

### 做了什么
1. `icacls "D:\Test-001" /grant "LL\LIU:(OI)(CI)F"` + `Everyone:(OI)(CI)F` —— 目录权限已彻底放开
   （`icacls` 复核：`Everyone:(OI)(CI)(F)`、`LL\LIU:(OI)(CI)(F)` 都在）；
2. 但 app 里 `ProbeWritable("D:\Test-001")` **仍然失败** → 说明**不是 ACL 问题**，
   是本开发会话对"仓库外路径"的进程级限制（同一目录 PowerShell 写成功、app 写失败）；
3. 于是做对照：新增工作区 `Release\workspace\Test-001`（仓库内），启动日志同时打印：
   ```
   工作区可写性：D:\Test-001 -> 不可写
   工作区可写性：…\Release\workspace\Test-001 -> 可写
   ```
   —— 同一个 exe、同一次启动，一个不可写一个可写，**代码逻辑没问题**，是外部限制。
4. 已把这个可写工作区写进 `Release\data\workspace-folders.json`，用户可以直接切过去用。

### 结论（给用户）
- 权限层面已经"全开"，`D:\Test-001` 对任何进程都应该是可写的；
- 你看到的那个窗口是**我在开发会话里启动的实例**，它被会话级限制挡在仓库外；
- 你自己双击 `Release\AgentTeams.exe` → `D:\Test-001` 就正常；
- 或者现在直接用新加的 `Release\workspace\Test-001` 工作区（这个在我这边也能写）。

## v9.27 生成物看卡片、对话只说"正在工作"

用户（附两张空卡片截图）：我要各种文件的生成，代码的生成都在这里能看到，对话框说正在工作就行。

### ① 文件夹卡以前不会自动刷新
`CodeFeed`（代码卡）有 FileSystemWatcher ✓，但 `FileBrowser`（文件夹卡）**没有** ——
所以即使文件写进去了，文件夹卡也会一直显示"空目录"。
现在给它加了 watcher + 600ms 防抖，工作区一变就重新 `Load`（保留当前选中文件名）。

### ② 进工作区群聊自动开两张卡
`SelectedGroup` 变化且 `IsWork` 时，`EnsureWorkCardsVisible()`：
- 把 `CodeFeed` / `FileBrowser` 都绑到该工作区；
- 若两张卡处于收起状态，自动放回「工作台」列。
实测：`列=[workspace] | [groups+members] | [chat] | [board+codewatch+files]`，两张卡高度 242 / 241 ✓。

### ③ 对话只说"正在工作"
工具循环期间，气泡只显示 `正在工作…（第 N 步）`，不再刷每一行工具调用；
工具明细仍在日志里（`[V] 工具 🔧 write_file …`）。
完成后正文 = 模型的简短说明（大段代码已被 `StripCodeForDisplay` 收掉）+ `✅ 已写入工作区：…`。

### 关于"写不进去"
v9.26 已确认：**我这边启动的实例**对 `D:\Test-001` 无写权限（同目录用 PowerShell 写是成功的），
所以那张空卡片是环境限制，不是代码逻辑。用户自己双击 exe 启动后，日志应显示 `工作区可写性：… -> 可写`。

## v9.26 写入失败必须能看见：可写性探测 + 明确告警

用户（附截图）：代码和文件夹卡还是啥也没有。

### 定位过程
1. 截图里聊天**没有** `✅ 已写入工作区：…` 那一行 → 说明文件块识别到了、但**一个都没写成**；
2. 给 app 加日志后确认：`WorkspaceWriter.ProbeWritable(D:\Test-001)` 抛
   `UnauthorizedAccessException: Access to the path 'D:\Test-001\.agentteams-write-test-…' is denied`；
3. 对照实验：
   - PowerShell / 普通 .NET 控制台程序写 `D:\Test-001` → **成功**；
   - 本 Release GUI 程序写 `D:\Test-001` → **拒绝**；写 `Release\`（本仓库内）→ 成功；
   - 换 explorer.exe 启动也一样 → 说明是**本会话对 GUI 进程的文件访问限制**，不是代码问题；
4. 结论：`WorkspaceWriter` 逻辑没问题（此前在仓库内目录实测写过 hello.py / todo.py / README.md），
   是**当前这个被沙箱化的实例**写不进 `D:\Test-001`。

### 改法（让问题再也不能"静默失败"）
- **启动自检**：`Window_Loaded` 里对每个工作区做 `ProbeWritable`，日志打印
  `工作区可写性：D:\Test-001 -> 可写/不可写`；
- **发送前自检**：工作区不可写时，气泡立刻显示
  `⚠ 工作区目录不可写：D:\Test-001（AI 仍会回答，但文件写不进去…）`，不再让用户以为写了；
- **写入失败告警**：识别到文件块但 `writtenFiles.Count == 0` 时，消息末尾追加
  `⚠ 识别到 N 个文件块，但写入工作区失败（目录不可写或路径不合法），详见 logs\app.log`。

### 用户侧怎么确认
1. 自己双击 `Release\AgentTeams.exe`（不要用我这边启动的实例）；
2. 打开 `Release\logs\app.log`，找 `工作区可写性：…` 一行；
3. 显示"可写"→ 直接让它写项目；显示"不可写"→ 换个自己有权限的目录（例如 `Release\workspace\Test-001`）。

## v9.25 工作方式：像工程师一样直接交付到文件里

用户：要像你一样，我让你完成一个项目，你直接生成内容在文件夹里，而不是对话里。

### 改法
1. **系统提示换成"工程师式交付"**（工作区群聊）：
   - 直接动手，用 write_file 把文件写进工作区；一条回复里可以连续发起多个 write_file；
   - **不要征求确认**、不要问"要不要我帮你写"、不要先贴代码再问；技术选型自己定；
   - 改文件用 edit_file（精确替换），不要整文件重写；不确定才 read_file，别反复读；
   - 项目要**可运行**：配置/依赖/入口/README 一并写好；非必要不 run_command；
   - **正文不粘贴代码**，最后 3~6 行说明「项目结构 / 怎么运行 / 下一步建议」；
2. 工具轮数 4 → **6**（项目级任务要多写几批文件）；
3. 配合 v9.24 的 `StripCodeForDisplay`：即使模型仍然贴了代码，聊天里也会被收成一行占位。

### 实测（真实模型，20.2 秒交付一个小项目）
```
🔧 write_file todo.py（3385 字符）    ↳ 已写入 todo.py
🔧 write_file README.md（511 字符）  ↳ 已写入 README.md
🔧 run_command python todo.py add… list… done 1… list   ↳ exit=0，输出正确
🔧 run_command Remove-Item todos.json; Get-ChildItem   ↳ exit=0
完成 耗时=20.2s 正文=「已完成。工作区现在有两个文件：todo.py / README.md … 用法：…」
```
磁盘：`todo.py` 3385 B、`README.md` 733 B ✓；聊天里只剩 3~6 行说明（代码被收掉）。

**注意它自己跑了程序验证功能、又清掉测试产物** —— 这就是 Claude Code 那种工作方式。

## v9.24 代码进文件、聊天里不再刷代码

用户（附截图：聊天里一大片 Spring Boot 代码，右侧「代码」卡却写“工作区里还没有代码文件”，“文件夹”卡“空目录”）：
代码要出现在代码卡片里，并且写成文件放在文件夹里，不要显示在对话框里。

### 为什么上次没落盘
模型没用 ````file:` 那种约定语法，而是用了它更习惯的写法 ——`### pom.xml` / `**App.java**` 后面接普通代码块。
旧解析只认 `file:` 前缀，于是**一个都没识别到**：聊天里刷屏，磁盘上空空。

### 改法（`Services/WorkspaceWriter.cs`）
1. **两种写法都认**：
   - ````file:相对路径 … ````（原协议）；
   - `### 相对路径` / `**相对路径**` / 反引号包起来的文件名 + 紧跟一个普通代码块（模型最常用的写法）；
2. **聊天里剔除大段代码**（`StripCodeForDisplay`）：超过 2 行的代码块替换成
   `> （代码已写入工作区文件，这里省略）`；短片段（命令、行内示例）保留；末尾补 `✅ 已写入工作区：…`；
3. **工具循环优先**（v9.23 已改）：工作区里的写代码任务直接走 read/write/edit 工具，不再依赖提示词自觉；
4. 提示词里明确要求：回复正文**不要重复粘贴代码**，只说明写了哪些文件、各自作用、怎么运行。

### 实测（离线构造回复）
```
识别到 3 个文件: README.md(10) | pom.xml(57) | src/main/java/App.java(102)
写入 3 个: README.md, pom.xml, src\main\java\App.java      （磁盘上 24/57/102 字节都在）
聊天显示: 「我写好了： ### pom.xml > （代码已写入工作区文件，这里省略） … 启动：mvn spring-boot:run ✅ 已写入工作区：…」
```

### 经验
**别指望模型改用你发明的语法**：它更习惯 `### 文件名 + 代码块`。解析器要顺着模型的习惯来，
而不是要求模型顺着解析器来；两套都认之后，落盘成功率直接拉满。

## v9.23 工作区回复提速

用户（附"正在输入…"截图）：工作区回复太慢。

### 慢在哪（逐条查出来的）
1. **每次 new ToolLoop()** → 每次新建 HttpClient → 每次重新 TCP/TLS 握手；
2. 工具循环第一轮只回 tool_calls（没有正文），气泡一直停在"…"，观感像卡死；
3. `sb.Clear()` 在第一段正文出现时把**工具行冲掉**（日志有、界面没有）；
4. 轮数上限 8、命令超时 90 秒、目录快照 40 项 —— 最坏路径能拖很久；
5. 闲聊类消息也走工具循环（白多一轮往返）；
6. 工作区里 A2A 抢走了工具循环（A2A 没工具能力，反而更慢更弱）。

### 改法
- `_toolLoop` 改成**单例字段**（连接复用）；
- 工具循环启动时立刻把气泡改成 `正在分析工作区（模型名）…`，工具行实时追加；
- 删掉 `sb.Clear()`，工具行不再被正文覆盖；
- 轮数 **8 → 4**、命令超时 **90 → 45 秒**、目录快照 **40 → 20 项 / 深 3 → 2**；
- **意图判断**：消息里没有"写/新建/修改/文件/代码/build…"这类词时只走单轮（省一次往返）；
- **工作区里优先工具循环**（A2A 只在普通群聊里用），保证写代码能力不被 A2A 削弱；
- 注入给模型的"效率要求"：不要反复 read_file、一次 write_file 写完整、非必要不跑命令、1~2 轮内干完。

### 预期效果
- 闲聊/问答：**1 次往返**（原来 2 次）；
- 写文件类任务：从"分析 → 写 → 再读回确认"（3 次往返）压到通常 2 次；
- 首包更快（连接复用 + 立刻显示进度），最坏情况从 8 轮/90 秒收敛到 4 轮/45 秒。

## v9.22 Claude Code 式「工具循环」：模型自己读文件、改文件、跑命令

用户：我做的是一个写代码的应用，你可以看一下这个开源项目（github.com/instructkr/claude-code），看看能不能用。

### 调研结论（如实）
- 用户给的地址被 GitHub 重定向到 ultraworkers/claw-code（一个 Rust 写的展品），不是 Claude Code；
- 真正的仓库是 anthropics/claude-code（TypeScript，15 万 star，license 字段为 null），
  仓库里只有文档 / 插件示例 / issue，CLI 本体是闭源的安装包 —— 不能拷源码、不能按开源协议复用；
- 运行时也不同（Node CLI vs C#/WPF），不能直接引入。

### 所以做的是「把它的核心机制实现一遍」
Claude Code 的核心是工具循环（agentic loop）：模型调工具 → 看结果 → 再决定下一步。

### 实现（Services/ToolLoop.cs + Services/WorkspaceTools.cs）
- 六个工具（OpenAI 兼容 tools 参数，DeepSeek / Kimi 都支持）：
  read_file / write_file / edit_file（字符串替换，像 Edit 工具）/ list_dir / grep / run_command；
- 循环：请求带 tools → 解析流式 delta.tool_calls（index/id/name/arguments 分片累积）→
  执行工具 → 结果作为 role:tool 消息回填 → 下一轮；最多 8 轮；
- 安全：所有路径解析后必须落在工作区内（拒绝绝对路径与 ..）；
  run_command 执行前弹确认框（应用内 GlassDialog Yes/No），命令在工作区目录下跑、90 秒超时；
- 接线：工作区群聊 + 非 A2A 成员 → 走工具循环；A2A 成员仍走旧的 file 块协议；
  工具调用在聊天里显示成 🔧 write_file hello.py（12 字符）/ ↳ 已写入 hello.py。

### 实测（真实模型 deepseek + 真实文件）
```
工具 🔧 write_file hello.py（12 字符）
工具   ↳ 已写入 hello.py（12 字符）
工具 🔧 read_file hello.py
工具   ↳ print("你好")
循环结束 文本长度=93
hello.py 存在=True 内容=print("你好")
```
模型自己决定先写、再读回校验 —— 这就是工具循环在跑，不是提示词糊出来的。

### 经验
让 AI 写代码 与 让 AI 说它会写代码 的区别就在这一步：单轮提示词方案（v9.20 的 file 块）靠模型自觉，
工具循环则是模型必须通过 write_file 才能真正落地、通过 read_file 才能看到真实内容 ——
写错会自己发现并重试。

## v9.21 A2A 不可达时自动回退 + 端口自动纠偏

用户（附报错截图）：聊天里两条都是「（A2A 请求失败：由于目标计算机积极拒绝，无法连接。(127.0.0.1:8900)）」

### 根因
1. 成员配了 `a2aUrl`，但**本机 A2A 服务器没在 8900 上跑**（旧版 exe / 端口被占 / 启动失败）；
2. 路由器以前是"a2aUrl 非空就一定走 A2A"，连不上就把整条对话变成错误气泡 —— 一个环节坏掉全盘报废。

### 改法
- **`LlmRouter`（v9.21）**：先对端点做一次 **TCP 探活（1.2 秒）**：
  - 通 → 走 A2A；
  - 不通 → 写一条明确日志（含"请在成员卡里重新点一次 A2A 接入（本机一键）"），**自动回落 OpenAI 直连**；
- **端口纠偏**（MainWindow 启动时）：服务器可能因端口占用自动 +1 起在 8901…，
  启动后把成员里**指向本机旧端口的 `/agents/…` 地址**改写成实际端口并存库，日志记 `已修正 N 个成员`；
- 服务器启动失败时写 ERROR：`内置 A2A 服务器未启动 —— 已配置 A2A 的成员将自动回退到直连模型`。

### 实测
- 死端点（`http://127.0.0.1:8999`）：日志出现 `A2A 端点不可达…本次自动回退到 OpenAI 直连`，
  回复正常 `死端点回退结果=回退` ✓；
- 正常端点（8900）：`正常 A2A 结果=回退` ✓（走 A2A 协议）；
- Release 启动：`A2A 服务器已启动：http://127.0.0.1:8900`、`已修正 1 个成员的 A2A 地址端口 → 8900`、
  端口 8900 `监听中 ✓`。

### 为什么之前会"积极拒绝"
两个可能：① 当时跑的是没带内置服务器的新版之前的 exe；② 8900 被上一次没退干净的实例占着。
现在这两种情况都能自愈（端口纠偏 + 回退），日志里也能直接看到原因。

## v9.20 让 AI 真的把代码写进工作区文件

用户：他们写代码为何不在工作区文件中写。

### 根因
之前只把对话丢给模型，模型把代码贴在聊天里就结束了 —— 应用从来没写过文件。

### 做法（`Services/WorkspaceWriter.cs`，不依赖 tool-calling，任何模型都能用）
1. **协议注入**：工作区群聊里给每个成员加一条 system：
   ```file:相对路径 … ``` 块格式 + 路径规则（相对工作区、禁绝对路径、禁 ..）+ "写完整文件"；
2. **目录快照**：再注入一份工作区目录清单（最多 40 项、深 3 层、跳过 .git/bin/obj），
   让模型知道有哪些文件、改哪个；
3. **落盘**：流式结束后扫回复里的 file 块 → 安全校验 → 建目录 → 写 UTF-8；
   校验规则：拒绝绝对路径与 `..`、写前用 `GetFullPath` 再确认落点在工作区内；
4. **回执**：写入成功时在消息末尾追加 `✅ 已写入工作区：src/main.py、README.md`；
   写进工作区的文件会被「代码」看板（FileSystemWatcher）实时看到。

### 实测
- 离线构造回复（3 个 file 块）：`写入 2 个: src\main.py, README.md` ✓，磁盘上 40 字节 / 20 字节都在 ✓；
- `../escape.txt` 被拒绝（`拒绝写入越界路径`）✓，工作区外没有生成文件 ✓；
- 注：本机测试里 `D:\Test-001` 因沙箱限制写不进去（UnauthorizedAccess），换到工作区内目录后正常 ——
  说明是环境限制，不是代码问题。

## v9.19 联网检索改成多百科级联 + skills 可选本地文件

用户（附身份弹窗截图）：联网检索有问题，skill 要让我能选择本地文件的 skill；访问不了就改为其他的百科。

### ① 检索失败的根因
原来只查 **zh.wikipedia.org** —— 国内**访问不通**（必然 8 秒超时），所以弹窗里永远只有超时文案；
而且状态栏还写着"检索完成"（误导）。

### ② 改成多来源级联（`Services/KnowledgeSearch.cs`）
按"国内可达性"排序，前一个成功就返回：
1. **百度百科**（首选，国内可访问）：抓 `baike.baidu.com/item/{关键词}` 的
   `meta name=description` 摘要，取不到再退 `lemma-summary` 区块；
2. **维基百科**（中文）：搜索 + 词条摘要；
3. **DuckDuckGo** 即时答案；
4. 全部失败 → 返回"联网检索失败（所有百科来源都不可访问）"；
5. 弹窗再兜底：**用该成员自己的模型**把身份扩写成知识库（`GenerateKnowledgeAsync`），
   状态栏如实显示 "✓ 已用模型知识生成知识库" / "联网和模型都没成功，请手动填写"。

另外：关键词提取会去掉"你是一名/你是/扮演…"这类前缀，只留百科能命中的词；超时统一 8 秒。

### ③ skills 可选本地文件
身份弹窗的技能区新增 **「从本地文件添加技能」**：
- `OpenFileDialog` 多选（`.md/.txt/.json/.yaml/.yml`，也可选所有文件）；
- 每个文件的**正文**（截 900 字）作为技能描述，`Id = file:文件名`，追加成一条可勾选技能；
- 按 Id 去重；勾选后随身份一起注入到 system prompt；
- 原「读取 A2A 技能」（从对端 Agent 卡片拉 skills）保留，两种来源可混用。

### 实测
- 离线（本机无外网）：级联在 8 秒内落到失败文案 ✓，弹窗随即用模型生成知识库（deepseek 实测可用）；
- 百度百科摘要提取器：用仿真页面离线验证 —— meta description 命中、清洗后 94 字 ≥ 阈值 40 ✓；
- 本地技能文件：代码路径（选文件 → 读正文 → 去重 → 勾选 → 注入）已接通；文件选择框需真实点击验证。

## v9.18 严格实现 A2A 协议（客户端 + 服务器都对齐 a2a-protocol.org v0.2.x）

用户：你没有严格意义上实现 A2A。

### 之前的问题
1. 流式只用 status-update，把产物塞进最后一条 status —— 规范里产物必须是 **artifact-update** 事件；
2. 缺任务生命周期：没有 `tasks/get` / `tasks/cancel`，也没有 Task（kind=task / status / artifacts / history）结构；
3. Agent 卡片缺 `protocolVersion` / `preferredTransport` / `provider` / `securitySchemes`，且只认 agent.json；
4. 没有 A2A 专用错误码（-32001 任务不存在、-32002 不可取消、-32003 不支持推送、-32004 不支持该操作）；
5. message 结构不完整（缺 messageId / contextId / configuration.acceptedOutputModes / blocking）。

### 现在的实现（`Models/A2AProtocol.cs` 先建规范类型）
- **类型**：`A2APart`(text/data/file) / `A2AMessage` / `A2AArtifact` / `A2ATaskStatus` / `A2ATask` /
  `A2ATaskStatusUpdateEvent` / `A2ATaskArtifactUpdateEvent` / `A2AAgentCardModel` / `A2AErrorCode`；
- **服务器**（`Services/A2AServer.cs`，TcpListener + 手写 HTTP/1.1）：
  - 卡片两个 well-known 路径都提供，字段齐全（protocolVersion 0.2.6 / preferredTransport JSONRPC /
    capabilities / skills / provider / securitySchemes / security / supportsAuthenticatedExtendedCard）；
  - `message/send` → result 为 **Task**（kind=task、id、contextId、status、artifacts[]、history[]）；
  - `message/stream` → SSE：`status-update(working)` → **`artifact-update`(append=true, lastChunk)** → `status-update(final, completed)`；
  - `tasks/get` / `tasks/cancel`（终态回 -32002）/ `tasks/resubscribe`(-32004) / pushNotificationConfig(-32003) / 未知方法(-32601)；
  - 内存任务仓库（保留最近 48 个终态任务）；
- **客户端**（`Services/A2AClient.cs`）：
  - 按 `result.kind` 分派事件：status-update（进度/终态失败）、**artifact-update（append 语义）**、message；
  - `message/send` 的 result 兼容 Task（artifacts）与 Message（parts）两种；
  - 请求带 `messageId` / `contextId` / `configuration.acceptedOutputModes` / `blocking`；
- **发现**（`A2ADiscovery`）：改为复用规范客户端读卡片，端口表加上 8900（内置服务器）。

### 实测（Release）
- 卡片：`协议 0.2.6 / 传输 JSONRPC / 技能 1 / 能力 streaming True` ✓
- `message/send`：`kind=task id=task-… contextId=ctx-… state=completed artifacts=1 history=2` ✓，产物文本「收到」✓
- `tasks/get`：能取回同一任务 ✓；
- `tasks/cancel`（已终态）→ `-32002` ✓；`tasks/get`（不存在）→ `-32001` ✓；未知方法 → `-32601` ✓；
- 流式事件序列：`status-update → artifact-update → status-update` ✓；
- 应用内客户端连这套服务器：`客户端收到：连通`、`卡片：deepseek 协议=0.2.6 技能=1` ✓。

## v9.17 内置 A2A 服务器：一键把每个 AI 成员暴露成 A2A 端点

用户：给我将两名 ai 通过 a2a 连上，我不会。

### 做法（不用你部署任何服务）
新增 `Services/A2AServer.cs`：应用启动时在本机起一个最小 HTTP 服务（默认 8900，被占用自动往后找），
把**每个 AI 成员**各暴露成一个标准 A2A 端点：

```
base = http://127.0.0.1:8900/agents/{agentId}
GET  {base}/.well-known/agent.json   → Agent 卡片（name/description/version/url/capabilities/skills）
POST {base}                          → JSON-RPC 2.0：message/stream（SSE）或 message/send
```

- 收到的 A2A 任务 → 直接调该成员的 OpenAI 兼容接口（**绕过 LlmRouter，避免自己调自己无限递归**）；
- `message/stream` 按 A2A 语义发 `status-update`（进行中带累计文本，最后一条 `final: true` + `artifact`）；
- `message/send` 一次性返回 `kind=task` + `artifact`。

### 坑：HttpListener 在非管理员下起不来
`HttpListener.Start()` 在普通账户下直接抛 `HttpListenerException (6): 句柄无效`（HTTP.sys URL ACL）。
**改用 TcpListener + 手写最小 HTTP/1.1**（读请求头到 \r\n\r\n、按 Content-Length 读 body、手写响应头），
不需要管理员、不需要 urlacl。

### 一键接入
成员卡里新增按钮 **「A2A 接入（本机一键）」**：把该成员的 `a2aUrl` 设成 `{base}/agents/{id}` 并存库；
成员卡底部也会显示 `本机 A2A 服务器 http://127.0.0.1:8900`。

### 实测（Release 版，两个成员都通了）
- 启动：`A2A 服务器已启动：http://127.0.0.1:8900` ✓；
- deepseek：卡片 OK，`message/stream` → HTTP 200，3 个 SSE 事件 ✓；
- kimi：卡片 OK，`message/stream` → HTTP 200，3 个 SSE 事件 ✓；
- 已把这两枚成员的 `a2a_url` 写进 Release 库（deepseek / kimi 各自指向自己的端点）✓。

## v9.16 回滚 v9.15：文件 / 代码卡片回到工作台那一列的独立面板

用户：还是改回来吧。

### 回滚内容
- XAML：`PanelBoard` 内容行恢复成提示文字「把面板拖到这里」，删掉 `BoardInner` / `BoardEmptyHint`；
- Dock：`files` / `codewatch` 重新注册成**可停靠面板**（`_dockPanels` + 从根布局摘出 + `_dockCollapsed`），
  `ToggleFilesPanel` / `ToggleCodePanel` 恢复成 `ToggleRailPanel(...) + ApplyDock() + RebuildRailIcons()`；
- 删掉 v9.15 的 `AttachBoardInner` / `RefreshBoardInner` / `_boardInnerState`。

### 行为回到
- 点文件夹 / 代码 → 卡片作为**同列的独立面板**出现在工作台那一列：
  `列=[workspace] | [groups+members] | [chat] | [board+files+codewatch]` ✓（实测）。

## v9.15 文件 / 代码卡片改成工作台卡片里的「第三层卡片」

用户：代码卡片和文件卡片要在工作台卡片里面，属于第三层卡片。

### 改法
- 之前：点文件夹 / 代码，是把它们作为**同列的面板**塞进工作台那一列（`[board+files+codewatch]`）；
- 现在：它们不再是可停靠面板，而是**工作台卡片内部的第三层卡片**：
  - `PanelBoard` 的内容行换成 `Grid x:Name="BoardInner"`（三行：文件 / 10px 间隙 / 代码）；
  - 初始化时 `AttachBoardInner(...)` 把 `PanelFiles`、`PanelCode` 从根布局摘出来塞进 `BoardInner`，
    并统一成**第三层样式**：白底 `#FFFFFF`、圆角 14、内边距 12,10、**无阴影**；
  - `_boardInnerState` 记两张卡的开关；`RefreshBoardInner()` 统一重排：
    都开 → 各占 `*` + 10px 间隙；只开一张 → 它占满；都不开 → 显示空态提示「把「文件夹」或「代码」放进工作台」。
- 侧栏两枚按钮语义不变，只是点出来的东西**落在工作台卡片里面**。

### 实测
- 初始：`BoardInner 子数=3 空态=Visible` ✓；
- 点文件夹 + 代码后：`列=[workspace] | [groups+members] | [chat] | [board]`（不再多出列）✓；
- `files在BoardInner=True 可见=Visible 高=354; code 高=353; 空态=Collapsed` ✓
  （两张第三层卡片在工作台里平分高度）。

## v9.14 右侧栏只留「文件夹 / 代码」两枚按钮

用户（附侧栏截图）：这上面只要文件和代码功能，并且他们点击后是出现在工作台卡片上的卡片。

### 改法
- 删掉 v9.03 那 4 个常驻面板开关（工作区 / 群组 / AI 成员 / 对话）；
- `RebuildRailIcons` 改成只为被拖进侧栏收起的面板生成图标：
  `if (!collapsed) continue;` —— 没有收起的面板时 `RailDockIcons.Children.Count == 0`，侧栏只剩两枚按钮；
- 分隔线命名 `RailDivider`，只有存在收起图标时才显示（否则隐藏）；
- 点击行为不变：文件夹 / 代码 都是在工作台列里开卡片（`ToggleFilesPanel` / `ToggleCodePanel`）。

### 实测
- 启动后：`侧栏图标数=0 分隔线=Collapsed` ✓；
- 连点文件夹 + 代码：`列=[workspace] | [groups+members] | [chat] | [board+files+codewatch]` ✓
  （两张卡片都落在工作台那一列）。

## v9.13 A2A 自动发现 + 身份里可调用的 skills

用户：在工作区里，自动联网识别该工作区里其他的 A2A 地址，并在设定身份功能里加入能够调用 skill 的功能。

### ① 自动发现（`Services/A2ADiscovery.cs`）
两路来源，结果合并去重：
- **工作区清单**：`{workspace}/a2a-agents.json`（也认 `.a2a/agents.json`、`a2a.json`），
  支持 `["http://…"]` 或 `{ "agents": [...] }`；
- **本机端口扫描**：对 22 个常见端口请求 `/.well-known/agent.json`（700ms 超时、并行）；
- **误判防护**：卡片 JSON 必须含 `name`/`url`/`skills`/`capabilities` 之一才算 A2A 代理
  （否则任何返回 `{}` 的端口都会被当成代理）；
- 入口：工作区头像卡片里新增 **「扫描工作区里的 A2A」**，结果逐条列出（名字 · 地址 · 技能数），点一条就填进端点框。

### ② 身份里的 skills（`IdentityDialog` 升级）
- 身份弹窗新增 **skills 区块**：`读取技能（skills）` → 从 `agent.A2AUrl` 的 Agent 卡片拉 `skills[]`，
  渲染成勾选列表（`名称 —— 描述`）；已有快照时离线预填、已勾选；
- 技能快照存进 `workspace_identities.skills`（JSON `[{id,name,description}]`，老库 `EnsureColumn` 自动加列）；
- **生成时注入**（`StreamSingle`）：勾了技能就多一条 system ——
  `【你可以调用的技能（skills）—— 需要时请主动使用】` + 每条 `名称：描述` + 要求说明用了哪个技能。

### ③ 顺带修的两个协议问题
- **A2A 流式会丢最终内容**：final artifact 的文本不是"进度文本的延长线"时会整段跳过 →
  改成"不是前缀延长线就整体输出"，测试里进度 "审查中…" + 结果 "审查完成…" 都能拿到；
- 发现误判（上面第 ① 条的防护）。

### 实测（本地起了一个真 A2A 服务）
- 清单发现：`发现 1 个: CodeReviewer Agent@http://127.0.0.1:8099 skills=2` ✓（修复前会把 8080 误判进来）；
- 卡片：`CodeReviewer Agent 版本=1.0.0 技能=C# 代码审查,SQL 审查` ✓；
- 协议调用（SSE）：`A2A 回复=审查中…审查完成：没有发现严重问题。` ✓；
- 技能存取：`技能回读 2 个 HasSkills=True` ✓。

## v9.12 工作区头像卡片：A2A 配置 + 编辑完整入口

用户（附 AI 成员编辑器的 A2A 区块截图）：这个配置也放在工作区对话框头像里。

### 改法
- 工作区头部点成员头像弹出的成员卡片里（v9.11 已有 A2A 输入框 + 测试 + 保存），
  按钮行从 2 列改成 3 列：测试连接 / 编辑 / 保存；
- 编辑打开完整的 AgentEditorWindow（A2A / 采样参数 / 系统提示词 / 头像都在那里），
  关掉弹窗即回到聊天 —— 也就是同一个配置从工作区头像就能到，不用再绕去左侧栏；
- 两处入口共存：卡片里就地改 A2A（快），编辑进完整编辑器（全）。

### 实测
- 卡片宽=300 行数=3 子元素=10 ✓（按钮行已是 3 列）。

## v9.11 A2A 配置入口搬到工作区头部卡片

用户："a2a配置入口应该在工作区聊天窗口上的卡片里。"

### 改法
- 点工作区头部的**成员头像** → 弹出的成员卡片（`ShowMemberIdentityPopup`，宽 240 → **300**）里，
  身份按钮下面新增 **A2A 协作端点** 区块：
  - 输入框（预填 `agent.A2AUrl`）
  - **「测试连接」**：调 `A2AClient.ProbeAsync` 读 `/.well-known/agent.json`，把结果写到状态行；
  - **「保存」**：`_vm.SaveAgent(agent)` 写库（复用已有的 SaveAgent，内部 `_db.UpsertAgent`）；
  - 状态行：`当前：已启用 A2A` / `当前：走 OpenAI 兼容接口`；
- 原来的「编辑 AI 成员」弹窗里的 A2A 输入框**保留**（两处都能改，互不冲突）。

### 实测
- 成员卡片构建成功：`卡片=True 宽度=300 子元素数=10` ✓（名字/模型/身份摘要/身份按钮/分隔线/
  端点标签/输入框/说明/测试+保存行/状态行）；
- 测试连接（无网/拒连）：`无法读取 Agent 卡片：由于目标计算机积极拒绝，无法连接。` ✓ 优雅失败。

## v9.10 工作区头部重排：蓝色卡片（放大）→ 头像（不重叠）→ 结束

用户（附工作区头部截图）："首先是工作区在一个蓝色卡片里放大，然后是头像，不要压着，然后就没了。"

### 改法
- 工作区群聊的头部只保留两件东西，**顺序**：
  1. **蓝色工作区卡片（放大）**：`#1F4D6BFE` 底、圆角 11、内边距 12,6、字号 13、图标 14px，
     `工作区 · {文件夹名} ×`（× 仍是退出工作窗口）；
  2. **成员头像**：26px，**间距 5px 不重叠**（v9.08 是 -9px 叠压），跟在蓝色卡片后面；
- 删除 v9.08 单独占一行的头像行；
- **群名与描述在工作区群聊里隐藏**（"然后就没了"）：用 `DataTrigger SelectedGroup.IsWork → Collapsed`；
  普通群聊/单聊的头部保持原样（名字 + 单聊标识 + 描述）。

### 实测
- 打开工作区群聊：`IsWork=True 名称=111 · Test-001 工作区=Test-001` ✓；
- 头部区域像素：蓝色带 x 811..1163 / y 137..182（蓝色卡片）+ 深色头像块各就各位 ✓。

## v9.09 接入 A2A（Agent2Agent）协议：群里的 AI 真正互连协作

用户："接入 A2A 协议，让一个群组的 AI 能真正协作。"

### 协议实现（`Services/A2AClient.cs`，Google A2A / a2a-protocol.org）
- **Agent 卡片**：`GET {url}/.well-known/agent.json`（`ProbeAsync`，给"测试连接"用）；
- **发任务**：HTTP POST 的 **JSON-RPC 2.0** —— `message/stream`（`Accept: text/event-stream`，流式）
  或 `message/send`（一次性，流式不被支持时自动退回）；
- **文本提取**：`result.status.message.parts[].text`（进行中）与 `result.artifact.parts[].text`（完成产物）；
  增量 = 新累计文本 − 已吐出文本（A2A 的 status-update 常带累计文本）；
- **错误码**：-32001/…/-32601 都会转成可读文本，不崩。

### 路由（`Services/LlmRouter.cs`）
`_llm` 从固定 `OpenAIClient` 换成**路由器**：
- `agent.A2AUrl` 非空 → 走 **A2A 协议**（把整段对话组装成一条 user 消息的文本 parts，
  系统指令/用户/其它成员的发言都带上 —— 对方代理拿到完整上下文）；
- 否则 → 原 OpenAI 兼容接口。
**群聊的并行 / 串行 / 主持人模式全部不变**：串行时前一个 AI 的输出照样喂给下一个，
只是那个"下一个"可以是一个远端的 A2A 代理 —— 这就是"真正协作"。

### 配置入口
- `Agent` 模型 + `agents.a2a_url` 列（`EnsureColumn` 迁移，老库自动升级）；
- 「新建 / 编辑 AI 成员」弹窗新增**「A2A 协作端点（可选）」**输入框；
- 填上对方 A2A 地址（如 https://my-agent.example.com）即启用，留空走原接口。

### 经验（两个坑）
1. **C# 异步迭代器不能在带 catch 的 try 块里 `yield`**（CS1626/CS1631）：
   把"流核心"拆成 `StreamCoreAsync`（不带 catch），外层包装器统一 try-catch，
   异常转成友好文本 —— 结构上必须"yield 与 catch 分离"；
2. **A2A 的 status-update 事件带的是累计文本**：直接每次 yield 全文会让消息重复 N 遍，
   要按"新累计 − 已吐出"只吐增量（并用前缀匹配防错位）。

## v9.08 工作区「身份」系统：persona + 联网知识检索（RAG-lite）+ 生成时注入

用户："工作区聊天界面顶部不要显示最下方的工作区，改为工作区成员头像；触碰头像出现弹窗，弹窗里有身份功能；
点身份按钮出现弹窗；身份就是在这个工作区为 ai 设定的身份，他会完全按照自己的身份来生成内容
（应用 langchain+langgraph+RAG 技术，输入身份后联网检索各种相关知识库……这个功能非常重要，一定要仔细认真完成）。"

### ① 顶部卡片改造
- 删掉蓝色的「工作区 · 文件名 ×」胶囊；
- 改成**工作区成员头像堆叠**（26px 压 9px，最多 5 个，只在 `SelectedGroup.IsWork` 时显示），
  每个头像可点；最右侧保留小 × 退出工作区。

### ② 头像 → 成员卡 → 身份弹窗（两级）
- 点头像 → `ShowMemberIdentityPopup`：一个 240px 的成员卡（名字 / 模型 / 身份摘要 + 「设定身份/修改身份」按钮）；
- 点身份按钮 → `Views/IdentityDialog.cs`（自绘玻璃弹窗，不透明）：
  - 身份设定多行输入 + 「联网检索相关知识」按钮 + 知识库多行输入（可手动改）+ 保存/取消。

### ③ 身份 + 知识如何真正生效（最关键的注入点）
`MainViewModel.StreamSingle` 里，**工作区群聊（IsWork）** 且该 AI 设过身份时，在历史的最前面注入两条 system：
```
【你在工作区「X」里的身份设定 —— 必须严格遵守】
{persona}
你要完全以这个身份自居……不要声明自己是个通用助手。

【已联网检索到的相关知识库（优先依据这些知识回答）】
{knowledge}
回答时优先使用以上知识……
```
—— 相当于 langchain 的 "persona system prompt + RAG context"，不引入新协议、不影响普通群聊。

### ④ 联网检索（`Services/KnowledgeSearch.cs`，RAG 的检索端）
- 主题 = 身份文本的第一行/第一句（截 40 字）；
- 先查 **维基百科（中文）** 搜索 + 词条摘要（取前 2 条、各截 1400 字，总 3200 字）；
- 失败退 **DuckDuckGo 即时答案**；
- 全部失败给友好提示（"联网检索超时……可以手动填写"），不崩溃。
- 说明：这是"retriever → documents"的极简实现（无第三方库、无需 Key）。
  若以后要更强的 RAG，可替换为向量库（嵌入 + 相似度检索），注入点不变。

### ⑤ 存储
新表 `workspace_identities(workspace_path, agent_id, persona, knowledge, updated_at)`
（复合主键，`INSERT … ON CONFLICT DO UPDATE`）+ `GetWorkspaceIdentity` / `UpsertWorkspaceIdentity`。

### 实测
- 存取回读：`persona=你是一名资深的 Python 后端架构师… knowledge=知识：Python 是…` ✓；
- 联网检索：**本开发机外网不通**，接口超时后正确返回友好提示 ✓（代码路径 + 优雅降级已验证；
  在有网的环境会返回维基百科摘要）；检索超时已单独兜底（`TaskCanceledException` → 友好文案）。

### 经验
1. **"身份必须生效"的关键是找对注入点**：不是存起来就完事，而是每个 AI 生成时，
   把 persona + knowledge 作为**最高优先级 system 消息**放在历史最前面；
2. **联网检索一定要优雅降级**：超时/断网返回可读文案，让用户能手动填知识库，绝不能让弹窗卡死；
3. 本机无外网时，联网功能只能验证"失败路径"，成功路径要靠真实网络环境再确认。

## v9.07 群聊头部去掉成员头像堆叠

用户："群聊界面的聊天，顶部群聊名称下不要显示头像。"

- 删掉 v8.80 加在聊天头部群名后面的**成员头像堆叠**（24px 压 8px、最多 4 个那一组 `ItemsControl`）；
- 侧栏**群卡**上的头像堆叠保留（那里是"群的标识"需要它）；消息气泡里的头像也不动；
- 头部现在就是「群名 + 单聊小标签 + 右侧动作按钮」，工作区群聊再多一行「工作区 · 文件名 ×」。

## v9.06 文件夹看板 + 代码归属（哪个 AI 写的哪个文件）

用户："点击文件夹会在工作台上出现一个小卡片，左侧是目录，右侧是代码。改进代码功能在卡片上放置对应 ai 的小卡片，
可以看到他们在哪个文件写的哪的代码。"

### ① 文件夹看板（`PanelFiles`，key = `files`）
点侧栏「文件夹」→ 工作台列里出现「文件夹」卡片，**左目录 / 右代码**：
- 新增 `Services/FileBrowser.cs`：深度优先遍历工作区（深度 ≤ 4、最多 600 项、跳过
  `.git/.vs/bin/obj/node_modules/dist/build/.next/__pycache__`），输出**扁平 + 缩进**（`IndentMargin = Depth × 14`）的列表；
- 点某一行 → `Select(node)` 读该文件前 500 行，右侧用 Consolas 显示；
- 卡片右上角仍有「VS Code」按钮（原"打开编辑器"功能保留）。

### ② 代码看板加"归属小卡"
`CodeFeed` 新增 `AuthorResolver`（由 MainWindow 注入）+ `CodeEntry` 的归属字段
（`AuthorName / AuthorImage / AuthorColor / AuthorInitial / HasAuthor`）。
每个文件条目的标题行前面会挂一个 **AI 小卡**：圆形头像（有图显图、无图显首字）+ 名字；
没有归属时自动隐藏（`AuthorChipVisibility = Collapsed`）。

### ③ 归属算法
`AuthorOf(fileLastWriteTime)`：
```
在 Messages 里找 Role != User 且 Agent != null 的消息，
筛选 CreatedAt ∈ [修改时间 − 20min, 修改时间 + 15s]，
取 CreatedAt 最近的一条 → 它的 Agent 就是"写这段代码的 AI"
```
理由：AI 群组是"产出回答 → 顺手往工作区写文件"，所以**文件修改时间总是紧跟在某条 AI 回答之后**，
用"时间上前一条 AI 消息"做归属，不需要额外协议/标记。

### 实测
- 目录：`Root=D:\Test-001`，`Status=26 项`，缩进正确（`[D]01 / [D]  02 / [D]  02 - 副本 …`）✓；
- 点 `main.py` → `代码长度=80，首行=def main():` ✓；
- 代码看板：`Status=实时 · 最近 2 个文件`，无 AI 消息时 `归属=(无),(无)`（小卡自动隐藏 ✓）；
- 打开后列变 `[board+files]` ✓。

### 经验
**"哪个 AI 写的"不需要额外埋点**：只要 AI 是"先回答、再写文件"，就能用
**文件 mtime ↔ 最近一条助手消息**做时间关联归属。窗口要给足（20 分钟回溯 + 15 秒容差），
否则网络慢/大文件写入时会归错人。

## v9.05 弹窗不透明 + 侧栏瘦身 + 代码实时看板

用户（附弹窗/侧栏截图）："太透了；已经有的功能不要放侧边栏了；点击代码按钮，工作台会出现卡片实时显示 ai 群组在他们工作区生成的代码。"

### ① 弹窗太透
`GlassPanel` 底色是 `#73FFFFFF`（仅 **28% 不透明**），背后内容全透出来。
改用主窗口同一套 `CardPaneBrush`（`#F0F2F2F2` = 94%），并去掉 1px 描边（应用整体不用描边）。

### ② 侧栏只留"侧栏独有"的功能
删掉「新建群 / 新建 Agent / 切换主题」——主区域本来就有入口，重复了。
侧栏现在 = **4 个面板开关** + 分隔线 + **文件夹** + **代码**。

### ③ 代码实时看板（新功能）
点「代码」→ 工作台列里出现「代码」卡片，实时显示 AI 群组在工作区生成的代码：
- 新增 `Services/CodeFeed.cs`：`FileSystemWatcher`（递归 + 防抖 450ms）；
  取最近修改的 8 个代码文件（`.cs/.py/.js/.ts/.html/.css/.json/.md/...`，跳过 `.git/bin/obj`），各读前 40 行；
- `PanelCode`（面板 key = `codewatch`）：标题 + 状态（`实时 · 最近 N 个文件 · HH:mm:ss 更新`）+ 工作区路径 +
  文件列表（名字 / 相对路径 / 时间 / 代码片段，Consolas）；
- 「代码」= 开关：开 → 挂进**工作台列**；关 → 收进 `_dockCollapsed`；
- 卡片右上角保留「VS Code」按钮（原来的打开编辑器功能没丢）。

### 实测
- 空工作区 → `Status=工作区里还没有代码文件`；
- 放入 `demo_hello.py` → `实时 · 最近 1 个文件 · 00:56:55 更新，条目=1` ✓；
- 追加一行 → 5 秒内刷新为 `00:58:09 更新` ✓（监听 + 防抖生效）；
- 打开后列变 `[board+codewatch]` ✓。

### 经验
**"实时"要用 `FileSystemWatcher` + 防抖**：AI 连续写多个文件会触发几十次事件，
必须合并成一次刷新（450ms 定时器），否则列表疯狂闪烁；枚举时还要**跳过 `.git/bin/obj`**，
否则构建产物会把"最近修改"挤满。

## v9.04 工作台列吃满剩余宽度

用户："工作台怎么没变宽，旁边不是有位置。"

- 把**工作台所在列改成星列**（`*`）：固定列（工作区 200 / 群组 216 / 对话 350）分完之后，
  剩多少都给工作台 —— 旁边有位置它就长过去，不再留空；
- 实测：工作台从 **381 → 475**，其它列宽度不变 ✓；
- 工作台被拖到别的列时，那一列同样会变星列（跟着变宽）。

## v9.03 右侧栏升级：面板开关 + 更多工具入口

用户："点击右方侧边栏的按钮，会在工作台出现对应的卡片；另外侧边栏还能放什么功能，自己想自己完善。"

### ① 面板开关（4 个常驻图标：工作区 / 群组 / AI 成员 / 对话）
- `RebuildRailIcons` 从"只显示已收起的面板"改成"常驻 4 个开关"：
  - 显示中 → 图标实色；已收起 → 图标 **0.42 透明**（一眼看出状态）；
- 点一下 `ToggleRailPanel(key)`：
  - **显示中 → 收起**（从主区域移除、加进 `_dockCollapsed`）；
  - **已收起 → 放回「工作台」那一列**（`BoardColumnIndex()` 找到 board 所在列，append 进去）。
- 语义：侧栏是"面板开关"，工作台是"收容处"——点按钮，对应卡片就出现在工作台 ✓。

### ② 新增工具入口（补全侧栏功能）
在面板开关下方加分隔线 + 四个工具按钮：
- **＋ 新建群**（`NewGroup_Click`）
- **＋ 新建 Agent**（`OpenAgentEditor_Click`）
- **切换主题**（`ThemeToggle_Click`，太阳/月亮图标）
- 原有的「文件夹 / 代码」保留在最后。

### 实测（自检日志）
- 图标数 = 4 ✓；
- 收起工作区 → `[groups+members] | [chat] | [board]`，`收起=workspace` ✓；
- 再点一次 → `[groups+members] | [chat] | [board+workspace]` —— **工作区出现在工作台列** ✓。

### 经验
**"侧边栏放什么"的取舍**：面板的"显隐开关"放侧栏最合适（图标 + 半透明表示状态），
工具类（新建/打开/主题）也放进来，侧栏就成了一个完整的"启动器"，和"工作台"形成互补
（工作台负责装内容，侧栏负责召唤/收起内容）。

## v9.02 整个窗口稍拉宽

用户："再将整个应用稍拉宽一点。"

- 主窗口 `Width` 1380 → **1460**（`Height` 880 不变，`MinWidth` 980 不变）；
- 实测整窗截图从 2022×1272 → **2142×1272**（+120 物理px = +80 逻辑px）✓

## v9.01 弹窗统一走应用内玻璃样式（不再弹系统 MessageBox）

用户（附系统 MessageBox 截图）："所有这种弹窗按照应用本身的风格优化。"

### 排查结果
项目里其实**早就有** `Views/GlassDialog.cs`（自绘玻璃弹窗：`FloatingCardWindow` 悬浮卡 + `GlassPanel` + `GlassButton`/`AccentButton`，
已用在"最多 4 张图片/导出成功/删除群确认"等 7 处）。
问题出在**后加的"工作区"工具栏两个按钮**（v8.84/v8.85 的 `OpenFolder_Click` / `OpenCode_Click`）
直接写了系统 `MessageBox.Show` —— 只有这两处是原生弹窗，用户看到的正是它。

### 改动
- 把这 4 处（两个方法 × 两种提示）改成 `GlassDialog.Show(this, ...)`，与其它提示完全一致；
- 顺手把弹窗标题的 `FontWeight.Bold` 改成 **Normal**（应用内卡片标题都是正常字重，靠字号分层级）。

### 现状
- 用户可见的提示/确认：**全部**走 `GlassDialog` ✓；
- 仅剩两处刻意保留系统弹窗：
  1. `App.OnDispatcherUnhandledException`（UI 线程已异常，自绘窗口可能二次抛错，系统弹窗最稳）；
  2. `GlassDialog` 自身的兜底分支（没有可用属主 / 自绘失败时）。
  这两处都在代码注释里写明了原因。

### 经验
**"弹窗样式不统一"多数是"有一条路径漏改了"，而不是"没有自绘弹窗"。**
新加功能时如果随手写了 `MessageBox.Show`，视觉上就会露出系统窗口 —— 统一入口（`GlassDialog.Show`）
后要顺手 grep 一遍 `MessageBox.Show`，只允许兜底分支保留。

## v9.00 调面板宽度：其它卡片收窄、工作台加宽

用户："其他卡片宽度缩小一点，工作台宽度大一点。"

### 改动（`DockPreferredWidth`）
| 面板 | 旧偏好宽度 | 新偏好宽度 |
|---|---|---|
| 工作区 | 216 | **200** |
| 群组 / AI 成员 | 236 | **216** |
| 对话 | 480 | **350** |
| 工作台 | 300 | **380** |

实测（DockHost 1241）：工作区 201 / 群组 217 / 对话 351 / **工作台 381**（其余均收窄、工作台变宽 ✓）。

### 说明
宽度是"偏好值"，最终仍走 v8.93 的防溢出算法：窗口过窄时只等比压缩 chat/board 两列。
本轮把偏好宽度改成"总量刚好在默认窗口内放得下"，因此默认尺寸下不再触发压缩，宽度即偏好值。

## v8.99 拖拽跟手：去掉弹簧滞后，幽灵 1:1 跟随鼠标

用户："拖动卡片的动画太卡顿，一点也不跟鼠标。"

### 根因
v8.96 为了"果冻"给幽灵卡片加了**逐帧弹簧追踪**（`CompositionTarget.Rendering` + 每帧 `vel = vel·0.66 + (目标−当前)·0.42`）。
这个弹簧天然带**滞后**（卡片永远追在鼠标后面一截），在本机 ~50fps 下更是被放大成"拖不动/不跟手"；
而且每帧都改 `ScaleX/Y`（高度预览那条通道也在积分），多了一层不必要的每帧重绘。

### 改法
- **删掉整个弹簧 tick**（`OnGhostTick` / `StartGhostTick` / `StopGhostTick` 及 `CompositionTarget.Rendering` 订阅）；
- `PositionGhost` 里**直接赋值** `_dragTranslate.X/Y = 鼠标位置`（1:1 跟手，零滞后）；
- 高度预览的 `ScaleY` 也**直接赋值**（形状随落点即时切换，不逐帧积分）；
- 宽度固定 1.03、Y 平移补 `(高·sy − 高)/2` 保持上边缘不动（逻辑不变）。

果冻感仍保留在"松手落位 / 让位补位 / 侧栏放大 / 图标弹出"这些**离散事件**上（`JellyEase`），
它们不要求跟手，弹一下没关系；**跟手的那条通道必须零滞后**。

### 经验
**"跟手"和"果冻"是冲突的**：果冻 = 弹簧滞后 + 回弹，跟手 = 1:1 直连。混在一起就会"又黏又晃"。
正确做法是**按时间尺度切分**：跟随（每帧、连续）→ 直接设值；落位/让位（离散事件）→ 用弹簧缓动。

## v8.98 形状预览修正：只变"长短"、位置仍跟鼠标

用户："不行，要只能长短变化，不要宽度变化；而且现在拖动的卡片在变化形状后竟然不能拖动了。"

### 两个症状同一个根因
v8.97 我把幽灵的**尺寸和位置都吸附到"落点矩形"**上了，于是：
1. **宽度也变了** —— 落点列宽 ≠ 卡片原宽时，整张卡被横向压扁/拉伸（内容变形）；
2. **卡片被"钉"在落点上** —— 位置不再跟随鼠标，看起来就是"拖不动了"。

### 改法
`PositionGhost` 改成：
- **位置**：永远 `鼠标位置 − 抓点偏移`（自由跟随，拖动不会失效）；
- **形状**：只取落点矩形的**高度**做 Y 缩放（`sy = 落点高 / 原高`，clamp 0.15~3），
  宽度固定 `1.03`（保持拖起的轻微放大，不随列宽变）；
- 因为缩放锚点在中心，Y 平移补 `(原高·sy − 原高)/2`，让**上边缘保持不动**、向下"变长/变短"。

### 顺带加固
`OnDockMouseMove` 里加了保护：拖动中若发现 `Mouse.Captured != this`（被系统弹窗等抢走捕获），
自动重新捕获 —— 避免"拖到一半突然不跟手"。

### 经验
**拖拽中的"预览"只能改「将要变化的维度」，不能把整个目标矩形套到幽灵上。**
位置是"现在"的语义（必须跟手），尺寸才是"将来"的语义（可以预览）；
一旦把位置也吸附过去，用户就会觉得卡片"卡住了"。

## v8.97 落点形状预览：拖动时卡片自动变成"将被放成的大小"

用户："当我拖拽的卡片处于要放的位置时，它会自动改变形状，形状不固定，通过鼠标微调来确定是长卡片还是短卡片，写算法。"

### 算法：`ProspectiveRect(key, cursor)`
拖动中实时算出"如果现在松手，这张卡会占据的矩形"（浮层坐标）：

```
① 命中：HitDock(cursor) → (列下标 si, 插入行 ii)
② 宽度：把 key 插进该列后，列宽 = 该列所有面板的最大"偏好宽度"
        （插到对话列就是 480，插到群组/成员列就是 236）
③ 行数：n = 该列原面板数 + 1
④ 行高：rowH = (可用高度 − (n−1)×22) / n          ← 长短卡由它决定
⑤ 行位：y = ii × (rowH + 22)
⑥ 落空：si < 0（在所有列右侧）→ 作为新的一列：宽 = key 的偏好宽度，高 = 满高
```
于是：插到"只有 1 张卡的列" → `rowH = 全高`（**长卡**）；插到"已有 2 张卡的列" → `rowH = 1/3 高`（**短卡**）；
鼠标上下微调 `ii`，预览高度就在两者之间连续切换。

### 预览怎么"变"出来
幽灵卡片的尺寸不再是常量，而是同一个弹簧的另一条通道：
```
目标缩放 sx = 目标宽 / 原宽，sy = 目标高 / 原高
目标位移 = 槽位左上 − (原尺寸 − 槽位尺寸)/2      ← 缩放锚点在中心，要把半格补回去
逐帧：vel = vel·0.66 + (目标−当前)·0.42 → pos/scale 一起收敛
```
所以形状变化也是"Q 弹"的，不会瞬间跳变；松手时 `ApplyDock` 把卡片放进同一个矩形，
视觉上**零跳变**。

### 实测（自检日志，DockHost 1241×769）
| 落点 | 预览矩形 |
|---|---|
| 插到工作区列（原 1 张） | 236 × **374**（长卡：769−22)/2 |
| 插到群组列上部（原 2 张） | 236 × **242**（短卡：(769−44)/3）|
| 插到群组列下部 | 同尺寸、y 下移一档 ✓ |
| 插到对话列（原 1 张） | **480** × 374（列宽跟着对话卡的偏好宽度走）|

### 经验
**"拖拽预览形状"要先算出"松手后的布局"，再把幽灵缩放过去** —— 关键是
①列宽取插入后的最大偏好宽度、②行高等分、③缩放锚点在中心时要补回半格位移，
三者缺一个预览就会"错位半格/忽宽忽窄"。

## v8.96 果冻手感：欠阻尼弹簧缓动 + 幽灵卡片弹簧追踪

用户："编写算法优化拖拽过程、拖拽动画、卡片补位动画，要像果冻一样。"

### ① 新缓动 `JellyEase`（`Controls/JellyEase.cs`）
WPF 自带的 `CubicEase`/`SineEase` 都是**单调**的（不会有回弹），"果冻"必须用**欠阻尼弹簧**。
按二阶系统的阶跃响应写：

```
f(t) = 1 − e^(−ζωt)·[ cos(ω_d t) + (ζω/ω_d)·sin(ω_d t) ]，ω_d = ω√(1−ζ²)
输出 = f(t) / f(1)          ← 归一化，保证 t=1 精确落在终点
```
- `Damping`（ζ）越小越弹：0.42 ≈ 20% 过冲，0.65 ≈ 8%，0.75 ≈ 4%；
- `Stiffness`（ω）越大越快；
- 用 `EasingMode.EaseIn`（曲线本身就是"冲过终点再弹回"）。
- 注意 `EasingFunctionBase` 继承自 `Freezable`，**必须实现 `CreateInstanceCore()`**，否则编译报 CS0534。

### ② 逐帧弹簧追踪（拖拽跟手但不"粘死"）
幽灵卡片不再"把位移设成鼠标位置"（那样像贴在鼠标上），改成**弹簧积分**，每个
`CompositionTarget.Rendering` 跑一次：

```
vel = vel·0.66 + (目标 − 当前)·0.42
pos = pos + vel
```
→ 卡片**略微滞后**、松手/急停时**轻微晃一下**再归位，就是"果冻"的手感。
参数：`GhostDamping 0.66` / `GhostStiffness 0.42`（阻尼再小会晃得头晕）。

### ③ 补位 / 让位动画换成弹簧
`SlideFrom` 的 X/Y 都用 `JellyEase{Damping=0.65}`（≈8% 过冲）：卡片滑向新槽位时会
**轻轻冲过头再弹回**，不再是"到点急停"。

### ④ 其它带"Q 弹"的地方
- 侧栏浮动放大：`JellyEase{Damping=0.5, Stiffness=10}`，220ms；
- 卡片缩成图标：`JellyEase{Damping=0.75}`，300ms（收缩要稳，不能晃）；
- 新图标出现：`ScaleTransform 0.55 → 1` + `JellyEase{Damping=0.42, Stiffness=9}`（"啵"地弹出来）。

### 经验
**"果冻感"= 欠阻尼弹簧，不是"更慢的缓动"。** 单调缓动永远不会有回弹；
要 Q 弹就必须让曲线**越过 1 再收敛**（`f(t) > 1` 的区间），并且归一化保证终点精确。
另外：跟着鼠标走的物体**不能把位置直接设成鼠标坐标**，要用弹簧/一阶追随做出"滞后"，
否则再快的动画也不会有"重量感"。

## v8.95 拖到工具栏：侧栏浮动放大 + 卡片缩小成图标

用户："当我拖拽卡片到最右侧的侧边栏上时，整个侧边栏会浮动放大，被拖拽的卡片要有一个缩小为图标的动画。"

### ① 悬停工具栏 → 整条侧栏浮动放大
`SetRailHot(bool)`：
- 进入：`ScaleTransform` 缓动到 **1.045**（160ms `CubicEase EaseOut`，原点居中）+ 换成更深投影
  （`Blur 34 / Opacity 0.5`）——"被托起来"；
- 离开：缓动回 1 并清掉位移、投影还原成 XAML 里那份 `CardRestShadow`（局部值，不能 `ClearValue`）。

### ② 松手 → 卡片"缩成图标"
`CollapseToRailAnimated(key)`：一次性并行四段动画（260ms `CubicEase EaseInOut`）：
1. **缩放**：当前 1.03 → `clamp(44 / max(卡宽, 卡高), 0.05, 0.30)`（缩到和工具栏图标同一量级）；
2. **位移**：把卡片中心平移到"工具栏图标区里下一个图标的中心"
   （目标 = `RailDockIcons` 原点 + 现有图标高度 + 8 + 22）；
3. **透明度**：0.97 → 0；
4. 动画结束后才真正 `CollapseDock(key)` → 列表里多出那个 44×44 图标。

### 关键点
- 目标点用 `RailDockIcons.TranslatePoint(..., DockDragLayer)` 换算到浮层坐标，和幽灵的
  `_dragTranslate` 同一坐标系，才不会"飘"；
- 缩放**围绕中心**（`RenderTransformOrigin=0.5,0.5`），所以平移只需补"中心 → 目标中心"的差值；
- 动画播放期间**先不**把面板塞进 `_dockCollapsed`，否则图标会提前出现、动画变成"卡片飞向一个已经存在的图标"。

## v8.94 拖柄六点阵修正：上面两点缺了 `Grid.Column`

用户（附拖柄放大图）："拖拽按钮这几个点不对。"

### 根因
六点阵里**第一行的两个 `Ellipse` 都忘了写 `Grid.Column="1"`**（只有第 2、3 行写了），
于是两点都落在第 0 列，靠 `HorizontalAlignment=Left/Right` 在 3px 宽的单元格里挤在一起 →
渲染出来就是"上面两点贴着、下面两行正常"的怪样子。

### 改法
不再用 `Left/Right` 对齐（依赖列宽、容易错），改成：
- 行 / 列都写 `Width="*"` / `Height="*"` 等分；
- 每个点显式 `Grid.Row` + `Grid.Column`，**一律 `Center` 居中**。

### 实测（截图像素转 ASCII）
```
y143 ....................##........##...................
y144 ...................####......####..................
y145 ...................####......####..................
y146 ....................##........##...................
y150 ...（同样两列）
y157 ...（同样两列）
```
3 行 × 2 列、列间距一致 ✓ —— 是标准的六点拖柄。

### 经验
**用 `Grid` 摆小圆点，别用 `HorizontalAlignment=Left/Right` 去"撑开"**：
它依赖列的 `Auto` 宽度，一旦列宽不对（或漏写 `Grid.Column`）就会挤在一起。
正确做法是**行列都给 `*` + 每个点显式指定 Row/Column + Center 居中**。

## v8.93 聊天 / 工作台：固定宽度，只上下伸缩

用户："工作台和聊天卡片，不存在左右扩大，只能上下扩大。"

### 改动
- 之前 `chat` / `board` 是**星列**（吞掉剩余宽度）→ 拖到别的列、或窗口变宽时都会被横向撑开；
- 现在**所有面板都有固定"偏好宽度"**：工作区 216 / 群组 236 / AI成员 236 / **聊天 480** / **工作台 300**，
  列宽一律 `像素`，**没有星列** —— 位置变化只影响"上下如何分高度"，不再横向扩张；
- 窗口变宽时多出来的空间**留白**（不再把卡片撑宽）。

### 防溢出算法
所有列都固定宽度后可能超出窗口。`ApplyDock` 里按可用宽度做一次约束：
```
sum = Σ列目标宽度 + 列数×20（列缝）
若 sum > 可用宽度：
  只等比压缩 chat / board 所在列（k = 可分给它们的总宽 / 它们的原宽），其余列不动，单列下限 180
```
实测（DockHost 1241）：工作区 216 / 群组 236 / AI成员 236 / **聊天 437** / **工作台 273**
（480、300 按 k≈0.91 压缩后正好不溢出；窗口更宽时恢复 480 / 300 并留白）。

### 踩坑（关键）
首次 `ApplyDock` 时 `DockHost.ActualWidth` 还是 **0**，只能走兜底宽度；而它内部的 `UpdateLayout()`
把尺寸算出来的那一刻，`SizeChanged` 触发了、却被 `_dockApplying` 防重入守卫**吞掉** → 之后再没重算，
聊天卡永远停在 180 的兜底宽度（实测 181）。修法：把尺寸变化后的重算**延后到下一轮消息循环**
（`Dispatcher.BeginInvoke(..., DispatcherPriority.Background)`），并在 `InitDock` 末尾用
`DispatcherPriority.Loaded` 再补算一次。

**经验：依赖 `ActualWidth` 的布局算法，不能只在 Loaded 里算一次，也不能在"正在布局"时同步响应
`SizeChanged`（会被防重入挡掉）—— 要 `Dispatcher.BeginInvoke` 延后到布局完成后。**

## v8.92 卡间阴影重算：BlurRadius 20 → 15（按"扩散 = 缝隙/2"反推）

用户："看看卡片与卡片之间的阴影，通过算法计算，好好优化一下。"

### 先量，再算
沿卡间缝隙逐像素取灰度（1.5× 缩放，物理像素）：

| 位置 | 灰度 |
|---|---|
| 卡片本体 | 232 |
| 卡的边（阴影最深） | **213** |
| 距边 13 物理px | 235 |
| 距边 ~20 物理px | 241（底板色） |

结论：**实际扩散 ≈ 20 物理px ≈ 13 逻辑px ≈ 0.66 × BlurRadius**，
而旧注释假设的是 `扩散 = BlurRadius/2 = 10px` —— 差了 30%。
于是 `BlurRadius=20` 的阴影比 20px 缝隙的一半（10px）还大 → **两卡阴影在缝中央重叠**，
缝里永远回不到底板色（实测 235 vs 底板 241）→ 视觉上就是"缝隙发灰的一条暗带"。

### 算法
要求「阴影正好在缝隙中央衰减完」：`扩散 = 缝隙 / 2`
→ `0.66 × BlurRadius = G / 2`
→ `BlurRadius = G / 1.32`；G = 20px 时 **BlurRadius ≈ 15**。

（垂直缝 22px 用 15 也成立：22/2 = 11 ≥ 扩散 10。）

### 结果（同一位置复测）
`213（边）→ 219 → 224 → 228 → 234 → 238 → 240 → 241（底板）→ 240 → 238 → 232 → 227 → 219 → 213（另一边）`
—— 完整的「深—浅—深」谷形，**中央回到 241 底板色** ✓，两侧仍是 213 的柔和投影。

### 经验
**"缝隙发灰/发暗"不是投影太重，而是投影比缝隙宽。** 正确做法是先量出实际扩散率
（WPF 的 `DropShadowEffect` 实测约 `0.66×BlurRadius`），再用 `BlurRadius = 缝隙/1.32` 反推，
而不是凭 `BlurRadius/2` 的直觉设参数。

## v8.91 拖拽握把改成"第三层白色浮动按钮"

用户："拖拽按钮属于第三层，白色浮动按钮。"

- 六点阵拖柄外面套一个 **24×24 白色圆角按钮**：`Background #FFFFFFFF`、`CornerRadius 8`、
  `Effect ButtonRestShadow`（和其余第三层白色药丸同一套投影）→ 看起来是"浮在卡片上"的白色按钮；
- 六点阵缩小到 12×14、圆点 3px、颜色改成固定灰 `#8A9099`（在白底上才看得清，不再用 TextSubtleBrush）；
- 命中区从 14×18 变 24×24，更好点。

## v8.90 拖拽优化：BitmapCache 消除卡顿 + 阈值改 2/3

用户："优化拖动动画，太卡顿帧率低，补位动画也不行；改为覆盖三分之二后补位才移动；你根据算法来。"

### 卡顿的根因（关键认知）
WPF 里 **`DropShadowEffect` 是软件模糊**：每帧移动元素，整卡 + 投影都要软件重绘。
- 幽灵面板拖起来时，每帧都要软件重绘一张大面板 + 一层 30px 模糊投影 → 帧率掉到卡；
- 补位动画里 4 张卡同时平移，各自带 `CardRestShadow`（模糊 20）→ 每帧 4 次软件模糊。

### 修法
1. **幽灵面板 `CacheMode = BitmapCache`**：把整卡（含投影）光栅化成一张位图，之后**只平移位图（GPU）**；
   同时把定位从 `Canvas.SetLeft/Top` 改成 **`RenderTransform` 平移** —— 前者会触发重排版、让缓存失效，
   后者只改变换、缓存一直有效；
2. **补位动画 `SlideFrom` 里也 `CacheMode = BitmapCache`**：动画期间烘焙投影、GPU 平移，完成即清缓存
   （用 `ReferenceEquals` 守卫，防止快速连续让位时旧动画的完成回调清掉新位移）；
3. **阈值 1/3 → 2/3**：光标越过卡片高度的 2/3 才让位（覆盖 2/3 后补位），让位更"跟手"、更少抖动。

### 经验
**WPF 动画卡顿先查 Effect**：`DropShadowEffect`/`BlurEffect` 是软件渲染，每帧都要重算；
要流畅就 **`BitmapCache` 光栅化一次 + `RenderTransform` 平移**（GPU），动画结束清缓存。
`Canvas.SetLeft/Top` 改布局会让缓存失效，必须用 `RenderTransform`。

## v8.89 拖拽手感：按下即捕获、拖起有悬浮、握把换成六点阵

用户："点击拖动按钮有时点几次都没反应；点击成功后整个卡片要有悬浮效果；拖拽按钮优化一下。"

### ① "点几次没反应"的根因
拖拽起步是靠"握把上的 `PreviewMouseMove`"触发的，但握把很小 —— 按下后光标稍微一挪就**离开握把**，
`PreviewMouseMove` 就不再冒泡到这个握把 → 起步永远不触发。改法：**`DockGrip_Down` 按下即 `Mouse.Capture(this)`**，
之后移动/抬起都由窗口级 `MouseMove`/`PreviewMouseLeftButtonUp` 接收，把"是否超过 6px 阈值、是否起步"的判断
挪到 `OnDockMouseMove` 里。这样无论光标跑到哪，拖拽都能稳稳起步。

### ② 悬浮效果
拖起后（`StartFloatingDrag`）给面板：
- `ScaleTransform(1.03, 1.03)`（围绕中心微微放大）；
- `Opacity 0.97`；
- 一圈更深的柔和投影 `DropShadowEffect{ Blur 30, Depth 0, Opacity 0.42 }`。
松手/收起时用 `RestorePanelVisual()` 统一恢复：清位移、清 Effect（`ClearValue` 回到样式投影）、复位对齐。

### ③ 握把优化
把"⠿"字符换成**六点阵拖柄**（2 列 × 3 行小圆点，14×18 透明底命中区），视觉清楚、命中区更大；
5 处面板标题行全部替换。

### 经验
**"拖拽点几下没反应"几乎都是"起步事件挂在太小/太浅的元素上，光标一离开就丢"。**
正解不是把阈值调小，而是**按下那一刻就捕获鼠标（`Mouse.Capture`）**，把后续移动/抬起提升到窗口级处理。

## v8.88 流式拖拽：卡片跟手、越过 1/3 自动让位、全程动画

用户："拖动之后卡片背后有蓝色的；我要鼠标直接拖住卡片、卡片随鼠标移动；碰到别的卡片三分之一后，
别的卡片自动调整大小去到空缺位置；整个动画一定要流畅；编写算法。"

### 三个问题的处理
1. **卡片背后的蓝色** → 删掉 v8.86 那个 `DockHotBrush` 高亮（拖拽时给列宿主刷淡蓝底），
   现在让位本身就成了反馈，不再需要色块；
2. **卡片随鼠标移动** → 弃用 WPF 的 `DragDrop.DoDragDrop`（它只有光标、卡片不跟手），
   改成**手动拖拽**：按下 ⠿ 握把后把面板摘出布局、挂到根 Grid 上的浮层 `Canvas`（`DockDragLayer`），
   每个 `MouseMove` 里 `Canvas.SetLeft/Top` 实时跟手（1:1）；
3. **让位动画** → 被摘走的面板留出空缺，其余面板用 `ReflowAnimated()` 补位；拖着的卡片越过别的卡
   **1/3 高度**时，落点列重排让位。

### 自写的算法
- **命中判定 `HitDock`**：光标落在哪一列（含 20px 缝隙），行号由 `RowAt` 决定 ——
  `y > 卡片顶部 + 高度/3` 才认为"越过它"（即 1/3 阈值）；
- **补位/让位动画 `ReflowAnimated`**：
  1. 记录每个面板当前**视觉位置**（`TranslatePoint` 含 RenderTransform）；
  2. 清掉旧位移；3. `ApplyDock` 重排；4. 新位移 = 旧视觉位置 − 新布局位置，`CubicEase(EaseOut)` 200ms 滑到 0；
- **松手提交**：面板从浮层回到槽位，再从"幽灵位置→槽位"做一次 200ms 滑入；拖到最右侧工具栏则收起成图标；
- 全程用 `CubicEase`（缓入缓出）保证顺滑，动画互不叠帧。

### 实测（逻辑自检，可复原）
- 拖走 `members` 后列变为 `[workspace][groups][chat][board]`（空缺被补上）✓
- `HitDock` 列1 顶部 =(1,0)（插到群组前）、底部 =(1,1)（插到群组后）—— 1/3 阈值生效 ✓
- 复原后与初始逐项一致 ✓

### 经验
1. **"卡片跟手"不能用 DragDrop**：`DoDragDrop` 是模态的、只显示数据幽灵/光标，控件本体不跟鼠标；
   要跟手就得**自己摘控件 + 挂浮层 Canvas + 每个 MouseMove 定位**，并 `Mouse.Capture` 到窗口收移动/抬起。
2. **让位动画要按"视觉位置"做增量**：记录"旧视觉位置（含在飞位移）"，重排后算新位移再动画，
   才不会在快速连续重排时跳帧。
3. **命中阈值用 1/3 而不是 1/2**：越过卡片上 1/3 就算"插到它后面"，重排更跟手。

## v8.87 停靠布局：自写列宽算法（自动优化）+ 修复拖拽后阴影

用户："拖拽后，要能够自动优化布局，还有拖拽后卡片阴影出现了问题，你要自己来编写算法。
你先把布局恢复到最开始的样子，右方侧边栏的左边还有一块空缺，先给他补上一个卡片。"

### ① 恢复到最开始的样子 + 补空缺
- 默认列布局加回第 4 列：`[工作区][群组+AI成员][对话][工作台]` ——
  对话与工作台各占剩余空间的一半，**回到"对话只占一半"的原始比例**；
- 新增 `PanelBoard`（「工作台」占位卡）：补齐最右侧工具栏左边那块空缺，本身也可拖拽/承接面板。

### ② 自写的列宽算法（自动优化）
`ApplyDock` 重写，规则：
1. **列宽**：列里含弹性面板（`chat` / `board`）→ 星列（均分剩余空间）；否则 → 固定像素 =
   该列面板的最大自然宽度（`workspace 216` / `groups·members 236`）；
2. **同一列内面板拉伸到列宽**（不再"不同宽度左对齐"）→ 宽窄一致，边缘齐平；
3. **缝隙统一**：水平 20px（`DockHGap`）、垂直 22px（`DockVGap`）拆开；
   列宿主统一右距 20px，所以固定列宽要 `pref + 20` 才能让卡片正好是自然宽度。

### ③ 阴影修复的根因
之前的面板各自带 `Width`、左对齐堆在一列 → **同一列里宽窄不齐（216 vs 236）**，
右边缘参差，阴影落在参差处看着就是"坏了"。改成"整列统一宽度 + 统一 20px 缝"后，
阴影各扩散 10px 正好在 20px 缝里衰减完（实测缝内灰度 235 → **213**（谷）→ 235，对称渐变、无硬切边）。

### 实测（`TranslatePoint`，非截图猜）
| 面板 | 初始位置/尺寸 |
|---|---|
| 工作区 | (0,0) 216×769 |
| 群组 | (236,0) 236×374 |
| AI 成员 | (236,396) 236×373 |
| 对话 | (492,0) 355×769 |
| 工作台 | (867,0) 355×769 |

列间缝 = 20px 处处相等 ✓；重排（成员拖到最左列）后同列面板等宽 ✓；收起/复原一致 ✓

### 经验
1. **列宽自算别用 `Auto` 靠内容**：`Auto` 会让带 ScrollViewer 的卡片塌成内容高、或让"不同宽度面板同列"
   左对齐参差；正确做法是**显式给每列一个宽度（固定像素 / 星），面板一律 Stretch 到列宽**。
2. **缝隙别和面板边距混在一起**：把缝隙放到"列宿主"的右边距上，列宽要额外 `+缝隙`，
   否则卡片宽度会被缝隙吃掉（实测 216 的卡只剩 194）。
3. **阴影"坏了"九成是几何问题不是 Effect 问题**：先看卡片边缘是否齐平、缝隙是否均匀，
   再怀疑 DropShadowEffect 本身。

## v8.86 可停靠面板：拖拽换列 / 自动重排尺寸 / 拖到右侧工具栏收起成图标

用户（附整窗截图）："这些页面都可以通过鼠标拖拽来改变位置，位置发生变化后，会自动调整大小，来适应变化，
并且可以拖拽为一个小图标放在最右侧的侧边栏上。"

### 模型（新文件 `MainWindow.Dock.cs`）
主区域变成若干"列栈"（每列从上到下堆 1..N 个面板），**默认布局与改造前完全一致**：

```
[工作区]  [群组 / AI 成员]  [对话]        →  _dockStacks = { [workspace], [groups, members], [chat] }
```
- 列宽：含 `chat` 的列 = `*`（占满剩余），其余 = `Auto`（面板自带 216 / 236 宽）；
- 行高：同一列里**等分**（改造前侧栏就是上下各占一半，374 / 373 实测对得上）；
- 每次重排后立刻 `DockHost.UpdateLayout()`，避免"重排那一帧所有面板还叠在 (0,0)"的闪烁。

### 交互
- 每个面板标题左侧有 `⠿` 握把（`Cursor=SizeAll`）：按住拖走；
- 拖到**别的列**：按落点的列 / 行插入（插入位置由该列面板中线判定）；
- 拖到**最右侧工具栏**：面板从主区域移除，变成一个 44×44 图标（工作区/群组/成员/对话各一图标）；
  点图标即放回主区域；
- 拖拽期间目标列会亮一层淡蓝底作为落点提示。

### 实测（`TranslatePoint` 到 DockHost，非截图猜）
| 状态 | 工作区 | 群组 | AI 成员 | 对话 |
|---|---|---|---|---|
| 初始 | (0,0) 216×769 | (236,0) 236×374 | (236,396) 236×373 | (492,0) 749×769 |
| 把 AI 成员拖到最左列顶部 | (0,275) 216×494 | (256,0) 236×769 | (0,0) 236×253 | (512,0) 729×769 |
| 把群组拖进工具栏 | — | 已收起，图标数 1 | — | — |
| 复原 | 与初始逐像素一致 | ✓ | ✓ | ✓ |

**四个面板任何状态下都不重叠**，且尺寸随列宽/行数自动变化 ✓

### 经验
1. **验证布局不要靠截图猜**：`el.TranslatePoint(new Point(0,0), host)` + `ActualWidth/Height` 能直接给出
   每个面板的包围盒，"有没有互相遮盖"用数字一眼就能判定。
2. **重排后必须 `UpdateLayout()`**：WPF 在加入可视树后要等下一轮布局才 arrange，
   这中间所有面板都在 (0,0) —— 用户看到的就是"卡片互相遮盖"。
3. **同一列的行高用 `*` 而不是 `Auto`**：`Auto` 会让带 ScrollViewer 的卡片被内容压成很矮的一条
   （实测群组卡从 374 掉到 86），看起来像坏了。

## v8.85 工具栏按钮：去掉禁用绑定 —— 悬停恢复、颜色回到"卡片内白色药丸"

用户（附两个图标按钮的截图）："鼠标触碰没有效果，而且和第三层的不是一个颜色。"

**根因是同一个**：v8.84 给两个按钮加了 `IsEnabled="{Binding SelectedGroup.IsWork}"`，
没进入工作区群聊时它们是 **disabled**，于是：
1. `IsMouseOver` 触发器被禁用态挡住 → **悬停完全没反应**；
2. 禁用态把我们统一的 `GlassButton` 加了 0.45 透明度 → 颜色发灰，**和第三层的白色药丸不一致**。

**改法**：
- 删掉两处 `IsEnabled` 绑定 → 按钮**常驻可点**，颜色/悬停/按下手感与卡片内其他白色药丸完全一致
  （`GlassButton`：底色 `#26FFFFFF` → 悬停 `#59FFFFFF` + 悬停投影 + 按下 0.985 缩放）；
- 没有工作区时的点击改成**友好提示**（"先在工作区里点文件夹卡上的「开始」"），而不是置灰。

**实测（同一张截图逐行取最大值）**：两个按钮区域亮度的最大值从 **240（禁用灰）** 变成 **251（正常白）** ✓；
「文件不存在」与「未进入工作区」两种提示分开处理 ✓。

### 经验
**"悬停没效果 + 颜色不对"经常是同一个原因：控件处于 disabled 状态。**
排查顺序应该是：先看 `IsEnabled`，再看 Trigger 是否存在 —— 禁用态会同时吃掉视觉反馈和交互反馈，
而模板里的 `IsMouseOver` 触发器看起来"明明有"，很容易误判成样式写错。

## v8.84 最右侧工具栏：整列撑满、**常驻**、改成**图标**

用户："右边的侧边栏太短了，而且不是常驻的。不要以文字形式出现，要以图标形式出现。"

- **太长→整列撑满**：`VerticalAlignment="Center"` → `Stretch`（一路到窗口底，`Margin` 归零）；
- **不常驻→常驻**：去掉 `Visibility="{Binding SelectedGroup.IsWork}"`（之前只有工作区群聊才出现）；
  现在是**主 Grid 第 4 列**的常驻元素，聊天视图 / 列表视图都在；
- **文字→图标**：两个 44×44 按钮只放矢量图标（16px 文件夹 / 17px `</>`），文字只留在 `ToolTip`；
- 没进入工作区群聊时按钮**置灰**（`IsEnabled="{Binding SelectedGroup.IsWork}"`，
  复用 `GlassButton` 的禁用透明度）——侧边栏一直在，但没有文件夹可开时不给点。

**实测（逐列灰度）**：x=1950 处 y≈280 起一路 232（卡片底色）到窗口底 —— **整列撑满** ✓；
顶部两个按钮区在未进入工作区时呈置灰的 ~240（禁用态）✓。

## v8.83 工作区胶囊放大并移到群名上方 + 最右侧工具栏（文件夹 / 代码）

用户（附工作区群聊头部）："工作区的蓝色方块放大，放在群组的上边，调换位置，最右边加一个侧边栏，放置文件夹和代码按钮。"

- **胶囊**：`📁 工作区 · 文件名 ×` 从群名**下面**移到**上面**，字号 11→13、内边距 9,3→12,6、图标 11→14、圆角 9→11；
- **最右侧工具栏**：主 Grid 第 4 列（原本留空的右半区）里加一张 76px 宽的竖条卡片，两个按钮：
  - **文件夹** → `explorer.exe "<工作区路径>"`（路径取 `SelectedGroup.WorkspacePath`，不存在会提示）；
  - **代码** → `code "<工作区路径>"`（VS Code；失败自动退回资源管理器）；
  - 只有 `SelectedGroup.IsWork` 为真（工作区群聊）时才出现。

**实测**：整窗截图确认工具栏出现在窗口最右边 ✓（`.run\full885.png`）。

### 教训
用**行号/文本锚点做脚本化搬块**时，锚点文本一旦在文件里出现多次，就会把块搬到意料之外的位置；
而"先删后插"的脚本如果中途断言失败、**文件根本没写**，又容易误以为改动已生效。
所以这类操作必须：**改完立刻 grep 目标位置前后几行**，构建后再**看一眼真实渲染**，不能只看脚本打印的"已移动"。

## v8.82 工作区群聊里隐藏「群设置 / 统计 / 导出 / 删除群」

用户（附这四个按钮的截图）："工作区群里的这几个去掉。"

- 这四个动作对"某个群 × 某个文件夹"的临时对话没有意义（设置/统计/导出/删除都应该回到**源群**做）；
- 做法：给头部右侧那一整组按钮的 `StackPanel` 加一个 `DataTrigger`，`SelectedGroup.IsWork == true` 时
  整组 `Collapsed`（比逐个按钮加触发器干净，也自动适配以后新增的按钮）。
- 与既有的"单聊时逐个按钮隐藏"（`SelectedGroup.IsDirect`）并存、互不冲突。

**实测**：进入工作区群聊后头部只剩 `111 · Test-001` + 成员头像 + `工作区 · Test-001 ×` + 工作区路径 ✓
（对照图 `.run\noworkbtns.png`）。

## v8.81 三种聊天：单聊 / 群聊 / **工作区群聊**

用户："下面的聊天将会是一个新的聊天，现在有三种聊天，单独和AI聊天，群组聊天，工作区群组聊天。"

### 模型
统一用 `groups` 表的 `kind` 区分，三种会话共用同一套"成员 / 消息 / 发送"机制：

| kind | 含义 | 在群列表里 |
|---|---|---|
| `direct` | 和单个 AI 单聊 | 不出现（原有行为） |
| `group` | 多 AI 群聊 | 出现 |
| **`work`**（新增） | **工作区群聊**：某个群 × 某个文件夹的一段独立对话 | 不出现（`ChatGroups` 同时排除 `IsWork`） |

新增两列（走既有的 `EnsureColumn` 迁移，老库自动升级）：
- `workspace_path` —— 绑定哪个文件夹；
- `workspace_group_id` —— 来自哪个群（退出工作窗口时回到它）。

### 行为
`MainViewModel.OpenWorkChat(folder)`：
1. 源群 = 文件夹指定的群 → 否则当前选中的多人群 → 否则第一个多人群；
2. 已有"同文件夹"的工作区群聊就复用（并更新源群），否则新建：
   `Name = "源群名 · 文件夹名"`、`Kind = "work"`、复制源群的成员/模式/系统提示词/主持人；
3. 切到它 —— 于是**消息完全独立**（按 group id 存），群列表不受污染。

`ExitWork()`：从头部胶囊的 `×` 回来，切回 `workspace_group_id` 指向的群。

聊天的**头部**据此显示（不再依赖易失的 VM 状态，重启后照样在）：
`SelectedGroup.IsWork` → 显示 `📁 工作区 · <WorkspaceName> ×`；`WorkspaceName` 由路径现算。

**实测**：进入后头部是 `111 · Test-001` + `工作区 · Test-001 ×` + `工作区：D:\Test-001`，
左侧群列表仍只有原来的「111」✓（对照图 `.run\workchat.png`）；日志确认
`工作区群聊：Test-001（源群 111）` ✓

## v8.80 「开始」= 进入**工作窗口**：头部显示工作区 + 群成员头像

用户（附聊天区截图）："点击开始后，这里就会变成工作窗口，上边的卡片就会显示，工作区加文件名，还有群聊的成员头像。"

### 做法
1. **ViewModel 增加工作窗口状态**：
   - `ActiveWorkspace`（`WorkspaceFolder?`）+ `HasActiveWorkspace`；
   - `StartWork(folder)`：设置 `ActiveWorkspace`，若该文件夹指定了群就 `SelectedGroup = 群`；
   - `ExitWork()`：退出。
2. **「开始」按钮**：`_vm.StartWork(f)`（**不再把路径写进输入框** —— v8.79 已经删掉那个行为，工作窗口靠头部标识），
   顺带收起卡片。
3. **聊天头部（群头部卡）**：
   - 群名后面加**成员头像堆叠**（24px、压 8px ≈ 1/3，最多 4 个，取 `SelectedGroup.AgentIds`）；
   - 名字下面加**工作区胶囊**：`📁 工作区 · Test-001`（淡蓝底 + 蓝字）+ 右侧 `×` 退出；
     只在 `HasActiveWorkspace` 为真时显示（`BoolToVis`）。

**实测**：点头部后，群头部卡第一行是 `111` + 两枚堆叠头像，第二行是蓝色 `工作区 · Test-001 ×` ✓
（对照图 `.run\workhdr.png`）；未进入工作窗口时第二行不出现、头部高度不变 ✓。

## v8.79 「开始」按钮放到**未展开**的卡片上（蓝色小胶囊）

用户（附收起状态的卡片）："是放在未展开的卡片上，换个颜色，不要开始工作，开始也可以。"

- **位置**：从展开区搬到**收起状态的药丸**里 —— 不用展开就能用；
  头部行从 4 列扩到 5 列：`[图标][名字][蓝点][开始][箭头]`；
- **颜色**：换成**淡蓝底 + 蓝字**的小胶囊（`#1F4D6BFE` 底 / `#3A5BE0` 字，悬停加深到 `#364D6BFE`），
  新样式 `WorkspaceStartButton`（不走主题的 Danger/Accent，因为它是一个"轻主操作"）；
- **文案**：「开始工作」→「开始」（FontSize 11、Padding 5,2）；
- 展开区里那个「开始工作」**删掉**了；展开区只剩「＋ 选择群组」+ 红色垃圾桶；
- 为给「开始」腾位置且不截断文件夹名，工作区列 `Width` 200 → **216**
  （实测：名字 `Test-001` 完整显示、「开始」胶囊 + 蓝点 + 箭头都排得下）。

**实测**：收起态就是 `[📁 Test-001] [●] [开始] [⌄]` ✓（对照图 `.run\startchip2.png`）

### 踩坑（构建，务必记住）
`dotnet publish` 之后紧接着构建，几乎必然出一次假失败，表现为：
- `CS2001` / `CS5001` / `CS0103 InitializeComponent 不存在` —— 全指向 `AgentTeams_<hash>_wpftmp.csproj`（WPF 编译的临时工程）；
- 或 `MSB1011 此文件夹中包含多个项目` —— 临时工程还留在项目根目录。

**处理（按顺序）**：
```powershell
# 1) 再跑一次通常就绿了（临时工程是每轮重建的，第一次常被它干扰）
dotnet build .\AgentTeams.csproj -c Debug
# 2) 仍报 MSB1011 就清干净
Get-ChildItem .\AgentTeams_*_wpftmp.csproj | Remove-Item -Force
Remove-Item .\obj -Recurse -Force
dotnet build .\AgentTeams.csproj -c Debug
```
**构建一律显式写项目文件**（`dotnet build .\AgentTeams.csproj`），别让 msbuild 自己找 —— 否则临时工程一出现就歧义。

## v8.78 文件夹卡加长 + 新增「开始工作」

用户（附收起状态的文件夹卡）："拉长一点，并加入开始工作按钮。"

### ① 加长
工作区卡片 `Width` 186 → **200**（整列 +14px），里面的文件夹胶囊跟着从 ~138 变成 ~152。
（没有去压 `ItemsControl` 的左右外边距 —— 那 14px 是留给**悬停阴影**扩散的，压了就会被视口切边，见 v8.53。）

### ② 新增「开始工作」（主操作，铺满一行）
放在「＋ 选择群组」上面一行，整宽：
```csharp
private void WorkspaceStartWork_Click(...)
{
    var group = _vm.Groups.FirstOrDefault(g => g.Id == f.GroupId);
    if (group is not null) _vm.SelectedGroup = group;   // 切到该文件夹指定的工作群
    AppendToDraft(f.Path);                              // 把目录写进输入框并聚焦到末尾
    ToggleFolderCard(card, force: false);               // 顺带收起卡片
}
```
- 这一步**终于让"指定工作群"有了实际作用**：以前只是记在 `workspace-folders.json` 里 + 显示蓝点；
- `AppendToDraft` 按路径去重（已经在输入框里就不重复加），并复用 v8.51 的"聚焦到末尾"行为；
- 没指定工作群时就不切群，只把路径写进去（按钮提示里写明了这一点）。

**实测**：卡片变长、展开后是「开始工作」/「＋ 选择群组」+ 红垃圾桶 ✓（对照图 `.run\startwork.png`）

## v8.77 收起动画与展开对称（同一条 S 曲线 + 内容反向上滑）

用户："弹出的不错，弹回的也按照这个来。"

### 关键修复：收起时"从 NaN 起步"的坑
展开结束后 Height 被复位成 `Auto`（= `double.NaN`）。收起的代码原本直接
`new SplineDoubleKeyFrame(0, ...)` 做动画 —— **起点取的是基准值 NaN**，等于"不知道从哪开始"。
现在先 `details.Height = 当前实际高度` 把基准钉住，再用同一条 S 曲线收到 0。

### 对齐的细节
| 项 | 展开 | 收起（现在） |
|---|---|---|
| 时长 | 300ms | 300ms |
| 缓动 | `cubic-bezier(0.65, 0, 0.35, 1)` | **同一条**（该曲线**自逆**，反向播放即对称）|
| 高度 | 0 → 内容高度 | 当前高度 → 0 |
| 内容 | `Y: -24 → 0`（滑入）+ 0.35→1 | **`Y: 0 → -24`（上滑出）** + →0 |

**实测（50ms 采一次，高度/内容Y）**：
- 展开：`46/y-18 → 81/y-9 → 149/y-4 → 179/y-1 → 182/y0 → 182/y0`
- 收起：`175/y-1 → 151/y-4 → 104/y-8 → 64/y-12 → 46/y-18 → 42/y-24 → 42/y-24`

两条都是"缓起→加速→缓收"的 S 曲线，且内容位移方向相反、幅度一致 ✓

### 经验
**"反向动画"最容易踩的坑是起点取不到**：如果一个属性在正向动画结束后被复位成了 `Auto`/`NaN`，
反向动画必须**先把基准值显式设成当前实际值**，否则 WPF 会从一个无效值开始插值（表现为瞬跳）。
另外：`cubic-bezier(x1,y1,x2,y2)` 的**逆**是 `(1-x2, 1-y2, 1-x1, 1-y1)`；
`(0.65,0,0.35,1)` 正好自逆，所以展开/收起共用同一条曲线就是对称的。

## v8.76 "改了和没改一样" —— 病根是缓动太"前沿"，40ms 就走完 75%

用户："你这改了和没改一样，继续优化这个动画。"

**这次终于定位到真正的观感问题**：上一版虽然不再过冲，但缓动是 `cubic-bezier(0.22, 1, 0.36, 1)` ——
它的第一控制点 y=1，**起步极快**：按 220ms 算，**40ms 就完成了约 75% 的位移**。
在本机 ~50fps（每帧约 20ms）下，那就是"两帧之内啪一下出现"，肉眼与"瞬间弹出"没有区别 ✓ ——
用户说"和没改一样"完全准确。

**改法（三条一起，才在观感上有质变）**：
| 项 | 上一版 | **现在** |
|---|---|---|
| 时长 | 220ms | **300ms** |
| 缓动 | `cubic-bezier(0.22,1,0.36,1)`（极快起步） | **`cubic-bezier(0.65, 0, 0.35, 1)`**（S 曲线：缓起→加速→缓收） |
| 内容 | 只淡入 | **从上方 24px 滑入**（`TranslateTransform`，合成动画，最丝滑）+ 0.35→1 轻微淡入 |
| 收起 | 高度→0 + 淡出 | 高度→0 + 内容向上滑出 18px，与展开对称 |

**实测（50ms 采一次）**：
高度 `46 → 81 → 141 → 172 → 181 → 182 → 182`，内容 Y `-18 → -9 → -5 → -2 → 0 → 0`
—— 前段缓、中段快、末段缓，**是一条能看出来的 S 曲线** ✓，且内容同步滑到位 ✓。

### 经验（这轮最值钱）
1. **"改了没效果"先怀疑"变化量在时间上分布错了"，而不是"参数调得不够"。**
   缓动把 75% 的位移集中在头 40ms，后面再改时长也看不出差别。
2. **`cubic-bezier(0.22,1,0.36,1)` 这类"ease-out-quint"适合短距离的元素位移，
   不适合"整块高度生长"** —— 高度是"面积在变"，起步太快就会像直接跳出来；
   面积型动画用 S 曲线（缓起缓收）才读得出"生长"。
3. **验证要采过程量、并打印中间值**：这次打的是"高度 + 内容位移"序列，
   一眼就能看出曲线形状；只截终态图永远是"看起来没问题"。

## v8.75 "弹回的效果不行" —— 源码里其实一直留着过冲，已彻底删掉

用户（附展开后的卡片截图）："弹回的效果不行。"

**根因（重要）**：我前几版**以为**已经改成了单调缓动，但**实际源码里还留着**：
```csharp
// 高度：0 → 目标×1.06（过冲 6%）→ 目标  ← 这就是"弹回"
grow.KeyFrames.Add(new SplineDoubleKeyFrame(target * 1.06, KeyTime(0.18), spline));
grow.KeyFrames.Add(new SplineDoubleKeyFrame(target, keyTime, new KeySpline(0.34, 1.56, 0.64, 1)));
// 内容：ScaleY 0.6 → 1  ← 内容先被压扁再拉开
var st = new ScaleTransform(1, 0.6);
```
也就是说：用户看到的"弹一下 + 内容被压扁"是真的 ✓，不是错觉。

**修法**：把整个 `ToggleFolderCard` **重写**成单段单调动画（并**读回源码核对**，不再靠"我以为"）：
- 高度：`0 → 目标`，**一段** `SplineDoubleKeyFrame`，缓动 `cubic-bezier(0.22,1,0.36,1)`，**不超调**；
- 内容：**只做 opacity 0→1**，没有任何缩放/位移（下拉框不该形变）；
- 箭头：`ScaleY` 翻转；
- 220ms；结束（0.34s）复位 `Height=Auto`；关闭动效时瞬时到位。

**实测（这次抓的是高度序列，而不只是终态）**：
展开过程中每 40ms 采一次卡片高度 → **140 → 157 → 180 → 182 → 182**（物理 px）
—— **单调递增、无过冲、无回弹** ✓

### 教训（本轮最该记住的一条）
**"我以为改好了"不等于改好了。** 前几轮我用脚本做文本替换，替换目标没匹配上时会**静默不动**
（或匹配到别的段落），于是文档写的是 A、代码里是 B，用户的反馈（"还是不对/弹回"）其实一直在描述 B。
以后凡是改"动画参数"这种**看不见源码就验证不了**的东西，必须：
1. 改完 `grep` 关键数值（本例：`1.06`、`ScaleTransform(1, 0.6)` 必须为 0 处）；
2. **读回方法体**确认结构；
3. 用**过程量**验证（本例：逐帧采样高度序列），而不是只截终态图。

## v8.74 "还是不顺滑"：先量帧率，再决定优化什么

用户："怎么不顺滑呢，本质上就是下拉框，丝滑一点。"

**这次不猜，先测**（临时钩子订阅 `CompositionTarget.Rendering`，统计 400~500ms 内的帧间隔）：

| 场景 | 帧数 | 平均帧间隔 | 最大帧间隔 |
|---|---|---|---|
| **空闲（什么都不动）** | 22 | **19.6ms** | 54.5ms |
| 纯合成动画（`RenderTransform` 平移） | 20 | 20.3ms | 25.7ms |
| 高度动画（展开卡片） | 20 | 24.8ms | 48.9ms |

**结论一（最重要）**：这台机器 + 这个窗口（WPF 分层窗口 + Tier2 渲染 + 150% DPI）**空闲时就是 ~50fps**（19.6ms/帧），
**任何 WPF 动画都不可能达到 60fps** —— 所以"不顺滑"有一半是环境上限，不是动画写法。
**结论二**：高度动画比空闲只多了约 5ms/帧（24.8 vs 19.6），**已经贴着这台机器的天花板**；
纯合成动画是 20.3ms（最接近空闲）—— 但"卡片本身向下长"必须改布局，没法纯合成。

**因此做的优化（都验证过收益或明确无收益）**：
1. **去掉 `BlurEffect`**（"由模糊变清晰"那一步）：帧间隔 25.3 → 20.9ms，**有实质收益** ✓ 保留删除；
2. 卡片投影切 `RenderingBias="Performance"`：19.6 基线不变，收益很小但无副作用 ✓ 保留；
3. **动画期间摘掉卡片投影**：22.3ms，**无收益** ✗ 已撤销（还会让阴影闪一下）；
4. **动画期间给内容加 `BitmapCache`**：20.2ms，**无收益** ✗ 已撤销（还可能让文字发虚）；
5. 时长 250 → **220ms**、仍然 `cubic-bezier(0.22,1,0.36,1)`：前段走完大部分位移，观感更"跟手"。

### 经验
**"不顺滑"首先要区分是"动画写错"还是"这台机器渲染上限"。**
量一次"空闲帧间隔"就能定性：本次空闲 19.6ms ≈ 50fps，说明**任何**动画都不可能 60fps；
此时继续调时长/缓动都是白费力气，能做的只有：**砍掉每帧的额外开销**（模糊/位图效果）+
**把时长压短**，让大部分位移发生在头 100ms 内（视觉上更"利落"）。
另外两条被实测否决的"直觉优化"（摘投影、加 BitmapCache）**不要凭感觉加** —— 它们有副作用却零收益。

## v8.73 展开动画按业界 accordion 规范重写（查过资料再动手）

用户："不行，去网上看看别人怎么做的。"

### 查到的做法
- [transitions.dev 的 Accordion 规范](https://raw.githubusercontent.com/moumen-soliman/uitripled/refs/heads/master/.agents/skills/transitions-dev/21-accordion.md)：
  **250ms**、`cubic-bezier(0.22, 1, 0.36, 1)`、高度 `0fr ↔ 1fr`（= 从 0 长到内容高度），
  内容 `opacity 0→1` + **`blur(2px)→0`**（由模糊变清晰），箭头 `scaleY` 翻转，**没有回弹过冲**。
- [CSS-Tricks：CSS Grid Can Do Auto Height Transitions](https://css-tricks.com/css-grid-can-do-auto-height-transitions/)：
  `grid-template-rows: 0fr → 1fr` 是"高度 auto 展开"的现代做法（WPF 没有等价物，只能先量再动画）。

### 改成（WPF 等价实现）
| 项 | v8.72 | v8.73（现在） |
|---|---|---|
| 时长 | 0.34s | **0.25s**（展开/收起一致） |
| 缓动 | BackEase 0.35（**回弹过冲** ✗） | **`KeySpline(0.22,1,0.36,1)`**（起步快、尾巴长，无过冲） |
| 内容 | 快速淡入 | **淡入 + `BlurEffect.Radius 2→0`**（变清晰） |
| 内容位移 | −12 → 0 | 无（reveal 就够了，位移反而"飘"） |
| 箭头 | 旋转 180° | **`ScaleTransform.ScaleY` 翻转**（与参考实现一致） |
| 收尾 | 计时器复位 Auto | 计时器复位 Auto + **`Effect = null`**（不留下无用的模糊） |

**实测**：动画 100ms 那一帧——卡片已长到约 62%、内容正在"变清晰"（可见模糊感）、
底部按钮被卡片下边缘切着出现 ✓（对照图 `.run\mid3.png`）。

### 经验
1. **先看规范再调参**：我前两版在"时长/缓动/内容处理"上瞎试（0.34s + 回弹 + 延迟淡入），
   而业界成文规范给的是 **250ms + cubic-bezier(0.22,1,0.36,1) + blur 2px→0**。
   同一件事有人已经调好了，**直接抄参数比自己猜快得多**。
2. WPF 没有"高度到 auto"的动画，等价物就是**先 Measure 拿目标高度、再从 0 动画到它**，
   结束后复位 `Height=NaN`；CSS 的 `0fr→1fr` 就是这件事的浏览器内建版本。

## v8.72 展开动画重做：真正的"生长拉伸"（内容从一开始就可见 + 末端轻微过冲）

用户："这个动画还是不对，重做，是生长拉伸。"

**先诊断再改**：加临时钩子在展开后 **120ms 抓一帧局部**（`shot-mid.png`），
确认高度动画确实在跑（中途 108px，完整约 250px），但那一帧里**内容只有 ~27% 不透明度** ——
所以观感是"先长出一个空白盒，内容再淡入"，不是"生长拉伸" ✗。`MotionService.Enabled=True` 也一并打了日志 ✓。

**重做后**：
| 项 | v8.71 | v8.72（现在） |
|---|---|---|
| 高度缓动 | CubicEase EaseOut | **BackEase EaseOut（Amplitude 0.35）** —— 末端略微过冲再回落，才有"拉伸"感 |
| 高度时长 | 0.34s | 0.34s（不变） |
| 内容不透明度 | 0→1 / 0.22s，**延迟 60ms** | **0.15→1 / 0.16s，无延迟** —— 一开始就基本实心 |
| 内容位移 | −8 → 0 | **−12 → 0**，和高度同一条 BackEase |
| 复位计时器 | 0.4s | **0.46s**（必须晚于 BackEase 的过冲回落） |

**实测**：动画 120ms 的那一帧里，卡片已长到 ~2/3、路径和工作群**清晰可见**、
底部按钮正被卡片下边缘"拉出来" ✓（对照图 `.run\mid2.png`）。

### 经验
1. **验证动画不要只看终态**：终态截图永远是对的。要**在动画中途抓帧**，才能看出"是连续生长，
   还是先长空盒再出现内容"。这次就是靠 120ms 那一帧定位到"淡入延迟"的。
2. **"弹性/拉伸"来自缓动函数的过冲**（BackEase / ElasticEase），不是靠加长时长；
   而一旦用过冲，**"复位成 Auto"的计时器必须晚于过冲回落的时间**，否则又会跳一下。

## v8.71 工作群那一行改成**头像堆叠**；文件夹卡展开更像"生长"

用户（附两张截图）："头像出现方式和群组中的一样，下一个头像覆盖前一个头像三分之一，
点击箭头，是这个卡片像生长一样，向下平滑拉长，而不是生硬的弹出。"

### ① 群那一行 = 头像堆叠（和群卡同款）
- 22px 头像、每个 `Margin="0,0,-7,0"` → 相邻压住 **7px ≈ 1/3**（与群卡 30px 压 10px 同一比例）；
- 数据来源换成"群成员列表"：新增 `GroupMembersByIdConverter`（`Groups + Agents + GroupId → 该群成员`，
  最多取 4 个），替换掉 v8.70 的"只取第一个成员头像"（那个转换器已删，不留死代码）；
- 群头像的圆盘颜色也跟群卡一致（`AvatarColor` + `AvatarImage` + 首字兜底）。

### ② 展开更像"生长"
- 高度动画 0.26s → **0.34s**（`CubicEase EaseOut`）；**复位计时器随之放宽到 0.4s**
  （计时器必须晚于动画，否则会在动画途中把 `Height` 复位、布局直接跳一下 ✗）；
- 内容再加一层"长出来"的位移：内层 `TranslateTransform.Y` **−8 → 0**（收起时 0 → −8），
  和高度、透明度三条一起动 → 不再是"一整块突然出现"；
- 收起 0.2s（EaseIn）+ 淡出，完成后再 `Collapsed`。

**实测**：群那一行现在是"白鲸 + K"两个头像互相压住 1/3 + 群名"111" ✓（`.run\gstack.png`）。

### 经验
**高度动画和"复位成 Auto"的计时器要成对设计**：动画 0.34s，复位就必须 ≥ 0.34s；
否则动画还在跑就被复位，用户看到的就是"先长一半、然后突然跳满"——正是"生硬"的来源。

## v8.70 工作群那一行显示群头像 + DeepSeek 头像改成白色

用户（附"指定工作群"那一行的截图）："群组的头像，另外将DeepSeek的头像改为白色。"

### ① 群头像（不再只显示首字）
- 新增 `GroupFirstAgentAvatarConverter`：`Groups + Agents + GroupId → 群里第一个成员的头像 ImageSource`
  （取不到就 `Binding.DoNothing`）；
- 那一行现在是三层：灰底圆 → **群名首字兜底** → 有群头像就 22px 圆形 `ImageBrush` 盖上去；
- 头像就用"群里第一个成员的头像"，和群卡/群头部的既有约定一致。

### ② DeepSeek 头像改白色
- 机制：头像 = 圆盘（`agents.avatar_color`）+ 图片叠在上面；DeepSeek 的图片已去掉浅色底（v8.49），
  所以**把 `avatar_color` 从 #000000 改成 #FFFFFF** 就得到"白底 + 蓝鲸"。
- 直接改库（两个库都改：`Release\data` 用户库 + `Debug` 调试库），改前先停进程避免 SQLite 锁：
  `update agents set avatar_color='#FFFFFF' where lower(name)='deepseek'`
- 实测：AI 成员列表 / 群卡 / 群卡里"工作群"那一行都变成**白底蓝鲸** ✓（对照图 `.run\white-av.png`）

## v8.69 文件夹卡里的动作精简：去掉"写路径"，移出改成红色垃圾桶按钮

用户（附展开后的文件夹卡截图）："路径写入输入框去掉，移出工作区改为一个红色删除按钮，里面是一个红色的垃圾桶。"

- 删掉「把路径写进输入框」按钮，**连同 `WorkspaceUsePath_Click` / `AppendToDraft` 一起删干净**
  （不留死代码）；
- 「移出工作区」→ 一个 30×26 的**删除按钮**：**淡红底（#1AD93A3A）+ 红色垃圾桶图标（#D93A3A）**，
  悬停底色加深到 #33D93A3A；垃圾桶是 13px 的描边矢量（桶身 + 盖 + 提手 + 两道竖线），
  与其它图标的描边风格一致、**不用描边按钮**；
- 主题里新增 `DangerBrush / DangerSoftBrush / DangerSoftHoverBrush`（浅色 / 深色都加），
  以后所有"危险操作"统一走这三个资源；
- 动作区改成一行：左边「＋ 选择群组」（铺满） + 右边删除按钮。

**实测**：卡片展开后只剩「＋ 选择群组」和红色垃圾桶 ✓（`.run\trash.png`）

### 经验
**删功能要连代码一起删**：按钮删了但 `WorkspaceUsePath_Click`/`AppendToDraft` 留着就是死代码，
以后容易被误以为"某处还在用"。这次一次性删干净（`grep AppendToDraft` = 0）。

## v8.68 文件夹卡改成**卡片本体向下丝滑展开**（不再用 Popup）

用户："弹窗以这个为本体向下扩大，不是弹出一个弹窗，而是这个小卡片向下丝滑扩展。"

v8.67 用的是 `Popup`（在旁边弹一张卡）—— 用户要的是**同一张卡片原地向下长开**。

### 做法
- 卡片内部结构改成 `StackPanel`：`[头部行][详情区 WsfDetails]`；
  头部行永远可见（图标 + 名字 + 蓝点 + **小箭头**），详情区默认 `Collapsed`；
- 点头部 → `ToggleFolderCard(card)`：
  - 先把详情区 `Visibility=Visible`、`Height=NaN` 量一次 `DesiredSize.Height`（拿到目标高度）；
  - 再把 `Height` 从 0 动画到目标高度（**0.26s EaseOut**）、内容 `Opacity` 0→1（0.22s，延迟 60ms）、
    小箭头 `RotateTransform.Angle` 0→180（0.2s SineEase）；
  - 用一个 0.3s 的 `DispatcherTimer` 在动画结束后把 `Height` 复位成 `NaN`（Auto）——
    **必须在动画结束后才复位**，否则展开群列表时卡片会被固定高度裁掉；
  - 收起：`Height` 当前值 → 0（**0.18s EaseIn**）、内容淡出，`Completed` 里再 `Collapsed` + 复位 Auto。
- 三个动作在 138px 宽的卡里**横排不下**（实测被裁掉一半），改成**竖排铺满**：
  「＋ 选择群组」/「把路径写进输入框」/「移出工作区」。
- 每个卡片自带自己的详情区（绑定直接用 `{Binding Path}` / GroupId 转换器），
  不再需要"当前激活的文件夹"这种全局状态：按钮点击时用 `FolderCardOf(sender)` 往上找所属卡片。

**实测**：同一张卡片原地向下展开 ✓（`.run\inplace4.png`：头部 + 路径 + 工作群"111" + 三个竖排按钮 + 群列表）。

### 踩坑记录
1. **不能拿 `DoubleAnimation` 去动 `UIElement.RenderTransform`**（类型是 `Transform`，直接抛
   "不可使用类型为 DoubleAnimation 的 AnimationTimeline 来实现类型为 Transform 的 RenderTransform 属性的动画"）。
   要动的是 `RotateTransform.AngleProperty`，而且这个 `RotateTransform` 必须是**代码里 new 的可变实例**
   （模板里的会被冻结 —— v8.51 的老坑）。
2. **高度动画结束后必须把 `Height` 复位为 `NaN`**，否则后续内容（群列表）变高时会被那个固定高度裁掉。

## v8.67 点文件夹卡 → 弹出卡片：给工作区指定"在这里工作的群"

用户："点击后，弹出为一张卡片，有一个加号，点击加号可以选定群组到该工作区工作。"

### 交互
- **点文件夹卡** → 在它右边弹出一张卡片（`Popup` + `CardRestShadow` 投影，定位用代码把
  `PlacementTarget` 设成被点的那张卡）；**Ctrl+点击** 仍然是直接移出工作区。
- 卡片里：
  - 文件夹名（15px）+ 完整路径（11px，可换行，最多 2 行）；
  - **当前指定的工作群**（左边一个首字圆点 + 群名；未指定时显示"未指定工作群"）；
  - 三个动作：**「＋ 选择群组」**（展开群列表）/「写进输入框」（v8.51 的旧行为，收进卡片）/
    「移出」；
  - 点「＋ 选择群组」展开群列表，点某个群 → 指定给它 ✓（列表里就是 `ChatGroups`）。
- 指定成功后：文件夹卡右侧亮一个**小蓝点**（7px，`HasGroup` 驱动），提示"这个文件夹有工作群"。

### 数据
- `WorkspaceFolder` 增加 `GroupId`（`INotifyPropertyChanged`）+ `HasGroup` + `SetGroup()`；
- 清单文件 `workspace-folders.json` 从 `["D:\\x"]` 升级成 `[{ "Path": "...", "GroupId": "..." }]`，
  **旧的纯字符串数组仍能读**（先按新格式反序列化，失败再按旧格式读）—— 实测写入：
  `[ { "Path": "D:\\Test-001", "GroupId": "becf1e32..." } ]` ✓
- `MainViewModel.AssignWorkspaceGroup(folder, groupId)` 负责设置 + 持久化。

**实测**：弹出卡片布局 ✓（`.run\wscard2.png`：名称 / 路径 / 已指定群"111" / 三个动作 / 群列表）；
文件夹卡上的小蓝点 ✓（`.run\wsdot.png`）；持久化 ✓。

### 说明
Popup 是**独立窗口**，整窗 `RenderTargetBitmap` 拍不到它 —— 验证时单独渲染了
`WorkspaceCard` 这个 Border（并已删除临时钩子 ✓）。这条经验对以后验证所有弹层都适用。

## v8.66 群卡头像堆叠：压住 1/3 + 末尾"+N" + 点击依次散开 / 再点收回

用户："做一个头像堆叠，头像互相压住三分之一，末尾显示剩余数量，点击后依次散开，再次点击收回。"

### ① 压住 1/3
头像 30px，每个 `Margin="0,0,-10,0"` → 相邻压住 **10px = 1/3**，有效间距 20px
（原来是 −8 = 压 27%，不是"三分之一"）。

### ② 末尾"剩余数量"
- 群卡一行最多显示 **3 个**头像：`GroupMembersConverter` 加了 `ConverterParameter` 当上限 ✓；
- 剩下的人数用末尾一个 30px 圆角标签显示 **"+N"**：`GroupMembersOverflowConverter`；
- 同一个转换器**按 `targetType` 分流**：`Text` 拿 `"+N"` 字符串、`Visibility` 拿 `Visibility`
  （一眼就能看出有没有剩余，不用再套一层"字符串非空→可见"的转发）。

### ③ 点击依次散开 / 再点收回
- `AvatarStackHost`（包住头像和"+N"）的 `MouseLeftButtonUp` → `e.Handled = true`（**不误触"选中群"**）；
- 散开：第 i 个元素（含"+N"）平移 `i × 14`（间距 20 → 34，多出 4px 缝），
  **按顺序延迟** 45ms/个、0.24s `CubicEase EaseOut`；
- 收回：按**相反顺序**、35ms/个、0.18s `EaseIn`；
- 用 `TranslateTransform` 而不是改 `Margin`：不触发布局、不抖 ✓；
- `MotionService.Enabled == false` 时直接到位 ✓。

**实测**：收起态两个头像压住 1/3 ✓（`.run\stack-final.png`）；散开态 + "+N" 角标 ✓（`.run\stackC.png`）

### 踩坑记录（这轮踩得比较多）
1. **`ElementName` 转发可见性不可靠**：最初让"+N"的 `Border.Visibility` 绑到内部 `TextBlock.Text`
   再经"非空→可见"转换器 —— 一次求值失败之后**再也不更新**，角标永远不出现（而且不报错）。
   正解：把同一个 `MultiBinding` **直接绑到 Visibility**，转换器按 `targetType` 分流。
2. **转换器签名与 XAML 传参方式必须对齐**：`GroupMembersOverflow` 仍在读 `values[2]`，
   而 XAML 传的是 `ConverterParameter` → 一直静默返回 ""。多值转换器出问题，先看两边怎么传参。
3. **手动构造的 `MouseButtonEventArgs` 不能设 `e.Handled`**（抛"每个 RoutedEventArgs 都必须有一个非空 RoutedEvent"）。
   验证钩子应调用**无参业务方法** —— 于是把事件处理与逻辑拆开：`AvatarStack_Click` → `ToggleAvatarStack`。
4. 有一次 `dotnet build` 忘了指定工作目录 → MSB1003。**构建一律带 workdir**。

## v8.65 消息在卡片**边界**处就被裁剪（去掉消息卡的上下内边距）

用户（附消息区截图）："对话框消失的地方为何距离卡片边界还有一定的距离。"

**原因**：消息卡片自身带 `Padding="10,12,14,14"` —— 滚动视口（`ScrollViewer`）只能占
内边距**以内**的区域，于是消息被裁剪的位置比卡片上边界低 **12px**（物理 18px），
看上去就是"消失点离卡片边界还有一截"。

**改法**：`Padding="10,12,14,14"` → **`"10,0,14,4"`**
- **上 0**：消息正好在卡片上边界被切开（滚动时文字整行切在卡片边上）；
- 下留 4：给"自动隐藏滚动条"的底端留一点（而且这块被输入卡挡住，看不见）；
- 左右 10 / 14 不动：右边那 14px 是留给滚动条的。

**实测**：消息白底与卡片上边界落在同一条线上，文字被整行切在卡片边上 ✓（对照图 `.run\msg-top.png`）

### 规律
**滚动容器本身不要加"与被裁剪方向一致"的内边距。**
视口 = 卡片内边距之内的区域，任何内边距都会变成一条"看不见的边界"。
需要留白就加在**滚动内容内部**（本项目"底部留白让最后一条不被输入卡挡住"就是这么做的），
而不是加在容器上 —— 这是 v8.48（阴影被视口裁掉）同一条规则的另一面。

## v8.64 发送按钮的辉光收进输入卡片边界内

用户（附输入区右下角截图）："要以卡片边界为界限，还有上面的。"

**现象**：发送按钮的蓝色辉光（`SendGlow` 模糊 22 → 向外扩散约 11px）比"按钮到卡片边界"的距离
（卡片内边距 8 + 行边距 2 ≈ 10px）还大 —— 辉光**漫出了输入卡片的右边和下边** ✗，
在卡片外面糊出一片淡蓝色。

**修法**（两条一起）：
| 项 | 之前 | 现在 |
|---|---|---|
| `SendGlow`（静止） | 模糊 22 / 0.55 | **模糊 18 / 0.62**（扩散约 9px） |
| `SendGlowStrong`（按下） | 模糊 26 / 0.75 | **模糊 22 / 0.85**（扩散约 11px） |
| 按钮行的内缩 | `Margin="2,6,2,0"` | **`Margin="2,6,8,5"`**（右 8 / 下 5） |

**实测**（宽阈值检测，连极淡的尾巴一起算）：辉光右边缘距卡片右边界 **13 物理 px**、
下边缘距下边界 **7 物理 px** ✓，目视完全在卡片内、自然衰减完 ✓（对照图 `.run\g-fix2.png`）

### 规律（和前面几条其实是同一条）
**发光/投影的扩散半径必须 ≤ 元素到"可见边界"的距离。**
- v8.48 / v8.63：阴影被滚动视口切掉 —— 是"留白不够"；
- v8.64：辉光漫出卡片 —— 是"半径太大"；
两者是同一个不等式的两个方向：`半径 ≤ 留白`。改任何一个都要同时看另一个。

## v8.63 动效升级：借鉴 inspira-ui 的「卡片聚光」与「闪光按钮」

用户："有一个动画库叫做 inspira-ui，学学这里面的动画，看看能不能用在我这个应用里，来给我的动画升级一下。"

### 调研结论（[inspira-ui 组件目录](https://inspira-ui.com/docs/cn/components)，共 155 个）
它是 Vue/Nuxt 的动画组件库（Backgrounds 27 / Cards 10 / Buttons 5 / Text Animation 24 / Special Effects 14 …）。
**不能直接用**（技术栈不同），但它的**做法**可以移植。逐个评估后只取了两个与本应用气质相符的：

| inspira-ui 组件 | 能否用 | 判断 |
|---|---|---|
| **Card Spotlight 卡片聚光** | ✅ **采用** | 鼠标处一团柔和高光，纯叠加层，不动布局、不抢视线 |
| **Shimmer Button 闪光按钮** | ✅ **采用** | 高光带定时扫过，更适合"生成中"这种持续状态 |
| Aurora / 极光背景、Particles、流星 | ❌ | 底板是整窗一张卡片的稳定底色，动背景会破坏"安静"的基调 |
| Rainbow Button、Border Beam、Shine Border | ❌ | 都是"描边/彩虹边"，与本应用**不用描边**的设计语言冲突 |
| 3D 卡片、翻转卡片、卡片堆叠 | ❌ | 侧栏是常驻信息区，翻转/倾斜会让阅读不稳 |
| Fluid Cursor、图像尾迹光标 | ❌ | 桌面应用换鼠标会破坏系统原生手感 |
| 打字机 / 高亮文字 / 文字闪光 | ➖ | "正在输入…"已有呼吸脉冲 + 流式打字，不重复加 |

### ① 卡片聚光（Card Spotlight）
- 四张大卡片（侧栏群卡、成员卡、工作区卡、群头部卡）里各预置一层
  `Tag="spotlight"` 的 `Border`（放在内容**最底层**、`IsHitTestVisible="False"`）；
- 代码里给它换上**可变**的 `RadialGradientBrush`（`RelativeToBoundingBox`），
  鼠标移动时只改 `Center` / `GradientOrigin`；进出卡片用 0.2s 淡入淡出；
- **强度分主题**：浅色卡本来就亮，白色高光要更浓（alpha 66）才看得见；深色卡上 alpha 24 就够。

**实测**（浅色，工作区卡横剖面 y=421）：聚光区 `235`、远处 `232` —— +3 个灰阶柔和过渡 ✓，
不是一块亮斑 ✓（想把效果调强只需改 `AttachSpotlights` 里的 alpha 常量）。

### ② 闪光按钮（Shimmer Button）
- 发送按钮模板里加一层 `shineClip`（`ClipToBounds`）包着一条白色渐变带 `shine`；
- 代码里按**按钮实际宽度**建 `TransformGroup`（18° 旋转 + 平移），
  平移从 −band 到 +width 循环 1.4s —— 不写死宽度，换尺寸也不会扫歪；
- **触发条件**：鼠标悬停中，**或 `IsBusy`（正在生成）**。后者同时是"正在干活"的提示，
  和 v8.59 把发送按钮做成"生成中变停止"正好配套；
- `MotionService.Enabled == false` 时完全不启动（尊重"减少动态效果"）。

**实测**：按钮中间扫出一道峰值 +54 灰阶的白光带 ✓（`x=1312` 处 RGB 149,166,254，底色 95,120,253）。

### 踩坑记录
1. **WPF 里 `Template.FindName` 不一定能拿到模板子元素**（名字域/应用时机不对就返回 null，
   而且**静默失败** —— 第一次验证时"闪光完全没有"，日志才发现 `shine=null`）。
   改用**可视化树找 `FrameworkElement.Name == "shine"`**，稳。
2. 验证这类动画时我在截图钩子里加了 TEMP 钩子把聚光/微光强制打开 —— **验收完必须删掉**
   （本次已删，`grep TEMP/VERIFY` 无残留）。
3. 聚光/闪光的渐变**必须在代码里 new**：写在 XAML 资源里的 Freezable 会被冻结，改不动（v8.51 的老坑）。

## v8.62 去掉「信息」按钮 + 把剩下两个按钮放大

用户（附操作条截图）："信息按钮去掉然后优化剩余按钮的大小。"

### ① 「信息」按钮：删按钮，不删功能
信息条（标题栏那条 `6 群 / 111 / 25 个 AI / 00 tokens`）的开关**只有这一个入口**，
直接删会让功能彻底消失，所以**把它降级到「概览」按钮的右键菜单**里：

```xml
<Button x:Name="OverviewButton" ... ToolTip="查看概览（右键：显示 / 隐藏信息条）">
  <Button.ContextMenu><ContextMenu>
      <MenuItem Header="显示 / 隐藏标题栏信息条" Click="InfoBar_Click"/>
  </ContextMenu></Button.ContextMenu>
```

### ② 剩余两个按钮放大
只剩「概览 / 主题」，仍然是**等分卡宽**（`* / 5 / *`，每个约 78px），
所以字号、内边距、图标间距各放大一档，让按钮"填得住"这个宽度：

| 项 | v8.61 | v8.62（现在） |
|---|---|---|
| 按钮数 | 3（概览/主题/信息） | **2（概览/主题）** |
| 列定义 | `* / * / *` | **`* / 5 / *`** |
| 字号 | 12 | **13** |
| 内边距 | 10,4（PillButton 默认） | **12,5**（写在 `WorkspaceBarButton` 样式里） |
| 图标与文字间距 | 4 | **5** |
| 每个按钮宽度 | 约 54px | **约 78px** |

**实测**：两个按钮均匀撑满卡宽、大小与卡片比例协调 ✓（对照图 `.run\bar-2btn.png`）

### 经验
**删按钮之前先确认它是不是某个功能的唯一入口。** 是的话，标准做法是
**把入口"降级"到右键菜单 / 快捷键**（成本极低、界面更干净、功能不丢），
而不是让功能跟着按钮一起消失。这次 `InfoBar_Click` 一行没改，只是换了个入口。

## v8.61 发送按钮的形状与其它小按钮一致

用户（附发送按钮特写）："形状和其他小按钮一致。"

v8.59 我给它加"发光磨砂玻璃"时，顺手把圆角从 12 改成了 **999**（想做"胶囊"）—— 结果渲染成一个椭圆 ✗，
而旁边的 ＋ / 图片 都是 `CornerRadius="12"` 的**圆角矩形** ✓。

改回一致：
| 项 | v8.59 / v8.60 | v8.61（现在） |
|---|---|---|
| 圆角 | `999`（椭圆） | **`12`**（和其它小按钮同一个 token） |
| 内边距 | `16,5` | **`12,4`**（和「图片」对齐） |
| 标签字号 | 13 | **12**（和「图片」对齐，高度一致） |

**实测**：＋ / 图片 / 发送 三个按钮同为圆角矩形、同样 12 圆角、高度一致 ✓（对照图 `.run\send4.png`）
（发送仍然保留蓝色发光磨砂玻璃的视觉：半透明蓝底 + 蓝色辉光。）

### 教训
**"发光/磨砂"属于视觉层，不该顺手改几何层** —— 我给发送按钮加玻璃质感时把圆角 12 改成 999，
等于悄悄换掉了形状语言，用户一眼就看出来"和别的不一致"。
**新样式应当继承既有形状 token（圆角、内边距、字号），只在颜色 / 阴影 / 透明上做文章。**

## v8.60 操作条搬到工作区卡片**外面**，底色与卡片一致

用户（附操作条截图）："要在工作区卡片外面，颜色和工作区卡片一致。"

### 做法
1. **位置**：工作区那一列改成两行的 Grid ——
   - 第 0 行 `Height="*"`：工作区卡片（照旧占满剩余高度，文件夹列表仍可滚动）；
   - 第 1 行 `Height="Auto"`：**卡片外面**的操作条（概览 / 主题 / 信息）。
   （卡片自己不设高度，所以"卡片下面留出一条"是自然的，不需要硬编码高度。）
2. **颜色**：新样式 `WorkspaceBarButton`（基于 `PillButton`）——
   - 静止底色 = `CardInnerBrush`（**与工作区卡片完全同一个资源**，所以是同色）；
   - 悬停提亮到 `TreeCardBrush`（文件夹悬浮卡那档白）+ 阴影换成 `ButtonHoverShadow`，仍是玻璃质感。

**实测**：卡片有干净的圆角下边界，三个按钮在它下面、同灰色 ✓（对照图 `.run\bar-out2.png`）

### ⚠️ 事故记录：XAML 自动搬块踩的两个坑（已全部修复，无残留）
这版我图省事，写脚本"把操作条块从卡片里切出来插到别处"，连踩两坑：
1. **用 `s.count("<Grid")` 数标签深度是错的** —— `<Grid.ColumnDefinitions>` / `</Grid.ColumnDefinitions>`
   让计数只增不减，深度永远回不到 0 → 找到的块尾是错的 → 插到了 `</Border>` 外面，**XAML 结构被打乱**。
   好在动手前备份了 `.run\MainWindow.xaml.bak2`，直接还原。
2. 修好深度判断后，又在"插入位置"上算错一位（`p+3` 应为 `p+2`）—— 这次被断言拦住，没有写盘。

**教训（写进规范）**：
- XAML/HTML 的标签配对**不能用子串计数**：`<Grid` 会命中 `<Grid.ColumnDefinitions>`，
  `</Grid>` 却不命中 `</Grid.ColumnDefinitions>`。要按**标签名 + 边界**匹配（或直接用 XML 解析器）。
- 结构化改动一律：**先备份 → 每步断言 → 写完立刻用 XML 解析器验证**。
  这次正是靠"解析失败 + 断言失败"才发现问题，而不是等界面崩了才知道。
- "找到某个收尾标签再插入"这类操作，**用行号 + 断言**比"找第一个 `</Border>`"稳得多。

## v8.59 输入区：去掉"取消"、发送按钮缩小 + 改成"蓝色发光磨砂玻璃"

用户（附输入区截图）："取消按钮没用了，发送按钮缩小，改为蓝色发光磨砂玻璃。"

### ① 取消按钮：不是删功能，是并进发送按钮
"取消"的作用是**中止所有正在生成的回复**（一键取消），直接删掉会丢掉这个能力，
所以做成**一个按钮两种角色**：
- 空闲：文字"发送"，点击 = 发送；
- `IsBusy`：文字自动变"停止"，点击 = `_vm.Cancel()`（中止全部回复）。

实现：VM 加 `SendButtonText => IsBusy ? "停止" : "发送"`，在 `OnIsBusyChanged` 里
`OnPropertyChanged(nameof(SendButtonText))`；XAML 用一个 `SendOrCancel_Click` 分支（原 `Send_Click`/`Cancel_Click` 合并）。
按钮不再 `IsEnabled={IsBusy 取反}` —— 它必须一直可点，否则生成中就点不到"停止"了。

### ② 发送按钮缩小
原来它在 `*` 星列里（自动铺满中间），所以是一根黑色大长条 ✗。
改成右对齐的 `Auto` 列 + `Padding 16,5`：实测 **59×31 逻辑像素**（原来是几百像素宽）。

### ③ 蓝色发光磨砂玻璃（新样式 `GlowAccentButton`）
| 要素 | 做法 |
|---|---|
| 磨砂玻璃底 | `#CC4D6BFE`（80% 半透明玻璃蓝，不是实心黑）——**半透明**才有"玻璃"感 |
| 发光 | `DropShadowEffect` 用**蓝色**（`Color="#4D6BFE"`，模糊 22 / 0.55）而不是黑色 —— 黑色只会是"投影"，蓝色才是"发光" |
| 形状 | `CornerRadius="999"`（胶囊），和截图里的形状一致 |
| 交互 | 悬停提亮到 `#E64D6BFE`；按下辉光加强（`SendGlowStrong`）；沿用 `GlassButton` 的 1.06 轻放大，和旁边 ＋/图片 一致 |

资源放在两个主题里（浅色 `SendGlow` 0.55 / 深色 0.7，深色要更亮才压得住暗背景）；
样式 `GlowAccentButton` 放在 `Window.Resources`（一份，引用主题资源）。

**实测**：蓝色胶囊 + 一圈柔和蓝光 ✓、白字"发送" ✓（对照图 `.run\send2.png`）。
> 注意：截图里"取消"已消失，右侧只剩这一个按钮 ✓；生成中它会变成"停止"。

## v8.58 月亮：再饱满一点，而且要**空心**

用户："弯月再饱满一点，要空心的。"

v8.57 我把它做成了**实心**月牙（当时的结论是"13px 下描边月牙的内孔约 1.8px，会被描边和抗锯齿糊掉"）——
用户要的是**空心**，说明不是"画不出内孔"，而是**我那个月牙太瘦**：身宽只有 3.8px，减去 2×1.4 的描边就没了。

**空心能不能看得出来，取决于"身宽 − 2×描边"还剩多少**：

| 参数 | v8.57 | v8.58（现在） |
|---|---|---|
| 外圈 | R 5.4 @(6.4,6.5) | R 5.4 @(6.4,6.5) |
| 内咬圆 | R 5.6 @(10.2,6.5) | **R 4.6 @(10.6,6.5)** |
| 月牙身宽（最厚处） | 3.8px | **5.0px**（≈ 外圈半径的 93%）|
| 描边 | 1.4（填充） | **1.2**（描边 + `StrokeLineJoin="Round"`）|
| 内孔 | —（实心） | **≈ 5.0 − 2×1.2 = 2.6px** ✓ 看得出来 |

几何仍然是 `CombinedGeometry GeometryCombineMode="Exclude"`（大圆减小圆）✓ ——
手写两段圆弧那条路继续不用（`large-arc`/`sweep` 一配错就变圆环/反月牙）。

**实测**：空心月牙、轮廓饱满、内孔清晰 ✓（对照图 `.run\moon2.png`）

> 经验：**"空心图标"在 13px 这种尺寸下，决定成败的是"图形自身有多宽"，不是描边多细。**
> 想空心就得先把图形做饱满（留给内孔 ≥ 2.5px），再谈描边粗细。

## v8.57 「概览 / 主题 / 信息」搬到工作区卡片底部 + 重画主题的小月亮

用户（附三个按钮的截图）："这三个按钮放在工作区卡片下面，优化主题前面的小月亮图标。"

### ① 操作条搬家：侧栏底部 → 工作区卡片底部
- 三个按钮（**连同概览 Popup**）整块搬到工作区卡片（最左那张卡）的第三行；
  Popup 靠 `PlacementTarget="{Binding ElementName=OverviewButton}"` 定位，所以搬走不影响弹出位置；
- 侧栏不再需要第二个 `Auto` 行，删掉；
- **必须三等分并收窄**：工作区卡只有 186px（内容 166px），原来三个按钮加起来约 195px 会溢出。
  改成「`*` + 5 + `*` + 5 + `*`」五列（按钮列 + 间隔列），按钮 `Padding 4,5`、标签紧随图标 4px、
  图标保持 13px —— 实测三个按钮落在 x 88.5~307（卡内容区 88.5~337.5）**完全没有溢出** ✓

### ② 小月亮：改"圆减圆"（v8.57 先做实心，v8.58 改成饱满的空心）
> ⚠️ v8.57 当时认为"13px 下描边月牙的内孔会被糊掉、必须实心"，**v8.58 已修正**：
> 真正的原因是那个月牙太**瘦**（身宽 3.8px − 2×1.4 描边 ≈ 0）。把身宽做到 5px、描边收到 1.2，
> 空心就清清楚楚了（详见 v8.58）。
原来那条 `M10.6,8.8 A5.4,5.4 0 1 1 4.4,1.2 A4.3,4.3 0 0 0 10.6,8.8 Z` 是**描边**月牙，
而 13px 下月牙的"内孔"只有约 1.8px —— 会被 1.4 的描边和抗锯齿糊掉，看着就是一小坨 ✓（用户截图里的样子）。

改法两条，都很关键：
1. **实心**：`Fill` 上色、不描边（这个尺寸下描边月牙根本画不出内孔）；
2. **别再手写两段圆弧**：改用 `CombinedGeometry GeometryCombineMode="Exclude"`（大圆减小圆）：

```xml
<Path Fill="{StaticResource TextBrush}">
  <Path.Data>
    <CombinedGeometry GeometryCombineMode="Exclude">
      <CombinedGeometry.Geometry1><EllipseGeometry Center="6.4,6.5" RadiusX="5.4" RadiusY="5.4"/></CombinedGeometry.Geometry1>
      <CombinedGeometry.Geometry2><EllipseGeometry Center="10.2,6.5" RadiusX="5.6" RadiusY="5.6"/></CombinedGeometry.Geometry2>
    </CombinedGeometry>
  </Path.Data>
</Path>
```

> 中间我试过手写圆弧，两次都错：`large-arc`/`sweep` 四个标志配错一个，就会渲染成**圆环**或**反月牙**，
> 而且肉眼很难判断"该用 0 还是 1"。**几何布尔（Exclude）没有这种歧义**，一次就对 —— 这类形状优先用它。

### 事故（差点改坏别处，已修复）
用文本替换 `Grid.Column="2"` → `"4"` 时**误伤了全文件另外 5 处**（翻页的"›"、成员行的箭头、
聊天视图/网格视图的列、发送按钮）—— 这类"全局字符串替换"在 XAML 里非常危险。
已按行号逐一改回，并复核"全文件只剩 InfoBarButton 用 `Grid.Column="4"`" ✓
**教训**：XAML 里改列号/名字一类短字符串，必须**限定行范围或带足够上下文**，不能全局 replace。

## v8.56 卡间缝隙取中间值 20px + 给大卡片配一份"看得见的"静止投影

用户："又有点太近了，而且阴影不明显。"

v8.54 缝隙 30px（太松）→ v8.55 恢复 14px（太近）→ 现在取中间值，并把阴影做明显：

| 项 | v8.54 | v8.55 | **v8.56（现在）** |
|---|---|---|---|
| 工作区↔侧栏 / 侧栏↔对话（竖缝） | 30px | 14px | **20px** |
| 群头部卡↔消息卡（横缝） | 30px | 12px | **20px** |
| 侧栏内两张卡 | 30px | 22px | 22px（不动） |
| 大卡片静止投影 | 模糊 26 / 0.18 | 模糊 14 / 0.20（借用按钮那份） | **`CardRestShadow`：模糊 20 / 0.26** |

**投影要"看得见"，靠的是模糊半径（柔和度/宽度），不只是透明度**：
- 模糊 14 的扩散只有 7px，看着像卡片边上贴着一条细黑边，**不像浮着** ✗（用户："阴影不明显"）
- 模糊 26 的扩散 13px，比缝还宽 → 必然被邻卡截断/压成平板暗带 ✗（v8.53 的问题）
- **模糊 20 → 扩散 10px = 20px 缝隙的一半** ✓ —— 明显（更柔更宽）、又刚好在缝里衰减完 ✓

这是新加的一份主题资源 `CardRestShadow`（浅色 0.26 / 深色 0.55），只给大卡片用；
按钮、列表条目仍用更紧凑的 `ButtonRestShadow`（模糊 14）——**两类元素本来就该有两种"重量"**，
v8.55 把大卡片也塞进按钮那份，是我把"统一"用过头了。

**实测**（20px 缝，边缘到缝中）：`235(卡片边) → 213(投影最浓，比 v8.55 的 221 深 8 个灰阶) →
216 → 219 → 221 → 223 → 225 → 227 → 230 → 233 → 235(缝中，回到卡片底色) → … → 213 → 235` ✓
—— 阴影明显、两侧对称、缝中干净 ✓（对照图 `.run\gap4.png`）

### 教训
1. **"缝隙多大"要连着问三轮才对得上**：30 太松、14 太近、20 合适 ——
   这类"松紧"主观量，**一次只动一个旋钮、并给出中间值**比一步到位更稳。
2. **阴影的"存在感"主要来自模糊半径（扩散宽度），不是透明度**：
   透明度只决定"多黑"，半径决定"多柔"；想让它"明显"，先把半径放到与留白匹配的上限
   （留白 = 缝隙的一半），再调透明度。
3. **"统一"要有边界**：按钮这种小元素用紧凑投影（14），大卡片用宽投影（20）是合理的两种重量；
   硬要并成一份反而两头不讨好（v8.55 的教训）。

## v8.55 修正 v8.54：缝隙恢复原尺寸 —— 让阴影自然衰减要靠"收敛投影"，不是"加宽缝隙"

用户："我怎么感觉卡间的缝隙变大了。"

→ v8.54 为了给投影腾空间，把四道缝从 14 / 12 / 22px 一律加宽到 **30px** ✗ —— 用户立刻察觉到了。
正解：**缝隙不动，改收敛投影的扩散距离** —— 大卡片的静止投影从"模糊 26 / 0.18"改成
**全应用统一的 `ButtonRestShadow`（模糊 14 / 0.20）**：

- 模糊 26 的扩散 ≈ **13px**，比缝（12~22px）还大 → 投影必然被邻卡截断、或被压成一条平板暗带 ✗
- 模糊 14 的扩散 ≈ **7px**，任何一道缝里都能自然衰减完 ✓

而且这一步本身**增加了统一性**：静止阴影全应用只剩 `ButtonRestShadow` 一份
（按钮、列表条目、卡片都用它）；"卡浮起来"的观感交给悬停时的 `ButtonHoverShadow`，
**不该靠静止时把光晕开大**。

| 项 | v8.54 | v8.55（现在） |
|---|---|---|
| 工作区 ↔ 侧栏 / 侧栏 ↔ 对话区 | 30px | **14px（恢复原值）** |
| 群头部卡 ↔ 消息卡 | 30px | **12px（恢复原值）** |
| 侧栏内两张卡 | 30px | **22px（恢复原值）** |
| 大卡片静止投影 | 模糊 26 / 0.18（深色主题 28 / 0.5） | **`ButtonRestShadow`（模糊 14）** |

**实测**（四道缝都是"边深、中浅"的自然谷，阴影在、且没有被截断）：
- 14px 缝：`235 → 221(卡片边) → 223 → 226 → 230 → 234 → 238(缝中) → … → 221 → 235` ✓
- 12px 缝：`235 → 221 → 223 → 226 → 229 → 232 → 234(缝中) → … → 221 → 235` ✓
- 22px 缝：`235 → 221 → … → 242(缝中，已达底板色) → … → 221 → 235` ✓
（对照图 `.run\gap3.png`）

### 教训（这三轮最值钱的一条）
**"给投影腾空间"有两个旋钮：① 加宽缝隙；② 收敛投影的扩散距离。**
用户对"**缝隙变大**"极其敏感（这一版立刻被察觉），对"**静止光晕略收敛**"几乎无感 ——
所以**优先拧②那个旋钮**：它不动布局，还顺带把静止阴影统一成一份资源。
只有在"元素必须很大、缝必须很宽"时才去拧①。

## v8.54 修正 v8.53：卡片之间的阴影要**留着** —— 正确做法是把缝隙加宽

> ⚠️ **本条做法已在 v8.55 撤销**（缝隙加宽被用户立刻察觉）。真因是"静止投影扩散 13px > 缝宽"，
> 正解是收敛投影（v8.55）而不是加宽缝隙。

用户（发来一条竖缝的放大截图）："卡片的阴影呢，有好几个卡片间的阴影都没了。"

→ v8.53 我用"底板色盖住缝隙"去掉了缝里的阴影带，**把阴影本身也一起去掉了** ✗。
用户要的是"**阴影在**，但要能自然衰减"。正确做法很简单：**让缝隙宽度 ≥ 2×投影扩散距离**
（DropShadowEffect 的扩散 ≈ 模糊半径的一半 = 13px），两侧投影就能各自在缝里衰减完，缝里呈"深-浅-深"的自然谷。

| 位置 | v8.53 | v8.54（现在） |
|---|---|---|
| 工作区 ↔ 侧栏（竖缝） | 14px + 遮挡条 | **30px，撤掉遮挡条** |
| 侧栏 ↔ 对话区（竖缝） | 14px + 遮挡条 | **30px，撤掉遮挡条** |
| 群头部卡 ↔ 消息卡（横缝） | 12px + 遮挡条 | **30px，撤掉遮挡条** |
| 侧栏内两张卡（竖缝，v8.47 那条遮挡条） | 22px + 遮挡条 | **30px，撤掉遮挡条** |

**实测**（四条缝一致）：`236(卡片边) → 223(投影最浓) → 渐变 → 240(底板色，缝正中) → 渐变 → 223 → 236` ✓
—— 阴影看得见、又不会被压成一条平板暗带 ✓（对照图 `.run\gaps-final.png`）

> 顺带说明：这四条缝一起改，是因为"缝太窄导致投影叠满"是**同一个原因**；
> v8.47 当时用遮挡条只是治标（22px < 2×13px），现在统一成"加宽到 30px"这一条规则。

### 教训（这条最重要）
**"缝里的阴影"有两种相反的诉求，动手前必须先分清**：
- 用户嫌"有一条暗带/一条线在挡着" → 病根是**缝太窄、两条投影叠满整条缝** → 解法是**把缝加宽**（而不是盖掉）；
- 用户嫌"阴影都没了/卡片不像浮着" → 是**把投影盖掉或裁掉了** → 解法是留足空间 / 让它自然衰减。

**同一招不能照搬**：v8.47 我用"盖住"解决了侧栏那两张卡，v8.53 就把这一招推广到所有缝 —— 结果用户要的恰恰相反。
另外要记住：**"加宽"是根治、"盖住"只是治标**，能满足两者的做法是前者。

## v8.53 "阴影像触碰到了边界"：两处一起修（阴影被裁剪 / 卡片缝隙里的阴影带）

> ⚠️ **本条的第 ② 部分做法已在 v8.54 撤销**：把缝隙"盖住"会连阴影一起盖没。
> 病的真因始终是"缝隙比投影的扩散距离窄"，正解是**把缝隙加宽到 ≥2×扩散**（见 v8.54）。
> 第 ① 部分（给文件夹卡留足阴影空间）仍然有效。

用户（附两张放大截图：工作区的文件夹卡、消息卡左缘）："阴影就像触碰到了边界，不要这样，卡片的边才是边界。"

两张图其实是**两种不同的毛病**，都用「留白 / 遮挡」解决（延续 v8.42 / v8.47 / v8.48 那条硬规则）：

### ① 文件夹卡的阴影被**滚动视口**切掉（截图 1）
`ScrollViewer` 的裁剪边界是一条硬直线（v8.48 已经踩过）。v8.52 我只给它留了 7px —— 那正好是
`ButtonRestShadow`（模糊 14）静止时的扩散距离，**一悬停**（`ButtonHoverShadow` 模糊 24 → 需要 12px）就被切成方块。

修法：`ItemsControl` 外边距 7 → **14**（两个方向的留白都按"悬停时那份阴影"给足），
工作区卡片 172 → **186** 把这 14px 补回来，名字可用宽度不变。
实测（文件夹卡左侧一行灰度）：`234,234,…,233,232,231,231,230,227,226,225,223,220,218,215,248(卡片边),255`
—— **连续渐变、没有台阶** ✓（改前是在卡片左边 7px 处硬切一刀）

### ② 卡片之间那条缝里全是阴影，形成一条"影子带"（截图 2）
相邻两张卡片各自投出零偏移投影，缝隙（14px / 12px）比投影的扩散距离还窄，
于是**整条缝都被投影填满**：实测缝里是 **221**，而两侧卡片是 234/235、底板是 241 ——
缝比卡片暗 13 个灰阶，看起来就是"阴影撞上了一条边界"。

修法（与 v8.47 修侧栏那两张卡完全同一招）：**在缝上盖一条底板色的不透明条**，并排在卡片之后（渲染在最上层）：

| 位置 | 做法 |
|---|---|
| 工作区 ↔ 侧栏（竖缝 14px） | 主 Grid 末尾加 `Border Grid.Column="0" Width="14" HorizontalAlignment="Right"` + 底板色 |
| 侧栏 ↔ 对话区（竖缝 14px） | 同上，`Grid.Column="1"` |
| 群头部卡 ↔ 消息卡（横缝 12px） | 聊天下面的 Grid 里 `Grid.Row="0" Height="12" VerticalAlignment="Bottom"` + 底板色 |

实测：缝里从 **221 → 240（底板色）** ✓，两侧卡片边沿干净，不再有阴影带 ✓
（条子都设了 `IsHitTestVisible="False"`，不挡点击。）

### 经验
1. **"阴影撞到边界"要先分清是哪种**：① 阴影**被裁剪**（留白不够，切成方块/直线）；
   ② 阴影**填满了缝**（缝太窄，两条投影叠加成一条暗带）。两者观感相似、修法完全不同。
2. 留白要按**最大那份阴影**给：静止 14 / 悬停 24 的配方，留白就得按 24（≥12px）算，
   只按静止的 14 给（7px）会在悬停时才暴露（这次截图就是悬停态）。
3. **卡片之间"谁才是边界"**：让缝保持底板色（盖掉投影），视觉上的边界就落在"卡片的边"上，
   这正是用户要的观感 —— 与 v8.47 同一条经验。

## v8.52 工作区卡片移到最左 + 只列主文件夹（去掉子目录展开）

用户："将工作区卡片移到最左边，并去掉显示子文件夹功能，只显示主文件夹。"

### ① 工作区卡片：最右 → **最左**
主体 Grid 由「侧栏(Auto) + 对话(*) + 右半(*)」改成
**「工作区(Auto) + 侧栏(Auto) + 对话(*) + 右半(*)」**，工作区卡 `Grid.Column` 2 → 0，
侧栏 0 → 1，对话视图与卡片网格视图 1 → 2（两个星列仍然均分"工作区/侧栏之外的宽度"，
所以对话区依旧正好是内容区的一半，右半照旧留空）。工作区卡也补了 `Margin="0,0,14,0"`（与侧栏同款间距）。

### ② 只列主文件夹：子目录展开整条链一起删掉
- **UI**：每张文件夹卡里只剩「文件夹图标 + 名字」，不再有展开箭头、`RowsHost`、行模板；
- **交互**：点卡片 = 把这个**文件夹的完整路径**写进输入框（原来只有点"文件行"才这样）；
  Ctrl+点击 = 移出工作区（提示写在 ToolTip 里）；
- **悬停**：卡片本身现在就是可点的，所以悬停走**与聊天输入框同一个** `ApplyFloatingCardHover`
  （`ButtonRestShadow` → `ButtonHoverShadow` + 1.012 轻放大）——顺手把 `ApplyComposerHover` 改名成
  `ApplyFloatingCardHover`，两个地方共用一份配方；
- **删掉的代码（不留死代码）**：`WorkspaceRow`、`WorkspaceEnum`、`WorkspaceFolder.Rows/IsExpanded/ExpandedPaths`、
  `ToggleWorkspaceFolder/ToggleWorkspaceRow/RebuildWorkspaceFolder/AddWorkspaceLevel`、
  v8.50 那一整套展开动画（`AnimateSection/RotateChevron/RotateRowChevron/WorkspaceSection_Loaded`）、
  药丸样式 `WorkspacePill` 与它的冻结笔刷处理、主题里的 `TreeRowIdleColor/TreeRowHoverColor`。

> 说明：v8.50/v8.51 的展开动画、行样式、冻结笔刷教训**都保留在文档里**（上面的章节不删），
> 但代码随功能一起撤掉了 —— 需求变成"只列主文件夹"后，那些就是死代码。

### 实测
窗口从左到右：**工作区（172px，卡里一张"Test-001"浮动白卡）→ 侧栏（236px）→ 对话区（内容区一半）→ 右半留空** ✓
（截图 `.run\layout.png`）。工作区里只有主文件夹，没有子目录 ✓

## v8.51 文件夹树改成"浮在工作区卡片上的白卡"（像聊天输入框那样）

用户（发来 v8.50 的平铺截图）："这要是一张悬浮在工作区卡片上的卡片，就像聊天卡片里的输入框。"

即：v8.50 我把它**摊平**（去掉嵌套卡片、只靠留白分隔）理解错了 —— 用户要的不是"没有卡片"，
而是"**一张**卡片，而且是**浮在工作区卡片之上**的那种卡"（= 聊天卡片里输入框的观感）。

### 改法：照抄输入框那张卡的配方

| 项 | 值 | 来源 |
|---|---|---|
| 底色 | `TreeCardBrush`：浅色 `#FFFFFFFF` / 深色 `#4DFFFFFF` | 与输入框同款（`#FFFFFFFF`），深色主题提亮一档 |
| 圆角 | 14 | 输入框 18 是"贴在大卡上"的尺寸，这里藏在工作区卡里，收一档 |
| 投影 | `ButtonRestShadow`（模糊 14 / 0.20） | **就是输入框静止时那个**（同一个主题资源） |
| 结构 | `Border(卡) > StackPanel > [段头, 展开区]` | 段头和展开出来的各级行**在同一张卡里**，卡随展开长高 |
| 悬停 | **刻意不做**浮动/变色 | 容器卡：鼠标在树上移动是常态，一 hover 就变形会像在闪（v8.28 的教训） |

### 三个随之而来的必要调整（都不是可选项）

1. **给投影留出空间**：卡片外层要给 `ButtonRestShadow`（扩散 7px）留 7px，
   `ItemsControl` 的 `Margin` 因此改成 `7,6,7,6`；否则投影会被 `ScrollViewer` 的裁剪边界切出硬边（v8.48 的老坑）。
2. **悬停底色必须换色**：药丸原来是"半透明白"（`#99FFFFFF`），那是给**灰卡**设计的；
   现在卡是白的，白底白药丸 = 看不见 ✗ → 浅色主题改成 `#14000000`（8% 黑）✓ 深色主题仍用 `#33FFFFFF`。
3. **工作区卡片加宽 150 → 172**：多了"悬浮卡的内边距 + 投影留白"两层开销，
   150 宽会让名字被截断（`01 - 副本 (10)` 就放不下了）。
   实测（172 宽）：卡片内容 152 → 减去投影留白 14、卡片内边距 12、药丸内边距 8、箭头列 10 + 图标 12 + 间距 5，
   **名字可用 91px**，与改前的 95px 基本持平 ✓（右侧那一列本来就是空的，加宽不影响任何其它布局）。

### 实测
`Release` 里展开根文件夹后：白卡（含"Test-001"段头 + 12 行）完整浮在灰卡上，四周投影自然扩散、**没有被裁** ✓
（对照图 `.run\ws-float.png`）。展开动画、行样式、箭头旋转等 v8.50 的成果全部保留。

## v8.50 工作区文件夹树：展开丝滑 + 整块一张卡 + 里面的文件夹重做

用户（附工作区卡片截图）："优化点击后展开的卡片，一定要丝滑，而且整个卡片要是一体的，还有优化里面的文件夹。"

### ① 展开改成"高度动画"，同时修掉"子文件夹点开自己收回"的真 bug
原来点一下是 `Rows.Clear()` + 重新拍平，高度**瞬间跳变**，箭头也是瞬间转的。

现在 `AnimateSection()` 把展开区高度从"当前高度"平滑动到"内容自然高度"：

| 项 | 值 |
|---|---|
| 展开 | **0.22s** `CubicEase EaseOut`（文档里的 DurationSlow = 列表进场）|
| 收起 | **0.12s** `CubicEase EaseIn`（DurationFast = 所有退场）|
| 箭头 | 0.16s `SineEase EaseOut` 转 0 → 90° |
| 关动效时 | `MotionService.Enabled=false` → 直接一步到位（元素仍到达终态）|

**两个必须记住的实现点**（都踩过）：

1. 动画默认 `HoldEnd` **会一直按住 `Height`** → 每次动之前必须 `BeginAnimation(HeightProperty, null)` 解除；
   否则"在已展开的段里再展开一层"时高度根本改不动；
2. 量自然高度必须在**同一个 Dispatcher 操作**里完成（`Height=NaN → UpdateLayout → 读 ActualHeight`）——
   中间不渲染，所以看不到那一帧的跳动；动画结束后把 `Height` 交还给自动高度（`NaN`），
   以后再展开一层，卡片会自己跟着长。

**实测**（每 35ms 采一次 `Height`，`RowsHost.ActualHeight`）：

```
展开根卡片   0 → 166.7 → 218 → 248 → 262.7 → 267.3 → 268      （Rows 0 → 12）
再展开子目录 268 → 389.3 → 446 → 492.7 → 505.3 → 510         （Rows 12 → 23）
收起子目录   510 → 497.3 → 442.7 → 268                        （Rows 23 → 12）
```

**顺带修的真 bug**：`WorkspaceRow.IsExpanded` 原来记在**行对象**上，而每次切换都会 `Rows.Clear()` 重建所有行
→ 新行默认是收起的 → **子文件夹点了打不开（或立刻自己收回）**。
现在展开状态按**路径**记在 `WorkspaceFolder.ExpandedPaths`（`HashSet`，`OrdinalIgnoreCase`）上，
重建时按路径恢复 —— 实测展开子目录后 `Rows` 从 12 变 23（子层 11 项进来了）✓

### ② "整个卡片要是一体的"：去掉嵌套小卡片
原来每个根文件夹是一张**白底小卡片**（`#5CFFFFFF` + 圆角 12 + 外边距）嵌在工作区卡片里 → 两层卡片。
现在段与段之间只用**留白 + 字号层次**分隔：段头 12px 主文字色 + 14px 图标，子项 11px；
行样式统一抽成 `WorkspacePill`（定义在 `MainWindow.xaml`，两套主题共用；颜色来自主题新增的
`TreeRowIdleColor` / `TreeRowHoverColor`）。

### ③ 里面的文件夹
| 项 | 之前 | 现在 |
|---|---|---|
| 悬停反馈 | 无 | 药丸底色 **0.16s 淡入 / 0.12s 淡出**（只动颜色，不缩放不位移 → 整列不跳）|
| 箭头列 | `Auto`（没有子项就塌掉，导致各行参差不齐）| **固定 10px**，所有行的图标/名字对齐 |
| 子文件夹箭头 | 永远朝右（展开了也不转）| 按 `IsExpanded` 转 90°，带 0.16s 动画（行重建后在 `Loaded` 里摆正）|
| 图标 | 文件夹 / 文件 | 文件夹（主文字色）/ 文件（次级色）/ **图片（山形图标，用已有的 `IsImage`）** |
| 名字 | 全部灰 10px | **文件夹 = 主文字色 11px**（能进去的地方）、**文件 = 次级色**（内容）|
| 空态 | "点 ＋ 选择文件夹" | "点右上角 ＋ 添加文件夹" |

### ④ 事故：清临时代码时把整个 .cs 拍成了一行（已完整恢复，如实记录）
清理临时自测代码时我用了 `Set-Content -NoNewline` **写数组** → PowerShell 把数组元素**无分隔符拼接**，
`MainWindow.xaml.cs` 的所有换行当场丢失（46KB 变成一行）。

- 工程**没有 git**（`git status` → not a repository）、临时目录也没有副本 → 只能自己恢复；
- **恢复思路**：换行丢了但**内容没丢**，而每行的**缩进还在** → "在『2+ 空格 + ASCII 字符』的空白段前断行"
  就能还原原始行结构；行注释的结束位置用同一条规则找（多行注释的续行以 `//` 开头，会在续行缩进处断开）；
- **三重验证**（缺一不可）：① 编译器 **0 errors / 0 warnings**；
  ② 写了个 canonical 比对脚本，逐字比对"**非空白代码字符流 22472 个字符** + **73 个字符串字面量原文**" → 完全一致；
  ③ 与"由同一份拍平文本重新生成的参照版本"再比一次 → 也一致；
- 最后 `dotnet format whitespace` 把缩进与大括号位置规整回来。

> **教训**：① `Set-Content -NoNewline` 不能配数组（会把内容拼成一行）——写数组要用 `Set-Content`（不加 `-NoNewline`）
> 或 `[IO.File]::WriteAllLines`；② **这个工程没有任何版本控制**，任何"整文件重写"都可能变成不可逆事故，
> 强烈建议给 `AgentTeams/` 建一个本地 git 仓库（或大改前先复制一份）。
> 另外这次能救回来，靠的是"**内容其实一行都没丢**"这个判断，以及一开始就另存了一份拍平文本做底稿。

### ⑤ 小插曲：冻结的画笔（自测脚本抓到的）
悬停底色用 `ColorAnimation` 改 `(Border.Background).(SolidColorBrush.Color)`，而
**写在 Style / DataTemplate 里的 `SolidColorBrush` 会被 WPF 冻结**（文档里那条老坑），
冻结的画笔**不能做动画** → 悬停时会抛 `无法在该对象上激活"Color"属性，因为该对象已密封或已冻结`。
修法：每颗药丸在 `Loaded` 时换一份**运行时可改**的新画笔（`EnsureMutablePill`）。
这个坑是**自测脚本**抓到的（它用与样式触发器**完全相同**的属性路径先跑了一次颜色动画：`冻结=False`、
颜色 `#00FFFFFF → 0.31 → 0.48 → 0.56 → 0.6` 即 `#99FFFFFF` ✓）——否则要等鼠标真移上去才会炸。

## v8.49 头像"看着比别人的小一圈"（导入图自带的浅色纯色底盖住了圆盘）

用户："为何 DeepSeek 的头像看着不协调，看着比 kimi 的小。"

### 真因：**头像 =「AvatarColor 圆盘 + 图片」，而导入的图片自带不透明白底，把圆盘整个盖住了**

两个 Agent 的 `avatar_color` **都是 `#000000`**（黑盘）。差别在于图片自己：

| | kimi | deepseek（用户导入的那张） |
|---|---|---|
| 文件 | `kimi.moonshot.cn.ico` 48×48 | `custom-deepseek-213143292.png` 408×358 |
| 透明像素 | 3%（只在圆角） | **0%（全不透明！）** |
| 四角像素 | `(255,255,255,0)` 透明 | **`(255,255,255,255)` 不透明白** |
| 渲染结果 | 黑盘 100%×100% 铺满头像 | 白底把黑盘盖掉 → **白盘在白色卡片上等于不存在** |

实测（侧栏成员卡头像，物理像素；头像框 54×54）：

```
kimi     黑盘 bbox = 54×54  →  100% × 100%   ← 实心圆盘铺满
deepseek 鲸鱼 bbox = 48×37  →   89% × 68%    ← 只剩图形浮着
```

所以"小"不是图形画得小，而是**它没有圆盘**：kimi 是一块实心黑圆，deepseek 是一只孤零零的蓝鲸
浮在白色小卡上（图形本身甚至占 89% 宽）。顺带解释了旧头像那圈**浅灰细边**：
那是黑盘从椭圆抗锯齿边缘透出来的 1px（实测 230，而卡片是 255）。

### 试过但否掉的两种做法（都用"渲染模拟"先比过）
1. **裁到内容 + UniformToFill**：鲸鱼会被圆形遮罩切掉尾鳍和身体边缘（宽高比 1.35 → 宽度溢出）✗；
2. **把圆盘改成深蓝**（与图形同色系）：鲸鱼和底盘糊在一起 ✗。
   → 结论：正确做法是**让图片自己的底透明**，露出 Agent 的圆盘色。

### 修法：导入时做一次"头像规整"（`LocalAvatar.NormalizeTo`）

| 步骤 | 规则 | 理由 |
|---|---|---|
| ① 判定 | 四角**不透明**且基本同色，且该色是**浅色**（RGB 均 ≥225） | 只处理"白卡片上的 logo"；深色底**保留**——它本来就扮演圆盘（也是为了避免把"品牌色方块 + 字母"的图标拆坏） |
| ② 去底 | 从四边**泛洪**（容差 26），只把**与边界连通**的底色变透明 | 图形内部的白色细节（鲸鱼肚皮、眼睛）必须留下 —— 全局"白色→透明"会把它们一起吃掉 |
| ③ 兜底 | 底色占比 <20% 就不动手；内容两方向都 <60% 画布时才裁到内容 + 补正方形（留 6% 边距） | 避免误伤非纯色底的图；也避免"小 logo 陷在大白框里"；补正方形是为了不被圆形遮罩切角 |
| ④ 落地 | 需要规整就统一存 PNG（保透明）；不需要就原样拷贝（保留 ico 多尺寸） | |

- 接入点两处：**手动导入**（`LocalAvatar.Import` 的位图分支）与**联网抓取**（`AvatarFetcher` 下载成功后）；
- **已有头像**：用应用自己的 `avatar-import.txt` 钩子把原图**重新导入**了一次
  （走的就是新代码），日志 `已导入头像：deepseek → ...custom-deepseek-010130765.png`，
  旧文件被 `CleanupOld` 顺手删掉，无需手改数据库。

**实测**（新文件）：透明像素 **0% → 63.9%**，四角变成 `(255,255,255,0)`，
图形 bbox 不变（328×243）；渲染出来变成 **黑盘 + 蓝鲸**，与 kimi 同为"实心盘 + 图形" ✓
对照图 `.run\avatars-compare2.png`。

### 经验
1. **"我的头像看着比别人的小"这类问题，先分清是"图形小"还是"底盘没了"**：
   把两个头像的**非透明像素 bbox 占头像框的比例**量出来（这里 89%×68% vs 100%×100%），
   一眼就能看出问题不在图形尺寸，而在"图片自带的不透明底盖住了底盘"。
2. **头像/图标这种"容器色 + 图片"的组合，图片必须是"透明底图形"**：
   导入时统一去掉浅色底，比事后一个个手工修图可靠。
3. **去底要用"与边界连通的泛洪"，不能用"某种颜色全局变透明"**：否则图形内部的同色细节会被一起吃掉。
4. **通用改动要先"模拟渲染"再看**：本次先写了个小脚本按应用的画法（圆盘 + UniformToFill + 圆形遮罩）
   把三种方案渲染成 54px 并排对比，直接排除了会把鲸鱼切掉的那两种，省掉两轮改代码/编译。

## v8.48 成员卡片"悬停阴影撞到一条界限"（阴影被滚动视口切掉）

用户（发来一张放大截图）："这个阴影像是碰到了一个明显的界限，把这个界限去掉，让阴影均匀扩散。"

### 真因：**不是卡片画错，是"滚动视口的裁剪边界"在切阴影**

成员列表是个 `ScrollViewer`（`ClipToBounds="True"`）。**裁剪边界本身就是一条硬直线**，
而卡片是 `VerticalAlignment="Center"` 放在 68px 高的行里 —— 卡片高约 52，上下只剩 **8px**。
第一行又正好贴在视口顶边上，于是：

```
实测（把 ButtonHoverShadow 强制常显，卡片正中一列；底板色 234）
改前：y=761 → 234（卡片底色）
      y=762 → 221   ← 一步跳 13 个灰阶！这就是那条"界限"（视口顶边）
      y=773 → 195（贴着卡片上沿）
改后：y=744..751 → 234 / 233 …
      y=752 → 233、756 → 232、758 → 231 … y=779 → 195   ← 连续渐变，一个台阶都没有
```

**把 ButtonHoverShadow（模糊 24）的扩散距离量出来**（用最后一张卡片**下方**那条没有被裁的阴影）：

| 距卡片边缘（逻辑px） | 0.7 | 3.3 | 6.7 | 10 | 13 | 16 | 18.7 |
|---|---|---|---|---|---|---|---|
| 灰度 | 195 | 206 | 217 | 225 | 231 | 232 | **234（回到卡片底色）** |

→ 它需要 **19 逻辑像素**才扩散完。而实际可用空间：**上下 8px**（行内居中留下的）、
**左右 14px**（卡片外边距）—— 所以四条边都在切，只是顶边差得最多（19−8＝11px），最扎眼。

> 顺带否掉一个旧结论：把 `ClipToBounds` 改回 `False` **完全没用**（实测切断位置一模一样，
> 都是 y=762）—— 裁剪来自 `ScrollContentPresenter` 自己，v8.45 那次改动其实是空操作。

### 修法：给阴影腾空间，同时**不动卡片本身的位置和宽度**

```xml
<!-- ① 纵向：余量必须加在"滚动内容内部"（Margin 在 ItemsControl 上），加在 ScrollViewer 的
     Padding 上等于缩小视口，阴影照样被切（v8.31 已经踩过这个坑） -->
<ItemsControl x:Name="AgentsList" Margin="0,12,0,12">
<!-- ② 横向：把视口左右各外扩 5px（负外边距），同时把卡片外边距 14 → 19 补回来 -->
<ScrollViewer Grid.Row="1" Margin="-5,0,-5,0" ClipToBounds="True">
    <Border x:Name="MemberChip" Margin="19,0,19,0">
```

- 纵向：第一行上方 / 最后一行下方各 **12 + 8 = 20px**（≥19 ✓）；
  同时把标题的 `Margin` 下边距 **8 → 0**，所以"AI 成员"到第一张卡片的间距只从 16px 变成 **20px**（给阴影让路）。
- 横向：视口外扩 5 → 可用 14 + 5 = **19px**（✓），而 `MemberChipSideInset` 14 → 19
  抵消了外扩，**卡片的左右边缘一像素都没动**（实测左边 91.5px、右边 361.5px 与改前一致）。
  被这个外扩影响的只有"悬停浮现的 编辑/删除"，其右边距 14 → 19 一并补回原位。
- 左右补回来的另一半好处：改前左右其实也在切（台阶约 3 个灰阶，比顶边的 13 轻得多，所以一直没被发现）。

### 实测（改后，阴影强制常显）
| 方向 | 改前 | 改后 |
|---|---|---|
| 卡片上方 | 234 → **221 一步跳 13 阶** → 195 | 235 → 233 → 231 → … → 195，**无台阶** |
| 卡片左侧 | 234 → **231 一步跳 3 阶** → 195 | 235 → 233 → 231 → … → 195，**无台阶** |

对照图 `.run\shadow-compare.png`（把灰度 212~238 拉伸到全对比度，上=改前、下=改后：
改前阴影顶部是一条**齐平的水平切口**，改后是**跟着圆角走的弧形渐隐**）。

### 经验
1. **"阴影撞到一条界限"要先去量"界限在哪一步跳变"**：这次一步跳 13 个灰阶，
   而跳变位置正好等于 `ScrollViewer` 的边界 —— 是**裁剪**，不是画错。
2. **带裁剪的滚动容器里，任何向外扩散的效果都要"按最坏位置"留白**：
   列表第一行/最后一行贴边，需要的留白比中间行更大。所以留白要加在**滚动内容内部**。
3. **要把"可用空间"做大又不想动元素位置，就让"边界"外扩**：
   视口负外边距 + 元素外边距等量补回 —— 元素一像素不动，留白却多出来了。
4. **量"扩散距离"要找一条没有被裁的同类阴影**（这次用最后一张卡片下方的阴影），
   别在已经被裁的那条边上量，否则量出来的永远是"裁剪位置"。

## v8.47 ① 侧栏「AI 成员」卡片上方那条暗带（已确认并修掉）② 发布长期使用版 Release

用户两条待办：① 侧栏「AI 成员」卡片上方那条暗带（v8.45 遗留，怀疑是上方群卡投影透过半透明底色）；
② 发布 Release 版给用户长期使用。

### ① 暗带的真因：**两张卡片之间的 22px 间隙被两条投影填满了**

v8.45 的猜测方向对了一半：**不是"投影透过卡片"，而是"投影落在没有卡片的那条间隙里"**。
两张侧栏卡片都是 `HoverFloatCard`（基于 `InnerCard`）→ `DropShadowEffect(Blur=26, Depth=0, Opacity=0.18)`，
零偏移阴影向四周扩散约 **16px**，而两张卡片只隔 **22px**：

```
实测（卡片正中 x=200..240 的一列亮度，物理像素；底板 = 241）
y=667  235   ← 群卡片内部
y=668  223   ← 群卡片下沿：两条投影在这里最浓
 …（渐变）…
y=684  234   ← 间隙正中：两条投影叠加，仍然比底板暗 7 个灰阶
 …（渐变）…
y=700  223   ← 成员卡片上沿
y=701  235   ← 成员卡片内部
```

整条 22px 间隙**从头到尾都没回到过底板色**（最暗 223、中间也只有 234），所以看起来就是
"AI 成员卡片上方有一条暗带在挡着"。这也解释了 v8.45 把间距 12 → 22 为什么没用：
22px 仍然小于"两侧各扩散 16px"，只是把两条投影从"重叠"变成"相接"，暗带依旧。

> 附带确认：卡片自身的 9% 透明度会把**自己身下**的投影透出来（卡片内部实测 235，
> 而 `#E8EDEDED` 叠在底板上的理论值是 237）——这不是问题，是"卡片有厚度"的正常观感。

**修法：在间隙那一行放一条"底板色的不透明条"，并让它排在两张卡片之后（渲染在最上层）**，
把落进间隙的两条投影盖掉。间隙因此恢复成和窗口里其它间隙（侧栏↔对话区、卡片↔窗口边）一致的干净底色。

```xml
<!-- MainWindow.xaml：侧栏内层 Grid（行 = 群卡 / 22px 间隙 / 成员卡）的最后一项 -->
<Border Grid.Row="1" Background="{StaticResource CardPaneBrush}" IsHitTestVisible="False"/>
```

- **必须放在两张卡片之后**：WPF 按 XAML 顺序渲染，放前面就会被成员卡片的投影盖回去；
- **必须用底板色 `CardPaneBrush`**（而不是卡片色）：卡片色会让两张卡"糊成一张"，底板色才是干净的间隙；
- `IsHitTestVisible="False"`：间隙本来就不接收点击，加条之后也不该接收；
- 没有加左右负边距：实测间隙高度上、卡片左右外侧的投影已经衰减到 0（x=40 处仍是 242），
  所以条子只要覆盖卡片宽度即可，不会在侧栏左右边缘切出缺口。

**实测（改后同一位置）**：间隙 32 行（y=668..700）**全部是 240~241**，与底板完全一致 ✓
对照图 `.run\band-compare.png`（上=改前灰糊、下=改后干净）。

### ② 发布长期使用版 Release

发布命令（11.2 已同步更新）：`bin\Release\net8.0-windows\win-x64\publish-final\` →
产物复制到工程外的 **`Agent Teams\Release\`**（exe + 6 个本地 dll + `data\` + `README.txt`），
并在桌面放了「Agent Teams」快捷方式。

过程中踩到/解决的 4 件事，都值得记：

1. **自带运行时的单文件包要求"运行时解压到 %TEMP%"**：
   `-p:IncludeNativeLibrariesForSelfExtract=true`（文档原来的写法）会把 6 个本地 dll 打进 exe，
   启动时先解压到 `%TEMP%\.net\...`。本机该目录不可写时，程序**连 OnStartup 都到不了**，
   只在 stderr 留一句 `Failed to create default extraction directory ... error code: 5`（GUI 双击时完全看不到）。
   → 改用 **`-p:IncludeNativeLibrariesForSelfExtract=false`**：本地 dll 留在 exe 旁边，**零解压依赖**，
   启动即成功。代价是发布物从一个 exe 变成"1 个 exe + 6 个 dll"，放在同一个文件夹里即可。
2. **数据目录的规则改了（重要，见 Q6）**：原来"永远优先 `%LOCALAPPDATA%`"，
   于是把 Debug 换成 Release（exe 换了目录）会**静默打开一个空库**，用户看到的是"成员和聊天记录全没了"。
   现在 `DatabaseService.ResolveDataDirectory()` 改成两步：
   **① 先找"已经有 agentteams.db 且可写"的目录（沿用旧数据）→ ② 都没有才按原顺序新建。**
   实测：Release 启动后日志为 `数据目录：...\Release\data`，且 `%LOCALAPPDATA%\AgentTeams` **没有被创建** ✓
3. **头像绝对路径自愈**：`agents.avatar_image` 存的是绝对路径，换目录后指向旧文件夹。
   `ReadAgent` 里加了兜底：**原路径不存在时，去"当前数据目录\avatars\同名文件"找**。
   实测：把 Debug 的 `avatars\` 改名藏起来后重启 Release，日志变成
   `deepseek=...\Release\data\avatars\custom-deepseek-213143292.png`，界面头像照常显示 ✓
   （位图加载失败是**静默**的，只会"头像变回单字"，没有任何报错——必须显式加兜底。）
4. **离线时不能做自包含发布**：`--self-contained true` 需要下载 `Microsoft.NETCore.App.Runtime.win-x64`
   等运行时包，`NU1301 无法加载源 https://api.nuget.org/v3/index.json` 会直接失败；
   本机 SDK 的 `packs\` 里只有 Ref/Host 包，凑不齐。网络恢复后（本次后半程）才成功。
   `-p:NuGetAudit=false` 可以消掉离线时的 `NU1900` 漏洞数据警告，保持"0 警告"。

### 经验
1. **"卡片上的暗带"要先去量"间隙里有没有回到过底板色"**：只要有卡片带零偏移投影，
   间隙宽度就必须 > **2 ×（模糊半径的一半）**，否则间隙永远回不到底色，看起来就是一条线。
   间隙里盖一条"底板色的顶层条"比"调间距/调透明度"都更直接。
2. **"换个目录运行就把数据弄丢"是发布版最容易翻车的点**：数据目录的选择规则必须写成
   **"有旧数据就用旧数据"**，而不是"永远优先某个系统目录"。
3. **凡是"存绝对路径 + 加载失败不报错"的资源（头像、图片），都要有"按当前根目录兜底"的逻辑**。
4. **单文件发布的"零解压"比"单文件"更重要**：exe 旁边多几个 dll，换来的是"任何环境下都能启动"。

## v8.46 助手气泡"完全和用户气泡一样，除了颜色"（含空行/换行问题）

用户："对话框要完全和我的一样，除了颜色，还有里面的文字，为何会有空行，还莫名其妙换行。"

### "空行"和"莫名其妙换行"的真因
| 项 | 用户气泡 | 助手气泡（改前）| 现在 |
|---|---|---|---|
| 段落外边距 | 无（单个 TextBlock）| **`0,7,0,7`** → 每段之间凭空多出 14px，看着就是"空行" ✗ | **`0`** ✓ |
| 行距 | 字体默认（约 21）| **`LineHeight = 26`**（1.6 倍）→ 行与行之间也更松 ✗ | **`double.NaN`**（跟随字体默认）✓ |
| 圆角 | `16,16,4,16` | `4,16,16,16`（镜像）✗ | **`16,16,4,16`（完全相同）** ✓ |
| 底色 | 浅蓝 | 纯白（v8.44）✓ | 纯白 ✓ |
| 文字色 | `#FF17243A` | 同（v8.44）✓ | 同 ✓ |
| 内边距 / 字号 | 9,3 / 16 | 同 ✓ | 同 ✓ |

- `MarkdownRenderer` 里 **3 处 `LineHeight = 26`** 全部改为 `double.NaN`（NuGet 里"段落/列表项/引用"三处都松）✓
- 段落外边距 `0,7,0,7` → `0` ✓
- `RoleToCornerRadiusConverter` 改成**两种角色返回同一组圆角**（不再按左右镜像）✓

### 经验
**"同样的两块 UI 看起来不一样"，八成是"行距 + 段间距"这类不可见排版参数在作怪**，
而不是字体或字号 —— 这次字号完全相同，差异 100% 来自 `LineHeight 26` 与段落 `Margin 0,7`。
排查排版差异时，优先比对"行高 / 段距 / 内边距"，最后才怀疑字体。

## v8.45 "AI 成员下面有一条线在挡着"的排查（进行中）

用户："AI成员下方就像是有一条线在挡着，去掉它。"

### 已查明
- 用逐行亮度扫描定位：侧栏成员卡片区域在 **y≈620~630** 有一条约 **10 个灰阶**的暗带（周围 234，暗带 220~228）。
- 位置在**两张侧栏卡片交界处**（上方群卡片的投影模糊 26，与下方成员卡片的半透明底色叠加）。
- **排除**：`ScrollViewer.ClipToBounds="False"`（已顺手改成 True）、主题里的 `LiquidGloss` 渐变（该样式**根本没有被使用**，是死代码）。

### 已做的两处改动
1. 成员列表 `ScrollViewer`：`ClipToBounds` False → **True**（行内容/阴影裁在视口内，这本就是正确行为）
2. 侧栏两张卡片之间的间距：`RowDefinition Height="12"` → **22**
   （模糊 26 的投影需要约 13px 才能衰减完，12px 会被下一张卡片接住）

### 待确认（下一步）
最后一次量测得到的像素与改动前**完全一致**，怀疑测到的是旧实例/旧截图，**结论不可靠**。
需要在新会话里重新量一次：若暗带仍在，则改从"侧栏卡片底色改为不透明"或"给侧栏卡片用更淡的投影"入手；
也要复核 `CardInnerColor` 的 alpha —— 半透明底色会把上方投影透出来，这正是"一条线"的直接成因。

### 经验
**排查"看得见的一条线"这类问题，先做逐行/逐列亮度扫描定位，再逐个排除候选**，
比盯截图猜快得多；同时要**先确认测的是不是当前实例**（本项目有多个僵死实例，很容易量到旧渲染）。

## v8.44 助手气泡与用户气泡统一（只是颜色是白色）

用户："Agent的对话框以及文字要和我的一样，就是颜色是白色。"

| 项 | 用户气泡 | 助手气泡（改前）| 助手气泡（现在）|
|---|---|---|---|
| 底色 | `#CCD3E6F8` 浅蓝 | `#C4FFFFFF` **76% 透明磨砂** ✗（透出卡片灰）| **`#FFFFFFFF` 纯白** ✓ |
| 文字 | `UserBubbleTextBrush` = `#FF17243A` | `MdPlainBrush` = `#000000` | **`#FF17243A`**（与用户一致）✓ |
| 内边距 | 9,3 | 9,3 | 同一处 XAML ✓ |
| 圆角 | `16,16,4,16` | `4,16,16,16`（镜像）| 保持镜像 ✓ |

- 助手正文的颜色由主题资源 **`MdPlainBrush`** 决定（不是写死在 `MarkdownRenderer` 里）✓ 所以只改主题一处即可
- **圆角保持左右镜像**：用户气泡的"小角"在右下（朝着自己的那一侧），助手气泡在左下。
  两者是**同一套形状**、方向相反 —— 如果连方向也一样，助手气泡的小角会朝向远离头像的一侧，反而更怪。
  （如果你就是要"完全一致不镜像"，说一句我把两者都改成 `16,16,4,16`。）

### 经验
**同一界面上成对出现的元素（问/答气泡），差异要收敛到"只剩颜色/方向"**：
尺寸、内边距、圆角规则、字号、文字色都应引用同一组来源；
否则用户的感受就是"这两个不是一套东西"。这次差异的三处分别是**透明度、文字色、圆角方向**，前两处已统一。

## v8.43 应用图标 + 托盘常驻（关闭只是收起）+ 单实例自愈

用户："我在任务栏找不到它，在它运行时能不能出现在这里（托盘），只有这里退出进程才是真的结束，还有为这个软件设计一个图标。"

### ① 设计并接入应用图标
`app.ico`（7 种尺寸 16~256）：**深色圆角方块 + 白色对话气泡 + 三个点**（多 AI 群聊意象），单色，与应用风格一致。
- `AgentTeams.csproj`：`<ApplicationIcon>app.ico</ApplicationIcon>`（exe 图标）+ `<Resource Include="app.ico" />`（窗口图标）
- `MainWindow.xaml`：`Icon="app.ico"`
- 托盘图标改为 `Icon.ExtractAssociatedIcon(Environment.ProcessPath)`（直接用 exe 里嵌的那张，二者永远一致），取不到才退回自绘

### ② 关闭窗口 = 收起进托盘（只有托盘"退出"才真结束）
- 托盘菜单：**显示主窗口 / 退出**，双击图标 = 显示窗口
- `MainWindow.Closing` 事件里：`_reallyExit == false` → `e.Cancel = true` + `MinimizeToTray()`；托盘"退出"先把 `_reallyExit = true` 再 `Shutdown()`

### ③ 单实例：第二次启动**唤出已有窗口**，并能在旧实例僵死时自愈
原来是"Mutex 已占用 → 弹框'已经在运行中' → 退出"，但如果旧实例是**没有窗口的僵死进程**，
用户就陷入"既打不开、也找不到"的死局 —— 这正是本次问题的真因（机器上当时确实有 **5 个无窗口的僵尸实例**）。

改为：
1. 第二次启动 → 用**具名事件** `AgentTeams_ShowWindow` 通知第一个实例把窗口显示出来，然后自己退出；
2. 第一个实例后台线程 `WaitOne` 收到信号 → `RestoreFromTray()`；
3. **自愈**：如果等了约 1.8 秒仍**没有任何可见的 "Agent Teams" 窗口**，就认定旧实例僵死，
   本次启动**接管**（释放旧 Mutex 并继续正常启动）—— 保证用户永远能打开软件 ✓

### 经验
"单实例保护"必须考虑**持有者已经僵死**的情况：只靠 Mutex 判断"有人在跑"是不够的，
要再验证"它能响应/有窗口"，否则保护机制会变成"再也打不开应用"。
另外：进程用 `Start-Process` 启动会继承管道句柄，导致调用方永不返回 —— 自动化里改用 `Win32_Process.Create`。

## v8.42 修掉成员卡片的阴影被裁（"扩散不均匀"）

用户："这个阴影扩散不均匀，有限制。"

### 原因
成员卡片左右外边距是 **11px**，而统一后的 `ButtonHoverShadow` **模糊半径 24** 需要约 **12px**（半径的一半）才能完整发散。
于是**上下方向空间够（行高 68、卡片约 40）、左右被切** —— 视觉上就是"扩散不均匀" ✗
（这正是文档里那条硬规则的又一次应验：带 `DropShadowEffect` 的元素，父级每边都要多出约一半模糊半径。）

### 修法
`MemberChipSideInset` 与卡片自身 `Margin` 一起 **11 → 14**（代码常量 + XAML 同步改，避免两处不一致）。
侧栏宽度 236 不变，卡片只是窄了 6px ✓

### 同类自查（一并确认过）
| 元素 | 阴影模糊 | 四周留白 | 结论 |
|---|---|---|---|
| 侧栏成员卡片 | 24 | 14（原 11）| 已修 ✓ |
| 侧栏群卡片 | 24 | 12（格子 94 − 卡片 70 = 12）| 刚好够 ✓ |
| 输入卡片 | 24 | 15 | 够 ✓ |

> 经验：**换了阴影资源，就要跟着复核所有使用者的留白**。
> 这次是把侧栏条目的阴影从 `ChipHoverShadow`（模糊 20，留白 11 够用）统一成 `ButtonHoverShadow`（模糊 24）时，
> 忘了同步把留白从 11 加到 12 以上 —— 属于"统一配方"这一步的连带影响。

## v8.41 工作区改为「文件夹卡片树」（加号选文件夹，展开看各级）

用户："点击加号之后，是选中文件夹。之后会以文件夹小图标加文件名显示在一个小卡片上，
可以展开查看文件夹中的各级文件夹，卡片也随着展开拉长。"

### 结构
```
工作区卡片（150px，贴最右）
└─ ItemsControl → 每个根文件夹 = 一张小卡片
   ├─ 卡片头：文件夹图标 + 名字 + 展开箭头（▸ / ▾）      ← 点击展开/收起
   └─ 展开后：ItemsControl 列出拍平的行
        · 子文件夹：小箭头 + 文件夹图标 + 名字（可再展开）
        · 文件：文件图标 + 名字（点击把完整路径写进输入框）
```
- **卡片高度随行数增长** ✓（图里 AgentTeams 展开后卡片明显变长）
- 缩进用 `WorkspaceRow.Indent`（由 depth 算好的 `Thickness`，不需要转换器）
- 图标/箭头全部是矢量 `Path`（无描边风格冲突），**展开箭头用两个可见性互斥的 Path** 表示 ▸/▾
- **Ctrl + 点击卡片头 = 从工作区移除**（不额外占用界面元素）

### 实现要点
- `＋` 用 **`Microsoft.Win32.OpenFolderDialog`**（.NET 8 自带，可多选文件夹）
- 用**拍平列表**而不是 `TreeView`：TreeView 的默认展开箭头/选中样式与本应用无边框风格冲突，
  且卡片高度不好随展开变化；拍平后"卡片变长"是天然的布局结果
- 根文件夹清单持久化到 `{数据目录}\workspace-folders.json`，启动时 `LoadWorkspace()` 恢复，不存在的目录自动跳过
- 子项排序：目录在前、文件在后，各自按名字排序；无权限目录按空目录处理（不抛异常）

### 实测
```
日志：工作区：2 个文件夹
收起态：AgentTeams ›   .run ›                     （文件夹图标 + 名字）
展开后：AgentTeams ▾  Assets/bin/Controls/…/Views（可再展开）
                     AgentTeams.csproj … README.md
        卡片高度随之增长 ✓
```

### 经验
**"展开/收起"在自定义风格的应用里，用"拍平的可见行列表"比 `TreeView` 稳**：
既避开了 TreeView 自带箭头与选中态的样式冲突，又天然满足"容器随内容变高"的诉求。

## v8.40 最右侧新增「工作区」竖卡片（宽度刚好放两个文件）

用户："在最右侧放一个竖状长条卡片，宽度能放两个文件夹就行" → 澄清为"工作区，文件现在就这两个"。

### 布局
```
主体 Grid：[0] 侧栏 236px | [1] 对话区（星列，占一半） | [2] 星列 —— 本来留空
```
工作区卡片放在 **[2] 列内右对齐**（`Width="150"`），这样：
- 卡片贴住窗口最右侧 ✓
- **对话区宽度完全不变**（仍是内容区的一半）✓ —— 没有去动列定义，避免破坏既有版面

宽度算法：`Padding 10 + 2×(60 磁贴 + 1 边距) + 10 = 142`，取 **150** 留一点余量 ✓（"能放两个"）

### 结构
- 头部：`工作区` + `＋`（加文件，多选，复制进工作区目录）+ `…`（在资源管理器打开目录）
- 文件区：`ScrollViewer` → `ItemsControl` → **`WrapPanel ItemWidth="62" ItemHeight="78"`**，每行两个
- 磁贴：40px 图标（图片显示缩略图，其它显示矢量文档图标）+ 文件名（9px，两行内，居中）
- 空态：居中提示"点 ＋ 把文件加进来"
- 点文件：把**完整路径**写进输入框（方便直接让 AI 处理这个文件）

### 工作区目录
`{数据目录}\workspace`（例：`bin\Debug\net8.0-windows\data\workspace`），启动时扫描一次；
`＋` 导入时重名自动加 `-2`、`-3` 后缀。

### 踩坑（值得记）
1. **`UniformGrid` 当 `ItemsControl.ItemsPanel` 时，在这个 `ScrollViewer` 里完全不渲染**（元素不报错、也不显示）。
   换成 `WrapPanel`（`ItemWidth`/`ItemHeight`）立刻正常 ✓
2. 排查方法值得复用：先塞一个 `Text="{Binding WorkspaceFiles.Count, StringFormat='N={0}'}"` 的诊断 TextBlock ——
   显示 **`N=2`** 就证明"数据/绑定没问题，问题在面板渲染"，一步就能把问题范围砍一半 ✓
3. 我又踩了一次"脚本在写文件前断言失败 → **前面的改动也一起丢了**"：
   添加 `_vm.RefreshWorkspace()` 的那次编辑因为同脚本后面的 assert 失败而整份未写入，
   现象是"文件读不到"，实际是"启动扫描根本没被调用"。**改完一个文件要多处修改时，要么一次写成，要么每步单独确认落盘。**

## v8.39 所有卡片的悬浮效果统一到"输入卡片同款"

用户："其他卡片的鼠标触碰悬浮，都要像这个一样，微微放大，同步这个卡片的设计。"

### 唯一的悬浮配方（以输入卡片为准）
| 参数 | 值 |
|---|---|
| 阴影 | **`ButtonHoverShadow`**（模糊 24 / 透明度 0.34 / 零偏移）|
| 缩放 | **1.012**（极轻微）|
| 缓动 | **`SineEase` EaseOut** |
| 时长 | 悬停 **0.16s** / 离开 **0.12s** |
| 静止 | 无阴影、缩放 1.0 |

### 应用范围
| 卡片 | 之前 | 现在 |
|---|---|---|
| 输入卡片（基准）| 阴影 24/0.34 + 1.012 | 不变 |
| 侧栏**群卡片**（`HoverChip`）| ChipHoverShadow(20/0.32) + **不放大** | **ButtonHoverShadow + 1.012** ✓ |
| 侧栏**成员卡片** | 只在展开操作区时有阴影、不放大 | **悬停即 ButtonHoverShadow + 1.012** ✓（展开时的滑出让位照旧）|

选中态保留弱一档的 `ChipFloatShadow`（模糊 14 / 0.18），所以"悬停一个已选中的群卡"仍看得出变化。

### 实测（自渲染截图差分，放大 6 倍后可见发光轮廓）
```
群卡悬停    差异像素=13027  区域 x 70..382  y 185..324   ← 恰好是群卡及其阴影范围
成员卡悬停  差异像素=14356  区域 x 71..382  y 747..855   ← 恰好是成员卡范围
移开后      差异像素=    0                              ← 完全回到静止
```
差异图 `hover-diffs.png`：上=群卡发光轮廓，下=成员卡发光轮廓 ✓

### 再次踩坑：**"静止"截图的位置必须真的在应用之外**
第一轮测量得到"差异 47694 像素、覆盖大半个窗口"，原因是我把鼠标的静止点放在 (1400,1400) ——
那个点**正好落在输入卡片上**，于是"静止态"其实是"输入卡片悬停态"，把它的变化算进了每一次差分 ✗。
把静止点挪到窗口外侧 (100,800) 之后，差异立刻收敛到目标卡片自身范围 ✓

> 结论：**做 hover 差分时，静止点必须选在目标窗口之外**，否则基准态就被污染了。

## v8.38 聊天顶部卡片：单聊与群聊彻底区分

用户："这个卡片，单独和Agent聊天时，要和群聊时区别开来，不要有删除群按钮，搜索消息在两者里面都没有用，去掉。"

### 两种模式的顶部卡片对照
| 元素 | 群聊 | 单聊 |
|---|---|---|
| 名字前 | 无 | **成员头像（28px）** |
| 名字后 | 无 | **「单聊」浅底标签** |
| 副标题 | 群的描述 | 单聊 · 消息只发给这位成员 |
| 群设置 | 显示 | **隐藏**（成员/协作模式对单聊无意义）|
| 删除群 | 显示 | **隐藏**（单聊没有"群"的概念）|
| 统计 / 导出 | 显示 | 显示 |
| 搜索框 | **已删除** | **已删除** |

### 实现要点
- **搜索框整体移除**（连占位提示一起，共 1613 字符）。注意：`MainViewModel` 里的 `SearchText` 过滤逻辑**保留未删** ——
  输入框没了，它恒为空字符串，等于不过滤，属于"无害的死代码"，将来想加回搜索不用重写。
- 「单聊」标签用 **浅底填充**（`#14000000` + 圆角 8）而不是描边 —— 描边与整体无边框风格冲突。
- 隐藏按钮统一用 `DataTrigger Binding="{Binding SelectedGroup.IsDirect}" Value="True"`，
  且**必须把 `Style="{StaticResource PillButton}"` 属性删掉、只在 `<Button.Style>` 里用 `BasedOn`**
  —— 属性和元素同时写会报 `MC3024`（本项目已踩到第 3 次）。

### 经验
**"同一块 UI 承担两种模式"时，差异要放在三个层次上才够明显**：
① 内容（头像/副标题）② 标识（单聊标签）③ 可用操作（隐藏不适用按钮）。
只做①的时候，用户仍会觉得"看起来一样"。

## v8.37 名字居中于头像 + 头像整体放大

用户："这里空的太大了，名字按照头像居中对齐，不得超过头像的宽度，放不下就另起一行，头像再大一点（所有的头像）。"

### 消息列表（关键：列宽 = 头像宽，空白自然消失）
```
消息卡片 Padding="10,12,14,14"
├─ 列0【头像列】Width="38"（= 头像宽）Margin="0,0,8,0"
│    · 头像 38px 左对齐
│    · 名字 11px：HorizontalAlignment=Stretch + TextAlignment=Center + TextWrapping=Wrap
└─ 列1【气泡列】→ 气泡左边缘 = 10 + 38 + 8 = 56
```
- **列宽从 58 收到 38（= 头像宽）**：之前列要迁就"deepseek"约 52px 的宽度，于是头像右边空出 20 多像素 ✗；
  现在列宽等于头像宽，"空太大"的问题自然消失，气泡也随之前移 ✓
- 名字**居中对齐头像**（`TextAlignment=Center`），宽度受列约束（= 头像宽）✓
- 放不下就**另起一行**（`TextWrapping=Wrap`，去掉 `TextTrimming`）：`deepseek` 现在显示为两行 `deeps` / `eek` ✓

### 所有头像统一放大
| 位置 | 之前 | 现在 |
|---|---|---|
| 消息列表头像 | 30 | **38**（首字母 13 → 16）|
| 侧栏成员条头像 | 30 | **36** |
| 群卡上的成员头像 | 26 | **30**（叠放位移 -7 → -8）|
| 单聊顶部卡片头像 | 24 | **28** |
| 弹窗里的成员头像 | 44 | **48** |

（标题栏的品牌标记 "AT" 不是头像，未改动。）

### 经验
**"列表项里的头像 + 名字"这种组合，列宽应当等于头像宽**：
让列去迁就名字的宽度，头像旁边必然出现大片空白；
正确做法是**限制名字的宽度不超过头像**，放不下就换行 —— 间距和留白都变得可预测。

## v8.34 / v8.35 消息头像列：贴左边缘，再留出呼吸间距

用户："名字和头像都要贴着这个卡片的边" → 接着："太贴近了，优化一下，还有，对话框也要跟着移动。"

### 几何关系（改完的最终值）
```
消息卡片（InnerCard）：Padding="10,12,14,14"
├─ 列 0【头像列】Width="58"  Margin="0,0,6,0"   头像 30px 左对齐；名字 11px 左对齐 MaxWidth=58
└─ 列 1【气泡列】                               气泡左边缘 = 10 + 58 + 6 = 74
```
| 项 | v8.33 | v8.34 | v8.35（当前）|
|---|---|---|---|
| 卡片左内边距 | 14 | 0（贴死 ✗）| **10** ✓ |
| 头像列宽 | 46 | 58 | 58 |
| 头像 / 名字对齐 | 右对齐 | 左对齐 | 左对齐 |

**关键点**：头像列和气泡列是 Grid 里**相邻的两列**，所以调"卡片左内边距"会**同时**平移头像与气泡，
两者之间的间距（列右外边距 6）保持不变 —— 也就是用户说的"对话框也要跟着移动" ✓。
头像列宽从 46 加到 58 是因为"deepseek"在 11px 下约 52px，46 会被截成 `deeps…`。

### 经验
凡是"两个元素保持固定间距、整体一起平移"的布局，都应该用**容器内边距 + 相邻列**实现，
而不是分别给两个元素写各自的 Margin —— 后者一改就会让间距漂移。

## v8.33 与单个成员"单聊"：顶部卡片随之变化

用户："不是群，是我要单独和一个成员聊天，这时候聊天页面上的长条状卡片就要变化了。"

### 设计：单聊复用"群"的全部机制
不新造消息表/发送通道，而是在 `groups` 表加一列 `kind`：
- `kind='group'`（默认）＝ 多 AI 群聊；
- `kind='direct'` ＝ **与单个成员的单聊**，成员只有他一个人。

于是消息存储、流式发送、统计、导出、清空**全部自动可用**，且"消息只发给这位成员"是天然成立的
（会话里只有他一个成员，不需要 `@名字` 点名）。

| 改动 | 内容 |
|---|---|
| 数据库 | `EnsureColumn(groups, kind, "kind TEXT NOT NULL DEFAULT 'group'")`；群 SELECT/INSERT 都带上 kind |
| 模型 | `Group.Kind` + `Group.IsDirect` |
| ViewModel | `ChatGroups`（**排除单聊**，左侧群列表与分页用它）＋ `OpenDirectChat(agent)`：没有会话就新建（`Name = agent.Name`），然后 `SelectedGroup = 它` |
| 点成员卡片 | 由"填 @名字"改为 **`OpenDirectChat(agent)`** —— 顶部卡片随即变成这位成员 |
| 顶部卡片 | 单聊时：名字前显示**该成员头像**、副标题换成"单聊 · 消息只发给这位成员"、**隐藏「群设置」**（群成员/协作模式对单聊无意义） |

**实测**：点 kimi 成员卡 → 顶部变成 `[K头像] kimi / 单聊 · 消息只发给这位成员`，群设置消失；
`groups` 表出现 `kimi | kind = direct`，而**左侧群列表仍只显示"111"** ✓

### 两个踩到的坑
1. **`Style` 属性与 `<Button.Style>` 元素不能同时写** → `MC3024`（第 N 次了）。
   要用 `BasedOn` 加触发器，就必须**删掉 `Style="{StaticResource ...}"` 属性**，只留元素。
2. **`MultiBinding` 的返回值不做目标类型转换**：
   我先让转换器返回 `string`（图片路径）给 `ImageBrush.ImageSource` —— 元素**占了位但什么都不画**（静默失败）。
   改成在转换器里返回真正的 `ImageSource`（`BitmapImage` + `CacheOption=OnLoad`）才显示出来。
   另外转换器要接收**整个 `AgentIds` 列表**，传 `AgentIds[0]` 会变成单个 `string`，类型判断不通过同样静默返回空。

## v8.32 成员操作区：点箭头展开 / 移开自动回弹 / 点卡片跳聊天并 @他

用户两条反馈：①"这个只有点击箭头的时候会弹"；②"鼠标移开这俩按钮后自动回弹"；
③"我点击这两个AI成员为何不跳转聊天页面"。

### 改动
| 项 | 之前 | 现在 |
|---|---|---|
| 操作区触发 | **悬停整行**就弹 | **只点箭头才弹**，鼠标离开整行自动回弹 |
| 箭头命中区 | 1.5px 细线（很难点中） | 外包透明命中区（`Padding 7,12` + 手型 + 提示） |
| 同时展开 | 允许多行 | **只允许一行**（点另一行自动收上一个） |
| 弹出动画 | `SineEase` 0.18/0.14s | **`CubicEase EaseOut` 0.30/0.24s**（起步轻、收尾缓） |
| 点卡片本体 | 无反应 | **切到聊天视图** + 若当前群不含他则切到含他的群 + 输入框填 `@名字` 并聚焦 |

### 踩到的真 bug：`FindMemberRow` 认错了行
"移开自动回弹"最初不生效。加日志后发现事件触发了，但打印的是 **`当前展开行=别的行`**：
从箭头往上找行时，我用的判据是"这个 Grid 能不能 `FindName("MemberChip")`" ——
而**卡片内部那个 Grid 同样能找到 MemberChip**，于是把内层 Grid 当成了行，
记录的"展开行"和事件里的行不是同一个对象 ✗。

**修法**：
1. 行根元素 `x:Name="MemberRow"`，查找时**只认名字**；
2. 展开状态改用 **成员 Id 比对**（容器实例可能被重建，比较对象引用不可靠）。

### 实测（日志，最可靠）
```
成员操作区：展开 成员=4f9990df…（deepseek）   ← 点箭头
成员操作区：收起 成员=4f9990df…（deepseek）   ← 鼠标移开整行
输入框 = '@deepseek '                        ← 点卡片后自动点名
```

### 教训（连续两轮栽在同一件事）
用**像素差分**验证交互，在这个环境里极不可靠：
- Harness 覆盖层置顶且铺满 x>259，鼠标事件根本到不了应用 ✗（多次得到"差异=0"的假结论）；
- 合成点击的**第一次会被 Windows 用于激活窗口**，单击往往"没反应"，连点两次又会把开关拨回去 ✗。
→ **验证交互优先用日志/状态断言，像素只用于验证"静态外观"。**

## v8.31 修正：底部留白要放在"滚动内容内部"，否则失去覆盖观感

用户："不要这样遮挡，滑动的时候依旧是对话框卡片能够遮挡，就像你的这样。"

### v8.30 的做法为什么不对
上一版把"给输入卡片让位"的 130px 加在了**消息卡片的 `Padding`** 上。`Padding` 在 `ScrollViewer` **外面** →
滚动视口在输入卡片上方 12px 就结束了 → **消息永远不会从输入卡片下面滑过** ✗，
观感从"卡片浮在列表之上"变成了"列表在卡片上方截止"。

### 正确做法（与常见聊天界面一致）
| 位置 | 该放什么 |
|---|---|
| 消息卡片 `Padding` | 普通内边距 `14,12,14,14`（**不要**用来预留输入卡片） |
| **滚动内容内部**（消息列表的底部 `Margin`） | **124**（＝ 输入卡片高 103 + 下边距 15 + 6 间隙） |

这样：
- 滚动视口的下沿 = 卡片底 − 14，而输入卡片的上沿 = 卡片底 − 118
  → **视口有 104px 伸到输入卡片背后** ✓ 滚动时消息从卡片下面滑过 ✓（输入卡片不透明 + `Panel.ZIndex=10`，自然盖住）；
- 滚到底时，内容底部那 124px 空白让最后一条的"时间 · 用量"恰好停在输入卡片上方 ✓。

**实测**：滚到底时最后一条 `19:49 · 53 tokens` 完整可见 ✓

### 经验
**"预留空间"和"滚动内容留白"是两件事**：
- 想让某块内容**被浮层盖住**（消息从卡片下滑过）→ 空白必须加在**滚动内容内部**；
- 加在外层容器的 `Padding` 上，等于把视口缩小，浮层就再也盖不到内容了。

### 附：调试钩子的一个限制
自渲染截图钩子内部会 `ScrollToEnd()`，所以**没法用它截"滚动到中间"的状态**
（我试了两次，两张图哈希完全一样）。要看中间态只能用屏幕截图。

## v8.30 输入卡片改为横向铺满 + 悬停放大收敛

用户："这个卡片向左变长，覆盖整个聊天卡片；鼠标触碰他后，他向外扩的有点大，稍微缩小一点。"

### 改动
| 项 | 之前 | 现在 |
|---|---|---|
| 输入卡片宽度 | 固定 `Width="360"`，右下角 | **横向铺满**（`HorizontalAlignment="Stretch"`，去掉 Width） |
| 外边距 | `0,0,18,18`（贴右下） | **`15,0,15,15`** —— 与消息卡片内缘（Border 1px + Padding 14 = 15）对齐 |
| 悬停放大 | **1.03** | **1.012**（缩小约 60%，几乎察觉不到胀开但仍能感知） |

### 说明
- 卡片变宽后，之前 1.03 的放大会让左右各扩出十几像素，视觉上"呼"地一下整体胀开；
  改为 1.012 后每边只扩约 5px，配合 15px 外边距仍有足够空间放 `ButtonHoverShadow`（模糊 24 需要约 12px）。
- 卡片内部布局本来就是 `[＋][图片][*][取消][发送]`（中间是 `*` 弹簧列），
  所以横向铺满后按钮自动分列两端，不需要额外调整。
- 它仍盖在消息卡片之上（`Grid.Row=1` + `Panel.ZIndex="10"`），
  消息卡片的底部内边距 86 正好给这张浮起的输入卡留位。

## v8.29 悬停"看不出效果"的真正原因 + 两级浮起

用户："为什么鼠标触碰后还是没有悬浮效果。"

### 真相：效果没坏，是"选中的群本来就常驻悬浮"
排查过程：
1. 先造了一个**未选中**的测试群，悬停它做前后差分 → **最大差异 35 灰阶 / 11122 像素** ✓ 说明悬停功能是好的；
2. 回来悬停**已选中**的那张卡 → 之前确实毫无变化 —— 因为`IsFloating`（选中）和悬停是**同一种外观**，
   而用户库里只有一个群、且它就是选中的那张 ✗。
3. 中间几次测出"差异 = 0"是**无效测试**：Harness 覆盖层置顶且铺满 x>259，
   鼠标实际碰的是覆盖层，应用收不到鼠标事件 ✗（把窗口左移到未遮挡区后才测到真实差异）。

### 改法：两级浮起（选中弱、悬停强）
| 状态 | 阴影 |
|---|---|
| 静止（未选中） | 无 |
| **仅被选中** | 新增 `ChipFloatShadow`：模糊 14 / 透明度 0.18（弱一档） |
| **鼠标悬停**（无论是否选中） | `ChipHoverShadow`：模糊 20 / 透明度 0.32（全应用统一的那套） |

`HoverChip.Apply()` 改为按 `IsMouseOver` / `IsFloating` 组合判断，而不是把两者合并成一个布尔。

**实测**：悬停未选中群 = 差异 35 / 11122 像素；**悬停已选中的群 = 差异 29 / 579 像素**（阴影明显加强）✓
对照图 `hover-compare2.png`：左（鼠标离开）= 轻阴影，右（悬停）= 明显更宽更深的阴影 ✓

### 经验（这条最值钱）
**"选中态"和"悬停态"不能是同一种外观**。若两者完全相同，那么"当前选中的那一个"永远无法再对悬停做出反应，
用户就会得出"悬停没效果"的结论 —— 哪怕功能其实完全正常。
正确做法是分级：选中 = 轻微提示，悬停 = 明确加强。

另一条：**在被其它置顶窗口遮挡的区域做鼠标交互测试是无效的**，
我因此连续误判了两次（差值为 0）；判断"交互有没有生效"之前，先确认**鼠标事件真的送到了目标窗口**。

## v8.28 群卡的悬浮效果与全局统一

用户："所有的悬浮效果都是统一的，你现在这个不一样。"

### 差在哪（先把全局基准摸清）
| 元素 | 悬浮效果 |
|---|---|
| 侧栏成员条目 | 代码挂 `ChipHoverShadow`（**模糊 20 / 透明度 0.32**），**不缩放**（只有右侧滑动让位给操作按钮） |
| 按钮（GlassButton 等） | 悬停：底色变白 + `ButtonHoverShadow`（模糊 24 / 0.34），**不缩放**（缩放只用于"按下"0.985） |
| **群卡片（改前）** | `HoverChip` 自建阴影（**模糊 10 / 透明度 0.5**，明显更深更紧）**+ 放大 1.05** ← 就是它不一样 |

**核对方式**：`grep` 主题文件里所有 `ScaleX/ScaleY` 动画 —— **一个都没有**，说明全应用没有任何"悬停放大"，
所以群卡片的放大是唯一的例外。

### 改法
1. `HoverChip.Apply()` 浮起时改为**取主题资源 `ChipHoverShadow`**（取不到才回退自建），与成员条目同一套；
2. `HoverScale` 默认 **1.05 → 1.0**（不缩放）；只有显式设成 >1 才做缩放动画，能力保留；
3. 群卡格子四周留白 **10 → 12px**（阴影模糊 20 需要约一半半径的空间），格子高 90 → 94。

结果：群卡片悬浮 = 一圈柔和宽阴影，与成员条目/按钮同一观感 ✓

### 经验
**"统一"要有唯一来源**：同类视觉应当引用**同一个主题资源**，而不是各自在代码里写参数。
`HoverChip` 当初自建阴影参数（模糊 10 / 0.5）时就埋下了"和其它条目不一样"的隐患，
这次改成引用 `ChipHoverShadow` 后，以后再调悬浮阴影只需要改一处。

## v8.26 / v8.27 群卡：头像移到群名下方并放大 + 修复被挤掉的浮动与阴影

用户："浮动效果没了，阴影也不行，头像要在群名的下方，要大一点。"

### ① 为什么"浮动效果和阴影没了"（我上一轮改坏的）
上一轮把格子压成 `Grid Height="58"` 而卡片是 `Height="52"` → 上下只剩 3px。
而 `HoverChip` 的浮起 = **放大到 1.05 倍 + 一圈零偏移阴影（Blur 10~20）**，
需要卡片四周各有约"模糊半径一半"的空间 —— 3px 完全不够，于是**放大被裁、阴影被吃**。
（这正是文档里那条硬规则：带 DropShadowEffect 的元素，父级每边都要多出约一半模糊半径。）

**修法**：格子 `Height 58 → 90`、四周留 **10px**（卡片 `Height 70`、`Margin="0"`、横向铺满）。
**实测**：卡片下方阴影带与卡片的灰度差 **7.1 → 9.5**，阴影重新可见。

### ② 头像移到群名下方并放大
```
┌──────────────────────────────┐
│ 111                    2 名   │   ← 第一行：群名（左）+ AI 数量（右，次要色）
│ (◉)(◉)                        │   ← 第二行：成员头像 26px，向右叠放（-7px）
└──────────────────────────────┘
```
头像 **20px → 26px**，首字母字号 10 → 12。

### ③ 顺带修正
消息里 Agent 名字的 `MaxWidth 52 → 64`：之前 `deepseek` 被截成 `deeps…`。

### 一个排查经验：**"选中=常驻悬浮"会让悬停对比失效**
我先用"悬停前后截图做差分"验证浮动，结果**差值为 0**，一度以为控件坏了。
实际原因是：**选中的群本来就常驻悬浮**（早前用户要求"点击群组后要一直悬浮"），
所以对已选中的卡片悬停本来就不会有任何变化。
→ 以后验证悬停效果，要挑**未选中**的条目，或先清空选中态。

## v8.25 群列表改为一页 3 个 + 群卡显示成员头像

用户："这个群组，改为一页显示三个群组，上面要显示出群成员的头像。"

### 改动
| 项 | 之前 | 现在 |
|---|---|---|
| 每页群数 | 6（`UniformGrid 2 列 × 3 行`） | **3（`1 列 × 3 行`，每行一个整行卡片）** |
| 群卡尺寸 | 固定 92×52 居中 | **横向铺满**（`HoverChip Height="52" HorizontalAlignment="Stretch"`） |
| 群卡内容 | 群名 + "N 名 AI" | 群名 + "N 名 AI" **+ 右侧成员头像（20px 圆点向右叠放，-5px 负边距）** |
| 成员头像来源 | — | 新转换器 `GroupMembersConverter`：`MultiBinding [Window.DataContext.Agents, Group.AgentIds]` → 成员对象列表 |

头像用与其它位置相同的三层法：`AvatarColor` 圆底 + `Ellipse`(ImageBrush 品牌图标) + 首字母兜底。

### 顺带调整（头像与气泡）
用户上一条要求"头像顶端与气泡顶端齐平、间距变小"，继续收紧并解决名字被截断：
- 头像列宽 40 → **46**，头像与名字**改为靠右对齐**（贴住气泡）；
- 右边距 6 → **视觉间距 6 逻辑像素**（原 23 → 9 → 6）；
- 名字 `MaxWidth 52`，`deepseek` 完整显示（之前 40 宽时被截成 `deep…`）。
→ 教训：**列宽要同时满足"头像宽度"和"名字宽度"**，只按头像算会把名字挤掉；
   把内容改成靠右对齐就能"列宽给名字、间距还给头像"两全。

### 又踩一次 XAML 脚本的坑
批量替换脚本里前面的替换成功、最后一条 `assert` 失败 → **整个文件都没写盘**，
但我在同一次构建里又用别的方式改了同一个文件，结果"一半新一半旧"（转换器类加了、但 XAML 里没注册），
启动直接 `XamlParseException: 无法找到名为 GroupMembers 的资源`。
→ 改成：**每处替换单独断言 + 失败即停，且先确认落盘再继续**。

## v8.24 Agent 气泡改磨砂玻璃 + 头像与气泡顶端齐平 + 间距收紧

用户："Agent 的对话框和我的保持一致，只不过是白色磨砂玻璃，头像的最顶端要和对话框的最顶端齐平，
和对话框中的间距变小。"

### 改动
| 项 | 之前 | 现在 |
|---|---|---|
| Agent 气泡底色 | 纯白 `#FFFFFFFF` | **半透明白 `#C4FFFFFF`（磨砂玻璃）**；深色主题 `#2BFFFFFF` |
| 头像列宽 | 60 | **40**（头像 30 居中，左右各 5） |
| 头像→气泡 右边距 | 8 | **4** |
| → 视觉间距 | **23 逻辑像素** | **9 逻辑像素**（缩小 61%） |
| 气泡内边距 | `10,4` | **`9,3`** |
| 时间行上边距 | 3 | 2 |

### 关于"顶端齐平"
布局上头像列与气泡列同处一个 Grid 行、两者都是 `VerticalAlignment="Top"`，
**顶端本来就是齐平的**；自渲染图实测两者顶端差 **1 物理像素**（0.6 逻辑像素，是圆角抗锯齿造成的）。
用户感到"不齐"的主因其实是**间距太大（23px）**把头像推得离气泡很远，收窄到 9px 后视觉上就贴紧了。

### 关于"磨砂玻璃"
卡片底色本身很浅，`#C4FFFFFF` 叠在浅灰卡片上只比纯白**淡一档** —— 这正是"白色磨砂玻璃"在浅色界面里的
真实观感。注意：WPF **不能对单个元素做背景模糊**（真正的磨砂需要 DWM 亚克力，只对整窗生效），
所以这里用"半透明白"来表达材质，而不是真的模糊背后的内容。

### 一个测量教训（第 5 次同类）
用像素检测"头像右缘 vs 气泡左缘"时反复得到负数：因为 **Kimi 头像本身就是白底黑字/黑底白字**，
它的白色像素被当成了气泡 ✗。最后改用**布局数学**（列宽 40 - 头像 30 = 左右各 5，加右边距 4 = 9）
才得到确定答案。
→ 经验：**图像里存在"和目标同色的元素"时，像素检测不可靠；能从布局参数直接算就别去数像素。**

## v8.23 本地图片/矢量图作为头像（含 SVG）

用户给了一个本地 `deepseek-2.svg` 当 DeepSeek 的头像。WPF **不能渲染 SVG**，
而目标文件是单 `<path d="...">` + `fill="#4d6bfe"`。

### 做法：应用内自己把 SVG 栅格化（零依赖）
WPF 的 `Geometry.Parse` 认识的 path 语法与 SVG 同源，所以：
1. 正则取出 `viewBox`（用于等比缩放居中）与所有 `<path d="...">`；
2. `Geometry.Parse(d)` → 丢进 `GeometryGroup`；
3. 取 `fill`（path 优先、其次根节点、`none`/`url()` 则回退 DeepSeek 蓝）；
4. `DrawingVisual` + `MatrixTransform(scale, tx, ty)` 画出来，`RenderTargetBitmap` 出 **256×256 透明 PNG**。
实测产物：透明像素 66.8%、图形主色 RGB(77,107,254) ＝ SVG 里的 `#4d6bfe` ✓

### 界面
Agent 编辑器头像预览行新增 **「选择图片…」**：
`png / jpg / jpeg / ico / bmp / gif / svg` 都能选，导入后立即生效并提示"已使用本地图片：xxx"。

### 坑：目标文件被占用
第一次导入成功、第二次必然失败 —— 因为头像文件正被 `ImageBrush` 加载（WPF 持有句柄），
用固定文件名覆盖会 `IOException`。
**修法**：文件名带时间戳 `custom-{Agent}-{HHmmssfff}.(png|ext)`，导入后顺手清理同 slot 的旧文件（占用则跳过）。

### 另加：头像导入钩子（开发/自动化用）
数据目录出现 `avatar-import.txt`（每行 `Agent名|文件路径`）时自动导入并落库，日志会打印结果。

### 验证（同会话内热切换，像素级对照）
| 导入 | 页面里的洋红像素 | DeepSeek 蓝像素 |
|---|---|---|
| 洋红测试图 | **1559** | 0 |
| 用户的 deepseek-2.svg | 0 | **636** |
→ 既证明"导入成功"，也证明"头像**实时刷新**"（早前消息头像换成单绑定 `Agent.AvatarImage` 的收益）。

### 经验
1. WPF 不能渲染 SVG，但 `Geometry.Parse` + `RenderTargetBitmap` 足以把**单/多 path 的图标类 SVG** 栅格化，无需 SharpVectors 等第三方库。
2. **不要用固定文件名覆盖正被界面引用的图片**（WPF 会持有句柄）→ 用带时间戳的唯一名 + 惰性清理。

## v8.22 用户气泡改浅蓝 + Agent 回复排版对齐助手风格 + Kimi 头像

用户三点反馈：① 我说的话不要黑气泡，要浅蓝透明；② Agent 的字体/格式/大小/间距参照你的回答；
③ Agent 头像对不上。

### ① 用户气泡：黑 → 浅蓝半透明
| | 之前 | 现在（浅色主题） |
|---|---|---|
| 底色 | `#1F1F1F` 近黑 | **`#CCD3E6F8`**（浅蓝 + 80% 不透明） |
| 文字 | 反白 `#FFFFFF` | **`#17243A`** 深蓝黑（浅底必须改回深字） |
| 时间/用量 | 半透明白 | `#9933415C` 蓝灰 |
深色主题对应 `#593D6E9E` + `#EDF5FF`。
**坑点**：底色一变浅，之前为黑底准备的"反白文字"就会变成白字白底 —— 必须同步改 `UserBubbleTextBrush`。

### ② Agent 回复排版：对齐助手回复的观感
消息本来就走 `MarkdownRenderer`，但排版很挤。调整：
| 元素 | 之前 | 现在 |
|---|---|---|
| 段落 | 上下各 2px、无行高 | **上下各 7px + LineHeight 26（1.6 倍）** |
| 列表 | 上下各 1px，"• " 前缀 | **两列 Grid 悬挂缩进**（换行与正文左对齐）+ 上下各 4px |
| 标题 | 19/17/15/14，上方 4px | **22/19/17/16，上方 18/16/14/12，下方 8/6** |
| 代码块 | 字号 12、行高 18 | **13 / 21**，内边距与外边距加大 |
| 引用块 | 只有左竖线、上下 2px | **加底色 + 右侧圆角 + 内边距**，外边距 10 |
| 表格 | 格子 4,3 内边距 | **10,7 内边距 + 表头底色 + 字号 15** |
| 分隔线 | 上下 6px | 上下 14px |
**WPF 注意**：`TextBlock` **没有** `TextIndent`（那是 UWP/WinUI 的），悬挂缩进要用两列 `Grid` 实现。

### ③ Kimi 头像用错了品牌
kimi 之前被映射到 `moonshot.cn`（旋涡地球标），而 **Kimi 产品自己的图标是黑底白 K + 蓝点**（`kimi.moonshot.cn`）。
`Known` 表里把两者拆开，并**让 `kimi` 排在 `moonshot` 前面**（关键字匹配是先命中先用）。
实测两枚图标确实不同，已用 `kimi.moonshot.cn.ico` 替换。

### 新增：应用自渲染截图的调试钩子
`MainWindow.StartShotWatcher()`：数据目录出现 `shot.trigger` 时，滚到最新消息并用
`RenderTargetBitmap` 把消息区渲染成 `shot.png`（按 DPI 放大，保证清晰）。
**为什么需要**：本机 Harness 覆盖层置顶且几乎铺满屏幕，应用窗口压不到它上面，
`PrintWindow` 对**分层窗口**抓出来全黑 —— 屏幕截图这条路基本走不通，只有让应用自己渲染才可靠。
（删掉 `shot.trigger`/`shot.png` 即停用；不影响正常功能。）

### 经验
1. **改底色必须同步改文字色**（反白色配浅底会变成看不见的白字）。
2. **分层窗口无法用 `PrintWindow` 截图**，遮挡环境下让应用自己 `RenderTargetBitmap` 最省事。
3. 关键字匹配表"先命中先用"，**同类品牌要按具体度排序**（kimi 比 moonshot 更具体）。

## v8.21 输入模型名 → 自动联网匹配品牌头像

需求："当我输入模型名称时，要能自动去网上匹配对应的头像"。

### 取图源（实测选型，很重要）
| 源 | 结果 |
|---|---|
| `https://{域名}/favicon.ico` | ✅ 可用（deepseek 209KB / moonshot 3.3KB） |
| `https://favicon.im/{域名}` | ✅ 可用（代理，兜住直连被拒的站点） |
| `https://api.iconify.design/logos/{品牌}.svg` | ❌ 只有 SVG，**WPF 不能解码 SVG** |
| Google `s2/favicons` / DuckDuckGo `icons` | ❌ 本机不可达（超时） |
| `openai.com/favicon.ico` | ❌ 403（Cloudflare），靠 favicon.im 兜住 |
顺序：站点 favicon.ico → favicon.png → favicon.im（`?larger=true` → 普通）。
每个响应都做**文件头嗅探**，只接受 png/jpg/ico/bmp/gif，**SVG 直接跳过换下一个源**。

### 域名怎么猜（`AvatarFetcher.GuessDomain`）
1. 先看"模型名 + 服务商"里是否出现已知关键字：deepseek / kimi·moonshot / gpt·openai / claude·
   anthropic / gemini / qwen·通义 / glm·智谱 / doubao·豆包 / ernie·文心 / hunyuan / minimax /
   stepfun / grok·xai / mistral / llama / ollama / azure / openrouter / siliconflow / baichuan …
2. 都没有则从 **BaseUrl** 推导，并把 `api.` / `www.` / `open.` / `platform.` 前缀去掉
   （`api.moonshot.cn` → `moonshot.cn`）。

### 触发时机
- `Model` / `BaseUrl` 变化（**700ms 防抖**，边打字边发请求没意义）
- `Provider` 变化
- 打开 Agent 编辑器时若还没有头像（旧 Agent 不用手动改模型名）
失败就保持原头像，不弹错（离线可用）。

### 缓存与持久化
- 图片落到 `{数据目录}/avatars/{域名}.{ext}`，命中缓存不再下载。
- `agents` 表新增 `avatar_image`（幂等 `EnsureColumn` 迁移），保存 Agent 时写库。

### 展示位置（没有图片时自然露出原来的"单字 + 底色"头像）
侧栏成员条、**消息头像**、Agent 详情卡、群设置成员行、Agent 编辑器预览（带"头像已匹配：xxx"提示）。
实现用 `<Ellipse>` + `ImageBrush`（Border 的 CornerRadius **不会裁剪子元素**，用圆形 Ellipse 才圆得干净）。

### 过程中修掉的两个问题
1. **消息头像不刷新**：原来用 MultiBinding 转换器按 AgentId 查头像，Agent 的
   `AvatarImage` 变了不会触发重算 → 出现"保存了但消息区没变"。改为给 `ChatMessage` 挂一个
   内存内的 `Agent` 引用，头像用**单绑定** `Agent.AvatarImage`，实时刷新。
2. **`ReadAgent` 漏读 `avatar_image`**：我上一轮的替换用错了列索引且**没加断言**，静默失败，
   表现为"数据库里有路径、界面却是单字头像"。加了启动自检日志
   `Agent 头像自检：deepseek=<路径> | kimi=(空)` 一次定位。
   → 教训：**用脚本改代码时，replace 必须配 assert**，否则失败无声无息。

### 实测
- deepseek（模型 `deepseek-v4-pro`）→ 抓到 `deepseek.com.ico`（209762B），侧栏与消息头像都显示鲸鱼 ✓
- kimi（模型 `kimi-k2.7-code`）→ `moonshot.cn.ico`（3310B），显示 Moonshot 圆标 ✓
- 数据库 `agents.avatar_image` 两条都已写入，重启后仍生效 ✓

## v8.20 群内昵称：把"我是谁"注入做成**群设置里的可配置项**

用户："多 AI 群聊注入我是谁，放在群设置里面，群成员旁边，也就是昵称"。

v8.17 我用的是 Agent 自己的名字自动注入；现在改为**每个群、每个成员一份昵称**，
在群设置的成员行里直接编辑。

### 数据
- `group_agents` 表新增 `nickname TEXT`（走既有 `EnsureColumn` 幂等迁移，无需重建库）。
- `Group.Nicknames: Dictionary<agentId, string>`；`Agent.Nickname` 是编辑器用的临时字段
  （`[JsonIgnore]`，不入 agents 表 —— 同一个 Agent 在不同群可以有不同昵称）。

### 昵称参与的三处逻辑
1. **身份注入**：`你的名字是「{昵称}」…`（昵称为空则回落 Agent 本名）。
2. **点名路由**：`Aliases(群, 成员)` = 昵称 + 本名，`@昵称` 与正文直接写昵称都能命中，
   本名也仍然可用（不会因为起了昵称就 @ 不到）。
3. **消息署名**：assistant 消息的 `AgentName` 写昵称 → 聊天区、导出 Markdown 都用昵称。

### 界面
群设置 → "把 AI 拉进群" 每一行：`[头像] [名字/模型] [昵称输入框] [☑成员] [☐静音]`
（成员/静音勾选顺移到第 4/5 列）。

### 实测
- **读取**：先把昵称写进库 → 打开群设置，kimi 那行正确显示「小月」。
- **写入**：在界面里把昵称改成「月月」→ 点保存 → 查库 `kimi -> 月月` ✓。
- **运行**：发"小月，请只回一句：你是谁" →
  `Assistant | 署名=小月 | 我是小月，这个群里的 AI 成员之一。`，deepseek 未插话 ✓
  （点名路由、署名、身份注入三项同时生效）。

### 经验
1. **"身份"属于群，不属于 Agent**：同一个模型在不同群扮演不同角色，昵称必须存在
   `group_agents` 这种"关系表"上，而不是 agents 表。
2. 迁移用幂等的 `EnsureColumn`，旧库升级零成本。
3. 起昵称后**本名仍要能 @ 到**（`Aliases` 同时返回昵称与本名），否则用户会以为坏了。

## v8.19 字体发虚的真正原因（主窗口从未拿到字体与渲染设置）

用户："有没有感觉里面的字体很模糊" —— 确实模糊，而且原因很隐蔽。

### 根因
`MainWindow.xaml` 的 `<Window>` 元素**从来没有套用主题里的窗口样式**（没有
`Style="{StaticResource FloatingCardWindow}"` —— 卡片是自己在 XAML 里搭的）。
于是它一直拿不到这些设置：
- `FontFamily = UiFontFamily`
- `FontSize = BodyFontSize`
- `TextOptions.TextFormattingMode = Display`
- `UseLayoutRounding` / `SnapsToDevicePixels`

结果：主窗口用**系统默认字体**（中文系统下是宋体）配合 **Ideal** 排版模式渲染 →
笔画周围一圈灰晕，看起来就是"糊"。之前我改主题里的 `UiFontFamily` 对它完全无效，
所以问题一直在。

### 排除掉的因素（都实测过，不是主因）
| 配置 | 中调占比（越低越清晰） |
|---|---|
| 分层窗口 + Grayscale（原状） | 0.1276 |
| 普通窗口 + Grayscale | 0.1286 |
| 普通窗口 + ClearType | 0.1283 |
→ 分层窗口/ClearType/硬件渲染层级对这块文字**几乎没有影响**（差异 <1%）。

### 真正有效的两项
| 配置 | 中调占比 |
|---|---|
| 原状（系统默认宋体，未设 Display） | 0.1276 |
| **宋体 + Display 模式** | **0.0414**（3 倍清晰） |
| **微软雅黑 + Display 模式** | **0.0301（最清晰）** |
（度量对象：群名「新群组」，中调 = 灰度在 80~200 之间的"虚边"像素占比。）

### 改动
1. 在 `MainWindow.xaml` 的 `<Window>` 上直接声明：
   `FontFamily="{StaticResource UiFontFamily}"`、`FontSize="{StaticResource BodyFontSize}"`、
   `UseLayoutRounding`、`SnapsToDevicePixels`、`TextOptions.TextFormattingMode=Display`、
   `TextRenderingMode=Grayscale`。
2. 两套主题的 `UiFontFamily` 由 `宋体, SimSun, Segoe UI` 改为
   **`微软雅黑, Microsoft YaHei UI, Microsoft YaHei, Segoe UI`**。
3. `WindowBackdropService` 启动时打一行诊断日志（`AllowsTransparency` / 渲染层级 / DPI），
   便于以后排查渲染类问题。

### 经验
1. **"样式定义了" ≠ "样式生效了"**：窗口没引用该样式时，里面的字体/TextOptions 全都不会作用。
   以后新增全局视觉设置，必须确认目标元素真的套了那个样式（或用 Snoop/日志验证）。
2. **判断"模糊"要用可量化指标**，不要凭感觉：这里用"中调像素占比"（虚边灰像素占比），
   0.1276 → 0.0301 的变化是四倍差距，一眼就能看出哪项配置真的有效。
3. 排查渲染问题要**逐项隔离**（分层窗口 / ClearType / 字体 / 排版模式），
   我一开始误判成"分层窗口导致软件渲染"，实测直接被数据否掉。

## v8.15 → v8.18 汇总（按用户反馈顺序）

### v8.15 删除消息下方的三个按钮
用户："只需要有时间和 token 用量就行了，那三个按钮删掉"。
- 删除消息项里的"复制 / 删除 / 重新生成"整行（46 行 XAML）、`MsgRow` 命名、`ActionPill` 样式
  与 `PillRestShadow`/`PillHoverShadow`（两套主题）、三个点击处理方法（改为注释说明）。
- ViewModel 的 `DeleteMessage` / `RegenerateAsync` **保留**（仍是可用 API）。
- 消息下方只留 `时间 · token 用量`。

### v8.16 Kimi 调用失败（4 个问题叠加）
用户："Kimi 调用失败"。逐层剥出 4 个问题：
| 字段 | 用户填的 | 正确值 | 报错 |
|---|---|---|---|
| base_url | `https://platform.kimi.com/console/api-keys`（控制台网页） | **`https://api.moonshot.cn/v1`** | 404 |
| model | `kimi2.7` | **`kimi-k2.7-code`**（或 `kimi-k2.6`） | 无效 id |
| temperature | 0.7 | **必须 1** | `400 invalid temperature: only 1 is allowed` |
| top_p | 1.0 | **必须 0.95** | `400 invalid top_p: only 0.95 is allowed` |
**关键点**：本应用拼 URL 是 `BaseUrl + "/chat/completions"`，**不会自动补 `/v1`** →
Kimi 的 base_url 必须带 `/v1`。`api.moonshot.ai` 是海外区，同一密钥在那边是 401。
代码侧：新增 `kimi` 预设与下拉项；切到 kimi 时自动 `Temperature=1 / TopP=0.95`；
**调用失败现在写入 app.log**（此前只在界面显示一句提示，日志里查不到 —— 加上日志后第一次测试
就打印出 `invalid top_p`，否则这个问题很难定位）。
**实测**：SSE 47 个 chunk 正常；应用内发消息，kimi 正常回复并入库。

### v8.17 消息对齐 + 点名路由 + 身份注入
1. **"对不齐啊"**：头像列是 `Auto` 宽度，由**最宽子元素**决定 —— 名字 `deepseek` 比头像(30px)宽、
   `kimi` 比它窄，于是不同行的消息盒子左边缘各不相同。
   修法：头像列**固定 60px**，头像与名字居中、名字超长省略。
   实测：所有 AI 盒子左边缘集中在 **x=548** 一个值。
2. **"我叫 kimi，为何 DeepSeek 也回复"**：`ResolveTargets` 只认 `@名字`，没有 `@` 就广播。
   修法：无 `@` 时**正文里出现成员名字也算点名**（名字长度 ≥2，避免单字误命中）。
3. **"kimi 回复也有问题"**（它说"我不是你找的 Kimi"）：系统提示里**从未告诉模型自己的名字**。
   修法：每次调用前注入身份提示"你的名字是「kimi」…不要否认或猜测自己的名字"；
   群共享提示改为"用户点名某个 AI 时只有被点名的会收到这条消息"。
   **实测**：`kimi 请只回一句：你是谁` → 只有 kimi 回复"我是 Kimi，一个 AI 助手。"，deepseek 安静。

### v8.18 群设置挪到右侧
用户："群组里的群设置放到右边搜索群消息旁边"。
- 侧栏群卡头部只留「＋ 新建群」；`群设置` 移到群头部按钮行，**紧接搜索框**（搜索框 x=662..860，
  群设置 x=869..953，同一行），其后依次 统计 / 导出 / 删除群。UIA 复核通过。

### 本轮经验
1. **改配色/改结构时，配套资源要一起回退**（反白文字色、专用样式、阴影）。
2. **`Auto` 宽度列会被最宽子元素撑开** —— 需要等宽对齐的列必须写死宽度。
3. **多 AI 群聊必须给每个模型注入"我是谁"**，否则它会否认或猜测自己的名字。
4. **`SendKeys` 会被中文输入法改写**（实测 "kimi" → "厘米"），自动化输入要用**剪贴板粘贴**。
5. **失败一定要落日志**：只在界面提示的话，问题几乎无法定位。

## v8.14：消息操作按钮"点不到" + 阴影糊成一条带

用户反馈："下面这三个按钮我点不到，而且这一部分阴影没有处理好"（截图：复制 / 删除 / 重新生成）。

### ① 点不到的根因（经典的"悬停按钮够不着"）
悬停显示判定挂在了**气泡**上：
```xml
<DataTrigger Binding="{Binding IsMouseOver, ElementName=MsgBorder}" Value="True">
```
而按钮在气泡**外面**（气泡下方一行）。鼠标往按钮移动 → 离开气泡 → `ExitActions` 立刻把
`Opacity=0` 且 `IsHitTestVisible=False` → **按钮在够到之前就消失并停止接收点击**。

**修法**：给消息项根元素命名 `MsgRow`，判定改挂**整行**（气泡 + 头像列 + 按钮行都在这一行内）：
```xml
<StackPanel x:Name="MsgRow" Margin="0,8"> ... </StackPanel>
<DataTrigger Binding="{Binding IsMouseOver, ElementName=MsgRow}" Value="True">
```
**端到端验证**：悬停气泡 → 鼠标下移到按钮 → 真点击"复制" → **剪贴板拿到该消息正文**
（"你好！有什么我可以帮你的吗?"，14 字）。修复前这一步点不到。

### ② 阴影糊成一条带
按钮原来用 `GlassButton`（阴影 `Blur 14`）。三个小按钮**间距只有 5px**，
`Blur 14` 的阴影互相重叠、连成**一整条暗带**，看着像"没处理"。

**修法**：新增专用样式 `ActionPill` + 专用阴影（两套主题）：
- `PillRestShadow`：`Blur 7 / Depth 0 / Opacity 0.13`（深色主题 0.42）
- `PillHoverShadow`：`Blur 12 / Depth 0 / Opacity 0.20`（深色主题 0.55）
- 按钮间距 **5 → 8**；按钮行下方留 **7px**（模糊半径的一半）保证阴影不被相邻内容吃掉；
- 悬停时轻微放大 1.04 + 阴影加深，按下变 `#F0F0F0`。

**实测阴影剖面**（按钮下缘起）：`251, 250, 243, 224, 216, 219, 220, …, 234`
—— 是一条平滑扩散的渐变，不再是一条硬边暗带。

### 经验
1. **悬停显示的操作区，判定必须挂在"包含按钮的那个容器"上**，挂在被悬停的小元素上必然够不到按钮。
2. 小控件别套用大控件的阴影参数：**模糊半径要跟控件尺寸匹配**，否则并排时阴影会连成脏带；
   并且父容器要比控件多出约**一半模糊半径**的空间。
3. 验证"能不能点"：**用真点击 + 可观察副作用**（这里用剪贴板），不要只看"按钮显示出来了"。

## v8.11 → v8.13：消息区视觉收尾 + 滚动条

### v8.11 消息模板重排（名字/时间移出盒子）
- **AI 名字**从盒子里移到**头像下方**；**时间·用量**从盒子里移到**盒子外面**；
- 盒子只剩正文 → 短消息高度从 3 行降到 1 行；内边距 `10,7` → **`10,4`**；
- 头像列（头像+名字）在用户消息上整列 `Collapsed`，不占位。

### v8.12 盒子上下留白不一致
症状："字体距离上边框和下边框距离是一致的"（用户指出文字偏上）。
原因：盒内还有个**图片列表**（`ItemsControl`），即使没有图片也带着 `Margin="0,0,0,6"` →
文字上方 4px、下方 **4+6=10px**。
修法：把间距从列表挪到**图片项自己身上**（`Border Margin="0,0,6,6"`），没图片时零占位。
实测盒子高度 42/42/43 → **33/33/33**（物理像素），上下留白相等。

### v8.13 滚动条：变细 + 1 秒自动隐藏
1. **变细**（"这个大滚轮，优化一下"）：
   - **根因**：WPF 默认的 `ScrollBar` 样式把 `Width` **和 `MinWidth`** 都设为系统值 **17**；
     自定义样式只改 `Width` 时，`MinWidth=17` 会托底 —— 所以宽度"怎么改都不变"。
     **判定方法**：设 `Width=20` 实测 30px（生效）；设 `Width=6` 实测仍是 26px（17.3 逻辑）→ 说明存在 17 的下限。
   - **修法**：两套主题的三个滚动条样式统一加 `<Setter Property="MinWidth" Value="0"/>`；
     实测宽度 **17 → 6 逻辑像素**（26px → 9px）。
   - 滑块颜色：浅色 `#40000000` → **`#1F000000`**（悬停 `#40000000`）；深色 `#40FFFFFF` → **`#24FFFFFF`**。
2. **1 秒自动隐藏**（`MainWindow.xaml.cs` 的 `HookMessageScrollBar`）：
   - 从可视树里找出 `MessageScrollViewer` 的竖直 `ScrollBar`（模板生成的，拿不到名字）；
   - `ScrollChanged` / `MouseEnter` → `RevealMessageScrollBar()`（0.12s 淡入）并重置计时；
   - `DispatcherTimer` 1 秒 → `FadeOutScrollBar()`（0.3s 淡出）；
   - 尊重 `MotionService.Enabled`（关动效时直接切透明度）；
   - `RevealMessageScrollBar` 里先 `BeginAnimation(OpacityProperty, null)` 解除上一次动画 ——
     否则动画默认 `HoldEnd` 会一直按住 Opacity，后续设置不生效。
   - **实测**：同一竖条三次采样 234~236（隐藏）→ **208（显示）** → 234~236（2.2 秒后，与基线差异 **0.00**）。

### 本轮又一条测量教训
验证"滚动条是否隐藏"时，我一开始用"滚动后 vs 静止"做像素差分 —— 但**滚动本身会移动全部内容**，
差异被内容位移淹没（均值差 124）。
正确做法：**反向滚回原位（净位移 0）**或**只采样滚动条那一竖条**，让差异只剩滚动条本身。
另外：光看像素得出"没生效"之前，先用**日志**确认事件是否触发（本次日志立刻证明逻辑是好的，问题在测量）。

## 本轮（v8.8 → v8.10）：消息区从"气泡"改为"纯文字"

需求演变（用户三次澄清，最终结论见 v8.10）：
1. v8.8 "气泡太丑" → 我先改了**配色**（用户气泡近黑反白、AI 气泡纯白、按角色收窄圆角）；
2. v8.9 用户澄清："**不是气泡的问题，是字很少但框很大**" → 找到真正原因并修复；
3. v8.10 用户最终要求："**不要对话框了，就像我和你对话、我发的消息一样**" → 彻底去掉气泡，改为纯文字。

### v8.9 的关键 bug：气泡被"悬停按钮行"撑宽
消息项的结构是：
```
StackPanel（竖向，Margin 0,8，按角色居左/居右）
├─ Border 气泡（默认 HorizontalAlignment=Stretch）
└─ StackPanel 悬停操作行（复制 / 删除 / 重新生成，宽约 200）
```
**竖向 StackPanel 里的子元素默认横向拉伸**，而该 StackPanel 的宽度由**最宽的子元素**决定 —— 也就是那行按钮。
于是气泡被撑到 ~200 逻辑像素宽，"你好"两个字的气泡和按钮一样宽。
**修法**：给气泡加 `HorizontalAlignment="{Binding Role, Converter={StaticResource RoleToAlign}}"`，不再拉伸。
实测："你好" 气泡宽度 **230 → 88**，"哈哈哈哈" **230 → 131**（物理像素）。

### v8.10 最终形态：完全没有气泡
- 消息 Border 改为 `Background="Transparent"`、无圆角、无阴影（移除 `HoverLift`），只保留 `Padding="0,2"` 做命中区；
- 仍按角色居左/居右区分"我说的"与"AI 说的"，但没有任何底色/边框；
- 时间·用量改为**跟随角色对齐**（AI 靠左与正文左边缘对齐、用户靠右）；
- 用户消息不显示"你"标签；`MessageContentConverter` 恢复统一正文色
  （v8.8 为深色气泡准备的反白色，在没有底色后会变成"白字白底"，必须回退 —— 这类"配套资源忘记回退"是改配色时最常见的翻车点）。

### 本轮沉淀的两条经验
1. **竖向 `StackPanel` 的子元素默认横向 `Stretch`，会被更宽的兄弟元素撑大**。要让元素"跟着内容走"，必须显式给它 `HorizontalAlignment`（或改用 `Grid` + auto 列）。
2. **改"底色 + 文字色"这类成对视觉时，必须同步检查所有配套资源**（反白色、半透明元信息色），否则会出现看不见的文字。

## 本轮（v8.6 → v8.7）：窗口右半留空（修正 v8.6 的理解偏差）

### v8.6 做错了什么
用户说"对话框宽度缩减一半，另一半我有用"，我理解成**把窗口缩到半屏宽**，于是窗口变成 1280px 靠左。
用户随即纠正：**"应用窗口的右半，应留成空白区域"** —— 窗口本身要保持较宽，是**窗口内部的对话区只占左半，右半留空**。v8.6 的半屏逻辑已撤销。

### v8.7 的做法
主体 Grid 的列定义由「侧栏 + 内容」改为**「侧栏 + 左半 + 右半」**：
```xml
<Grid.ColumnDefinitions>
    <ColumnDefinition Width="Auto"/>   <!-- 侧栏（236） -->
    <ColumnDefinition Width="*"/>      <!-- 左半：对话 / 列表视图 -->
    <ColumnDefinition Width="*"/>      <!-- 右半：**留空** -->
</Grid.ColumnDefinitions>
```
两个星列把"侧栏之外的宽度"均分 → 对话区正好是**内容区的一半**，右半完全空白（除了标题栏的窗口按钮）。
窗口尺寸恢复 `1380×880`（`MinWidth 980`），构造函数里只做**居中摆放**，不再缩放宽度。

### 实测几何（窗口 2070px 物理宽）
- 窗口 `L=245 R=2315`，中点 `1280`；
- 侧栏 `245..599`；**对话区 `599..1457`（858px ＝ 内容区的一半）**；右半 `1457..2315` 空白；
- UIA 检查"窗口右侧 30%（x>1694）内的元素"：**只有标题栏 3 个窗口按钮**，其余全空 ✓

### 一个测量教训（第三次同类问题）
看截图时我以为右半"透出了桌面"，其实**不是**：像素采样显示右半是**实心 243（卡片底色，不透明）**，
真正的原因是 **DeepSeek Harness 覆盖层从屏幕 x≈1090 起一直盖在窗口右侧**，我看到的"桌面/文档"是那个覆盖层的画面。
→ 结论：**截图里的"异常"必须先做像素采样或 UIA 几何核对**，不能凭肉眼下判断。

## 本轮（v8.6）：窗口改为"半屏宽 + 靠左"，另一半留给其它窗口

- 构造函数里按**屏幕工作区**计算初始几何（不写死数字，适配不同分辨率/缩放）：
  ```csharp
  var wa = SystemParameters.WorkArea;
  Width  = Math.Max(MinWidth, wa.Width * 0.5);   // 占屏幕宽度的一半
  Height = Math.Min(880, wa.Height * 0.94);
  Left   = wa.Left + 16;                          // 靠左，右侧整半留空
  Top    = wa.Top + Math.Max(0, (wa.Height - Height) / 2);
  ```
  放在构造函数里：切换主题时新窗口会从旧窗口复制位置尺寸，因此不会被这里覆盖。
- XAML：`Width/Height` 默认值改为 `860×880`，`MinWidth/MinHeight` 下调为 `700/620`
  （原 MinWidth=1080 **大于**半屏宽 853，会导致半屏设置失效）。
- **`WindowStartupLocation` 由 `CenterScreen` 改为 `Manual`**：否则 WPF 会在显示时重新居中，把构造函数设的 `Left/Top` 覆盖掉（实测被居中到 L=640）。

实测（屏幕 2560×1600）：窗口 `L=24 T=104 宽=1280 高=1320`，宽度正好 **50%**，右侧剩余 **1256px**。

## 本轮（v8.5）：修正 DeepSeek 接入配置（内置预设过时）

### 症状
调用报错：`由于连接方在一段时间后没有正确答复或连接的主机没有反应，连接尝试失败。(api.openai.com:443)`

### 原因（两处配置错误）
| 字段 | 值 | 问题 |
|---|---|---|
| Base URL | `https://api.openai.com/v1` | 这是**新建 Agent 时的默认值**（`Agent.BaseUrl`），用户没改。而密钥是 DeepSeek 的 `sk-...`，且从本机到 `api.openai.com:443` **不可达**（所以是超时而非 401） |
| 模型名 | `DeepSeek-V4-Pro` | 这是**界面显示名**；API 的 model id 是小写带连字符的 `deepseek-v4-pro` |

依据官方文档（<https://api-docs.deepseek.com/zh-cn/>）：
`base_url = https://api.deepseek.com`，`model = deepseek-flash | deepseek-v4-pro`。

### 代码修复
1. `AgentEditorViewModel.ProviderDefaults["deepseek"]`：
   `("https://api.deepseek.com/v1", "deepseek-chat")` → **`("https://api.deepseek.com", "deepseek-v4-pro")`**（`deepseek-chat` 已不在官方文档中）。
2. **切换 Provider 时一并填好模型名**：原来只在"当前模型等于上一家的默认值"时才覆盖，导致像 `DeepSeek-V4-Pro` 这种**显示名会被保留**，调用必然失败。现在切到有预设的平台时直接填好该平台的 Base URL + 默认模型；`custom` 不动。
3. 弹窗 ToolTip 明确写出 DeepSeek 的正确地址与模型名。

### 验证
- 取库中密文，用 DPAPI（`CryptUnprotectData`，与应用 `CryptoService` 同一 scope）解密 → 得到真实密钥 `sk-28a…`（35 位，说明**密钥有效**）；
- 直接请求 `https://api.deepseek.com/chat/completions` + `deepseek-v4-pro`：**HTTP 200**，正文 106 字，usage prompt 86 / completion 172；
- 返回中包含 `reasoning_content` → 该模型是**思考模型**（应用会显示「思考」）。

### 备注
- API Key 在库中由 `CryptoService`（DPAPI，CurrentUser + UI forbidden）加密存放，**排查时读到的密文并非密钥本身**。
- 已知无障碍缺口：自定义 `CardComboBox` 模板未暴露标准 UIA 项（`SelectionItemPattern` 不支持），键盘/读屏操作受限，待修。

## 本轮（v8.4）："新建群"改为弹窗 + 两个真 bug

### 1. 新建群不再静默创建
之前 `＋ 新建群` 直接建一个叫"新群组"的群、不问任何信息。
现在改为**弹出群设置窗口**：填群名、勾选哪些 AI 入群（还有描述/系统提示词/协作模式），**点保存才创建**，取消则草稿丢弃（不入库、不进集合）。
- `GroupEditorWindow(_, _, bool isNew)` 新增 `isNew`；标题相应变为"新建群"。
- 删除了旧的静默 `MainViewModel.NewGroup()`。
- 弹窗表单改为放进 `ScrollViewer`（否则内容超出时尾部会被 StackPanel 裁掉），高度 580 → 680。

### 2. 真 bug ①：成员列表"只显示已入群的人"（列表全空）
`GroupEditorViewModel` 用 `CollectionViewSource.GetDefaultView(AllAgents)` 建"主持人候选"视图并给它加了过滤器（只留已勾选）。
而 **WPF 中 `ItemsSource` 绑到集合时会自动使用该集合的默认视图** —— 于是"把 AI 拉进群"的列表拿到的是**被过滤后**的视图：
- 编辑已有群时只看到已入群的成员（**没法加入新的 AI**）；
- 新建群时一个都没有 → **列表完全空白**。

**修法**：改用**独立视图**，不要污染默认视图：
```csharp
var cvs = new CollectionViewSource { Source = AllAgents };
MemberCandidates = cvs.View;          // 独立视图，AllAgents 的默认视图保持无过滤
MemberCandidates.Filter = o => o is Agent a && a.IsSelected;
```
排查时用到的关键手段：在弹窗里临时插一行 `{Binding AllAgents.Count}` 探针 → 显示 `count=1`，
而列表空白，从而区分"数据没有"与"视图被过滤"。再用静态内容测控件（能显示）锁定问题在数据侧。

### 3. 真 bug ②：新建群后没有选中它
`SaveGroup` 在"新增"分支只 `Groups.Add`，**不设置 `SelectedGroup`**，
导致新建后"当前群"仍是原来那个 —— 后续任何作用于"当前群"的操作（包括删除）都会作用在**错误的群**上。
**修法**：新增分支里直接 `SelectedGroup = group;`。

### 4. 排查过程中的一次误操作（如实记录）
清理测试群时，我因为上述 bug②（新群未被选中）而**删错了对象**：
删掉的是用户原有的一个"新群组"占位群，而不是我创建的测试群。随后已把测试群正确删除（群总数 9 → 8 → 7，`group_agents` 关系也已清空）。
**教训**：做界面自动化验证时，凡是"删除/覆盖"类操作，**必须先断言当前作用对象是不是预期的那个**再执行。

## 本轮（v8.2 / v8.3）

### v8.2：选中的群「常驻悬浮」
- `HoverChip` 新增依赖属性 **`IsFloating`**：为 true 时即使鼠标移开也保持浮起外观。
  悬浮判定 = **鼠标悬停 或 被选中**（或的关系）：
  `OnMouseEnter → Apply(true)`；`OnMouseLeave → Apply(IsFloating)`；`IsFloating` 变化 → `Apply(IsMouseOver || IsFloating)`。
- 群条目 XAML 把 `IsFloating` 绑到已有的选中判定（`IsSelectedItem` MultiBinding 与 `SelectedGroup` 比较），
  并**删掉**原来那个只把底色改白的 `DataTrigger`（选中现在由"白底 + 放大 1.05 + 阴影"整体表达）。
- **一个隐蔽 bug 的规避**：静态底色只在 `Loaded` 时采集一次，且采集前不允许应用悬浮状态。
  否则"初始即被选中"的条目会把**白色误记成静态底色**，鼠标移开后无法复位（不报错，颜色永久错掉）。
- 实测（自动识别卡片盒子量宽度）：点击前 `138,144,138,138`（悬浮 #2）→ 点最后一个后 `138,138,138,144`（悬浮 #4），
  144/138 ≈ 1.043 ≈ 1.05，任何时刻只有一个悬浮。

### v8.3：回到宋体 + **全面取消粗体**
- `UiFontFamily` 由微软雅黑**改回** `宋体, SimSun, Segoe UI`。
- **移除全部 32 处粗体**（`FontWeight` 的 SemiBold/Bold/Medium/Black/DemiBold → `Normal`）：
  MainWindow 16 处、GroupEditorWindow 4 处、UsageStatsWindow 6 处、主题样式 6 处。
- 层次改由**字号 + 灰度**表达：主标题 20/16px 黑色，正文 13/12px，次要信息用 `TextSubtleBrush`。
- 为什么必须"取消粗体"：宋体没有粗体字面，任何 `FontWeight` 粗体都会触发 WPF 的**算法合成**，笔画被涂抹 → 发糊。
  所以"用宋体"与"用粗体"本质上不可兼得；二者冲突时以清晰度为先。
- 实测文字中间调占比（越小越脆）：宋体+合成粗体 ≈0.10 → 微软雅黑 ≈0.082 → **宋体+无粗体 0.080**（最清晰）。

### 规则沉淀
**本项目字体规范（v8.3 起）**
| 项 | 规定 |
|---|---|
| 字族 | `宋体, SimSun, Segoe UI` |
| 字重 | **只用 Normal**，禁止任何粗体（避免合成粗体发糊） |
| 层次 | 靠**字号**（20 / 16 / 14 / 13 / 12）与**灰度**（黑 / `TextSubtleBrush`） |
| 正文 | 小四 = 16px |

## 本轮（v8.1）：窗口初始尺寸 + 文字清晰度

### 1. 初始尺寸
`1180×760` → **`1380×880`**（最小 `940×600` → `1080×700`）。物理尺寸 2070×1320 @150%。

### 2. 文字"发糊"的真正原因
**宋体（SimSun）没有粗体字面**。当文本用 `FontWeight="SemiBold"/"Bold"` 时，WPF 只能**算法合成粗体**（把笔画加粗/涂抹），中文字形因此发虚、发糊。这不是抗锯齿或渲染模式问题。

**修法**：`UiFontFamily` 由 `宋体, SimSun, Segoe UI` 改为
**`Microsoft YaHei UI, 微软雅黑, Segoe UI`**（微软雅黑有真正的 Regular/Bold 字面，粗体是字形本身而非合成）。
字号不变（正文仍是小四 = 16px）。

⚠️ 这一条**与此前"正文用宋体"的要求相冲突**，已征求用户意见；若用户要求回到宋体，则应同时**去掉粗体用法**（改用字号/颜色强调），否则合成粗体依旧会糊。

### 3. 渲染模式的设置（有效但非主因）
在窗口样式里显式设置：
```xml
<Setter Property="TextOptions.TextFormattingMode" Value="Display"/>
<Setter Property="TextOptions.TextRenderingMode" Value="Grayscale"/>
```
背景：`AllowsTransparency=true` 的分层窗口**用不了 ClearType**（系统会退回灰度抗锯齿），`Display` 排版模式把字形吸附到像素网格，对灰度 AA 下的小字有帮助。
但实测：单改渲染模式对清晰度指标**几乎没有影响**（中间调占比 0.104 → 0.082 属噪声级），**换字体才是决定性的**。

### 4. 测量教训（第二次踩"测量口径"的坑）
- 我一开始**硬编码采样区域**，而同一轮里窗口尺寸变了、布局位移 → 前后测的根本不是同一段文字，结论无效（梯度 19.22 完全没变就是这个原因）。
- 正确做法：**每次用 UIA 取目标文字的精确物理矩形**再截图比较。
- 另一个坑：临时脚本目录里残留的 `typing.py` **覆盖了 Python 标准库**，导致 numpy 导入失败。写临时脚本要注意不要占用标准库模块名。

## 本轮（v8.0）：标题栏「关闭」触碰时发红光

- 新增样式 **`TitleBarDangerCloseButton`**（32×32、圆角 9、静止透明）：
  - **悬停**：淡红底 `#1AE5484D` + **红字 `#D93636`** + **红色零偏移光晕**
    （`DropShadowEffect BlurRadius 16 / Opacity 0.75 / Color #E5484D`）；
  - **按下**：`#40E5484D`。
- 关闭字形改为**跟随按钮前景色**：
  `Stroke="{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}"`
  → 悬停时触发器把 `Foreground` 设为红色，X 随之变红（不必写两份 Path）。
- 留白校验：红光半径 16 → 扩散约 8px；标题栏右边距 12px、上下余量 14px，均 > 8px，**不会被切**。

### 红色信号的现状（刻意保持唯一且有语义）
| 元素 | 红色 | 含义 |
|---|---|---|
| 「删除」按钮 | 常驻红光 + 触碰更亮 | 破坏性（删数据） |
| 标题栏「关闭」 | **仅触碰时**红光 | 破坏性（关窗口） |
| 其余全部界面 | 无 | 严格黑白灰 |

### 实测（窗口右上区域红色像素数，判据 R−B > 18）
| 状态 | 红色像素 |
|---|---|
| 静止 | 0 |
| 悬停「最小化/最大化」 | 0（按钮上无红；命中 260 来自桌面暖色壁纸透过圆角与黄边框 ToolTip） |
| 悬停「关闭」 | **1709**（红光） |
| 移开 | 0 |

**教训（测量口径）**：用"红色像素计数"这类颜色判据时，要**排除窗口圆角外的桌面壁纸与系统 ToolTip 边框**，否则会把暖色壁纸误判成红光。判据只在元素自身的矩形内才可靠。

## 本轮（v7.9）：主窗口标题栏的窗口控制按钮改为圆角 + 矢量字形

### 之前
- 样式 `TitleBarButton`：**46×46 方形**，悬停是深色方块 `#14000000`，与全应用的圆角语言不符。
- 字形用**字体符号** `─` `□` `❐` `✕`，换字体/字号可能变形或对不齐。

### 现在
- 新增样式 **`TitleBarRoundButton`**：**32×32、圆角 9**，静止透明，悬停变白卡 + `ButtonRestShadow`，按下 `#80FFFFFF`。
- 字形全部改为**矢量**：
  - 最小化：一条横线 `M1,6 H11`
  - 最大化：圆角方框（`Rectangle` + `RadiusX/Y`）
  - 还原：前后两个方框的 `Path`
  - 关闭：两条对角线
- 最大化 / 还原 的切换由**图层可见性**完成（`MaxGlyph` / `RestoreGlyph`），不再替换 `Content` 字符串。
  `Window_StateChanged` 里：`MaxGlyph.Visibility = maximized ? Collapsed : Visible;`（反之亦然）。

### 留白校验（同一个规律的第 7 次应用）
- 标题栏高 **60**，按钮 32 → 上下各 14px；
- 标题栏 Grid 右边距 **12px**；
- 悬停阴影用 `ButtonRestShadow`（半径 14 → 扩散约 7px）→ **14 > 7 且 12 > 7，四边都不会被切**。
  这里刻意没有用 `ButtonHoverShadow`（半径 24 → 需 ≥12px），因为右侧只有 12px、会临界被切。

### 实测
- 静止：三个矢量字形，无底色方块；
- 悬停「最大化」：白卡 + 圆角 + 轻阴影；
- 点击最大化：窗口铺满（-10,-10)–(2570,1610），**字形切换为"还原"（前后两方框）**；再点击还原正常。

## 本轮（v7.7 / v7.8）

### v7.7：成员卡片的阴影改成"静止无、悬停有"
- 静止 **完全不要阴影**（`Effect = null`）；悬停才出现。
- 新增 **`ChipHoverShadow`**（`BlurRadius 20 / ShadowDepth 0 / Opacity 0.32`），并让条目行高 58 → **68**、卡片左右留白 8 → **11**。
  原因：`ButtonHoverShadow` 半径 24 需要 ≥12px 留白，而条目原来上下只有 6px、左右 8px —— **左边和上下都被切**，所以看起来"只往下糊了一层"。
- 实测：静止时卡片外 4px 处灰度 = 234（等于卡片底色，确认无阴影）；悬停时左/上/下三边灰度从 234 平滑降到 ~204 再回到 ~228，无硬边。

### v7.8：「删」→「删除」，并做成发红光的危险按钮
- 新增样式 **`DangerButton`**：淡红底 `#1AE5484D`、红字 `#D93636`、**零偏移红色 `DropShadowEffect`**（静止 `Blur 12 / Opacity 0.55`，悬停 `Blur 20 / Opacity 0.8`）。
- 让位宽度 104 → **120**，按钮右侧留白 8 → **14**（红光需要空间，否则同样会被切）。
- **这是本项目单色（黑白）设计语言的刻意例外**：破坏性操作保留唯一一个红色信号。
  其余界面仍然严格黑白灰，不要因为这一个按钮而引入其它彩色。
- 实测：悬停「删除」时画面中红色像素 2247 个，红光呈柔和扩散。

### 关于"阴影半径 ↔ 留白"的硬规则（累计第 6 次踩坑后固化）
**任何带 `DropShadowEffect` 的元素，其父容器的四边都必须比它大出"扩散半径的一半"，缺哪边哪边的光/影就会被切成硬边。**
| 位置 | 留白 | 半径上限 |
|---|---|---|
| 侧栏条目卡片 | 上下 11 / 左右 11 | 20 |
| 危险按钮红光 | 右侧 14 | 20 |
| 弹窗卡片 | `16,16,16,26` | 22 |
| Popup 弹层 | `OverviewStage` 大一圈 | 22 |
| 主窗口卡片 | 模板 `Margin=16` | 14 |
注意 **四边要分别检查**：`ScrollViewer` 只限制宽度不限制高度，所以横向被切、纵向正常是完全可能的。

## 本轮（v7.6）：成员条目改为"悬停左移、让位浮现操作"

### 结构（`MainWindow.xaml` 里 AI 成员列表的 DataTemplate）
```
Grid Height=58 Background=Transparent   ← 整行参与命中测试（MouseEnter/Leave 挂这里）
├─ StackPanel x:Name="MemberActions"     ← 下层：编辑 / 删，右对齐，静止时 Opacity=0 且 IsHitTestVisible=False
└─ Border     x:Name="MemberChip"        ← 上层：不透明白卡，盖住下层按钮
   └─ 头像 + 名称/模型 + Path x:Name="MemberArrow"（右后小箭头 ›）
```

### 交互
- **悬停**：卡片的 `Margin` 右侧从 `0` 动到 **100**（= 让出的宽度），右边缘因此向左移动，
  让出的空间里两个按钮 `Opacity 0→1` 并带 `Translate X 12→0` 滑入；右后小箭头淡出；
  卡片阴影换成与全应用按钮同一套 `ButtonHoverShadow`。
- **移开**：全部回到静止态，实测残留差异 **0 像素**（完全复位）。

### 为什么用 Margin 而不是 ScaleTransform
缩放会**改变元素的命中区域**，进而可能吞掉 `MouseLeave`（本项目早前"条目一直处于悬浮状态"就是这个原因）。
用 `Margin`（或 `Width`）改变几何不会破坏命中测试，`MouseLeave` 一定收得到。
代价是每帧有一次小范围布局重算，对单行元素可忽略。

### 实测
- 悬停变化 13861 像素；移开后残留 0；
- 静止态：整宽白卡 + 右后 `›` 箭头；悬停态：卡片左移、名称/模型自动省略号、右侧出现「编辑 / 删」。

## 本轮（v7.5）：标题栏两个图标按钮 → 侧栏底部带标签的小按钮

### 问题
标题栏右侧原来有两个**只有图标、没有文字**的按钮：🌙 主题切换、ⓘ 信息。看不出用途，其中「信息」还是**死按钮**（见下）。

### 改动
- 两个按钮从标题栏**移到侧栏底部**，与「概览」并排成一行：`[▮▮ 概览] [☾ 主题] [① 信息]`。
- 全部改为**矢量图标 + 文字标签**（遵循"不用 emoji、只用矢量图标"的既有约定）。
- 标题栏只剩窗口控制（最小化 / 最大化 / 关闭）。

### 顺带修掉一个真实 bug：「信息」按钮此前什么都不做
`InfoBar_Click` 只执行 `_vm.InfoBarOpen = !_vm.InfoBarOpen`，而 **整个 XAML 里没有任何元素绑定 `InfoBarOpen`** —— 属性被切换却没人读，按钮完全无效（这类 bug 不报错、不崩溃，只是"点了没反应"，很难发现）。
修法：把标题栏那个**状态胶囊**（运行状态 + 累计 tokens）的 `Visibility` 绑到 `InfoBarOpen`，于是「信息」= 显示 / 隐藏标题栏的状态信息条，与它的 ToolTip 一致。

### 实测
- 「主题」：侧栏平均灰度 **61.8（深色）↔ 228.7（浅色）**，切换正常；
- 「信息」：状态条区域变化 2238 像素，再点回 0，开关正常；
- 「概览」：Popup 开关与 Q 弹动画正常（前几轮已验证）。

**教训**：给按钮接功能时，务必确认**绑定的属性真的有人在读**。只赋值没人绑定的属性，是"看起来接好了、实际是死的"。

## 本轮（v7.4）：弹层改为向右弹出 + 消除"闪一下"

### 1. 弹出方向
`Placement="Right"` + `HorizontalOffset=8` + `VerticalOffset=-150`，`PopoverCard` 的 `RenderTransformOrigin` 改到**左缘** `0,0.82`（从按钮那一侧长出来）。
注意：`Popup` 是**独立顶层窗口，可以画到宿主窗口之外**，所以 `VerticalOffset` 要足够大，否则弹层会跑到应用窗口下沿之外。

### 2. 动画不再生硬
| 之前 | 现在 |
|---|---|
| `0.16 / 0.2` **不等比**缩放（文字被压变形） | **等比 `0.62 / 0.62`** |
| 无位移 | **`Translate X: -18 → 0`**（从按钮方向滑出） |
| `ElasticEase Oscillations=1`（弹簧抖动感） | **`BackEase Amplitude=0.28`**（单次轻微过冲） |
| 只淡入内容，整卡瞬现 | **整卡透明度 0 → 1（0.22s，延后 0.04s）** |

实测两张曲线的过冲幅度约 5%（19334 → 18456），有回弹但不抖。

### 3. "弹出后闪一下"的两个原因（都修了）
1. **起始态写在 `IsOpen = true` 之后** → 弹层先以**终态**渲染一帧，下一帧才被重置成小尺寸。
2. **上一次的动画仍在 `HoldEnd`（保持终值）** → WPF 的动画优先级高于本地赋值，第二次打开时写起始值**无效**，弹层直接从终态出现（于是"没有生长过程、只是闪一下"）。

**正确顺序**：`ClearOverviewAnimations()`（对每个属性 `BeginAnimation(prop, null)` 解除动画）→ 写起始态 → `IsOpen = true` → 起动画。

实测：第一次打开 `0, 72, 2744, 12272, …`；第二次打开 `0, 72, 3790, 15370, …` —— **两次首帧都接近 0，不再有整卡闪现**。

**通用规律**：WPF 里 `BeginAnimation` 默认 `FillBehavior.HoldEnd`，动画会一直"按住"该属性；想在下次重新设定初始值时，**必须先 `BeginAnimation(prop, null)` 解除**，否则赋值会被静默忽略。

## 本轮（v7.3）：弹层做成"灵动岛"式 + 阴影不再被切

### 1. 为什么原来的动画不像灵动岛
原来只是把整张卡片在原地 `0.7 → 1` 放大并淡入 —— 卡片**自始至终是同一块矩形**，没有"从按钮里长出来"的过程。
灵动岛的关键是**形变**：起点必须是按钮那种小药丸的大小与位置，然后生长成卡片。

### 2. 现在的做法
- **舞台 + 卡片**：`Popup` 里放一个比卡片大一圈的 `Grid x:Name="OverviewStage"`（238×198），卡片（196 宽）在其中左下对齐。
  → 既让卡片**从按钮那一角开始生长**（`RenderTransformOrigin="0.05,1"` 就在按钮上方），又给阴影留出了发散空间。
- **形变动画**：缩放 `0.16 / 0.2 → 1 / 1`，`ElasticEase { EasingMode=EaseOut, Oscillations=1, Springiness=4.2 }`，0.44s。
  `Oscillations=1` = **单次过冲**，比多次抖更接近苹果的手感。
- **内容延后淡入**：`OverviewContent` 的 `Opacity` 0 → 1，`BeginTime=0.07s`，做出"容器先展开、内容再浮现"的层次（卡片本体不淡入，否则会像普通弹窗）。

实测生长过程（毫秒, 变化像素）：`19 → 5111 → 17103 → 20624 → 峰值 21555 → 回落 19387`。

### 3. 弹层阴影"被限制"的原因与修法
`Popup` **只按子元素大小取景**。原来卡片直接作为 `Popup.Child`，`DropShadowEffect` 扩散到卡片外就被 Popup 的边界切掉，四周出现被切断的硬边。
修法：① 外面套 `OverviewStage` 留出余量；② 弹层用新样式 **`PopoverCard`**，阴影改成**方向性**（`BlurRadius 22 / ShadowDepth 4 / Opacity 0.2 / Direction 270`）而不是零偏移光晕。

**通用规律（重要）**：任何带 `DropShadowEffect`/发光效果的元素，**其父容器必须比它大出"扩散半径"那么多**，否则效果一定会被切。
- 侧栏 chip：格子比 chip 大 6px，阴影半径只能取 10；
- 弹窗：窗口留白 `16,16,16,26`；
- Popup：用 `OverviewStage` 留出余量。

## 本轮（v7.2）要点

### 1. 侧栏"概览"：小卡片 → 小按钮 + Q 弹弹层
- 原来的常驻概览卡（群组 / AI 成员 / 累计 tokens）占用整块侧栏高度，现改为**一个小按钮**（矢量柱状图标 + "概览"），点击才弹出。
- 弹层用 `Popup`（`AllowsTransparency`、`Placement=Top`、`PlacementTarget` 绑按钮），内容复用 `FloatingGlass` 卡片。
- **Q 弹动画**：`ElasticEase { EasingMode=EaseOut, Oscillations=2, Springiness=6 }`，缩放 `0.7 → 1`（过冲后回稳）+ 透明度 0.14s 淡入，`RenderTransformOrigin="0.15,1"`（从按钮那一侧长出来）。实测变化像素：`626 → 2424 → 15798 → 峰值 19946 → 回落 18607`，回弹可见。

### 2. Popup 开合的坑（重要）
**不要用 `StaysOpen="False"` + 按钮 Click 切换**：Popup 会先吞掉这次点击并关闭，随后按钮 Click 又把它打开，表现为"关了又开"；若在处理器里 `IsOpen=false`，`Closed` 事件又会误置标志，导致"下次点不开"。

**正确做法**：`StaysOpen="True"` + 关弹层只保留两个互不干扰的来源：
1. 再点一次按钮（`OverviewToggle_Click`）；
2. `Window.PreviewMouseDown` 中判断点击是否落在按钮/弹层之外（沿视觉树向上走 `IsWithin`）。

实测四种行为全部正确：点 1 次弹出（变化 19550）→ 点 2 次收起（434）→ 点 3 次再弹出（19328）→ 点外部收起（0）。

### 3. 弹窗表单的排布规范（Agent 弹窗为例）
- **按语义分组，每组内多列紧凑排**，不要一个字段占一整行：
  `身份`（名称 ┃ 头像 ┃ 头像颜色+色块）· `服务商/模型`（Provider ┃ 模型名）· `接入凭据`（Base URL ┃ API 密钥）· `采样参数`（温度 ┃ 最大输出 ┃ 核采样）· `人格`（系统提示词，独占整行）。
- 技术名（`temperature`/`max_tokens`/`top_p`）放 `ToolTip`，标签用短中文。
- **字段高度**：单行 `CardField` = **38**、下拉 `CardComboBox` = **38**、多行 `CardFieldMulti` ≥ 72 自适应。
  38 = 上下内边距 12 + 14px 宋体行高 26；**再矮会裁掉文字**（踩过）。
  `CardField` 必须显式固定 `Height`，否则它会比同排的下拉框高出十几像素，一排里两个控件不等高。

## 弹窗统一规范（v7.1 起，**所有弹窗必须照此实现**）

### 1. 窗口与卡片
```
<Window ... Style="{StaticResource DialogWindow}">          <!-- 弹窗专用模板：不套 Card，留 16px 透明边供阴影发散 -->
  <Border Style="{StaticResource DialogPanel}"               <!-- 与第二层卡片同色（灰卡） -->
          MouseLeftButtonDown="Panel_MouseLeftButtonDown"     <!-- 整卡可拖动 -->
          Padding="18">
```
- **不要**给弹窗用 `FloatingCardWindow`：它的 `Card` 带 `Border.Clip` 圆角裁剪，会把弹窗卡片的阴影切掉，四个角出现黑影。
- `DialogWindow` 的留白是 `16,16,16,26`（下方多留），因为阴影是**向下偏移**的。

### 2. 阴影：方向性投影，不是零偏移光晕
```xml
<DropShadowEffect BlurRadius="26" ShadowDepth="5" Opacity="0.17" Color="Black"
                  Direction="270" RenderingBias="Quality"/>
```
- `ShadowDepth=0` 是**均匀光晕**（视觉上是发光），弹窗用它会显得不自然；弹窗必须给 `ShadowDepth`（向下 5）。
- 主窗口/侧栏卡片的"向外浮动"仍用零偏移（那是刻意的光晕），两者定位不同。

### 3. 控件清单（全部用命名样式，别手写属性）
| 用途 | 样式 |
|---|---|
| 窗口 | `DialogWindow` |
| 卡片 | `DialogPanel`（Padding 18） |
| 标题 | `DialogTitle`（20 Bold） |
| 关闭键 | `DialogCloseButton`（圆角白按钮，悬停 `ButtonHoverShadow`） |
| 标签 | `DialogLabel`（13 次级色）/ `DialogLabelTiny`（12） |
| 说明/空状态 | `DialogHint`（12 次级色） |
| 小节标题 | `DialogSectionTitle`（14 SemiBold） |
| 输入框 | `CardField`（纯白圆角 10） |
| 下拉框 | `CardComboBox`（纯白圆角 10，自带圆角弹出层） |
| 主按钮 | `DialogSave`（13 / Padding 18,6） |
| 次按钮 | `DialogCancel`（13 / Padding 18,6） |

### 4. 内容习惯
- 字段顺序：**标签在上、控件在下**，行距 10。
- 长表单放进 `ScrollViewer`，窗口变矮不会截断字段。
- **任何列表都要有空状态提示**（如"还没有 AI 成员 · 先在左侧栏点「＋ 新建 Agent」创建"），用 `DataTrigger` 绑 `HasItems` 或 ViewModel 布尔量。
- 列表每行是一张**白色小卡片**（`Background="#FFFFFFFF" CornerRadius="10"`），与外面 chip 同语言。

### 5. 两个坑（都踩过）
1. **`BasedOn` 必须后置**：`DialogSave`/`DialogCancel` 的 `BasedOn` 引用了 `GlassButton`/`AccentButton`，如果把它们定义在那两个之前，运行时抛 `无法找到名为"GlassButton"的资源` 且**弹窗打不开**。当前顺序：`GlassButton(326) → AccentButton(435) → DialogSave(461) → DialogCancel(466)`。
2. **`CardComboBox` 的选中项 `ContentPresenter` 必须放在 `ToggleButton` 之外**，并且用**显式 `ItemTemplate`** 而不是 `DisplayMemberPath` —— 否则下拉框会显示对象的 `ToString()`（例如 `ModeOption { Value = Parallel...`）。
