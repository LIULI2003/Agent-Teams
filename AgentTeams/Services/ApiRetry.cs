using System;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// LLM 请求重试（v9.72，正式发布必需）：
/// 429（限流）/ 5xx / 网络异常 → 指数退避重试，尊重 Retry-After。
/// 用户实测遇到过 `HTTP 429 max RPM: 3`，没有重试就直接失败，体验很差。
/// </summary>
public static class ApiRetry
{
    public const int MaxAttempts = 4;

    /// <summary>带退避的请求；返回最后一次响应（可能仍是失败状态码，由调用方判断）。</summary>
    public static async Task<HttpResponseMessage> SendAsync(
        Func<HttpRequestMessage> requestFactory,
        HttpClient http,
        HttpCompletionOption option,
        CancellationToken ct,
        Action<string>? log = null)
    {
        HttpResponseMessage? last = null;

        for (var attempt = 1; attempt <= MaxAttempts; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var req = requestFactory();
                last?.Dispose();
                last = await http.SendAsync(req, option, ct);

                if (!ShouldRetry(last.StatusCode) || attempt == MaxAttempts)
                    return last;

                var wait = RetryDelay(last, attempt);
                log?.Invoke($"HTTP {(int)last.StatusCode}，{wait.TotalSeconds:F1}s 后重试（第 {attempt + 1}/{MaxAttempts} 次）");
                last.Dispose();
                last = null;
                await Task.Delay(wait, ct);
            }
            catch (HttpRequestException ex) when (attempt < MaxAttempts)
            {
                var wait = Backoff(attempt);
                log?.Invoke($"网络异常（{ex.Message}），{wait.TotalSeconds:F1}s 后重试（第 {attempt + 1}/{MaxAttempts} 次）");
                await Task.Delay(wait, ct);
            }
            catch (TaskCanceledException) when (!ct.IsCancellationRequested && attempt < MaxAttempts)
            {
                // 请求超时（HttpClient.Timeout）——换一次还可能成功
                var wait = Backoff(attempt);
                log?.Invoke($"请求超时，{wait.TotalSeconds:F1}s 后重试（第 {attempt + 1}/{MaxAttempts} 次）");
                await Task.Delay(wait, ct);
            }
        }

        return last ?? throw new HttpRequestException("请求失败（重试耗尽）");
    }

    private static bool ShouldRetry(HttpStatusCode code) => code switch
    {
        HttpStatusCode.TooManyRequests => true,
        HttpStatusCode.InternalServerError => true,
        HttpStatusCode.BadGateway => true,
        HttpStatusCode.ServiceUnavailable => true,
        HttpStatusCode.GatewayTimeout => true,
        HttpStatusCode.RequestTimeout => true,
        _ => false,
    };

    /// <summary>优先用服务端的 Retry-After，其次指数退避 + 抖动。</summary>
    private static TimeSpan RetryDelay(HttpResponseMessage resp, int attempt)
    {
        try
        {
            if (resp.Headers.RetryAfter is { } ra)
            {
                if (ra.Delta is { } d && d > TimeSpan.Zero && d < TimeSpan.FromSeconds(60))
                    return d;
                if (ra.Date is { } when && when > DateTimeOffset.UtcNow)
                {
                    var delta = when - DateTimeOffset.UtcNow;
                    if (delta > TimeSpan.Zero && delta < TimeSpan.FromSeconds(60)) return delta;
                }
            }
        }
        catch { }
        return Backoff(attempt);
    }

    private static TimeSpan Backoff(int attempt)
    {
        var seconds = Math.Min(30, Math.Pow(2, attempt - 1));      // 1,2,4,8
        var jitter = Random.Shared.NextDouble() * 0.4 + 0.8;       // 0.8~1.2
        return TimeSpan.FromSeconds(seconds * jitter);
    }
}
