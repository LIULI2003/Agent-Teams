using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// 内置 A2A（Agent2Agent）服务器（v9.18，按 a2a-protocol.org v0.2.x 实现）。
///
/// 每个 AI 成员一个端点：
///   base = http://127.0.0.1:{port}/agents/{agentId}
///
/// 暴露的规范接口：
///   GET  {base}/.well-known/agent.json        （兼容路径 {base}/.well-known/agent-card.json）
///   POST {base}   JSON-RPC 2.0，方法：
///        message/send     → result = Task（status.state=completed，带 artifacts / history）
///        message/stream   → SSE：TaskStatusUpdateEvent + TaskArtifactUpdateEvent + final
///        tasks/get        → result = Task
///        tasks/cancel     → result = Task（已终态则 -32002 TaskNotCancelable）
///        tasks/resubscribe / pushNotificationConfig/* → 对应 A2A 错误码
///
/// 传输用 TcpListener + 手写最小 HTTP/1.1（HttpListener 在非管理员下会因 HTTP.sys ACL 报"句柄无效"）。
/// </summary>
public sealed class A2AServer : IDisposable
{
    private TcpListener? _tcp;
    /// <summary>v9.72：本机 A2A 端点的访问令牌（防止本机其它程序白嫖 API 额度）。</summary>
    public string Token { get; set; } = "";

    private CancellationTokenSource? _cts;

    public bool Running => _tcp != null;
    public int Port { get; private set; }
    public string BaseUrl => $"http://127.0.0.1:{Port}";
    public string AgentUrl(Agent agent) => $"{BaseUrl}/agents/{agent.Id}";

    /// <summary>任务仓库（内存；A2A 的 tasks/get / tasks/cancel 要用）。</summary>
    private readonly ConcurrentDictionary<string, A2ATask> _tasks = new();

    private static readonly JsonSerializerOptions Json = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private Func<string, Agent?> _resolve = _ => null;
    private Func<Agent, string, CancellationToken, IAsyncEnumerable<string>> _stream = null!;

    public bool TryStart(int preferredPort,
        Func<string, Agent?> resolve,
        Func<Agent, string, CancellationToken, IAsyncEnumerable<string>> streamAgent)
    {
        _resolve = resolve;
        _stream = streamAgent;

        for (var port = preferredPort; port < preferredPort + 20; port++)
        {
            try
            {
                var tcp = new TcpListener(IPAddress.Loopback, port);
                tcp.Start();
                _tcp = tcp;
                Port = port;
                _cts = new CancellationTokenSource();
                _ = Task.Run(() => AcceptLoopAsync(tcp, _cts.Token));
                AppLog.Info($"A2A 服务器已启动：{BaseUrl}（每个成员 = {BaseUrl}/agents/{{id}}）");
                return true;
            }
            catch (Exception ex)
            {
                AppLog.Error($"A2A 服务器启动失败（端口 {port}）", ex);
            }
        }

        AppLog.Error("A2A 服务器启动失败：没有可用端口");
        return false;
    }

    private async Task AcceptLoopAsync(TcpListener tcp, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _tcp is not null)
        {
            TcpClient client;
            try { client = await tcp.AcceptTcpClientAsync(ct); }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                // v9.29：一次 accept 出错不能把整个服务器搞死（之前 break 会让端点永久不可达）
                AppLog.Error("A2A 服务器 accept 出错，继续监听", ex);
                try { await Task.Delay(200, ct); } catch { break; }
                continue;
            }

