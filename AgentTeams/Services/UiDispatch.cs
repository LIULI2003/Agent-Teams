using System;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// v35.0：**UI 调度抽象** —— 把 WPF 的 Dispatcher 从业务代码里摘出去。
/// 目的：`--serve`（无窗口、Electron 壳）模式下不再依赖 WPF 的消息泵。
///
/// 行为：
///   · 当前线程就是 UI 线程（WPF 壳）→ 直接执行
///   · 有 WPF Application → 交给它的 Dispatcher
///   · 没有 WPF（--serve / Electron）→ 用 SynchronizationContext，退化到线程池
/// </summary>
public static class UiDispatch
{
    /// <summary>WPF 壳里由 App 启动时注入；--serve 模式下为 null。</summary>
    public static Action<Action>? Scheduler { get; set; }

    /// <summary>当前是否处于“无 WPF”的服务模式。</summary>
    public static bool Headless { get; set; }

    /// <summary>投递到 UI 线程执行（不等待）。</summary>
    public static void Post(Action action)
    {
        if (action is null) return;

        // 已注入调度器（WPF 壳）→ 用它
        if (Scheduler is not null)
        {
            try { Scheduler(action); return; }
            catch { /* 落到下面的兜底 */ }
        }

        // 无 WPF：直接跑（BridgeServer 的请求本来就在线程池里，无需再切）
        if (Headless)
        {
            try { action(); }
            catch (Exception ex) { AppLog.Error("[UI] 调度执行失败", ex); }
            return;
        }

        // 有 SynchronizationContext（WPF 消息泵）→ 投递
        var ctx = SynchronizationContext.Current;
        if (ctx is not null && ctx.GetType() != typeof(SynchronizationContext))
        {
            ctx.Post(_ => action(), null);
            return;
        }

        try { action(); }
        catch (Exception ex) { AppLog.Error("[UI] 调度执行失败", ex); }
    }

    /// <summary>在 UI 线程上执行并等待完成（对应原来的 Dispatcher.InvokeAsync(...).Task）。</summary>
    public static Task InvokeAsync(Action action)
    {
        var tcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() =>
        {
            try { action(); tcs.TrySetResult(); }
            catch (Exception ex) { tcs.TrySetException(ex); }
        });
        return tcs.Task;
    }

    public static Task<T> InvokeAsync<T>(Func<T> func)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() =>
        {
            try { tcs.TrySetResult(func()); }
            catch (Exception ex) { tcs.TrySetException(ex); }
        });
        return tcs.Task;
    }
}
