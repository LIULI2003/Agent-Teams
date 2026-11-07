using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace AgentTeams.Models;

// ===================================================================
// A2A 协议数据模型（严格对齐 a2a-protocol.org v0.2.x，v9.18）
// ===================================================================

/// <summary>任务状态（A2A TaskState）。</summary>
public static class A2ATaskState
{
    public const string Submitted = "submitted";
    public const string Working = "working";
    public const string InputRequired = "input-required";
    public const string Completed = "completed";
    public const string Canceled = "canceled";
    public const string Failed = "failed";
    public const string Rejected = "rejected";
    public const string AuthRequired = "auth-required";
    public const string Unknown = "unknown";

    public static bool IsTerminal(string state) =>
        state is Completed or Canceled or Failed or Rejected;
}

/// <summary>消息角色。</summary>
public static class A2ARole
{
    public const string User = "user";
    public const string Agent = "agent";
}

/// <summary>Part 的 kind。</summary>
public static class A2APartKind
{
    public const string Text = "text";
    public const string Data = "data";
    public const string File = "file";
}

/// <summary>消息 Part：text / data / file 三种。</summary>
public sealed class A2APart
{
    [JsonPropertyName("kind")] public string Kind { get; set; } = A2APartKind.Text;

    /// <summary>kind=text 时的文本。</summary>
    [JsonPropertyName("text")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Text { get; set; }

    /// <summary>kind=data 时的结构化数据。</summary>
    [JsonPropertyName("data")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Data { get; set; }

    /// <summary>kind=file 时的文件（原样透传）。</summary>
    [JsonPropertyName("file")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? File { get; set; }

    /// <summary>可选的元数据。</summary>
    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? Metadata { get; set; }

    public static A2APart OfText(string text) => new() { Kind = A2APartKind.Text, Text = text };

    /// <summary>把一组 parts 里的文本拼起来（非文本 part 忽略）。</summary>
    public static string JoinText(IEnumerable<A2APart>? parts)
    {
        if (parts is null) return "";
        var sb = new StringBuilder();
        foreach (var p in parts)
        {
            if (p.Kind != A2APartKind.Text || string.IsNullOrEmpty(p.Text)) continue;
            if (sb.Length > 0) sb.Append('\n');
            sb.Append(p.Text);
        }
        return sb.ToString();
    }
}

/// <summary>会话消息。</summary>
public sealed class A2AMessage
{
    [JsonPropertyName("kind")] public string Kind { get; set; } = "message";
    [JsonPropertyName("messageId")] public string MessageId { get; set; } = "";
    [JsonPropertyName("role")] public string Role { get; set; } = A2ARole.User;
    [JsonPropertyName("parts")] public List<A2APart> Parts { get; set; } = new();

    [JsonPropertyName("taskId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TaskId { get; set; }

    [JsonPropertyName("contextId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ContextId { get; set; }

    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? Metadata { get; set; }

    [JsonIgnore] public string Text => A2APart.JoinText(Parts);
}

/// <summary>产物（一段最终输出，可分块传）。</summary>
public sealed class A2AArtifact
{
    [JsonPropertyName("artifactId")] public string ArtifactId { get; set; } = "";
    [JsonPropertyName("parts")] public List<A2APart> Parts { get; set; } = new();

    [JsonPropertyName("name")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Name { get; set; }

    [JsonPropertyName("description")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Description { get; set; }

    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? Metadata { get; set; }

    [JsonIgnore] public string Text => A2APart.JoinText(Parts);
}

/// <summary>任务状态对象。</summary>
public sealed class A2ATaskStatus
{
    [JsonPropertyName("state")] public string State { get; set; } = A2ATaskState.Submitted;

    [JsonPropertyName("message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public A2AMessage? Message { get; set; }

    [JsonPropertyName("timestamp")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Timestamp { get; set; }
}

/// <summary>任务对象（tasks/get 的 result、message/send 的 result）。</summary>
public sealed class A2ATask
{
    [JsonPropertyName("kind")] public string Kind { get; set; } = "task";
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("contextId")] public string ContextId { get; set; } = "";
    [JsonPropertyName("status")] public A2ATaskStatus Status { get; set; } = new();

    [JsonPropertyName("artifacts")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<A2AArtifact>? Artifacts { get; set; }

    [JsonPropertyName("history")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<A2AMessage>? History { get; set; }

    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? Metadata { get; set; }

    [JsonIgnore] public string AllText => string.Join("\n", (Artifacts ?? new()).Select(a => a.Text));
}

/// <summary>SSE 事件：TaskStatusUpdateEvent。</summary>
public sealed class A2ATaskStatusUpdateEvent
{
    [JsonPropertyName("kind")] public string Kind { get; set; } = "status-update";
    [JsonPropertyName("taskId")] public string TaskId { get; set; } = "";
    [JsonPropertyName("contextId")] public string ContextId { get; set; } = "";
    [JsonPropertyName("status")] public A2ATaskStatus Status { get; set; } = new();
    [JsonPropertyName("final")] public bool Final { get; set; }

    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? Metadata { get; set; }
}

/// <summary>SSE 事件：TaskArtifactUpdateEvent。</summary>
public sealed class A2ATaskArtifactUpdateEvent
{
    [JsonPropertyName("kind")] public string Kind { get; set; } = "artifact-update";
    [JsonPropertyName("taskId")] public string TaskId { get; set; } = "";
    [JsonPropertyName("contextId")] public string ContextId { get; set; } = "";
    [JsonPropertyName("artifact")] public A2AArtifact Artifact { get; set; } = new();

    /// <summary>true = 追加到已有产物；false = 覆盖。</summary>
    [JsonPropertyName("append")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Append { get; set; }

    [JsonPropertyName("lastChunk")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? LastChunk { get; set; }
}

/// <summary>A2A 规范里的 Agent 卡片。</summary>
public sealed class A2AAgentCardModel
{
    [JsonPropertyName("protocolVersion")] public string ProtocolVersion { get; set; } = "0.2.6";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
    [JsonPropertyName("version")] public string Version { get; set; } = "1.0.0";
    [JsonPropertyName("url")] public string Url { get; set; } = "";

    [JsonPropertyName("preferredTransport")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PreferredTransport { get; set; } = "JSONRPC";

    [JsonPropertyName("capabilities")] public A2AAgentCapabilities Capabilities { get; set; } = new();
    [JsonPropertyName("defaultInputModes")] public List<string> DefaultInputModes { get; set; } = new() { "text" };
    [JsonPropertyName("defaultOutputModes")] public List<string> DefaultOutputModes { get; set; } = new() { "text" };
    [JsonPropertyName("skills")] public List<A2AAgentSkill> Skills { get; set; } = new();

    [JsonPropertyName("provider")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public A2AAgentProvider? Provider { get; set; }

    [JsonPropertyName("documentationUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? DocumentationUrl { get; set; }

    [JsonPropertyName("iconUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? IconUrl { get; set; }

    [JsonPropertyName("securitySchemes")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, object?>? SecuritySchemes { get; set; } = new();

    [JsonPropertyName("security")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<Dictionary<string, List<string>>>? Security { get; set; } = new();

    [JsonPropertyName("supportsAuthenticatedExtendedCard")]
    public bool SupportsAuthenticatedExtendedCard { get; set; }
}

public sealed class A2AAgentCapabilities
{
    [JsonPropertyName("streaming")] public bool Streaming { get; set; } = true;
    [JsonPropertyName("pushNotifications")] public bool PushNotifications { get; set; }
    [JsonPropertyName("stateTransitionHistory")] public bool StateTransitionHistory { get; set; }
    [JsonPropertyName("extensions")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<object>? Extensions { get; set; }
}

public sealed class A2AAgentProvider
{
    [JsonPropertyName("organization")] public string Organization { get; set; } = "";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
}

public sealed class A2AAgentSkill
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
    [JsonPropertyName("tags")] public List<string> Tags { get; set; } = new();
    [JsonPropertyName("examples")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? Examples { get; set; }
}

/// <summary>JSON-RPC 2.0 错误码（含 A2A 专用）。</summary>
public static class A2AErrorCode
{
    public const int ParseError = -32700;
    public const int InvalidRequest = -32600;
    public const int MethodNotFound = -32601;
    public const int InvalidParams = -32602;
    public const int InternalError = -32603;

    public const int TaskNotFound = -32001;
    public const int TaskNotCancelable = -32002;
    public const int PushNotificationNotSupported = -32003;
    public const int UnsupportedOperation = -32004;
    public const int ContentTypeNotSupported = -32005;
    public const int InvalidAgentResponse = -32006;
}
