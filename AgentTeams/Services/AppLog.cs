using System;
using System.IO;

namespace AgentTeams.Services;

/// <summary>
/// 极简文件日志。写入程序目录下 logs/app.log，失败时静默降级。
/// </summary>
public static class AppLog
{
    private static readonly object Gate = new();
    private static string? _logDir;

    private static string LogPath => Path.Combine(_logDir!, "app.log");

    /// <summary>选择第一个可写位置：程序目录 logs\ → %TEMP%\AgentTeams\logs\。</summary>
    public static void Init()
    {
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "logs"),
            Path.Combine(Path.GetTempPath(), "AgentTeams", "logs"),
        };
        foreach (var dir in candidates)
        {
            try
            {
                Directory.CreateDirectory(dir);
                _logDir = dir;
                return;
            }
            catch
            {
                // 尝试下一个
            }
        }
        _logDir = null;
    }

    public static void Info(string msg) => Write("INFO ", msg, null);

    public static void Error(string msg, Exception? ex = null) => Write("ERROR", msg, ex);

    private static void Write(string level, string msg, Exception? ex)
    {
        if (_logDir is null) return;
        try
        {
            var line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {msg}";
            if (ex is not null)
                line += Environment.NewLine + ex;
            lock (Gate)
                File.AppendAllText(LogPath, line + Environment.NewLine);
        }
        catch
        {
            // 日志失败不影响主流程
        }
    }
}
