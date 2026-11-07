using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// 联网知识检索（v9.19）：给"身份"补充相关知识库（RAG 的检索端）。
///
/// 多来源级联（越靠前越优先，国内可达性越好）：
///   ① 百度百科（国内可访问，抓 meta description / lemma-summary 摘要）
///   ② 维基百科（中文）搜索 + 词条摘要
///   ③ DuckDuckGo 即时答案
/// 全部失败时由调用方兜底（用该成员自己的模型整理知识）。
/// 无第三方库、无需 Key —— 相当于 langchain "retriever → documents" 的极简实现。
/// </summary>
public static class KnowledgeSearch
{
    public static async Task<string> SearchAsync(string topic, CancellationToken ct = default)
    {
        var keyword = TopicOf(topic);
        var log = new StringBuilder();

        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36");
        http.DefaultRequestHeaders.Accept.ParseAdd("text/html,application/json;q=0.9,*/*;q=0.8");
        http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("zh-CN,zh;q=0.9,en;q=0.6");

        // ① 百度百科
        try
        {
            var baidu = await SearchBaiduBaikeAsync(http, keyword, ct);
            if (!string.IsNullOrWhiteSpace(baidu))
                return $"（百度百科 · {keyword}）\n\n{baidu}";
            log.Append("百度百科无结果；");
        }
        catch (Exception ex)
        {
            log.Append("百度百科失败（" + ex.Message + "）；");
        }

        // ② 维基百科
        try
        {
            var wiki = await SearchWikipediaAsync(http, keyword, ct);
            if (!string.IsNullOrWhiteSpace(wiki))
                return wiki;
            log.Append("维基百科无结果；");
        }
        catch (Exception ex)
        {
            log.Append("维基百科失败（" + ex.Message + "）；");
        }

        // ③ DuckDuckGo
        try
        {
            var ddg = await SearchDuckDuckGoAsync(http, keyword, ct);
            if (!string.IsNullOrWhiteSpace(ddg))
                return "（DuckDuckGo 摘要）\n" + ddg;
            log.Append("DuckDuckGo 无结果；");
        }
        catch (Exception ex)
        {
            log.Append("DuckDuckGo 失败（" + ex.Message + "）；");
        }

        AppLog.Error("联网知识检索全部来源失败：" + log);
        return "联网检索失败（所有百科来源都不可访问）。";
    }

    // ==================== ① 百度百科 ====================
    private static async Task<string?> SearchBaiduBaikeAsync(HttpClient http, string keyword, CancellationToken ct)
    {
        var url = "https://baike.baidu.com/item/" + Uri.EscapeDataString(keyword);
        var html = await http.GetStringAsync(url, ct);
        return ExtractBaiduAbstract(html);
    }

    /// <summary>从百度百科页面提取摘要：先 meta description，再 lemma-summary。</summary>
    internal static string? ExtractBaiduAbstract(string html)
    {
        if (string.IsNullOrWhiteSpace(html)) return null;

        // meta description（最稳）
        var m = Regex.Match(html,
            "<meta[^>]*name=[\"']description[\"'][^>]*content=[\"'](?<c>[^\"']+)[\"']",
            RegexOptions.IgnoreCase | RegexOptions.Singleline);
        if (!m.Success)
            m = Regex.Match(html,
                "<meta[^>]*content=[\"'](?<c>[^\"']+)[\"'][^>]*name=[\"']description[\"']",
                RegexOptions.IgnoreCase | RegexOptions.Singleline);

        if (m.Success)
        {
            var text = Clean(WebUtility.HtmlDecode(m.Groups["c"].Value));
            if (text.Length >= 40) return Trim(text, 1600);
        }

        // lemma-summary 区块
        var idx = html.IndexOf("lemma-summary", StringComparison.OrdinalIgnoreCase);
        if (idx > 0)
        {
            var chunk = html.Substring(idx, Math.Min(6000, html.Length - idx));
            var text = Clean(StripTags(chunk));
            if (text.Length >= 40) return Trim(text, 1600);
        }

        return null;
    }

