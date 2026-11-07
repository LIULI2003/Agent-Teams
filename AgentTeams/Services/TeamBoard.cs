using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace AgentTeams.Services;

/// <summary>
/// 团队协作看板（v9.66）：多人同时在一个工作区干活时的共享认知。
///
/// 每个 AI 干活前「认领」自己负责的文件/模块（board_claim），
/// 写文件时自动记录（write_file/edit_file 自动 NoteFile），
/// 每一轮把看板内容注入 system 提示 —— 于是每个 AI 都知道：
///   - 队友正在干什么（busy）
///   - 谁认领了哪块（claims，避免互相覆盖）
///   - 已经写了哪些文件（done）
/// 看板按工作区隔离，并落盘到 &lt;工作区&gt;/.agentteams/board.json（重启后还在）。
/// </summary>
public sealed class TeamBoard
{
    private static readonly object Gate = new();
    private static readonly Dictionary<string, TeamBoard> Instances = new(StringComparer.OrdinalIgnoreCase);

    public sealed class Claim
    {
        public string Agent { get; set; } = "";
        public string Task { get; set; } = "";
        public List<string> Paths { get; set; } = new();
        public string Status { get; set; } = "working";     // working | done
        public DateTime Since { get; set; } = DateTime.UtcNow;
    }

    public sealed class Activity
    {
        public string Agent { get; set; } = "";
        public string What { get; set; } = "";
        public DateTime Since { get; set; } = DateTime.UtcNow;
    }

    private readonly string _workspace;
    private readonly string _file;
    private readonly List<Claim> _claims = new();
    private readonly List<Activity> _busy = new();
    private readonly List<(string Agent, string Path, DateTime At)> _writes = new();

    private TeamBoard(string workspace)
    {
        _workspace = workspace;
        var dir = Path.Combine(workspace, ".agentteams");
        try { Directory.CreateDirectory(dir); } catch { }
        _file = Path.Combine(dir, "board.json");
        Load();
    }

    public static TeamBoard For(string workspacePath)
    {
        var key = workspacePath ?? "";
        lock (Gate)
        {
            if (Instances.TryGetValue(key, out var b)) return b;
            var nb = new TeamBoard(key);
            Instances[key] = nb;
            return nb;
        }
    }

    // ---------------------------------------------------------------- 写入

    /// <summary>认领任务/范围；返回冲突的认领（别人已经认领了同一路径）。</summary>
    public List<string> ClaimScope(string agent, string task, IEnumerable<string> paths)
    {
        var conflicts = new List<string>();
        var own = new List<string>();
        lock (Gate)
        {
            var prev = _claims.FirstOrDefault(c => c.Agent == agent);
            if (prev is not null) _claims.Remove(prev);

            foreach (var p in paths.Where(p => !string.IsNullOrWhiteSpace(p)))
            {
                var norm = Normalize(p);
                own.Add(norm);
                foreach (var other in _claims.Where(c => c.Agent != agent && c.Status == "working"))
                    if (other.Paths.Any(op => Overlaps(op, norm)))
                        conflicts.Add($"{other.Agent} 已认领 {norm}");
            }

            _claims.Add(new Claim { Agent = agent, Task = task ?? "", Paths = own, Since = DateTime.UtcNow });
            Save();
        }
        return conflicts.Distinct().ToList();
    }

    public void NoteFile(string agent, string relativePath)
    {
        if (string.IsNullOrWhiteSpace(agent) || string.IsNullOrWhiteSpace(relativePath)) return;
        lock (Gate)
        {
            _writes.Add((agent, Normalize(relativePath), DateTime.UtcNow));
            if (_writes.Count > 200) _writes.RemoveRange(0, _writes.Count - 200);
            Save();
        }
    }

    public void SetBusy(string agent, string what)
    {
        if (string.IsNullOrWhiteSpace(agent)) return;
        lock (Gate)
        {
            _busy.RemoveAll(a => a.Agent == agent);
            if (!string.IsNullOrWhiteSpace(what))
                _busy.Add(new Activity { Agent = agent, What = what, Since = DateTime.UtcNow });
        }
    }

