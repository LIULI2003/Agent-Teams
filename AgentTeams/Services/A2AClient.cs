using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// A2A（Agent2Agent）协议客户端（v9.18，按 a2a-protocol.org v0.2.x）。
///
/// 规范要点：
///  · Agent 卡片：GET {url}/.well-known/agent.json（新规范也用 agent-card.json，两个都试）；
///  · 任务：JSON-RPC 2.0 的 message/send（同步）与 message/stream（SSE）；
///  · 流式事件按 result.kind 分派：
///      status-update（TaskStatusUpdateEvent）—— 进度 / 终态；
///      artifact-update（TaskArtifactUpdateEvent）—— 产物分块，append 表示追加；
///      message —— 直接回复；
///  · message/send 的 result 可能是 Task（带 artifacts）或 Message（带 parts）。
/// </summary>
public sealed class A2AClient : ILLMClient
{
    private readonly HttpClient _http;
    private long _nextId;

    private static readonly JsonSerializerOptions Json = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public A2AClient()
    {
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("AgentTeams/1.0 (A2A client)");
    }

    // C# 不允许在带 catch 的 try 里 yield → 外层包装，异常转成友好文本
    public async IAsyncEnumerable<string> StreamChatAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        [EnumeratorCancellation] CancellationToken ct,
        ChatUsage? usage = null)
    {
        var baseUrl = (agent.A2AUrl ?? "").Trim().TrimEnd('/');
        if (baseUrl.Length == 0)
        {
            yield return "（该成员没有配置 A2A 地址）";
            yield break;
        }

        var e = StreamCoreAsync(agent, history, baseUrl, ct).GetAsyncEnumerator(ct);
        try
        {
            while (true)
            {
                bool moved;
                string? err = null;
                try
                {
                    moved = await e.MoveNextAsync();
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    err = ex.Message;
                    moved = false;
                }

                if (err is not null)
                {
                    AppLog.Error($"A2A 连接失败（{baseUrl}）", new Exception(err));
                    yield return "（A2A 连接失败：" + err + "）";
                    break;
                }
                if (!moved) break;
                yield return e.Current;
            }
        }
        finally
        {
            await e.DisposeAsync();
        }
    }

    private async IAsyncEnumerable<string> StreamCoreAsync(
        Agent agent, IReadOnlyList<ChatTurn> history, string baseUrl,
        [EnumeratorCancellation] CancellationToken ct)
    {
        var sb = new StringBuilder();
        foreach (var t in history)
        {
            switch (t.Role)
            {
                case "system": sb.AppendLine($"[系统指令] {t.Content}"); break;
                case "user": sb.AppendLine($"[用户] {t.Content}"); break;
                default: sb.AppendLine($"[其它成员] {t.Content}"); break;
            }
        }

        var requestId = Interlocked.Increment(ref _nextId);
        var message = new A2AMessage
        {
            MessageId = "msg-" + Guid.NewGuid().ToString("N")[..16],
            Role = A2ARole.User,
            Parts = new List<A2APart> { A2APart.OfText(sb.ToString()) },
        };

        var payload = new Dictionary<string, object?>
        {
            ["jsonrpc"] = "2.0",
            ["id"] = requestId,
            ["method"] = "message/stream",
            ["params"] = new Dictionary<string, object?>
            {
                ["message"] = message,
                ["configuration"] = new Dictionary<string, object?>
                {
                    ["acceptedOutputModes"] = new[] { "text" },
                    ["blocking"] = true,
                },
            },
        };

        var body = JsonSerializer.Serialize(payload, Json);
        var request = new HttpRequestMessage(HttpMethod.Post, baseUrl)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        request.Headers.Accept.ParseAdd("text/event-stream");
        request.Headers.Accept.ParseAdd("application/json");

        HttpResponseMessage resp;
        try
        {
            resp = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        }
        catch
        {
            resp = null!;
        }

        var media = resp?.Content.Headers.ContentType?.MediaType ?? "";
        var isSse = media.Contains("event-stream", StringComparison.OrdinalIgnoreCase);

        if (resp is null || !resp.IsSuccessStatusCode || !isSse)
        {
            resp?.Dispose();
            var once = await SendOnceAsync(baseUrl, requestId, message, ct);
            if (once is not null) yield return once;
            yield break;
        }

        var gotAny = false;
        string? terminalError = null;

        using (var stream = await resp.Content.ReadAsStreamAsync(ct))
        using (var reader = new StreamReader(stream))
        {
            string? line;
            while ((line = await reader.ReadLineAsync(ct)) is not null)
            {
                if (line.Length == 0 || !line.StartsWith("data:")) continue;
                var data = line[5..].Trim();
                if (data.Length == 0 || data == "[DONE]" || !data.StartsWith("{")) continue;

                var parsed = ParseSseEvent(data);
                if (parsed.Error is not null) { terminalError = parsed.Error; break; }
                foreach (var chunk in parsed.Chunks)
                {
                    gotAny = true;
                    yield return chunk;
                }
            }
        }

        if (terminalError is not null)
            yield return terminalError;
        else if (!gotAny)
            yield return "（A2A 代理没有返回文本）";
    }

    private sealed record SseParseResult(List<string> Chunks, string? Error);

    private static SseParseResult ParseSseEvent(string data)
    {
        var chunks = new List<string>();
        try
        {
            using var doc = JsonDocument.Parse(data);
            var root = doc.RootElement;

            if (root.TryGetProperty("error", out var err))
            {
                var code = err.TryGetProperty("code", out var c) ? c.GetInt32() : 0;
                var msg = err.TryGetProperty("message", out var m) ? m.GetString() : "";
                return new SseParseResult(chunks, $"（A2A 错误 {code}：{msg}）");
            }

            if (!root.TryGetProperty("result", out var r) || r.ValueKind != JsonValueKind.Object)
                return new SseParseResult(chunks, null);

            var kind = r.TryGetProperty("kind", out var k) ? (k.GetString() ?? "") : "";

            // ① TaskStatusUpdateEvent
            if (kind == "status-update")
            {
                var final = r.TryGetProperty("final", out var f) && f.ValueKind == JsonValueKind.True;
                var state = r.TryGetProperty("status", out var st) && st.TryGetProperty("state", out var se)
                    ? (se.GetString() ?? "") : "";

                if (final && (state is A2ATaskState.Failed or A2ATaskState.Rejected or A2ATaskState.Canceled))
                {
                    var text = "";
                    if (st.TryGetProperty("message", out var sm) && sm.TryGetProperty("parts", out var pp))
                        text = PartsText(pp);
                    chunks.Add(string.IsNullOrWhiteSpace(text) ? $"（A2A 任务{state}）" : $"（A2A {state}：{text}）");
                }
                return new SseParseResult(chunks, null);
            }

            // ② TaskArtifactUpdateEvent（产物）
            if (kind == "artifact-update")
            {
                if (r.TryGetProperty("artifact", out var art) && art.TryGetProperty("parts", out var parts))
                {
                    var piece = PartsText(parts);
                    if (!string.IsNullOrEmpty(piece))
                    {
                        var append = r.TryGetProperty("append", out var ap) && ap.ValueKind == JsonValueKind.True;
                        if (!append) return new SseParseResult(new List<string> { piece }, null);
                        chunks.Add(piece);
                    }
                }
                return new SseParseResult(chunks, null);
            }

            // ③ Message
            if (r.TryGetProperty("parts", out var mp))
            {
                var text = PartsText(mp);
                if (!string.IsNullOrEmpty(text)) chunks.Add(text);
            }
            return new SseParseResult(chunks, null);
        }
        catch (JsonException)
        {
            return new SseParseResult(chunks, null);
        }
    }

    private static string PartsText(JsonElement parts)
    {
        if (parts.ValueKind != JsonValueKind.Array) return "";
        var sb = new StringBuilder();
        foreach (var p in parts.EnumerateArray())
        {
            if (p.TryGetProperty("kind", out var kind) && kind.GetString() != "text") continue;
            if (p.TryGetProperty("text", out var t) && t.GetString() is { Length: > 0 } s)
            {
                if (sb.Length > 0) sb.Append('\n');
                sb.Append(s);
            }
        }
        return sb.ToString();
    }

    /// <summary>message/send（同步）：result 可能是 Task（artifacts）或 Message（parts）。</summary>
    private async Task<string?> SendOnceAsync(string baseUrl, long id, A2AMessage message, CancellationToken ct)
    {
        try
        {
            var payload = new Dictionary<string, object?>
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["method"] = "message/send",
                ["params"] = new Dictionary<string, object?>
                {
                    ["message"] = message,
                    ["configuration"] = new Dictionary<string, object?>
                    {
                        ["acceptedOutputModes"] = new[] { "text" },
                        ["blocking"] = true,
                    },
                },
            };
            using var resp = await _http.PostAsync(baseUrl,
                new StringContent(JsonSerializer.Serialize(payload, Json), Encoding.UTF8, "application/json"), ct);
            var text = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;

            if (root.TryGetProperty("error", out var err))
            {
                var code = err.TryGetProperty("code", out var c) ? c.GetInt32() : 0;
                var msg = err.TryGetProperty("message", out var m) ? m.GetString() : "";
                return $"（A2A 错误 {code}：{msg}）";
            }

            if (!root.TryGetProperty("result", out var r) || r.ValueKind != JsonValueKind.Object)
                return null;

            var kind = r.TryGetProperty("kind", out var k) ? (k.GetString() ?? "") : "";

            if (kind == "task" || r.TryGetProperty("artifacts", out _))
            {
                if (r.TryGetProperty("artifacts", out var arts) && arts.ValueKind == JsonValueKind.Array)
                {
                    var sb = new StringBuilder();
                    foreach (var a in arts.EnumerateArray())
                    {
                        if (!a.TryGetProperty("parts", out var ps)) continue;
                        var t = PartsText(ps);
                        if (string.IsNullOrEmpty(t)) continue;
                        if (sb.Length > 0) sb.Append('\n');
                        sb.Append(t);
                    }
                    if (sb.Length > 0) return sb.ToString();
                }
                var state = r.TryGetProperty("status", out var st) && st.TryGetProperty("state", out var se)
                    ? (se.GetString() ?? "") : "";
                return string.IsNullOrEmpty(state) ? "（A2A 任务没有产物）" : $"（A2A 任务状态：{state}）";
            }

            if (r.TryGetProperty("parts", out var parts))
            {
                var t = PartsText(parts);
                return string.IsNullOrEmpty(t) ? "（A2A 代理没有返回文本）" : t;
            }

            return null;
        }
        catch (Exception ex)
        {
            AppLog.Error($"A2A message/send 失败（{baseUrl}）", ex);
            return "（A2A 请求失败：" + ex.Message + "）";
        }
    }

    /// <summary>读取 Agent 卡片（两个 well-known 路径都试）。</summary>
    public static async Task<A2AAgentCardModel?> FetchCardAsync(string url, CancellationToken ct = default)
    {
        var baseUrl = (url ?? "").Trim().TrimEnd('/');
        if (baseUrl.Length == 0) return null;

        foreach (var path in new[] { "/.well-known/agent.json", "/.well-known/agent-card.json" })
        {
            try
            {
                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
                http.DefaultRequestHeaders.UserAgent.ParseAdd("AgentTeams/1.0 (A2A)");
                var json = await http.GetStringAsync(baseUrl + path, ct);
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Object) continue;
                if (!doc.RootElement.TryGetProperty("name", out _) &&
                    !doc.RootElement.TryGetProperty("skills", out _) &&
                    !doc.RootElement.TryGetProperty("capabilities", out _)) continue;

                var card = JsonSerializer.Deserialize<A2AAgentCardModel>(json, Json);
                if (card is null) continue;
                if (string.IsNullOrWhiteSpace(card.Url)) card.Url = baseUrl;
                return card;
            }
            catch (Exception ex)
            {
                AppLog.Error($"A2A 卡片读取失败（{baseUrl}{path}）", ex);
            }
        }

        return null;
    }

    /// <summary>探测一个地址是不是 A2A 代理（给"测试连接"用）。</summary>
    public static async Task<string> ProbeAsync(string url, CancellationToken ct = default)
    {
        var card = await FetchCardAsync(url, ct);
        if (card is null) return "无法读取 Agent 卡片（地址不可达，或没有 .well-known/agent-card.json）";
        var skills = card.Skills.Count == 0 ? "无" : string.Join(",", card.Skills.Select(s => s.Name));
        return $"✓ A2A 代理：{card.Name}（协议 {card.ProtocolVersion}，技能：{skills}）";
    }
}
