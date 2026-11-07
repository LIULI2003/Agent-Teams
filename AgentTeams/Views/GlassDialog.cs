using System;
using System.Collections.Generic;
using AgentTeams.Services;

namespace AgentTeams.Views;

/// <summary>
/// v36.0：弹窗不再用 WPF MessageBox —— 消息入队，由 React 端轮询后弹出自己的弹层。
/// 无界面模式（--serve / Electron）下队列仍可读，保证提示不丢。
/// </summary>
public static class GlassDialog
{
    private static readonly List<(string Title, string Message, string Kind)> _queue = new();
    private static readonly object _lock = new();

    /// <summary>给调用方保留的原签名（Window / MessageBoxButton / MessageBoxImage 都不再使用）。</summary>
    public static void Show(object? owner, string message, string title = "提示", object? button = null, object? image = null)
        => Show(message, title);

    public static void Show(string message, string title = "提示")
    {
        lock (_lock)
        {
            _queue.Add((title, message, "info"));
            if (_queue.Count > 50) _queue.RemoveAt(0);
        }
        AppLog.Info($"[DIALOG] {title}: {message}");
    }

    /// <summary>React 轮询取走待弹消息。</summary>
    public static List<(string Title, string Message, string Kind)> Drain()
    {
        lock (_lock)
        {
            var copy = new List<(string, string, string)>(_queue);
            _queue.Clear();
            return copy;
        }
    }
}
