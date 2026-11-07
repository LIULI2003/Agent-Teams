using System;
using System.Collections.Generic;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// LLM 路由器（v9.09 / v9.21）：按成员配置分发 ——
/// 配了 A2A 地址且**端点可达**的成员走 A2A 协议；否则一律走 OpenAI 兼容接口。
///
/// v9.21：加了可达性预检 + 自动回退 ——
/// 以前只要 a2aUrl 非空就走 A2A，服务器没起来就会整条链路只回
/// "（A2A 请求失败：由于目标计算机积极拒绝…）"，把对话彻底废掉。
/// 现在先做一次 TCP 探活（1.2 秒），连不上就回落直连模型，并在日志里留痕。
/// </summary>
public sealed class LlmRouter : ILLMClient
{
    private readonly OpenAIClient _openAi = new();
    private readonly A2AClient _a2a = new();

    public async IAsyncEnumerable<string> StreamChatAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        [EnumeratorCancellation] CancellationToken ct,
        ChatUsage? usage = null)
    {
        var url = (agent.A2AUrl ?? "").Trim();

        if (url.Length > 0)
        {
            var reachable = await IsReachableAsync(url, ct);
            if (reachable)
            {
                await foreach (var t in _a2a.StreamChatAsync(agent, history, ct, usage))
                    yield return t;
                yield break;
            }

            AppLog.Error($"A2A 端点不可达（{url}），本次自动回退到 OpenAI 直连；" +
                         "如果本机 A2A 服务器没起来，请在成员卡里重新点一次「A2A 接入（本机一键）」");
        }

        await foreach (var t in _openAi.StreamChatAsync(agent, history, ct, usage))
            yield return t;
    }

    /// <summary>TCP 探活：能连上 host:port 就算可达（1.2 秒超时）。</summary>
    private static async Task<bool> IsReachableAsync(string url, CancellationToken ct)
    {
        try
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
            var port = uri.Port <= 0 ? (uri.Scheme == "https" ? 443 : 80) : uri.Port;

            using var client = new TcpClient();
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromMilliseconds(1200));

            await client.ConnectAsync(uri.Host, port, cts.Token);
            return client.Connected;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
        catch
        {
            return false;
        }
    }
}
