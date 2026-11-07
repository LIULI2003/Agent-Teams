using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// A2A 发现（v9.18）：自动"联网识别"某个工作区里还有哪些 A2A 代理。
///
/// 两路来源：
///  ① 工作区清单文件：{workspace}/a2a-agents.json（也认 .a2a/agents.json、a2a.json），
///     形如 ["http://host:port", …] 或 { "agents": ["…"] }；
///  ② 本机端口扫描：对常见端口请求 /.well-known/agent.json（新版也用 agent-card.json），
///     能解析出 Agent 卡片就算一个。
/// </summary>
public static class A2ADiscovery
{
    private static readonly int[] CommonPorts =
    {
        3000, 3001, 4000, 5000, 5001, 5002, 7000, 7070, 7860,
        8000, 8001, 8002, 8008, 8080, 8081, 8088, 8090,
        8888, 8900, 9000, 9001, 9090, 10000,
    };

    private static readonly string[] ManifestNames =
    {
        "a2a-agents.json", "a2a.json", ".a2a/agents.json", "agents.a2a.json",
    };

    /// <summary>扫描结果：一个 A2A 端点。</summary>
    public sealed record DiscoveredA2A(string Url, string Name, string Description, int SkillCount);

    /// <summary>扫描某个工作区里的 A2A 代理（清单文件 + 本机端口）。</summary>
    public static async Task<List<DiscoveredA2A>> ScanAsync(string workspacePath, CancellationToken ct = default)
    {
        var found = new Dictionary<string, DiscoveredA2A>(StringComparer.OrdinalIgnoreCase);

        foreach (var url in ReadManifest(workspacePath))
        {
            var d = await ProbeAsync(url, ct);
            if (d is not null) found[d.Url] = d;
        }

        var tasks = CommonPorts.Select(async port =>
            await ProbeAsync($"http://127.0.0.1:{port}", ct)).ToArray();

        foreach (var r in await Task.WhenAll(tasks))
            if (r is not null && !found.ContainsKey(r.Url))
                found[r.Url] = r;

        return found.Values.OrderBy(x => x.Url, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static List<string> ReadManifest(string workspacePath)
    {
        var result = new List<string>();
        if (string.IsNullOrWhiteSpace(workspacePath) || !Directory.Exists(workspacePath)) return result;

        foreach (var name in ManifestNames)
        {
            var path = Path.Combine(workspacePath, name.Replace('/', Path.DirectorySeparatorChar));
            if (!File.Exists(path)) continue;
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(path));
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Array)
                {
                    foreach (var e in root.EnumerateArray())
                        if (e.ValueKind == JsonValueKind.String) result.Add(e.GetString() ?? "");
                }
                else if (root.ValueKind == JsonValueKind.Object &&
                         root.TryGetProperty("agents", out var agents) &&
                         agents.ValueKind == JsonValueKind.Array)
                {
                    foreach (var e in agents.EnumerateArray())
                    {
                        if (e.ValueKind == JsonValueKind.String) result.Add(e.GetString() ?? "");
                        else if (e.ValueKind == JsonValueKind.Object && e.TryGetProperty("url", out var u))
                            result.Add(u.GetString() ?? "");
                    }
                }
            }
            catch (Exception ex)
            {
                AppLog.Error($"A2A 清单解析失败（{path}）", ex);
            }
        }

        return result.Where(x => !string.IsNullOrWhiteSpace(x)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>探测单个地址（用规范客户端读卡片，超时短一点，扫描不能卡住）。</summary>
    private static async Task<DiscoveredA2A?> ProbeAsync(string url, CancellationToken ct)
    {
        var baseUrl = (url ?? "").Trim().TrimEnd('/');
        if (baseUrl.Length == 0) return null;

        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromMilliseconds(900));
            var card = await A2AClient.FetchCardAsync(baseUrl, cts.Token);
            if (card is null) return null;
            return new DiscoveredA2A(
                string.IsNullOrWhiteSpace(card.Url) ? baseUrl : card.Url,
                string.IsNullOrWhiteSpace(card.Name) ? baseUrl : card.Name,
                card.Description ?? "",
                card.Skills.Count);
        }
        catch
        {
            return null;
        }
    }
}
