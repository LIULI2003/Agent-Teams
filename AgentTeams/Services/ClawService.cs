using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// v27.0：把开源项目 **claw-code**（ultraworkers/claw-code，MIT，Rust）当作外部 agent harness 集成进来。
/// 方式：调用官方发布的 claw.exe 非交互模式（`claw --output-format json "prompt"`），
/// 把 stdout 流式回传给 React；工作目录用当前会话的工作区。
/// </summary>
public sealed class ClawService
{
    private Process? _proc;

    // ---- v27.0：输出缓冲（前端每 500ms 拉一次，三种传输方式都能用）----
    private static readonly List<string> _lines = new();
    private static readonly object _lock = new();
    public static bool Running { get; private set; }
    public static int? LastExit { get; private set; }

    // ---- v30.0：多轮对话（按工作区保存最近若干轮，拼进下一次 prompt）----
    private static readonly Dictionary<string, List<(string Role, string Text)>> _history = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>历史 key：必须和 RunAsync 实际使用的 workDir 一致。</summary>
    private static string ResolveKey(string? cwd) =>
        !string.IsNullOrWhiteSpace(cwd) && Directory.Exists(cwd) ? Path.GetFullPath(cwd) : AppContext.BaseDirectory;

    public static void ClearHistory(string? cwd)
    {
        var key = ResolveKey(cwd);
        lock (_history) _history.Remove(key);
    }

    public static int HistoryCount(string? cwd)
    {
        var key = ResolveKey(cwd);
        lock (_history) return _history.TryGetValue(key, out var list) ? list.Count : 0;
    }

    private static void AppendHistory(string? cwd, string role, string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        var key = ResolveKey(cwd);
        lock (_history)
        {
            if (!_history.TryGetValue(key, out var list)) { list = new List<(string, string)>(); _history[key] = list; }
            list.Add((role, text));
            while (list.Count > 12) list.RemoveAt(0);
        }
    }

    private static string ComposeWithHistory(string? cwd, string prompt)
    {
        List<(string Role, string Text)> list;
        lock (_history)
        {
            if (!_history.TryGetValue(ResolveKey(cwd), out var found) || found.Count == 0) return prompt;
            list = found.ToList();
        }
        var sb = new StringBuilder();
        sb.AppendLine("Previous conversation in this workspace:");
        foreach (var (role, text) in list)
            sb.AppendLine($"{(role == "user" ? "User" : "Assistant")}: {text}");
        sb.AppendLine();
        sb.AppendLine("Now handle this new request:");
        sb.AppendLine(prompt);
        return sb.ToString();
    }

    public static void Reset()
    {
        lock (_lock) { _lines.Clear(); }
        LastExit = null;
    }

    public static void Append(string line)
    {
        lock (_lock)
        {
            _lines.Add(line);
            if (_lines.Count > 4000) _lines.RemoveRange(0, 1000);
        }
    }

    public static (List<string> Lines, bool Running, int? Exit) Snapshot()
    {
        lock (_lock) return (_lines.ToList(), Running, LastExit);
    }

    /// <summary>v46.0：跑他的 `claw doctor`（auth / config / mcp / 沙箱 诊断）。</summary>
    public static string Doctor()
    {
        var exe = ExePath();
        if (exe is null) return "找不到 claw.exe";
        try
        {
            var psi = new ProcessStartInfo(exe, "doctor")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            using var p = Process.Start(psi);
            if (p is null) return "启动失败";
            var output = p.StandardOutput.ReadToEnd();
            var err = p.StandardError.ReadToEnd();
            p.WaitForExit(20000);
            return (output + err).Trim();
        }
        catch (Exception ex) { return ex.Message; }
    }

