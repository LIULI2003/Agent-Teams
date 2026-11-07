using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// 按"模型名 / 服务商 / BaseUrl"联网匹配一个头像，并缓存到本地。
///
/// 取图顺序（逐个尝试，按文件头判断格式，**SVG 直接跳过**，因为 WPF 不能解码 SVG）：
///   1. https://{域名}/favicon.ico      站点自己的图标（最准，质量最好）
///   2. https://{域名}/favicon.png
///   3. https://favicon.im/{域名}       图标代理（能兜住没有 favicon 或站点拒绝直连的情况）
///
/// 实测：Google / DuckDuckGo 的图标服务在本机不可达，所以不用它们。
/// </summary>
public static class AvatarFetcher
{
    /// <summary>头像缓存目录（跟着数据目录走）。</summary>
    public static string CacheDir
    {
        get
        {
            var root = string.IsNullOrEmpty(DatabaseService.ResolvedDataDirectory)
                ? Path.Combine(AppContext.BaseDirectory, "data")
                : DatabaseService.ResolvedDataDirectory;
            return Path.Combine(root, "avatars");
        }
    }

    /// <summary>常见模型/服务商关键字 → 官方域名。</summary>
    private static readonly (string[] Keys, string Domain)[] Known =
    {
        (new[] { "deepseek" }, "deepseek.com"),
        // 注意顺序：kimi 必须排在 moonshot 前面 ——
        // 两者图标不同（Kimi 是黑底白 K + 蓝点，Moonshot 是旋涡地球标），
        // 而关键字匹配是"谁先命中用谁"。
        (new[] { "kimi" }, "kimi.moonshot.cn"),
        (new[] { "moonshot" }, "moonshot.cn"),
        (new[] { "gpt", "openai", "o1", "o3", "o4", "davinci", "chatgpt" }, "openai.com"),
        (new[] { "claude", "anthropic" }, "anthropic.com"),
        (new[] { "gemini", "gemma", "palm", "google" }, "gemini.google.com"),
        (new[] { "qwen", "tongyi", "通义" }, "tongyi.aliyun.com"),
        // v10.0：GLM / 智谱 用「智谱清言」的蓝色图标（chatglm.cn），比 z.ai 的黑色方块好认
        (new[] { "glm", "chatglm", "zhipu", "智谱" }, "chatglm.cn"),
        (new[] { "doubao", "豆包", "volc" }, "volcengine.com"),
        (new[] { "ernie", "wenxin", "文心", "yiyan" }, "yiyan.baidu.com"),
        (new[] { "hunyuan", "混元" }, "hunyuan.tencent.com"),
        (new[] { "lingyiwanwu", "零一" }, "lingyiwanwu.com"),
        (new[] { "minimax", "abab" }, "minimaxi.com"),
        (new[] { "stepfun", "阶跃" }, "stepfun.com"),
        (new[] { "grok", "xai" }, "x.ai"),
        (new[] { "mistral", "mixtral" }, "mistral.ai"),
        (new[] { "llama" }, "meta.com"),
        (new[] { "xfyun", "讯飞", "spark" }, "xfyun.cn"),
        (new[] { "ollama" }, "ollama.com"),
        (new[] { "azure" }, "azure.microsoft.com"),
        (new[] { "openrouter" }, "openrouter.ai"),
        (new[] { "siliconflow", "硅基" }, "siliconflow.cn"),
        (new[] { "baichuan", "百川" }, "baichuan-ai.com"),
    };

    /// <summary>从模型名 / 服务商 / BaseUrl 猜出用于取图的主域名；猜不到返回 null。</summary>
    public static string? GuessDomain(string? model, string? provider, string? baseUrl)
    {
        var hay = $"{model} {provider}".ToLowerInvariant();
        foreach (var (keys, domain) in Known)
            if (keys.Any(k => hay.Contains(k, StringComparison.OrdinalIgnoreCase)))
                return domain;

        // 回退：从 BaseUrl 推导（api.moonshot.cn → moonshot.cn）
        if (Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri))
        {
            var parts = uri.Host.ToLowerInvariant().Split('.');
            if (parts.Length >= 3 && parts[0] is "api" or "www" or "open" or "platform")
                return string.Join('.', parts[^2..]);
            if (parts.Length >= 2) return string.Join('.', parts[^2..]);
        }
        return null;
    }

    /// <summary>取头像并落盘；返回本地文件路径，失败返回 null。已有缓存则不重复下载。</summary>
    public static async Task<string?> FetchAsync(string domain, string cacheDir, CancellationToken ct = default)
    {
        try { Directory.CreateDirectory(cacheDir); } catch { return null; }

        var safe = new string(domain.Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' ? c : '_').ToArray());
        if (safe.Length == 0) return null;

        // 命中缓存
        foreach (var ext in new[] { "png", "ico", "jpg", "gif", "bmp" })
        {
            var hit = Path.Combine(cacheDir, safe + "." + ext);
            if (File.Exists(hit) && new FileInfo(hit).Length > 64) return hit;
        }

        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AgentTeams/1.0");

        foreach (var url in CandidateUrls(domain))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var bytes = await http.GetByteArrayAsync(url, ct);
                if (bytes.Length < 64) continue;
                var ext = SniffFormat(bytes);
                if (ext is null) continue;                       // 例如 SVG：WPF 解不了，换下一个源
                var path = Path.Combine(cacheDir, safe + "." + ext);
                await File.WriteAllBytesAsync(path, bytes, ct);
                // 有些站点的图标是"白底 + logo"：不处理的话它会把头像圆盘整个盖住，
                // 看起来就是"这个头像比别人小一圈"。规整成功就改用它（PNG），失败不影响使用。
                // v35.0：头像规整交给 React（圆形裁剪 + 白底处理），这里只缓存原图
                return path;
            }
            catch (OperationCanceledException) { throw; }
            catch { /* 换下一个源 */ }
        }
        return null;
    }

    private static IEnumerable<string> CandidateUrls(string domain) => new[]
    {
        $"https://{domain}/favicon.ico",
        $"https://{domain}/favicon.png",
        $"https://favicon.im/{domain}?larger=true",
        $"https://favicon.im/{domain}",
    };

    /// <summary>按文件头判断是不是 WPF 能解码的位图格式；SVG/HTML 一律返回 null。</summary>
    private static string? SniffFormat(byte[] b)
    {
        if (b.Length > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) return "png";
        if (b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return "jpg";
        if (b.Length > 4 && b[0] == 0x00 && b[1] == 0x00 && b[2] == 0x01 && b[3] == 0x00) return "ico";
        if (b.Length > 2 && b[0] == 0x42 && b[1] == 0x4D) return "bmp";
        if (b.Length > 6 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46) return "gif";
        return null;
    }
}