    public void SetDone(string agent, string note = "")
    {
        lock (Gate)
        {
            _busy.RemoveAll(a => a.Agent == agent);
            var c = _claims.FirstOrDefault(x => x.Agent == agent);
            if (c is not null)
            {
                c.Status = "done";
                if (!string.IsNullOrWhiteSpace(note)) c.Task = c.Task + "（" + note + "）";
            }
            Save();
        }
    }

    // ---------------------------------------------------------------- 读取

    /// <summary>给 AI 看的看板摘要（注入 system 提示用）。</summary>
    public string Describe()
    {
        lock (Gate)
        {
            var sb = new StringBuilder();
            sb.AppendLine("【团队看板 —— 同一工作区里的队友动态，动手前先看这里】");

            var busy = _busy.Where(a => (DateTime.UtcNow - a.Since).TotalSeconds < 900).ToList();
            sb.AppendLine(busy.Count == 0
                ? "· 现在没有队友在写文件。"
                : "· 正在干活：" + string.Join("；", busy.Select(a => $"{a.Agent} → {a.What}（{Age(a.Since)}）")));

            var working = _claims.Where(c => c.Status == "working").ToList();
            sb.AppendLine(working.Count == 0
                ? "· 还没有人认领范围。"
                : "· 已认领：" + string.Join("；", working.Select(c =>
                    $"{c.Agent} 负责 {c.Task}{(c.Paths.Count > 0 ? "：" + string.Join("、", c.Paths.Take(6)) : "")}")));

            var recent = _writes.TakeLast(10).ToList();
            if (recent.Count > 0)
                sb.AppendLine("· 最近写入：" + string.Join("；", recent.Select(w => $"{w.Agent} 写了 {w.Path}")));

            var done = _claims.Where(c => c.Status == "done").ToList();
            if (done.Count > 0)
                sb.AppendLine("· 已完成：" + string.Join("；", done.Select(c => c.Agent)));

            sb.AppendLine("规则：只改你认领的文件；别人正在写/已认领的文件不要覆盖，需要改就先 read_file 再 edit_file；"
                        + "有重叠先商量（在自己的回复里说明并换文件）。");
            return sb.ToString().TrimEnd();
        }
    }

    /// <summary>给界面看的简短状态（"2 人在写：Kimi·App.vue"）。</summary>
    public string Brief()
    {
        lock (Gate)
        {
            var busy = _busy.Where(a => (DateTime.UtcNow - a.Since).TotalSeconds < 900).ToList();
            if (busy.Count == 0) return "";
            return busy.Count + " 人在写：" + string.Join("、", busy.Select(a => $"{a.Agent}·{Shorten(a.What, 24)}"));
        }
    }

    // ---------------------------------------------------------------- 工具

    private static string Normalize(string p) => (p ?? "").Replace('\\', '/').Trim().TrimStart('/');

    private static bool Overlaps(string a, string b)
        => string.Equals(a, b, StringComparison.OrdinalIgnoreCase)
           || a.StartsWith(b + "/", StringComparison.OrdinalIgnoreCase)
           || b.StartsWith(a + "/", StringComparison.OrdinalIgnoreCase);

    private static string Age(DateTime t)
    {
        var s = (int)(DateTime.UtcNow - t).TotalSeconds;
        return s < 60 ? s + "s" : s / 60 + "m";
    }

    private static string Shorten(string s, int max)
        => string.IsNullOrEmpty(s) ? "" : (s.Length <= max ? s : s[..max] + "…");

    private void Save()
    {
        try
        {
            var payload = new
            {
                claims = _claims,
                writes = _writes.Select(w => new { agent = w.Agent, path = w.Path, at = w.At }),
            };
            File.WriteAllText(_file, JsonSerializer.Serialize(payload, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch { }
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_file)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(_file));
            if (doc.RootElement.TryGetProperty("claims", out var claims))
            {
                var list = JsonSerializer.Deserialize<List<Claim>>(claims.GetRawText());
                if (list is not null) _claims.AddRange(list);
            }
            if (doc.RootElement.TryGetProperty("writes", out var writes))
            {
                foreach (var w in writes.EnumerateArray())
                {
                    var agent = w.TryGetProperty("agent", out var a) ? a.GetString() ?? "" : "";
                    var path = w.TryGetProperty("path", out var p) ? p.GetString() ?? "" : "";
                    _writes.Add((agent, path, DateTime.UtcNow));
                }
            }
        }
        catch { }
    }
}
