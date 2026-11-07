using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;
using AgentTeams.Services;
using CommunityToolkit.Mvvm.ComponentModel;

namespace AgentTeams.ViewModels;

public partial class AgentEditorViewModel : ObservableObject
{
    /// <summary>各 Provider 的默认 Base URL 与模型。</summary>
    private static readonly Dictionary<string, (string BaseUrl, string Model)> ProviderDefaults = new()
    {
        // 依据官方文档（api-docs.deepseek.com）：base_url = https://api.deepseek.com，
        // 当前模型名是 deepseek-flash / deepseek-v4-pro；旧的 deepseek-chat 已不在文档中。
        ["deepseek"] = ("https://api.deepseek.com", "deepseek-v4-pro"),
        // Kimi（月之暗面 Moonshot）：OpenAI 兼容。注意本应用拼的是 BaseUrl + "/chat/completions"，
        // 不会自动补 /v1，所以 base_url 必须写成 .../v1 结尾。站点 api.moonshot.ai 是海外区（密钥不通用）。
        ["kimi"] = ("https://api.moonshot.cn/v1", "kimi-k2.7-code"),
        ["openai"] = ("https://api.openai.com/v1", "gpt-4o-mini"),
        ["doubao"] = ("https://ark.cn-beijing.volces.com/api/v3", ""),
        ["workbuddy"] = ("", ""),
        ["custom"] = ("", ""),
    };

    /// <summary>视为“未自定义”的 Base URL 集合（应用默认值 + 各平台默认值）。</summary>
    private static readonly HashSet<string> KnownBaseUrls = ProviderDefaults.Values
        .Select(v => v.BaseUrl)
        .Where(u => u.Length > 0)
        .Append("https://api.openai.com/v1")
        .ToHashSet();

    private readonly bool _isNew;
    private CancellationTokenSource? _avatarCts;
    private string _lastProvider;

    public Agent Agent { get; }

    public AgentEditorViewModel(Agent agent, bool isNew)
    {
        Agent = agent;
        _isNew = isNew;
        _name = agent.Name;
        _provider = agent.Provider;
        _baseUrl = agent.BaseUrl;
        _model = agent.Model;
        _apiKey = agent.ApiKey;
        _systemPrompt = agent.SystemPrompt;
        _avatar = agent.Avatar;
        _avatarColor = agent.AvatarColor;
        _temperature = agent.Temperature.ToString("0.##");
        _maxTokens = agent.MaxTokens > 0 ? agent.MaxTokens.ToString() : "";
        _topP = agent.TopP.ToString("0.##");
        _lastProvider = agent.Provider;

        // 打开编辑器时若还没头像，也顺手匹配一次（旧 Agent 不必手动去改模型名）
        if (string.IsNullOrEmpty(agent.AvatarImage))
            ScheduleAvatarLookup();
    }

    [ObservableProperty] private string _name;
    [ObservableProperty] private string _provider;
    [ObservableProperty] private string _baseUrl;
    [ObservableProperty] private string _model;
    [ObservableProperty] private string _apiKey;
    [ObservableProperty] private string _systemPrompt;
    [ObservableProperty] private string _avatar;
    [ObservableProperty] private string _avatarColor;

    // 采样参数（字符串承载，保存时解析并夹取范围）
    [ObservableProperty] private string _temperature;
    [ObservableProperty] private string _maxTokens;
    [ObservableProperty] private string _topP;

    /// <summary>头像匹配的状态提示（界面右上角显示）。</summary>
    [ObservableProperty] private string _avatarStatus = "";

    public List<string> Providers { get; } = new() { "deepseek", "kimi", "openai", "doubao", "workbuddy", "custom" };

    public string Title => _isNew ? "新建 Agent" : $"编辑 Agent · {Agent.Name}";

    /// <summary>
    /// 切换 Provider 时，若 Base URL / 模型仍是默认值，自动换成新平台的默认配置。
    /// </summary>
    /// <summary>模型名或服务商变化时，自动联网匹配对应品牌头像。</summary>
    partial void OnModelChanged(string value) => ScheduleAvatarLookup();

