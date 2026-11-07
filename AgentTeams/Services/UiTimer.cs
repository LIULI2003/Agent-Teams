using System;
using System.Threading;

namespace AgentTeams.Services;

/// <summary>
/// v36.0：**零 WPF 定时器** —— 取代原来的 <c>System.Windows.Threading.DispatcherTimer</c>。
/// 语义与它对齐：设 <see cref="Interval"/> → <see cref="Start"/>() 后按间隔**重复**触发 <see cref="Tick"/>，
/// <see cref="Stop"/>() 停；回调经 <see cref="UiDispatch.Post"/> 投递（无 WPF 时就是当前线程直接执行），
/// 所以原来的 Tick 处理代码不用改写。
/// 顺带修掉一个旧坑：DispatcherTimer 在没有消息泵的线程上永远不会触发，
/// 而 --serve 模式（无窗口）恰好没有消息泵 → 原来的防抖刷新实际是哑的。
/// </summary>
public sealed class UiTimer : IDisposable
{
    private readonly object _gate = new();
    private Timer? _timer;
    private bool _running;
    private TimeSpan _interval;

    public UiTimer(TimeSpan interval) => _interval = Normalize(interval);

    public UiTimer() : this(TimeSpan.FromMilliseconds(500)) { }

    /// <summary>间隔（<= 0 时按 1ms 兜底，避免 Timer 直接抛异常）。</summary>
    public TimeSpan Interval
    {
        get => _interval;
        set => _interval = Normalize(value);
    }

    /// <summary>是否正在运行。</summary>
    public bool IsRunning { get { lock (_gate) return _running; } }

    /// <summary>到点触发（重复）。</summary>
    public event EventHandler? Tick;

    public void Start()
    {
        lock (_gate)
        {
            _running = true;
            var period = _interval;
            if (_timer is null)
                _timer = new Timer(OnTimer, null, period, period);
            else
                _timer.Change(period, period);
        }
    }

    public void Stop()
    {
        lock (_gate)
        {
            if (!_running) return;
            _running = false;
            try { _timer?.Change(Timeout.Infinite, Timeout.Infinite); } catch { }
        }
    }

    private void OnTimer(object? state)
    {
        lock (_gate)
        {
            if (!_running) return;
        }

        UiDispatch.Post(() =>
        {
            try { Tick?.Invoke(this, EventArgs.Empty); }
            catch (Exception ex) { AppLog.Error("[TIMER] Tick 处理失败", ex); }
        });
    }

    public void Dispose()
    {
        Timer? timer;
        lock (_gate)
        {
            _running = false;
            timer = _timer;
            _timer = null;
        }
        try { timer?.Dispose(); } catch { }
    }

    private static TimeSpan Normalize(TimeSpan value)
        => value <= TimeSpan.Zero ? TimeSpan.FromMilliseconds(1) : value;
}

/// <summary>
/// v36.0：**取代 <c>System.Windows.Visibility</c> 的枚举**（项目已去掉 WPF）。
/// 数值刻意与 WPF 保持一致（Visible=0 / Hidden=1 / Collapsed=2），
/// 这样桥（HTTP JSON）里这些字段的取值不变，前端不用改。
/// </summary>
public enum Visibility
{
    Visible = 0,
    Hidden = 1,
    Collapsed = 2,
}