            _ = Task.Run(async () =>
            {
                try
                {
                    using (client)
                        await HandleClientAsync(client, ct);
                }
                catch (System.IO.IOException ex)
                {
                    // 客户端中途断开（取消生成 / 超时）——正常现象，别刷 ERROR
                    AppLog.Info("A2A 连接被客户端中断：" + ex.Message);
                }
                catch (Exception ex)
                {
                    AppLog.Error("A2A 服务器处理请求失败", ex);
                }
            });
        }
    }

    // ==================== 最小 HTTP ====================

    private sealed class Req
    {
        public string Method = "GET";
        public string Path = "/";
        public Dictionary<string, string> Headers = new(StringComparer.OrdinalIgnoreCase);
        public string Body = "";
    }

    private static async Task<Req?> ReadRequestAsync(NetworkStream ns, CancellationToken ct)
    {
        var buf = new List<byte>(4096);
        var one = new byte[1];
        while (true)
        {
            var n = await ns.ReadAsync(one.AsMemory(0, 1), ct);
            if (n == 0) return null;
            buf.Add(one[0]);
            if (buf.Count >= 4 &&
                buf[^4] == (byte)'\r' && buf[^3] == (byte)'\n' &&
                buf[^2] == (byte)'\r' && buf[^1] == (byte)'\n') break;
            if (buf.Count > 64 * 1024) return null;
        }

        var head = Encoding.UTF8.GetString(buf.ToArray());
        var lines = head.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length == 0) return null;

        var req = new Req();
        var first = lines[0].Split(' ');
        if (first.Length >= 2) { req.Method = first[0]; req.Path = first[1]; }

        for (var i = 1; i < lines.Length; i++)
        {
            var idx = lines[i].IndexOf(':');
            if (idx <= 0) continue;
            req.Headers[lines[i][..idx].Trim()] = lines[i][(idx + 1)..].Trim();
        }

        if (req.Headers.TryGetValue("Content-Length", out var cl) &&
            int.TryParse(cl, out var len) && len > 0 && len < 8 * 1024 * 1024)
        {
            var body = new byte[len];
            var read = 0;
            while (read < len)
            {
                var n = await ns.ReadAsync(body.AsMemory(read, len - read), ct);
                if (n == 0) break;
                read += n;
            }
            req.Body = Encoding.UTF8.GetString(body, 0, read);
        }

        return req;
    }

    private static async Task SendAsync(NetworkStream ns, int status, string reason, string contentType, string body, CancellationToken ct)
    {
        var bytes = Encoding.UTF8.GetBytes(body);
        var head = $"HTTP/1.1 {status} {reason}\r\nContent-Type: {contentType}; charset=utf-8\r\n"
                   + $"Content-Length: {bytes.Length}\r\nConnection: close\r\n\r\n";
        await ns.WriteAsync(Encoding.UTF8.GetBytes(head), ct);
        await ns.WriteAsync(bytes, ct);
        await ns.FlushAsync(ct);
    }

    private static async Task SendJsonRpcErrorAsync(NetworkStream ns, string rpcId, int code, string message, CancellationToken ct)
    {
        var err = new Dictionary<string, object?>
        {
            ["jsonrpc"] = "2.0",
            ["id"] = rpcId,
            ["error"] = new Dictionary<string, object?> { ["code"] = code, ["message"] = message },
        };
        await SendAsync(ns, 200, "OK", "application/json", JsonSerializer.Serialize(err, Json), ct);
    }

    private static async Task SendSseAsync(NetworkStream ns, string rpcId, object result, CancellationToken ct)
    {
        var payload = new Dictionary<string, object?> { ["jsonrpc"] = "2.0", ["id"] = rpcId, ["result"] = result };
        await ns.WriteAsync(Encoding.UTF8.GetBytes("data: " + JsonSerializer.Serialize(payload, Json) + "\n\n"), ct);
        await ns.FlushAsync(ct);
    }

    private static async Task StartSseAsync(NetworkStream ns, CancellationToken ct)
    {
        var head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n"
                   + "Cache-Control: no-cache\r\nConnection: close\r\n\r\n";
        await ns.WriteAsync(Encoding.UTF8.GetBytes(head), ct);
        await ns.FlushAsync(ct);
    }

    // ==================== 路由 ====================

    /// <summary>校验 Authorization: Bearer 或 ?token=。</summary>
    private bool IsAuthorized(Req req)
    {
        try
        {
            if (req.Headers.TryGetValue("authorization", out var auth) && auth is not null)
            {
                var t = auth.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? auth[7..].Trim() : auth.Trim();
                if (string.Equals(t, Token, StringComparison.Ordinal)) return true;
            }
            var q = req.Path.Contains('?') ? req.Path[(req.Path.IndexOf('?') + 1)..] : "";
            foreach (var part in q.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var kv = part.Split('=', 2);
                if (kv.Length == 2 && kv[0] == "token" && Uri.UnescapeDataString(kv[1]) == Token) return true;
            }
        }
        catch { }
        return false;
    }

    private async Task HandleClientAsync(TcpClient client, CancellationToken outerCt)
    {
        var ns = client.GetStream();
        var req = await ReadRequestAsync(ns, outerCt);
        if (req is null) return;

        var path = req.Path.Split('?')[0];

        // v9.72：除根目录/健康检查外，全部要求 Bearer token（本机其它进程不能直接调用）
        if (!(path is "/" or "") && Token.Length > 0 && !IsAuthorized(req))
        {
            await SendAsync(ns, 401, "Unauthorized", "application/json",
                "{\"error\":\"missing or invalid token\"}", outerCt);
            return;
        }

        // 根路径：给一个"目录"卡片（方便探测）
        if (path is "/" or "")
        {
            await SendAsync(ns, 200, "OK", "application/json",
                JsonSerializer.Serialize(new Dictionary<string, object?>
                {
                    ["protocolVersion"] = "0.2.6",
                    ["name"] = "AgentTeams A2A Server",
                    ["description"] = "本机 AI 成员的 A2A 端点目录：/agents/{agentId}",
                    ["agents"] = _resolve is null ? new List<string>() : new List<string>(),
                }, Json), outerCt);
            return;
        }

        var segs = path.Trim('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segs.Length < 2 || segs[0] != "agents")
        {
            await SendAsync(ns, 404, "Not Found", "application/json", "{\"error\":\"unknown path\"}", outerCt);
            return;
        }

        var agent = _resolve(segs[1]);
        if (agent is null)
        {
            await SendJsonRpcErrorAsync(ns, "null", A2AErrorCode.TaskNotFound, "agent not found", outerCt);
            return;
        }

        // ① Agent 卡片（两个 well-known 路径都支持）
        if (req.Method == "GET" &&
            (path.EndsWith("/.well-known/agent.json", StringComparison.OrdinalIgnoreCase) ||
             path.EndsWith("/.well-known/agent-card.json", StringComparison.OrdinalIgnoreCase)))
        {
            var card = BuildCard(agent);
            await SendAsync(ns, 200, "OK", "application/json", JsonSerializer.Serialize(card, Json), outerCt);
            return;
        }

        // ② JSON-RPC
        if (req.Method != "POST")
        {
            await SendAsync(ns, 405, "Method Not Allowed", "application/json", "{\"error\":\"method not allowed\"}", outerCt);
            return;
        }

        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(req.Body);
        }
        catch
        {
            await SendJsonRpcErrorAsync(ns, "null", A2AErrorCode.ParseError, "parse error", outerCt);
            return;
        }

        using (doc)
        {
            var root = doc.RootElement;
            var rpcId = root.TryGetProperty("id", out var idEl)
                ? (idEl.ValueKind == JsonValueKind.Number ? idEl.GetInt64().ToString() : (idEl.GetString() ?? "1"))
                : "null";
            var method = root.TryGetProperty("method", out var m) ? (m.GetString() ?? "") : "";

            JsonElement prms = default;
            if (root.TryGetProperty("params", out var p)) prms = p;

            switch (method)
            {
                case "message/send":
                case "message/stream":
                    await HandleMessageAsync(ns, rpcId, method, prms, agent, outerCt);
                    return;

                case "tasks/get":
                    {
                        var id = prms.ValueKind == JsonValueKind.Object && prms.TryGetProperty("id", out var tid)
                            ? tid.GetString() ?? "" : "";
                        if (!_tasks.TryGetValue(id, out var task))
                        {
                            await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.TaskNotFound, "task not found", outerCt);
                            return;
                        }
                        var result = new Dictionary<string, object?> { ["jsonrpc"] = "2.0", ["id"] = rpcId, ["result"] = task };
                        await SendAsync(ns, 200, "OK", "application/json", JsonSerializer.Serialize(result, Json), outerCt);
                        return;
                    }

                case "tasks/cancel":
                    {
                        var id = prms.ValueKind == JsonValueKind.Object && prms.TryGetProperty("id", out var tid)
                            ? tid.GetString() ?? "" : "";
                        if (!_tasks.TryGetValue(id, out var task))
                        {
                            await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.TaskNotFound, "task not found", outerCt);
                            return;
                        }
                        if (A2ATaskState.IsTerminal(task.Status.State))
                        {
                            await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.TaskNotCancelable, "task already in terminal state", outerCt);
                            return;
                        }
                        task.Status = new A2ATaskStatus
                        {
                            State = A2ATaskState.Canceled,
                            Timestamp = DateTime.UtcNow.ToString("O"),
                        };
                        var result = new Dictionary<string, object?> { ["jsonrpc"] = "2.0", ["id"] = rpcId, ["result"] = task };
                        await SendAsync(ns, 200, "OK", "application/json", JsonSerializer.Serialize(result, Json), outerCt);
                        return;
                    }

                case "tasks/resubscribe":
                    await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.UnsupportedOperation, "resubscribe not supported", outerCt);
                    return;

                case "tasks/pushNotificationConfig/set":
                case "tasks/pushNotificationConfig/get":
                case "tasks/pushNotificationConfig/list":
                case "tasks/pushNotificationConfig/delete":
                    await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.PushNotificationNotSupported, "push notifications not supported", outerCt);
                    return;

                default:
                    await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.MethodNotFound, $"method not found: {method}", outerCt);
                    return;
            }
        }
    }

    private A2AAgentCardModel BuildCard(Agent agent) => new()
    {
        ProtocolVersion = "0.2.6",
        Name = agent.Name,
        Description = string.IsNullOrWhiteSpace(agent.SystemPrompt)
            ? $"{agent.Name}（{agent.Provider} / {agent.Model}）"
            : (agent.SystemPrompt.Length > 240 ? agent.SystemPrompt[..240] : agent.SystemPrompt),
        Version = "1.0.0",
        Url = AgentUrl(agent),
        PreferredTransport = "JSONRPC",
        Capabilities = new A2AAgentCapabilities
        {
            Streaming = true,
            PushNotifications = false,
            StateTransitionHistory = false,
        },
        DefaultInputModes = new List<string> { "text" },
        DefaultOutputModes = new List<string> { "text" },
        Skills = new List<A2AAgentSkill>
        {
            new()
            {
                Id = "chat",
                Name = "对话",
                Description = $"和 {agent.Name} 对话（模型：{agent.Model}）",
                Tags = new List<string> { "chat", "text" },
                Examples = new List<string> { "帮我解释一下这段代码" },
            },
        },
        Provider = new A2AAgentProvider { Organization = "AgentTeams", Url = "" },
        DocumentationUrl = "https://a2a-protocol.org",
        IconUrl = "",
        SecuritySchemes = new Dictionary<string, object?>(),
        Security = new List<Dictionary<string, List<string>>>(),
        SupportsAuthenticatedExtendedCard = false,
    };

    private async Task HandleMessageAsync(NetworkStream ns, string rpcId, string method, JsonElement prms, Agent agent, CancellationToken ct)
    {
        // ---- 解析 params.message ----
        var incoming = new A2AMessage();
        var configurationAccepted = new List<string> { "text" };
        var blocking = true;
        var historyLength = 0;

        try
        {
            if (prms.ValueKind == JsonValueKind.Object)
            {
                if (prms.TryGetProperty("message", out var msgEl))
                {
                    incoming = JsonSerializer.Deserialize<A2AMessage>(msgEl.GetRawText(), Json) ?? new A2AMessage();
                }
                if (prms.TryGetProperty("configuration", out var cfg))
                {
                    if (cfg.TryGetProperty("acceptedOutputModes", out var aom) && aom.ValueKind == JsonValueKind.Array)
                    {
                        configurationAccepted = aom.EnumerateArray()
                            .Select(x => x.GetString() ?? "text").ToList();
                    }
                    if (cfg.TryGetProperty("blocking", out var bl) &&
                        (bl.ValueKind == JsonValueKind.True || bl.ValueKind == JsonValueKind.False))
                        blocking = bl.GetBoolean();
                    if (cfg.TryGetProperty("historyLength", out var hl) && hl.ValueKind == JsonValueKind.Number)
                        historyLength = hl.GetInt32();
                }
            }
        }
        catch (Exception ex)
        {
            AppLog.Error("A2A 服务器：message 解析失败", ex);
        }

        if (string.IsNullOrWhiteSpace(incoming.MessageId))
            incoming.MessageId = "msg-" + Guid.NewGuid().ToString("N")[..16];

        var userText = incoming.Text;
        if (string.IsNullOrWhiteSpace(userText))
        {
            await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.InvalidParams, "message has no text parts", ct);
            return;
        }

        if (!configurationAccepted.Contains("text", StringComparer.OrdinalIgnoreCase) && configurationAccepted.Count > 0)
        {
            await SendJsonRpcErrorAsync(ns, rpcId, A2AErrorCode.ContentTypeNotSupported,
                "only text output mode is supported", ct);
            return;
        }

        // ---- 建任务 ----
        var task = new A2ATask
        {
            Id = "task-" + Guid.NewGuid().ToString("N")[..16],
            ContextId = string.IsNullOrWhiteSpace(incoming.ContextId)
                ? "ctx-" + Guid.NewGuid().ToString("N")[..16]
                : incoming.ContextId,
            Status = new A2ATaskStatus
            {
                State = A2ATaskState.Submitted,
                Timestamp = DateTime.UtcNow.ToString("O"),
            },
            History = new List<A2AMessage> { incoming },
            Artifacts = new List<A2AArtifact>(),
        };
        incoming.TaskId = task.Id;
        incoming.ContextId = task.ContextId;
        _tasks[task.Id] = task;

        // 任务仓库别无限涨
        if (_tasks.Count > 64)
        {
            foreach (var old in _tasks.Values.Where(t => A2ATaskState.IsTerminal(t.Status.State))
                                              .OrderBy(t => t.Status.Timestamp).Take(_tasks.Count - 48).ToList())
                _tasks.TryRemove(old.Id, out _);
        }

        var artifact = new A2AArtifact { ArtifactId = "art-" + Guid.NewGuid().ToString("N")[..16], Name = "reply" };
        task.Artifacts!.Add(artifact);

        // ---- 一次性（message/send 且 blocking=true）----
        var wantsStream = method == "message/stream" || !blocking;
        if (!wantsStream)
        {
            var sb = new StringBuilder();
            task.Status = new A2ATaskStatus { State = A2ATaskState.Working, Timestamp = DateTime.UtcNow.ToString("O") };
            try
            {
                await foreach (var tok in _stream(agent, userText, CancellationToken.None))
                    sb.Append(tok);
                task.Status = new A2ATaskStatus { State = A2ATaskState.Completed, Timestamp = DateTime.UtcNow.ToString("O") };
            }
            catch (Exception ex)
            {
                AppLog.Error($"A2A 生成失败（{agent.Name}）", ex);
                sb.Append("（生成失败：" + ex.Message + "）");
                task.Status = new A2ATaskStatus { State = A2ATaskState.Failed, Timestamp = DateTime.UtcNow.ToString("O") };
            }

            artifact.Parts = new List<A2APart> { A2APart.OfText(sb.ToString()) };
            task.History!.Add(new A2AMessage
            {
                MessageId = "msg-" + Guid.NewGuid().ToString("N")[..16],
                Role = A2ARole.Agent,
                TaskId = task.Id,
                ContextId = task.ContextId,
                Parts = new List<A2APart> { A2APart.OfText(sb.ToString()) },
            });

            var result = new Dictionary<string, object?> { ["jsonrpc"] = "2.0", ["id"] = rpcId, ["result"] = task };
            await SendAsync(ns, 200, "OK", "application/json", JsonSerializer.Serialize(result, Json), ct);
            return;
        }

        // ---- 流式（SSE）----
        await StartSseAsync(ns, ct);

        // 1) submitted → working
        task.Status = new A2ATaskStatus { State = A2ATaskState.Working, Timestamp = DateTime.UtcNow.ToString("O") };
        await SendSseAsync(ns, rpcId, new A2ATaskStatusUpdateEvent
        {
            TaskId = task.Id,
            ContextId = task.ContextId,
            Final = false,
            Status = new A2ATaskStatus { State = A2ATaskState.Working, Timestamp = DateTime.UtcNow.ToString("O") },
        }, ct);

        // 2) artifact-update（append=true 分块）
        var acc = new StringBuilder();
        var pending = new StringBuilder();
        var failed = false;
        try
        {
            await foreach (var tok in _stream(agent, userText, ct))
            {
                if (string.IsNullOrEmpty(tok)) continue;
                acc.Append(tok);
                pending.Append(tok);

                if (pending.Length >= 24 || tok.Contains('\n'))
                {
                    await SendSseAsync(ns, rpcId, new A2ATaskArtifactUpdateEvent
                    {
                        TaskId = task.Id,
                        ContextId = task.ContextId,
                        Artifact = new A2AArtifact
                        {
                            ArtifactId = artifact.ArtifactId,
                            Name = artifact.Name,
                            Parts = new List<A2APart> { A2APart.OfText(pending.ToString()) },
                        },
                        Append = true,
                        LastChunk = false,
                    }, ct);
                    pending.Clear();
                }
            }
        }
        catch (Exception ex)
        {
            failed = true;
            AppLog.Error($"A2A 流式生成失败（{agent.Name}）", ex);
            acc.Append("（生成失败：" + ex.Message + "）");
        }

        artifact.Parts = new List<A2APart> { A2APart.OfText(acc.ToString()) };

        // 3) 最后一块 artifact（lastChunk = true）
        await SendSseAsync(ns, rpcId, new A2ATaskArtifactUpdateEvent
        {
            TaskId = task.Id,
            ContextId = task.ContextId,
            Artifact = new A2AArtifact
            {
                ArtifactId = artifact.ArtifactId,
                Name = artifact.Name,
                Parts = new List<A2APart> { A2APart.OfText(pending.ToString()) },
            },
            Append = true,
            LastChunk = true,
        }, ct);

        // 4) 终态
        task.Status = new A2ATaskStatus
        {
            State = failed ? A2ATaskState.Failed : A2ATaskState.Completed,
            Timestamp = DateTime.UtcNow.ToString("O"),
        };
        task.History!.Add(new A2AMessage
        {
            MessageId = "msg-" + Guid.NewGuid().ToString("N")[..16],
            Role = A2ARole.Agent,
            TaskId = task.Id,
            ContextId = task.ContextId,
            Parts = new List<A2APart> { A2APart.OfText(acc.ToString()) },
        });

        await SendSseAsync(ns, rpcId, new A2ATaskStatusUpdateEvent
        {
            TaskId = task.Id,
            ContextId = task.ContextId,
            Final = true,
            Status = task.Status,
        }, ct);
    }

    public void Dispose()
    {
        try { _cts?.Cancel(); } catch { }
        try { _tcp?.Stop(); } catch { }
        _tcp = null;
        _cts?.Dispose();
        _cts = null;
    }
}
