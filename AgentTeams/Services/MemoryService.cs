using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using AgentTeams.Models;
using Microsoft.Data.Sqlite;

namespace AgentTeams.Services;

/// <summary>
/// 长期记忆（v9.58）：SQLite 存储 + 轻量相关性检索 + 小模型自动抽取。
///
/// 写：每轮对话结束后用一次小模型调用，从最近消息里抽取「用户偏好 / 项目事实 / 决定」入库；
/// 读：每次发送前按当前消息做词重叠检索，把 top-K 记忆作为 system 注入。
/// 记忆数量少（几百条内），不需要向量库；相关性 = 词重叠 + importance + 时间衰减。
/// </summary>
public sealed class MemoryService
{
    private readonly string _dbPath;
    private readonly HttpClient _http;

    public MemoryService(string dbPath)
    {
        _dbPath = dbPath;
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(90) };
        EnsureTable();
    }

    private void EnsureTable()
    {
        try
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                CREATE TABLE IF NOT EXISTS agent_memory (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,
                    key TEXT NOT NULL,
                    content TEXT NOT NULL,
                    importance REAL NOT NULL DEFAULT 0.5,
                    created_at TEXT NOT NULL,
                    last_used_at TEXT NOT NULL,
                    used_count INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS ix_memory_key ON agent_memory(key);
                """;
            cmd.ExecuteNonQuery();
        }
        catch (Exception ex)
        {
            AppLog.Error("记忆表初始化失败", ex);
        }
    }

    private SqliteConnection Open()
    {
        var conn = new SqliteConnection($"Data Source={_dbPath}");
        conn.Open();
        return conn;
    }

    // ---------------------------------------------------------------- 读

    /// <summary>按当前消息检索相关记忆（key = 群 id 或 global）。</summary>
    public List<string> Recall(string query, string projectKey, int topK = 3)
    {
        var result = new List<(string Content, double Score)>();
        try
        {
            var q = Tokenize(query);
            if (q.Count == 0) return new List<string>();

            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT content, importance, used_count, last_used_at FROM agent_memory WHERE key IN ($p, 'global') ORDER BY id DESC LIMIT 400";
            cmd.Parameters.AddWithValue("$p", projectKey);
            using var rd = cmd.ExecuteReader();
            var now = DateTime.UtcNow;
            while (rd.Read())
            {
                var content = rd.GetString(0);
                var t = Tokenize(content);
                var overlap = q.Count(x => t.Contains(x));
                if (overlap == 0) continue;

                var sim = 2.0 * overlap / (q.Count + t.Count);
                var importance = rd.GetDouble(1);
                double recency = 1.0;
                if (DateTime.TryParse(rd.GetString(3), null, System.Globalization.DateTimeStyles.RoundtripKind, out var lu))
                {
                    if (lu.Kind == DateTimeKind.Unspecified) lu = DateTime.SpecifyKind(lu, DateTimeKind.Utc);
                    if (lu.Kind == DateTimeKind.Local) lu = lu.ToUniversalTime();
                    var days = (now - lu).TotalDays;
                    recency = Math.Max(0.2, 1.0 - days / 60.0);
                }

                var score = 0.55 * sim + 0.25 * importance + 0.20 * recency;
                result.Add((content, score));
            }

            var top = result.OrderByDescending(x => x.Score).Take(topK).Select(x => x.Content).ToList();

            // 命中一次就记一笔（给未来排序加权重）
            foreach (var c in top)
            {
                using var up = conn.CreateCommand();
                up.CommandText = "UPDATE agent_memory SET used_count = used_count + 1, last_used_at = $now WHERE content = $c";
                up.Parameters.AddWithValue("$now", now.ToString("o"));
                up.Parameters.AddWithValue("$c", c);
                up.ExecuteNonQuery();
            }
            return top;
        }
        catch (Exception ex)
        {
            AppLog.Error("记忆检索失败", ex);
            return new List<string>();
        }
    }

    // ---------------------------------------------------------------- 写

    public void Store(string kind, string key, string content, double importance = 0.5)
    {
        try
        {
            content = content.Trim();
            if (content.Length < 3 || content.Length > 500) return;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO agent_memory (kind, key, content, importance, created_at, last_used_at, used_count)
                VALUES ($kind, $key, $content, $imp, $now, $now, 0)
                """;
            cmd.Parameters.AddWithValue("$kind", kind);
            cmd.Parameters.AddWithValue("$key", key);
            cmd.Parameters.AddWithValue("$content", content);
            cmd.Parameters.AddWithValue("$imp", Math.Clamp(importance, 0, 1));
            var now = DateTime.UtcNow.ToString("o");
            cmd.Parameters.AddWithValue("$now", now);
            cmd.ExecuteNonQuery();
        }
        catch (Exception ex)
        {
            AppLog.Error("记忆写入失败", ex);
        }
    }

    /// <summary>v46.0：最近 N 条记忆（设置页展示用）。</summary>
    public List<string> Recent(int take = 50)
    {
        var list = new List<string>();
        try
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT content FROM agent_memory ORDER BY id DESC LIMIT $n";
            cmd.Parameters.AddWithValue("$n", take);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetString(0));
        }
        catch (Exception ex) { AppLog.Error("读记忆失败", ex); }
        return list;
    }

    /// <summary>v46.0：清空全部记忆。</summary>
    public void Clear()
    {
        try
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "DELETE FROM agent_memory";
            cmd.ExecuteNonQuery();
        }
        catch (Exception ex) { AppLog.Error("清空记忆失败", ex); }
    }

    /// <summary>
    /// 用小模型从最近对话里抽取值得记住的事实（失败静默，不打断主流程）。
    /// </summary>
    public async Task ExtractAsync(Agent agent, IReadOnlyList<ChatTurn> recent, string projectKey)
    {
        try
        {
            var dialog = string.Join("\n", recent
                .Where(t => t.Role is "user" or "assistant")
                .Select(t => (t.Role == "user" ? "用户：" : "AI：") + t.Content.Trim()));
            if (dialog.Length < 8) return;

            // v32.0：记忆抽取改走**他的引擎**（不再直连 provider）
            var prompt =
                "你是记忆提取器。从下面的对话里提取值得长期记住的**用户偏好 / 项目事实 / 已做的决定**，" +
                "输出 JSON 数组：[{\"content\":\"一句话事实\",\"importance\":0到1}]。" +
                "没有可记的就输出 []。只输出 JSON，不要别的文字。\n\n对话：\n" + dialog;

            var env = ClawLLMClient.BuildEnv(agent, out var modelName);
            var lines = new List<string>();
            try
            {
                await ClawService.RunOnceAsync(prompt, null, modelName, env, l => lines.Add(l),
                    System.Threading.CancellationToken.None);
            }
            catch (Exception ex)
            {
                AppLog.Error("记忆抽取（引擎）失败", ex);
                return;
            }

            var text = ClawService.ExtractAnswer(lines) ?? string.Join("\n", lines);

            var start = text.IndexOf('[');
            var end = text.LastIndexOf(']');
            if (start < 0 || end <= start) return;

            using var arr = JsonDocument.Parse(text[start..(end + 1)]);
            var count = 0;
            foreach (var item in arr.RootElement.EnumerateArray())
            {
                var content = item.TryGetProperty("content", out var c) ? c.GetString() : null;
                var imp = item.TryGetProperty("importance", out var i) && i.TryGetDouble(out var d) ? d : 0.5;
                if (!string.IsNullOrWhiteSpace(content))
                {
                    Store("fact", projectKey, content, imp);
                    count++;
                }
            }
            if (count > 0) AppLog.Info($"🧠 记忆：从对话抽取 {count} 条");
        }
        catch (Exception ex)
        {
            AppLog.Error("记忆抽取失败", ex);
        }
    }

    // ---------------------------------------------------------------- 分词

    private static HashSet<string> Tokenize(string text) => TextTools.Tokenize(text);
}