    /// <summary>claw.exe 位置：程序目录\claw\claw.exe，其次开发用 third_party\claw.exe。</summary>
    public static string? ExePath()
    {
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "claw", "claw.exe"),
            Path.Combine(AppContext.BaseDirectory, "claw.exe"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "third_party", "claw.exe")),
        };
        return candidates.FirstOrDefault(File.Exists);
    }

    public bool IsBusy { get; private set; }

    /// <summary>探测：跑 `claw version`，拿版本号。</summary>
    public static (bool Ok, string Output) Probe()
    {
        var exe = ExePath();
        if (exe is null) return (false, "找不到 claw.exe（应放在程序目录的 claw\\claw.exe）");

        try
        {
            var psi = new ProcessStartInfo(exe, "version")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using var p = Process.Start(psi);
            if (p is null) return (false, "启动失败");
            var outText = p.StandardOutput.ReadToEnd();
            var err = p.StandardError.ReadToEnd();
            p.WaitForExit(15000);
            var text = (outText + err).Trim();
            return (p.ExitCode == 0, string.IsNullOrWhiteSpace(text) ? $"(退出码 {p.ExitCode})" : text);
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
    }

    /// <summary>
    /// 跑一条提示词，输出流式回调；返回退出码。cwd = 会话工作区（没有就用程序目录）。
    /// </summary>
    public async Task<int> RunAsync(string prompt, string? cwd,
        Action<string> onStdout, Action<string> onStderr, CancellationToken ct = default,
        string? model = null, IDictionary<string, string>? env = null,
        string? permissionMode = null, IReadOnlyList<string>? allowedTools = null)
    {
        var exe = ExePath();
        if (exe is null)
        {
            onStderr("找不到 claw.exe");
            return -1;
        }
        if (IsBusy) return -2;

        var workDir = !string.IsNullOrWhiteSpace(cwd) && Directory.Exists(cwd)
            ? cwd
            : AppContext.BaseDirectory;

        var psi = new ProcessStartInfo(exe)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = workDir,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        if (!string.IsNullOrWhiteSpace(model))
        {
            psi.ArgumentList.Add("--model");
            psi.ArgumentList.Add(model!);
        }

        // v30.0：权限映射
        //   read-only            → --permission-mode read-only
        //   workspace-write      → --permission-mode workspace-write + 禁用需要提权的 shell 工具（避免卡在批准）
        //   danger-full-access   → --permission-mode danger-full-access + --dangerously-skip-permissions
        if (!string.IsNullOrWhiteSpace(permissionMode))
        {
            psi.ArgumentList.Add("--permission-mode");
            psi.ArgumentList.Add(permissionMode!);

            if (string.Equals(permissionMode, "danger-full-access", StringComparison.OrdinalIgnoreCase))
                psi.ArgumentList.Add("--dangerously-skip-permissions");
        }

        if (allowedTools is { Count: > 0 })
        {
            psi.ArgumentList.Add("--allowedTools");
            psi.ArgumentList.Add(string.Join(",", allowedTools));
        }
        psi.ArgumentList.Add("--output-format");
        psi.ArgumentList.Add("json");

        if (env is not null)
        {
            foreach (var kv in env)
            {
                if (!string.IsNullOrWhiteSpace(kv.Value)) psi.Environment[kv.Key] = kv.Value;
            }
        }
        var outgoing = ComposeWithHistory(workDir, prompt);
        psi.ArgumentList.Add(outgoing);

        IsBusy = true;
        Running = true;
        LastExit = null;
        try
        {
            _proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var tcs = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);

            _proc.OutputDataReceived += (_, e) => { if (e.Data is not null) { Append(e.Data); onStdout(e.Data); } };
            _proc.ErrorDataReceived += (_, e) => { if (e.Data is not null) { Append(e.Data); onStderr(e.Data); } };
            _proc.Exited += (_, _) => tcs.TrySetResult(_proc?.ExitCode ?? -1);

            if (!_proc.Start()) { onStderr("启动失败"); return -1; }
            _proc.BeginOutputReadLine();
            _proc.BeginErrorReadLine();

            using var reg = ct.Register(() => { try { _proc?.Kill(true); } catch { } });
            var exit = await tcs.Task;

            // 从他的 JSON 结果里取最终答复写进历史（多轮续接用）
            try
            {
                List<string> snapshot;
                lock (_lock) snapshot = _lines.ToList();
                var answer = ExtractAnswer(snapshot);
                if (!string.IsNullOrWhiteSpace(answer))
                {
                    AppendHistory(workDir, "user", prompt);
                    AppendHistory(workDir, "assistant", answer!);
                }
            }
            catch { }

            LastExit = exit;
            Running = false;
            Append($"[claw 退出码 {exit}]");
            AppLog.Info($"[CLAW] 结束，退出码 {exit}（cwd={workDir}）");
            return exit;
        }
        catch (Exception ex)
        {
            AppLog.Error("[CLAW] 运行失败", ex);
            onStderr(ex.Message);
            return -1;
        }
        finally
        {
            IsBusy = false;
            Running = false;
            try { _proc?.Dispose(); } catch { }
            _proc = null;
        }
    }

    /// <summary>从 claw 的输出行里抽出最终答复（"message" 字段或纯文本）。</summary>
    internal static string? ExtractAnswer(List<string> lines)
    {
        for (var i = lines.Count - 1; i >= 0 && i >= lines.Count - 6; i--)
        {
            var line = lines[i].Trim();
            if (!line.StartsWith("{", StringComparison.Ordinal)) continue;
            try
            {
                using var doc = System.Text.Json.JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.TryGetProperty("message", out var m) && m.ValueKind == System.Text.Json.JsonValueKind.String)
                    return m.GetString();
                if (root.TryGetProperty("error", out var e) && e.ValueKind == System.Text.Json.JsonValueKind.String)
                    return null;
            }
            catch { }
        }
        return null;
    }

    /// <summary>
    /// v31.0：一次性运行（给 ILLMClient 用）——独立实例，不占用面板的 _proc 状态。
    /// </summary>
    public static async Task<int> RunOnceAsync(
        string prompt, string? cwd, string model, IDictionary<string, string> env,
        Action<string> onLine, CancellationToken ct,
        string? permissionMode = null, IReadOnlyList<string>? allowedTools = null)
    {
        var exe = ExePath();
        if (exe is null) { onLine("找不到 claw.exe"); return -1; }

        var workDir = !string.IsNullOrWhiteSpace(cwd) && Directory.Exists(cwd) ? cwd : AppContext.BaseDirectory;

        var psi = new ProcessStartInfo(exe)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = workDir,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        if (!string.IsNullOrWhiteSpace(model)) { psi.ArgumentList.Add("--model"); psi.ArgumentList.Add(model); }
        // v46.0：把权限模式与工具白名单交给他自己的引擎
        if (!string.IsNullOrWhiteSpace(permissionMode))
        {
            psi.ArgumentList.Add("--permission-mode");
            psi.ArgumentList.Add(permissionMode!);
            if (permissionMode == "danger-full-access")
                psi.ArgumentList.Add("--dangerously-skip-permissions");
        }
        if (allowedTools is { Count: > 0 })
        {
            psi.ArgumentList.Add("--allowedTools");
            psi.ArgumentList.Add(string.Join(",", allowedTools));
        }
        psi.ArgumentList.Add("--output-format");
        psi.ArgumentList.Add("json");
        psi.ArgumentList.Add(prompt);

        foreach (var kv in env.Where(k => !string.IsNullOrWhiteSpace(k.Value)))
            psi.Environment[kv.Key] = kv.Value;

        using var proc = new Process { StartInfo = psi };
        var tcs = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        proc.OutputDataReceived += (_, e) => { if (e.Data is not null) onLine(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (e.Data is not null) onLine(e.Data); };
        proc.EnableRaisingEvents = true;
        proc.Exited += (_, _) => tcs.TrySetResult(proc.ExitCode);

        if (!proc.Start()) { onLine("启动失败"); return -1; }
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        using var reg = ct.Register(() => { try { proc.Kill(true); } catch { } });
        try { return await tcs.Task.ConfigureAwait(false); }
        catch (OperationCanceledException) { return -1; }
    }

    /// <summary>v39.0：读 claw 自己的模型清单（`claw models --output-format json`）。</summary>
    public static string ModelsJson()
    {
        var exe = ExePath();
        if (exe is null) return "";
        try
        {
            var psi = new ProcessStartInfo(exe, "models --output-format json")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
            };
            using var p = Process.Start(psi);
            if (p is null) return "";
            var output = p.StandardOutput.ReadToEnd();
            p.WaitForExit(8000);
            return p.ExitCode == 0 ? output : "";
        }
        catch { return ""; }
    }

    /// <summary>停止当前运行。</summary>
    public void Stop()
    {
        try { _proc?.Kill(true); } catch { }
    }

    /// <summary>无副作用的本地状态快照（claw status，不需要 API key）。</summary>
    public static (bool Ok, string Output) Status(string? cwd)
    {
        var exe = ExePath();
        if (exe is null) return (false, "找不到 claw.exe");
        try
        {
            var psi = new ProcessStartInfo(exe, "status")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = !string.IsNullOrWhiteSpace(cwd) && Directory.Exists(cwd) ? cwd : AppContext.BaseDirectory,
            };
            using var p = Process.Start(psi);
            if (p is null) return (false, "启动失败");
            var outText = p.StandardOutput.ReadToEnd();
            var err = p.StandardError.ReadToEnd();
            p.WaitForExit(15000);
            return (p.ExitCode == 0, (outText + err).Trim());
        }
        catch (Exception ex) { return (false, ex.Message); }
    }
}