    // ==================== ② 维基百科 ====================
    private static async Task<string?> SearchWikipediaAsync(HttpClient http, string keyword, CancellationToken ct)
    {
        var q = Uri.EscapeDataString(keyword);
        var searchUrl =
            $"https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch={q}&format=json&srlimit=4&utf8=1";
        var json = await http.GetStringAsync(searchUrl, ct);
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("query", out var query) ||
            !query.TryGetProperty("search", out var search) ||
            search.ValueKind != JsonValueKind.Array)
            return null;

        var titles = new List<string>();
        foreach (var hit in search.EnumerateArray())
        {
            var t = hit.TryGetProperty("title", out var tt) ? tt.GetString() : null;
            if (!string.IsNullOrWhiteSpace(t)) titles.Add(t!);
        }
        if (titles.Count == 0) return null;

        var sb = new StringBuilder();
        foreach (var title in titles.Take(2))
        {
            try
            {
                var extractUrl =
                    $"https://zh.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exintro=1&titles={Uri.EscapeDataString(title)}&format=json&utf8=1";
                var ejson = await http.GetStringAsync(extractUrl, ct);
                using var edoc = JsonDocument.Parse(ejson);
                if (!edoc.RootElement.TryGetProperty("query", out var q2) ||
                    !q2.TryGetProperty("pages", out var pages)) continue;

                foreach (var page in pages.EnumerateObject())
                {
                    var extract = page.Value.TryGetProperty("extract", out var ex) ? ex.GetString() : null;
                    if (string.IsNullOrWhiteSpace(extract)) continue;
                    sb.AppendLine($"【{title}】");
                    sb.AppendLine(Trim(extract!, 1200));
                    sb.AppendLine();
                }
            }
            catch
            {
                // 单条失败继续
            }
        }

        if (sb.Length == 0) return null;
        sb.Insert(0, $"（维基百科 · {keyword}）\n\n");
        return Trim(sb.ToString(), 3000);
    }

    // ==================== ③ DuckDuckGo ====================
    private static async Task<string?> SearchDuckDuckGoAsync(HttpClient http, string keyword, CancellationToken ct)
    {
        var q = Uri.EscapeDataString(keyword);
        var s = await http.GetStringAsync(
            $"https://api.duckduckgo.com/?q={q}&format=json&no_html=1&skip_disambig=1", ct);
        using var d = JsonDocument.Parse(s);
        var abs = d.RootElement.TryGetProperty("AbstractText", out var a) ? a.GetString() : null;
        return string.IsNullOrWhiteSpace(abs) ? null : abs!.Trim();
    }

    // ==================== 工具 ====================
    /// <summary>从身份文本里取检索主题：第一行/第一句，太长就截断。</summary>
    internal static string TopicOf(string persona)
    {
        var t = (persona ?? "").Trim();
        var firstLine = t.Split('\n', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? t;
        var cut = firstLine.IndexOfAny(new[] { '。', '！', '？', '；', '.', '!', '?', ';', '，', ',' });
        firstLine = cut > 2 ? firstLine[..cut] : firstLine;
        // 去掉"你是一名/你是/扮演…"这类前缀，留下关键词
        firstLine = Regex.Replace(firstLine, @"^(你(是|将)?(一名|一个|位)?|扮演|作为)[\s:：]*", "");
        return firstLine.Length > 30 ? firstLine[..30] : firstLine.Trim();
    }

    private static string StripTags(string s) => Regex.Replace(s, "<[^>]+>", " ");
    private static string Clean(string s) =>
        Regex.Replace(s, @"\s+", " ").Trim();
    private static string Trim(string s, int max)
    {
        s = s.Trim();
        return s.Length <= max ? s : s[..max] + "…";
    }
}
