using System;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// 启动时版本检查。清单为 JSON：{"version":"1.1.0","url":"https://..."}。
/// ManifestUrl 为空时静默跳过（未配置发布源）。
/// </summary>
public static class UpdateService
{
    /// <summary>版本清单地址。发布新版本时把 JSON 放到该 URL；留空则跳过检查。</summary>
    public const string ManifestUrl = "";

    public static async Task<(bool HasUpdate, string? Version, string? Url)> CheckAsync()
    {
        if (string.IsNullOrWhiteSpace(ManifestUrl))
            return (false, null, null);
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
            var json = await http.GetStringAsync(ManifestUrl);
            using var doc = JsonDocument.Parse(json);
            var remote = doc.RootElement.TryGetProperty("version", out var v) ? v.GetString() : null;
            var url = doc.RootElement.TryGetProperty("url", out var u) ? u.GetString() : null;
            if (remote is null || !Version.TryParse(remote, out var rv))
                return (false, null, null);

            var current = typeof(UpdateService).Assembly.GetName().Version ?? new Version(1, 0, 0, 0);
            return (rv > current, remote, url);
        }
        catch
        {
            // 网络失败静默忽略
            return (false, null, null);
        }
    }
}
