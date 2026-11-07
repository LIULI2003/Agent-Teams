using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// v21.4（P3）：embedding 调用（方案 B）。
/// 复用成员自己的 BaseUrl / ApiKey，打 OpenAI 兼容的 {base}/v1/embeddings。
/// **失败不抛**：返回空数组，调用方自动退回关键词匹配（绝不阻塞发消息）。
/// </summary>
public static class EmbeddingService
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    /// <summary>默认模型（设置里可改）。</summary>
    public const string DefaultModel = "text-embedding-3-small";

    /// <summary>把 base 拼成 embeddings 端点：带 /v1 的原样接，不带的补 /v1。</summary>
    public static string Endpoint(string baseUrl)
    {
        var b = (baseUrl ?? "").Trim().TrimEnd('/');
        if (b.Length == 0) return "";
        if (b.EndsWith("/embeddings", StringComparison.OrdinalIgnoreCase)) return b;
        if (b.EndsWith("/v1", StringComparison.OrdinalIgnoreCase)) return b + "/embeddings";
        return b + "/v1/embeddings";
    }

    /// <summary>
    /// 批量取向量。返回长度 == texts.Count；失败时每个元素都是空数组（长度 0）。
    /// </summary>
    public static async Task<float[][]> EmbedAsync(
        string baseUrl, string apiKey, string model,
        IReadOnlyList<string> texts, CancellationToken ct = default)
    {
        var empty = texts.Select(_ => Array.Empty<float>()).ToArray();
        if (texts.Count == 0) return empty;

        var url = Endpoint(baseUrl);
        if (url.Length == 0 || string.IsNullOrWhiteSpace(apiKey)) return empty;

        try
        {
            // 分批发，单批 32 条，避免超限
            var result = new float[texts.Count][];
            const int batch = 32;
            for (var start = 0; start < texts.Count; start += batch)
            {
                var slice = texts.Skip(start).Take(batch).ToList();
                var body = new
                {
                    model = string.IsNullOrWhiteSpace(model) ? DefaultModel : model,
                    input = slice,
                };

                using var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = JsonContent.Create(body),
                };
                req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + apiKey);

                using var resp = await Http.SendAsync(req, ct);
                if (!resp.IsSuccessStatusCode)
                {
                    AppLog.Info($"[RAG] embedding 失败 HTTP {(int)resp.StatusCode}：{url}");
                    return empty;
                }

                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
                if (!doc.RootElement.TryGetProperty("data", out var data)) return empty;
                var i = 0;
                foreach (var item in data.EnumerateArray())
                {
                    if (i >= slice.Count) break;
                    if (!item.TryGetProperty("embedding", out var emb)) continue;
                    var vec = new float[emb.GetArrayLength()];
                    var k = 0;
                    foreach (var num in emb.EnumerateArray()) vec[k++] = (float)num.GetDouble();
                    result[start + i] = vec;
                    i++;
                }
            }
            return result;
        }
        catch (Exception ex)
        {
            AppLog.Error("[RAG] embedding 调用异常（已降级为关键词匹配）", ex);
            return empty;
        }
    }

    /// <summary>余弦相似度（任一为空返回 -1）。</summary>
    public static double Cosine(float[] a, float[] b)
    {
        if (a.Length == 0 || b.Length == 0 || a.Length != b.Length) return -1;
        double dot = 0, na = 0, nb = 0;
        for (var i = 0; i < a.Length; i++)
        {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        if (na <= 0 || nb <= 0) return -1;
        return dot / (Math.Sqrt(na) * Math.Sqrt(nb));
    }
}
