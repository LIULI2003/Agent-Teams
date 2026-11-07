using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>一轮对话。Images 非空时（仅 user 消息）按多模态 content 数组发送。</summary>
public record ChatTurn(string Role, string Content, List<string>? Images = null);

/// <summary>一次流式请求的 token 用量（从 SSE 末包 usage 字段采集）。</summary>
public sealed class ChatUsage
{
    public int? PromptTokens { get; set; }
    public int? CompletionTokens { get; set; }
}

public interface ILLMClient
{
    /// <summary>
    /// 流式对话。usage 非空时，会把 SSE 末包的 usage 数据回填进去。
    /// </summary>
    IAsyncEnumerable<string> StreamChatAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        CancellationToken ct,
        ChatUsage? usage = null);
}
