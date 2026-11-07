using System;
using System.Text.Json.Serialization;
using CommunityToolkit.Mvvm.ComponentModel;

namespace AgentTeams.Models;

/// <summary>
/// 代表一个 AI Agent。每个 Agent 绑定一个 OpenAI 兼容协议的 Provider 配置。
/// </summary>
public partial class Agent : ObservableObject
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");

    /// <summary>显示名，例如 "DeepSeek Coder"</summary>
    public string Name { get; set; } = "";

    /// <summary>Provider 标识，例如 "deepseek"、"openai"、"custom"。仅用于图标/分组。</summary>
    public string Provider { get; set; } = "custom";

    /// <summary>OpenAI 兼容协议 base url，例如 https://api.deepseek.com/v1</summary>
    public string BaseUrl { get; set; } = "https://api.openai.com/v1";

    /// <summary>模型名，例如 deepseek-chat、gpt-4o-mini</summary>
    public string Model { get; set; } = "";

    /// <summary>API 密钥（DPAPI 加密后存于本地 SQLite，仅本机可解）。</summary>
    public string ApiKey { get; set; } = "";

    /// <summary>系统提示词（可选人格设定）</summary>
    public string SystemPrompt { get; set; } = "";

    /// <summary>
    /// A2A（Agent2Agent）协议端点（v9.09）。非空时该成员改走 A2A 协议协作，
    /// 而不是 OpenAI 兼容接口。例如 https://my-agent.example.com
    /// </summary>
    public string A2AUrl { get; set; } = "";

    /// <summary>是否按 A2A 协议协作。</summary>
    public bool IsA2A => !string.IsNullOrWhiteSpace(A2AUrl);

    /// <summary>头像颜色（HEX）</summary>
    public string AvatarColor { get; set; } = "#000000";

    /// <summary>头像 emoji 或单字</summary>
    public string Avatar { get; set; } = "AI";

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>采样温度（0~2）。</summary>
    public double Temperature { get; set; } = 0.7;

    /// <summary>最大输出 token 数，0 = 不限制。</summary>
    public int MaxTokens { get; set; }

    /// <summary>top_p 核采样（0~1）。</summary>
    public double TopP { get; set; } = 1.0;

    /// <summary>UI 临时状态，不入库（群设置中勾选为成员）。</summary>
    [ObservableProperty]
    [property: JsonIgnore]
    private bool _isSelected;

    /// <summary>UI 临时状态，不入库（群设置中「静音」开关）。</summary>
    [ObservableProperty]
    [property: JsonIgnore]
    private bool _isMuted;

    /// <summary>
    /// 自动匹配到的头像图（本地缓存文件路径）。空 = 用 Avatar 单字 + AvatarColor 底色。
    /// 由 AvatarFetcher 按模型名 / 服务商域名联网抓取。
    /// </summary>
    [ObservableProperty]
    private string _avatarImage = "";

    /// <summary>UI 临时状态，不入库到 agents 表；实际存在 group_agents.nickname（每个群一份）。</summary>
    [ObservableProperty]
    [property: JsonIgnore]
    private string _nickname = "";

    /// <summary>v9.70：UI 临时状态，不入库到 agents 表；实际存在 group_agents.role（每个群一份）。</summary>
    [ObservableProperty]
    [property: JsonIgnore]
    private string _role = "";
}
