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
/// 工具循环（v9.22）：Claude Code 的核心机制 —— 模型调工具、看结果、再决定下一步。
///
/// 一轮 = 请求一次 chat/completions（带 tools）：
///   · 模型只吐文本 → 结束并返回；
///   · 模型要调工具 → 应用执行（WorkspaceTools）→ 结果作为 tool 消息回填 → 下一轮。
/// 最多 maxRounds 轮，避免死循环。
/// 流式的文本会即时 yield 出去（聊天里能边写边看），工具调用通过 onTool 通知 UI。
/// </summary>
public sealed class ToolLoop
{
    private readonly HttpClient _http;

    public ToolLoop()
    {
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("AgentTeams/1.0 (+WPF tool-loop)");
    }

    private sealed class ToolCall
    {
        public int Index;
        public string Id = "";
        public string Name = "";
        public readonly StringBuilder Args = new();
    }

    public async IAsyncEnumerable<string> RunAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        string workspacePath,
        Action<string>? onTool,
        Func<string, bool>? confirmCommand,
        [EnumeratorCancellation] CancellationToken ct,
        int maxRounds = 6)
    {
        // 组装 messages
        var messages = new List<Dictionary<string, object?>>();
        if (!string.IsNullOrWhiteSpace(agent.SystemPrompt))
            messages.Add(new() { ["role"] = "system", ["content"] = agent.SystemPrompt });

        foreach (var t in history)
        {
            if (t.Role is "system" or "user" or "assistant")
                messages.Add(new() { ["role"] = t.Role, ["content"] = t.Content });
        }

        var tools = WorkspaceTools.Schemas();

        for (var round = 1; round <= maxRounds; round++)
        {
            var calls = new List<ToolCall>();
            var assistant = new StringBuilder();

            await foreach (var delta in StreamOnceAsync(agent, messages, tools, calls, ct))
            {
                assistant.Append(delta);
                yield return delta;
            }

            if (calls.Count == 0)
                yield break; // 模型说完就结束

            // 把 assistant 的 tool_calls 回填
            messages.Add(new()
            {
                ["role"] = "assistant",
                ["content"] = assistant.ToString(),
                ["tool_calls"] = calls.Select(c => new Dictionary<string, object?>
                {
                    ["id"] = c.Id,
                    ["type"] = "function",
                    ["function"] = new Dictionary<string, object?> { ["name"] = c.Name, ["arguments"] = c.Args.ToString() },
                }).ToList(),
            });

            foreach (var c in calls)
            {
                ct.ThrowIfCancellationRequested();

                var summary = SummarizeToolCall(c);
                onTool?.Invoke($"🔧 {summary}");

                var result = WorkspaceTools.Execute(c.Name, c.Args.ToString(), workspacePath, confirmCommand, agent.Name);

                var preview = result.Length > 400 ? result[..400] + "…" : result;
                onTool?.Invoke($"　 ↳ {OneLine(preview)}");

                messages.Add(new()
                {
                    ["role"] = "tool",
                    ["tool_call_id"] = c.Id,
                    ["content"] = result,
                });
            }
        }

        onTool?.Invoke($"⚠ 已达到工具调用轮数上限（{maxRounds} 轮），先停在这里。");
    }

    private static string SummarizeToolCall(ToolCall c)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(c.Args.ToString()) ? "{}" : c.Args.ToString());
            var a = doc.RootElement;
            string S(string k) => a.TryGetProperty(k, out var v) ? (v.GetString() ?? "") : "";

            return c.Name switch
            {
                "read_file" => $"read_file {S("path")}",
                "write_file" => $"write_file {S("path")}（{S("content").Length} 字符）",
                "edit_file" => $"edit_file {S("path")}",
                "list_dir" => $"list_dir {(S("path").Length == 0 ? "." : S("path"))}",
                "grep" => $"grep /{S("pattern")}/",
                "run_command" => $"run_command {S("command")}",
                _ => c.Name,
            };
        }
        catch
        {
            return c.Name;
        }
    }

    private static string OneLine(string s)
    {
        var t = s.Replace("\r", "").Replace("\n", " ").Trim();
        return t.Length > 160 ? t[..160] + "…" : t;
    }

    /// <summary>请求一次，流式吐文本，同时把 tool_calls 累积到 calls 里。</summary>
    private async IAsyncEnumerable<string> StreamOnceAsync(
        Agent agent,
        List<Dictionary<string, object?>> messages,
        List<object> tools,
        List<ToolCall> calls,
        [EnumeratorCancellation] CancellationToken ct)
    {
        var url = (agent.BaseUrl ?? "").TrimEnd('/') + "/chat/completions";
        var payload = new Dictionary<string, object?>
        {
            ["model"] = agent.Model,
            ["stream"] = true,
            ["messages"] = messages,
            ["tools"] = tools,
            ["tool_choice"] = "auto",
        };
        if (agent.Temperature > 0) payload["temperature"] = agent.Temperature;
        if (agent.TopP > 0 && agent.TopP < 1.0) payload["top_p"] = agent.TopP;
        if (agent.MaxTokens > 0) payload["max_tokens"] = agent.MaxTokens;

        var json = JsonSerializer.Serialize(payload, new JsonSerializerOptions
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        });

        HttpResponseMessage resp = null!;
        string? sendError = null;
        try
        {
            // v9.72：429/5xx/网络异常自动重试
            resp = await ApiRetry.SendAsync(
                () =>
                {
                    var req = new HttpRequestMessage(HttpMethod.Post, url)
                    {
                        Content = new StringContent(json, Encoding.UTF8, "application/json"),
                    };
                    if (!string.IsNullOrWhiteSpace(agent.ApiKey))
                        req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", agent.ApiKey);
                    req.Headers.Accept.ParseAdd("text/event-stream");
                    return req;
                },
                _http, HttpCompletionOption.ResponseHeadersRead, ct,
                msg => AppLog.Info("工具循环重试：" + msg));
        }
        catch (Exception ex)
        {
            AppLog.Error($"工具循环请求失败（{agent.Name}）", ex);
            sendError = ex.Message;
        }

        if (sendError is not null)
        {
            yield return $"（请求失败：{sendError}）";
            yield break;
        }

        if (!resp.IsSuccessStatusCode)
        {
            string body;
            try { body = await resp.Content.ReadAsStringAsync(ct); } catch { body = ""; }
            resp.Dispose();
            AppLog.Error($"工具循环 HTTP {(int)resp.StatusCode}：{body}");
            yield return $"（HTTP {(int)resp.StatusCode}：{OneLine(body)}）";
            yield break;
        }

        using (resp)
        using (var stream = await resp.Content.ReadAsStreamAsync(ct))
        using (var reader = new StreamReader(stream))
        {
            string? line;
            while ((line = await reader.ReadLineAsync(ct)) is not null)
            {
                if (line.Length == 0 || !line.StartsWith("data:")) continue;
                var data = line[5..].Trim();
                if (data == "[DONE]") break;
                if (data.Length == 0 || !data.StartsWith("{")) continue;

                string? content = null;
                List<(int index, string id, string name, string args)>? fragments = null;
                try
                {
                    using var doc = JsonDocument.Parse(data);
                    if (!doc.RootElement.TryGetProperty("choices", out var choices) ||
                        choices.ValueKind != JsonValueKind.Array || choices.GetArrayLength() == 0) continue;

                    var choice = choices[0];
                    if (choice.TryGetProperty("delta", out var delta))
                    {
                        if (delta.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String)
                            content = c.GetString();

                        if (delta.TryGetProperty("tool_calls", out var tc) && tc.ValueKind == JsonValueKind.Array)
                        {
                            fragments = new List<(int, string, string, string)>();
                            foreach (var f in tc.EnumerateArray())
                            {
                                var index = f.TryGetProperty("index", out var ix) && ix.ValueKind == JsonValueKind.Number
                                    ? ix.GetInt32() : 0;
                                var id = f.TryGetProperty("id", out var i2) && i2.ValueKind == JsonValueKind.String
                                    ? i2.GetString() ?? "" : "";
                                var name = "";
                                var args = "";
                                if (f.TryGetProperty("function", out var fn))
                                {
                                    if (fn.TryGetProperty("name", out var n2) && n2.ValueKind == JsonValueKind.String)
                                        name = n2.GetString() ?? "";
                                    if (fn.TryGetProperty("arguments", out var a2) && a2.ValueKind == JsonValueKind.String)
                                        args = a2.GetString() ?? "";
                                }
                                fragments.Add((index, id, name, args));
                            }
                        }
                    }
                }
                catch (JsonException)
                {
                    continue;
                }

                if (fragments is not null)
                {
                    foreach (var fr in fragments)
                    {
                        var slot = calls.FirstOrDefault(x => x.Index == fr.index);
                        if (slot is null)
                        {
                            slot = new ToolCall { Index = fr.index };
                            calls.Add(slot);
                        }
                        if (!string.IsNullOrEmpty(fr.id)) slot.Id = fr.id;
                        if (!string.IsNullOrEmpty(fr.name)) slot.Name = fr.name;
                        if (!string.IsNullOrEmpty(fr.args)) slot.Args.Append(fr.args);
                    }
                }

                if (!string.IsNullOrEmpty(content))
                    yield return content;
            }
        }

        // 补齐缺 id 的调用（有些提供方不回 id）
        foreach (var c in calls.Where(x => string.IsNullOrEmpty(x.Id)))
            c.Id = "call_" + Guid.NewGuid().ToString("N")[..12];
    }
}
