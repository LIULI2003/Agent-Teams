using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;
using AgentTeams.ViewModels;

namespace AgentTeams.Services;

/// <summary>
/// v26.1：**本地 HTTP 桥** —— 给非 WPF 外壳（Electron / Tauri）用。
/// 用 TcpListener 手写最小 HTTP/1.1（不依赖 http.sys，也就不需要 URL ACL/管理员权限）。
/// 端口与随机令牌写入 %TEMP%\agentteams-bridge.json，外壳读它来连。
/// 请求：POST /cmd  头 X-AT-Token；body = { "cmd":"cards", "id":"x", ... }
/// 响应：{ "cmd":..., "id":..., "data":..., "error":... }
/// </summary>
public sealed class BridgeServer
{
    private readonly MainViewModel _vm;
    private TcpListener? _listener;
    private readonly string _token = Guid.NewGuid().ToString("N");

    public int Port { get; }
    public string Token => _token;

    public BridgeServer(MainViewModel vm, int port = 47821)
    {
        _vm = vm;
        Port = port;
    }

    public void Start()
    {
        try
        {
            _listener = new TcpListener(IPAddress.Loopback, Port);
            _listener.Start();
            _ = Task.Run(LoopAsync);

            var info = JsonSerializer.Serialize(new
            {
                port = Port,
                token = _token,
                pid = Environment.ProcessId,
                exe = Environment.ProcessPath,
            });
            // 信息文件：优先放程序数据目录（一定可写），再退到 TEMP
            var written = new List<string>();
            foreach (var candidate in new[]
            {
                Path.Combine(AppContext.BaseDirectory, "data", "agentteams-bridge.json"),
                Path.Combine(Path.GetTempPath(), "agentteams-bridge.json"),
            })
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(candidate)!);
                    File.WriteAllText(candidate, info);
                    written.Add(candidate);
                }
                catch (Exception ex) { AppLog.Info($"[BRIDGE] 写桥信息到 {candidate} 失败：{ex.Message}"); }
            }
            AppLog.Info($"[BRIDGE] HTTP 桥已启动：http://127.0.0.1:{Port}/  信息文件：{string.Join(" , ", written)}");
        }
        catch (Exception ex)
        {
            AppLog.Error("[BRIDGE] HTTP 桥启动失败", ex);
        }
    }

    private async Task LoopAsync()
    {
        if (_listener is null) return;
        while (true)
        {
            TcpClient client;
            try { client = await _listener.AcceptTcpClientAsync(); }
            catch { break; }
            _ = Task.Run(() => ServeAsync(client));
        }
    }

    private async Task ServeAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                var stream = client.GetStream();
                // ---- 读请求头 ----
                var headBuf = new StringBuilder();
                var one = new byte[1];
                while (!headBuf.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
                {
                    var n = await stream.ReadAsync(one.AsMemory(0, 1));
                    if (n <= 0) return;
                    headBuf.Append((char)one[0]);
                    if (headBuf.Length > 16384) return;
                }

                var head = headBuf.ToString().Split("\r\n");
                var requestLine = head[0];
                var parts = requestLine.Split(' ');
                var method = parts.Length > 0 ? parts[0] : "";
                var path = parts.Length > 1 ? parts[1] : "/";

                string? token = null;
                var contentLength = 0;
                for (var i = 1; i < head.Length; i++)
                {
                    var idx = head[i].IndexOf(':');
                    if (idx <= 0) continue;
                    var name = head[i][..idx].Trim();
                    var val = head[i][(idx + 1)..].Trim();
                    if (string.Equals(name, "X-AT-Token", StringComparison.OrdinalIgnoreCase)) token = val;
                    if (string.Equals(name, "Content-Length", StringComparison.OrdinalIgnoreCase))
                        int.TryParse(val, out contentLength);
                }

                // v34.0：静态文件服务 —— 前端可以直接在浏览器里跑（不需要 WPF / Electron 壳）
                if (method == "GET")
                {
                    var uiRoot = Path.Combine(AppContext.BaseDirectory, "ui");
                    var rel = path.TrimStart('/');
                    if (rel.Length == 0 || rel == "?") rel = "index.html";
                    var q = rel.IndexOf('?');
                    if (q >= 0) rel = rel[..q];
                    if (rel.Length == 0) rel = "index.html";

                    var file = Path.GetFullPath(Path.Combine(uiRoot, rel.Replace('/', Path.DirectorySeparatorChar)));
                    if (!file.StartsWith(Path.GetFullPath(uiRoot), StringComparison.OrdinalIgnoreCase) || !File.Exists(file))
                    {
                        await WriteTextAsync(stream, 404, "text/plain; charset=utf-8", "not found");
                        return;
                    }

                    if (file.EndsWith("index.html", StringComparison.OrdinalIgnoreCase))
                    {
                        // 注入桥配置：URL + 令牌，前端 bridge.js 的浏览器模式靠它
                        var html = File.ReadAllText(file);
                        var inject = $"<script>window.__AT_BRIDGE__={{url:'http://127.0.0.1:{Port}',token:'{_token}'}};</script>";
                        html = html.Replace("<head>", "<head>" + inject, StringComparison.OrdinalIgnoreCase);
                        await WriteTextAsync(stream, 200, "text/html; charset=utf-8", html);
                        return;
                    }

                    var mime = file.EndsWith(".js") ? "application/javascript; charset=utf-8"
                             : file.EndsWith(".css") ? "text/css; charset=utf-8"
                             : file.EndsWith(".svg") ? "image/svg+xml"
                             : file.EndsWith(".png") ? "image/png"
                             : "application/octet-stream";
                    await WriteBytesAsync(stream, 200, mime, await File.ReadAllBytesAsync(file));
                    return;
                }

                if (method != "POST" || !path.StartsWith("/cmd", StringComparison.OrdinalIgnoreCase))
                {
                    await WriteTextAsync(stream, 404, "text/plain; charset=utf-8", "not found");
                    return;
                }

                if (!string.Equals(token, _token, StringComparison.Ordinal))
                {
                    await WriteAsync(stream, 401, "{\"error\":\"unauthorized\"}");
                    return;
                }

                // ---- 读 body ----
                var body = "";
                if (contentLength > 0)
                {
                    var buf = new byte[contentLength];
                    var read = 0;
                    while (read < contentLength)
                    {
                        var n = await stream.ReadAsync(buf.AsMemory(read, contentLength - read));
                        if (n <= 0) break;
                        read += n;
                    }
                    body = Encoding.UTF8.GetString(buf, 0, read);
                }

                // ---- 执行命令 ----
                string reply;
                using (var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body))
                {
                    var root = doc.RootElement;
                    var cmd = root.TryGetProperty("cmd", out var c) ? c.GetString() ?? "" : "";
                    var id = root.TryGetProperty("id", out var i2) ? i2.GetString() ?? "" : "";

                    object? data = null;
                    string? error = null;
                    try { data = BridgeHandler.Evaluate(_vm, root, cmd); }
                    catch (Exception ex)
                    {
                        error = ex.Message;
                        AppLog.Error($"[BRIDGE] 命令 {cmd} 失败", ex);
                    }
                    reply = JsonSerializer.Serialize(new { cmd, id, data, error });
                }

                await WriteAsync(stream, 200, reply);
            }
            catch (Exception ex)
            {
                AppLog.Error("[BRIDGE] 处理请求失败", ex);
            }
        }
    }

    private static async Task WriteAsync(NetworkStream stream, int status, string json)
    {
        var body = Encoding.UTF8.GetBytes(json);
        var head = $"HTTP/1.1 {status} {(status == 200 ? "OK" : "ERR")}\r\n"
                 + "Content-Type: application/json; charset=utf-8\r\n"
                 + $"Content-Length: {body.Length}\r\n"
                 + "Connection: close\r\n\r\n";
        var headBytes = Encoding.UTF8.GetBytes(head);
        await stream.WriteAsync(headBytes);
        await stream.WriteAsync(body);
    }

    private static async Task WriteTextAsync(NetworkStream stream, int status, string mime, string text)
        => await WriteBytesAsync(stream, status, mime, Encoding.UTF8.GetBytes(text));

    private static async Task WriteBytesAsync(NetworkStream stream, int status, string mime, byte[] body)
    {
        var head = $"HTTP/1.1 {status} {(status == 200 ? "OK" : "ERR")}\r\n"
                 + $"Content-Type: {mime}\r\n"
                 + $"Content-Length: {body.Length}\r\n"
                 + "Cache-Control: no-store\r\n"
                 + "Connection: close\r\n\r\n";
        await stream.WriteAsync(Encoding.UTF8.GetBytes(head));
        await stream.WriteAsync(body);
    }

    public void Stop()
    {
        try { _listener?.Stop(); } catch { }
        _listener = null;
    }
}
