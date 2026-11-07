using System;
using System.Collections.Generic;
using CommunityToolkit.Mvvm.ComponentModel;

namespace AgentTeams.Models;

public enum MessageRole
{
    System,
    User,
    Assistant,
    Tool,
}

/// <summary>
/// 聊天消息。Content / IsStreaming / Token 用量实现属性变更通知，
/// 保证流式打字机效果实时上屏。
/// </summary>
public partial class ChatMessage : ObservableObject
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");

    public string GroupId { get; set; } = "";

    /// <summary>由哪个 Agent 发出（Assistant 角色时）。空表示用户。</summary>
    public string? AgentId { get; set; }

    /// <summary>冗余存储 Agent 名，避免查询时再 join。</summary>
    public string? AgentName { get; set; }

    /// <summary>
    /// 该消息对应的 Agent 对象（仅内存，不入库）。
    /// 用于消息头像直接绑定 Agent.AvatarImage —— 走 MultiBinding 转换器查询时，
    /// Agent 的头像变化不会触发刷新，会出现"改了头像但消息区没变"。
    /// </summary>
    public Agent? Agent { get; set; }

    public MessageRole Role { get; set; } = MessageRole.User;

    [ObservableProperty] private string _content = "";

    /// <summary>创建时间（UTC）。</summary>
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>用户消息附带的图片（本地路径列表，仅用户消息使用）。</summary>
    public List<string> Images { get; set; } = new();

    /// <summary>是否仍在流式生成中。</summary>
    [ObservableProperty] private bool _isStreaming;

    /// <summary>本次请求消耗的提示词 token 数（usage 采集，可为空）。</summary>
    [ObservableProperty] private int? _promptTokens;

    /// <summary>本次请求生成的 token 数（usage 采集，可为空）。</summary>
    [ObservableProperty] private int? _completionTokens;

    partial void OnCompletionTokensChanged(int? value) => OnPropertyChanged(nameof(MetaText));

    /// <summary>气泡底部的元信息：本地时间 + token 用量。</summary>
    public string MetaText
    {
        get
        {
            var t = CreatedAt.ToLocalTime().ToString("HH:mm");
            return CompletionTokens is > 0 ? $"{t} · {CompletionTokens} tokens" : t;
        }
    }
}
