using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// v33.0：**RAG 换成他的** —— 用我们编译的 claw-rag-service.exe
/// （engine\rust\crates\claw-rag-service：分块 / embedding / SQLite / 检索都在他那边）。
/// 我们只负责：启动它、把工作区交给它 ingest、把问题发给 /v1/query。
///   HTTP: GET /health, GET /v1/stats, POST /v1/query {query,top_k} → {hits:[{path,snippet,score}],phase}
///   CLI : claw-rag-service ingest --workspace DIR --db DB
///   环境: CLAW_RAG_DB / CLAW_RAG_HOST / CLAW_RAG_PORT / CLAW_RAG_EMBEDDING_BASE_URL / CLAW_RAG_OPENAI_API_KEY
/// </summary>
public sealed class ClawRagService : IDisposable
{
    private const int Port = 47830;
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };
    private Process? _proc;
    private readonly string _dbPath;
    private string? _lastWorkspace;

    public ClawRagService(string dbPath) => _dbPath = dbPath;

    public static string? ExePath()
    {
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "claw", "claw-rag-service.exe"),
            Path.Combine(AppContext.BaseDirectory, "claw-rag-service.exe"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..",
                "engine", "rust", "target", "release", "claw-rag-service.exe")),
        };
        return candidates.FirstOrDefault(File.Exists);
    }

    private string BaseUrl => $"http://127.0.0.1:{Port}";

    /// <summary>启动服务（幂等），等到 /health 通。</summary>
    public async Task<bool> EnsureStartedAsync(Agent? agent = null,
        string? baseUrl = null, string? apiKey = null, string? model = null)
    {
        if (await IsHealthyAsync()) return true;

        var exe = ExePath();
        if (exe is null) { AppLog.Info("[RAG] 找不到 claw-rag-service.exe"); return false; }

        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(_dbPath) ?? AppContext.BaseDirectory,
        };
        psi.Environment["CLAW_RAG_DB"] = _dbPath;
        psi.Environment["CLAW_RAG_HOST"] = "127.0.0.1";
        psi.Environment["CLAW_RAG_PORT"] = Port.ToString();

        var bu = (agent?.BaseUrl ?? baseUrl ?? "").TrimEnd('/');
        var ak = agent?.ApiKey ?? apiKey ?? "";
        var md = agent?.Model ?? model ?? "";
        if (bu.Length > 0) psi.Environment["CLAW_RAG_EMBEDDING_BASE_URL"] = bu;
        if (md.Length > 0) psi.Environment["CLAW_RAG_EMBEDDING_MODEL"] = md;
        if (ak.Length > 0)
        {
            psi.Environment["CLAW_RAG_OPENAI_API_KEY"] = ak;
            psi.Environment["OPENAI_API_KEY"] = ak;   // 他的服务也认这个
        }
        if (bu.Length > 0) psi.Environment["OPENAI_BASE_URL"] = bu;

        try
        {
            _proc = Process.Start(psi);
            if (_proc is null) return false;
            AppLog.Info($"[RAG] claw-rag-service 已启动 pid={_proc.Id} db={_dbPath}");
        }
        catch (Exception ex)
        {
            AppLog.Error("[RAG] 启动 claw-rag-service 失败", ex);
            return false;
        }

        for (var i = 0; i < 40; i++)
        {
            await Task.Delay(250);
            if (await IsHealthyAsync()) return true;
        }
        AppLog.Info("[RAG] claw-rag-service 健康检查超时");
        return false;
    }

    public async Task<bool> IsHealthyAsync()
    {
        try
        {
            var r = await Http.GetAsync(BaseUrl + "/health");
            return r.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    /// <summary>让他的服务索引一个工作区（内部自己分块+向量化）。</summary>
    public async Task<string> IngestAsync(string workspace, Agent? agent = null)
    {
        var exe = ExePath();
        if (exe is null) return "找不到 claw-rag-service.exe";

        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(_dbPath) ?? AppContext.BaseDirectory,
        };
        psi.ArgumentList.Add("ingest");
        psi.ArgumentList.Add("--workspace");
        psi.ArgumentList.Add(workspace);
        psi.ArgumentList.Add("--db");
        psi.ArgumentList.Add(_dbPath);

        psi.Environment["CLAW_RAG_DB"] = _dbPath;
        if (agent is not null)
        {
            var baseUrl = (agent.BaseUrl ?? "").TrimEnd('/');
            if (baseUrl.Length > 0) psi.Environment["CLAW_RAG_EMBEDDING_BASE_URL"] = baseUrl;
            if (!string.IsNullOrWhiteSpace(agent.Model)) psi.Environment["CLAW_RAG_EMBEDDING_MODEL"] = agent.Model;
            if (!string.IsNullOrWhiteSpace(agent.ApiKey)) psi.Environment["CLAW_RAG_OPENAI_API_KEY"] = agent.ApiKey;
        }

        try
        {
            using var p = Process.Start(psi);
            if (p is null) return "启动失败";
            var stdout = await p.StandardOutput.ReadToEndAsync();
            var stderr = await p.StandardError.ReadToEndAsync();
            await p.WaitForExitAsync();
            _lastWorkspace = workspace;
            AppLog.Info($"[RAG] ingest({workspace}) exit={p.ExitCode} {stderr.Trim()}");
            return (stderr + stdout).Trim();
        }
        catch (Exception ex)
        {
            AppLog.Error("[RAG] ingest 失败", ex);
            return ex.Message;
        }
    }

    /// <summary>统计（他的 /v1/stats）。</summary>
    public async Task<string> StatsAsync(string? baseUrl = null, string? apiKey = null, string? model = null)
    {
        if (!await EnsureStartedAsync(null, baseUrl, apiKey, model)) return "服务未启动";
        try { return await Http.GetStringAsync(BaseUrl + "/v1/stats"); }
        catch (Exception ex) { return "失败：" + ex.Message; }
    }

    /// <summary>把若干目录交给他的 ingest（他扫描目录、分块、向量化、写 SQLite）。</summary>
    public async Task<string> IngestDirsAsync(IEnumerable<string> dirs, Agent? agent = null,
        string? baseUrl = null, string? apiKey = null, string? model = null)
    {
        var exe = ExePath();
        if (exe is null) return "找不到 claw-rag-service.exe";

        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(_dbPath) ?? AppContext.BaseDirectory,
        };
        psi.ArgumentList.Add("ingest");
        foreach (var d in dirs) { psi.ArgumentList.Add("--workspace"); psi.ArgumentList.Add(d); }
        psi.ArgumentList.Add("--db");
        psi.ArgumentList.Add(_dbPath);

        var bu = (agent?.BaseUrl ?? baseUrl ?? "").TrimEnd('/');
        var ak = agent?.ApiKey ?? apiKey ?? "";
        var md = agent?.Model ?? model ?? "";
        psi.Environment["CLAW_RAG_DB"] = _dbPath;
        if (bu.Length > 0) { psi.Environment["CLAW_RAG_EMBEDDING_BASE_URL"] = bu; psi.Environment["OPENAI_BASE_URL"] = bu; }
        if (md.Length > 0) psi.Environment["CLAW_RAG_EMBEDDING_MODEL"] = md;
        if (ak.Length > 0) { psi.Environment["CLAW_RAG_OPENAI_API_KEY"] = ak; psi.Environment["OPENAI_API_KEY"] = ak; }

        try
        {
            using var pr = Process.Start(psi);
            if (pr is null) return "启动失败";
            var so = await pr.StandardOutput.ReadToEndAsync();
            var se = await pr.StandardError.ReadToEndAsync();
            await pr.WaitForExitAsync();
            var msg = (se + so).Trim();
            AppLog.Info($"[RAG] ingest exit={pr.ExitCode} {msg}");
            return msg.Length > 0 ? msg : $"exit={pr.ExitCode}";
        }
        catch (Exception ex) { AppLog.Error("[RAG] ingest 失败", ex); return ex.Message; }
    }

    /// <summary>检索（他的 /v1/query）。返回 路径+snippet 列表。</summary>
    public async Task<List<(string Path, string Snippet, float? Score)>> QueryAsync(
        string query, int topK = 5, string? baseUrl = null, string? apiKey = null, string? model = null)
    {
        var result = new List<(string, string, float?)>();
        if (!await EnsureStartedAsync(null, baseUrl, apiKey, model)) return result;

        try
        {
            var resp = await Http.PostAsJsonAsync(BaseUrl + "/v1/query", new { query, top_k = topK });
            if (!resp.IsSuccessStatusCode) return result;

            var json = await resp.Content.ReadAsStringAsync();
            using var doc = JsonDocument.Parse(json);
            if (!doc.RootElement.TryGetProperty("hits", out var hits)) return result;

            foreach (var h in hits.EnumerateArray())
            {
                var path = h.TryGetProperty("path", out var p) ? p.GetString() ?? "" : "";
                var snippet = h.TryGetProperty("snippet", out var s) ? s.GetString() ?? "" : "";
                float? score = h.TryGetProperty("score", out var sc) && sc.ValueKind == JsonValueKind.Number
                    ? sc.GetSingle() : null;
                if (path.Length > 0 || snippet.Length > 0) result.Add((path, snippet, score));
            }
        }
        catch (Exception ex)
        {
            AppLog.Error("[RAG] query 失败", ex);
        }
        return result;
    }

    public void Dispose()
    {
        try { if (_proc is { HasExited: false }) _proc.Kill(true); } catch { }
        _proc = null;
    }
}
