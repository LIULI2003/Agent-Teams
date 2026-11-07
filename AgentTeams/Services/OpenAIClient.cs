using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// 通用 OpenAI 兼容协议（SSE 流式）客户端。
/// 适配 DeepSeek、豆包、workbuddy、OpenAI、Azure-OpenAI（自定义 base url）等所有兼容站点。
/// 支持按 Agent 透传 temperature / top_p / max_tokens，并从 SSE 末包采集 usage。
/// </summary>
public class OpenAIClient : ILLMClient
{
    private readonly HttpClient _http;

    public OpenAIClient()
    {
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("AgentTeams/1.0 (+WPF)");
    }

    public async IAsyncEnumerable<string> StreamChatAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        [EnumeratorCancellation] CancellationToken ct,
        ChatUsage? usage = null)
    {
        var url = agent.BaseUrl.TrimEnd('/') + "/chat/completions";

        var messages = new List<object>();
        if (!string.IsNullOrWhiteSpace(agent.SystemPrompt))
            messages.Add(new { role = "system", content = agent.SystemPrompt });
        foreach (var t in history)
        {
            if (t.Images is { Count: > 0 })
            {
                // 多模态：content 数组 = 文本 + 图片 data URI
                var parts = new List<object> { new { type = "text", text = t.Content } };
                foreach (var p in t.Images)
                {
                    try
                    {
                        var bytes = File.ReadAllBytes(p);
                        if (bytes.Length > 8 * 1024 * 1024) continue; // 单图超 8MB 跳过
                        var ext = Path.GetExtension(p).ToLowerInvariant();
                        var mime = ext switch
                        {
                            ".jpg" or ".jpeg" => "image/jpeg",
                            ".webp" => "image/webp",
                            ".gif" => "image/gif",
                            _ => "image/png",
                        };
                        parts.Add(new
                        {
                            type = "image_url",
                            image_url = new { url = $"data:{mime};base64,{Convert.ToBase64String(bytes)}" },
                        });
                    }
                    catch
                    {
                        // 图片读取失败跳过，不影响文本
                    }
                }
                messages.Add(new { role = t.Role, content = parts });
            }
            else
            {
                messages.Add(new { role = t.Role, content = t.Content });
            }
        }

        var reqBody = new Dictionary<string, object?>
        {
            ["model"] = agent.Model,
            ["messages"] = messages,
            ["stream"] = true,
            ["temperature"] = agent.Temperature,
            ["top_p"] = agent.TopP,
            // OpenAI 需要显式声明才在末包返回 usage；其余兼容端通常忽略该字段
            ["stream_options"] = new Dictionary<string, object?> { ["include_usage"] = true },
        };
        if (agent.MaxTokens > 0)
            reqBody["max_tokens"] = agent.MaxTokens;

        var json = JsonSerializer.Serialize(reqBody);

        // v9.72：429/5xx/网络异常自动重试（每次重建请求，HttpRequestMessage 不能复用）
        using var resp = await ApiRetry.SendAsync(
            () =>
            {
                var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = new StringContent(json, Encoding.UTF8, "application/json"),
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", agent.ApiKey);
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
                return req;
            },
            _http, HttpCompletionOption.ResponseHeadersRead, ct,
            msg => AppLog.Info("LLM 重试：" + msg));
        if (!resp.IsSuccessStatusCode)
        {
            var err = await resp.Content.ReadAsStringAsync(ct);
            if (err.Length > 500) err = err[..500] + "…";
            throw new Exception($"HTTP {(int)resp.StatusCode}: {err}");
        }

        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream, Encoding.UTF8);

        while (!reader.EndOfStream)
        {
            ct.ThrowIfCancellationRequested();
            var line = await reader.ReadLineAsync(ct);
            if (string.IsNullOrEmpty(line)) continue;
            // 兼容 "data: " 与 "data:"（无空格）两种写法
            if (!line.StartsWith("data:", StringComparison.Ordinal)) continue;
            var payload = line[5..].TrimStart();
            if (payload.Length == 0) continue;
            if (payload == "[DONE]") yield break;

            Chunk? chunk = null;
            try
            {
                chunk = JsonSerializer.Deserialize<Chunk>(payload,
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            }
            catch
            {
                // 某些代理返回非 JSON 心跳，忽略
                continue;
            }
            if (chunk is null) continue;

            // 采集 usage（末包）
            if (chunk.Usage is not null && usage is not null)
            {
                usage.PromptTokens = chunk.Usage.PromptTokens;
                usage.CompletionTokens = chunk.Usage.CompletionTokens;
            }

            var delta = chunk.Choices is { Count: > 0 } ? chunk.Choices[0].Delta?.Content : null;
            if (!string.IsNullOrEmpty(delta))
                yield return delta!;
        }
    }

    private sealed class Chunk
    {
        [JsonPropertyName("choices")]
        public List<Choice>? Choices { get; set; }

        [JsonPropertyName("usage")]
        public Usage? Usage { get; set; }
    }

    private sealed class Choice
    {
        [JsonPropertyName("delta")]
        public Delta? Delta { get; set; }
    }

    private sealed class Delta
    {
        [JsonPropertyName("content")]
        public string? Content { get; set; }
    }

    private sealed class Usage
    {
        [JsonPropertyName("prompt_tokens")]
        public int? PromptTokens { get; set; }

        [JsonPropertyName("completion_tokens")]
        public int? CompletionTokens { get; set; }
    }
}