    partial void OnBaseUrlChanged(string value) => ScheduleAvatarLookup();

    /// <summary>
    /// 防抖后按"模型名 → 服务商 → BaseUrl 域名"的顺序猜域名并抓取图标，
    /// 成功后写入 Agent.AvatarImage（本地缓存路径）。失败保持原头像，不打扰用户。
    /// </summary>
    private void ScheduleAvatarLookup()
    {
        _avatarCts?.Cancel();
        var cts = new CancellationTokenSource();
        _avatarCts = cts;

        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(700, cts.Token);          // 输入防抖：边打字边发请求没意义
                var domain = AvatarFetcher.GuessDomain(Model, Provider, BaseUrl);
                if (domain is null) return;

                await Services.UiDispatch.InvokeAsync(() => AvatarStatus = $"正在匹配 {domain} 的头像…");
                var path = await AvatarFetcher.FetchAsync(domain, AvatarFetcher.CacheDir, cts.Token);
                if (path is null || cts.IsCancellationRequested) return;

                await Services.UiDispatch.InvokeAsync(() =>
                {
                    Agent.AvatarImage = path;
                    AvatarStatus = $"头像已匹配：{domain}";
                });
            }
            catch (OperationCanceledException) { /* 用户又改了输入，丢弃 */ }
            catch (Exception ex) { AppLog.Error("匹配头像失败", ex); }
        });
    }

    partial void OnProviderChanged(string value)
    {
        if (value == _lastProvider) return;
        var prevDef = ProviderDefaults.GetValueOrDefault(_lastProvider);
        var def = ProviderDefaults.GetValueOrDefault(value);

        // 切到预设平台时，**直接填好该平台的默认配置**（含模型名）。
        // 原因：模型名往往写成"显示名"（如 DeepSeek-V4-Pro）而不是 API 的 model id（deepseek-v4-pro），
        // 若只在"当前值等于上一家默认值"时才覆盖，错误的名字会被保留下来，调用必然失败。
        // custom 没有预设，什么都不动，留给用户自己填。
        if (def.BaseUrl.Length > 0)
        {
            BaseUrl = def.BaseUrl;
            Model = def.Model;
        }
        else
        {
            if (string.IsNullOrWhiteSpace(BaseUrl) || KnownBaseUrls.Contains(BaseUrl.Trim()))
                BaseUrl = def.BaseUrl;
            if (string.IsNullOrWhiteSpace(Model) || (prevDef.Model.Length > 0 && Model.Trim() == prevDef.Model))
                Model = def.Model;
        }

        // Kimi（Moonshot）的 k2 系列对采样参数是**硬约束**，写成别的值直接 400：
        //   invalid temperature: only 1 is allowed for this model
        //   invalid top_p: only 0.95 is allowed for this model
        // 实测 temperature=1 + top_p=0.95 才会 200（kimi-k2.6 与 kimi-k2.7-code 均如此）。
        if (value == "kimi")
        {
            Temperature = "1";
            TopP = "0.95";
        }

        _lastProvider = value;
    }

    public void ApplyToAgent()
    {
        Agent.Name = Name;
        Agent.Provider = Provider;
        Agent.BaseUrl = BaseUrl;
        Agent.Model = Model;
        Agent.ApiKey = ApiKey;
        Agent.SystemPrompt = SystemPrompt;
        Agent.Avatar = Avatar;
        Agent.AvatarColor = AvatarColor;
        Agent.Temperature = ParseDouble(Temperature, 0.7, 0, 2);
        Agent.MaxTokens = int.TryParse(MaxTokens, out var mt) && mt > 0 ? Math.Min(mt, 32768) : 0;
        Agent.TopP = ParseDouble(TopP, 1.0, 0, 1);
    }

    private static double ParseDouble(string s, double def, double min, double max)
        => double.TryParse(s, out var v) ? Math.Clamp(v, min, max) : def;
}
