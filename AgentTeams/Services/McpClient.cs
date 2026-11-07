using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>一个 MCP 服务器配置。</summary>
public sealed class McpServerConfig
{
    public string Name = "";
    public string Type = "stdio";      // stdio | http
    public string Command = "";
    public string[] Args = Array.Empty<string>();
    public string Url = "";
}

/// <summary>MCP 工具描述。</summary>
public sealed class McpToolInfo
{
    public string Name = "";
    public string Description = "";
    public string Server = "";
}

/// <summary>
/// MCP 客户端（v9.60）：stdio（新行分隔 JSON）+ streamable HTTP 两种传输。
/// 每次调用**无状态**：启动进程 → initialize → tools/list → tools/call → 退出。
/// 配置来自 data/mcp-servers.json（用户可编辑；没这个文件就没有 MCP 工具，不影响其它功能）。
/// </summary>
public static class McpClient
{
    public static string ConfigPath
        => Path.Combine(AppContext.BaseDirectory, "data", "mcp-servers.json");

    // ---------------------------------------------------------------- 配置

    public static List<McpServerConfig> LoadServers()
    {
        try
        {
            if (!File.Exists(ConfigPath)) return new List<McpServerConfig>();
            var json = File.ReadAllText(ConfigPath);
            using var doc = JsonDocument.Parse(json);
            var list = new List<McpServerConfig>();
            foreach (var item in doc.RootElement.GetProperty("servers").EnumerateArray())
            {
                var s = new McpServerConfig
                {
                    Name = item.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "",
                    Type = item.TryGetProperty("type", out var t) ? t.GetString() ?? "stdio" : "stdio",
                    Command = item.TryGetProperty("command", out var c) ? c.GetString() ?? "" : "",
                    Url = item.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "",
                };
                if (item.TryGetProperty("args", out var a) && a.ValueKind == JsonValueKind.Array)
                    s.Args = a.EnumerateArray().Select(x => x.GetString() ?? "").ToArray();
                if (s.Name.Length > 0) list.Add(s);
            }
            return list;
        }
        catch (Exception ex)
        {
            AppLog.Error("MCP 配置解析失败", ex);
            return new List<McpServerConfig>();
        }
    }

    public static List<string> ListServerNames() => LoadServers().Select(s => s.Name).ToList();

    // ---------------------------------------------------------------- 工具列表 / 调用

    public static async Task<List<McpToolInfo>> ListToolsAsync(string serverName)
    {
        var result = new List<McpToolInfo>();
        try
        {
            var server = LoadServers().FirstOrDefault(s => string.Equals(s.Name, serverName, StringComparison.OrdinalIgnoreCase));
            if (server is null) return result;

            var replies = server.Type == "http"
                ? await HttpRequestAsync(server, "tools/list", null, null)
                : await StdioSessionAsync(server, null, "tools/list", null);

            foreach (var reply in replies)
            {
                if (reply.TryGetProperty("result", out var res)
                    && res.TryGetProperty("tools", out var tools)
                    && tools.ValueKind == JsonValueKind.Array)
                {
                    foreach (var t in tools.EnumerateArray())
                    {
                        result.Add(new McpToolInfo
                        {
                            Name = t.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "",
                            Description = t.TryGetProperty("description", out var d) ? d.GetString() ?? "" : "",
                            Server = serverName,
                        });
                    }
                }
            }
        }
        catch (Exception ex)
        {
            AppLog.Error($"MCP tools/list 失败（{serverName}）", ex);
        }
        return result;
    }

    /// <summary>调用工具；返回文本结果（含 isError 时带前缀）。</summary>
    public static async Task<string> CallToolAsync(string serverName, string toolName, string argsJson)
    {
        try
        {
            var server = LoadServers().FirstOrDefault(s => string.Equals(s.Name, serverName, StringComparison.OrdinalIgnoreCase));
            if (server is null) return "错误：MCP 服务器不存在：" + serverName;

            JsonElement args;
            try
            {
                args = JsonSerializer.Deserialize<JsonElement>(string.IsNullOrWhiteSpace(argsJson) ? "{}" : argsJson);
            }
            catch
            {
                args = JsonSerializer.Deserialize<JsonElement>("{}");
            }

            var replies = server.Type == "http"
                ? await HttpRequestAsync(server, "tools/call", toolName, args)
                : await StdioSessionAsync(server, toolName, null, argsJson);

            foreach (var reply in replies)
            {
                if (reply.TryGetProperty("result", out var res))
                {
                    var sb = new StringBuilder();
                    if (res.TryGetProperty("isError", out var isErr) && isErr.ValueKind == JsonValueKind.True)
                        sb.Append("[错误] ");
                    if (res.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var part in content.EnumerateArray())
                            if (part.TryGetProperty("text", out var txt))
                                sb.Append(txt.GetString());
                    }
                    return sb.ToString();
                }
                if (reply.TryGetProperty("error", out var err))
                    return "MCP 错误：" + (err.TryGetProperty("message", out var m) ? m.GetString() : err.ToString());
            }
            return "(MCP 无响应)";
        }
        catch (Exception ex)
        {
            AppLog.Error($"MCP tools/call 失败（{serverName}/{toolName}）", ex);
            return "MCP 调用失败：" + ex.Message;
        }
    }

    // ---------------------------------------------------------------- stdio（新行分隔 JSON-RPC）

    private static async Task<List<JsonElement>> StdioSessionAsync(
        McpServerConfig server, string? callTool, string? listMethod, string? argsJson)
    {
        var results = new List<JsonElement>();
        try
        {
            var psi = new ProcessStartInfo(server.Command)
            {
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                // 无 BOM 的 UTF-8：带 BOM 会让对端 stdin 第一行变成 \ufeff{...}，JSON 解析失败
                StandardOutputEncoding = new UTF8Encoding(false),
                StandardInputEncoding = new UTF8Encoding(false),
                StandardErrorEncoding = new UTF8Encoding(false),
            };
            foreach (var a in server.Args) psi.ArgumentList.Add(a);

            using var p = Process.Start(psi);
            if (p is null) return results;

            var stderrLog = new StringBuilder();
            _ = Task.Run(() =>
            {
                try
                {
                    while (p.StandardError.ReadLine() is { } errLine)
                    {
                        if (stderrLog.Length < 2000) stderrLog.AppendLine(errLine);
                    }
                }
                catch { }
            });
            var writer = p.StandardInput;
            var reader = p.StandardOutput;

            if (p.HasExited)
            {
                AppLog.Info($"MCP 进程启动即退出 exit={p.ExitCode} stderr={stderrLog}");
                return results;
            }
            void Send(string json)
            {
                writer.WriteLine(json);
                writer.Flush();
            }

            // ① initialize
            Send(JsonSerializer.Serialize(new
            {
                jsonrpc = "2.0", id = 0, method = "initialize",
                @params = new
                {
                    protocolVersion = "2024-11-05",
                    capabilities = new { },
                    clientInfo = new { name = "AgentTeams", version = "9.60" },
                },
            }));
            ReadUntilId(reader, 0, 8000);

            // ② notifications/initialized
            Send("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}");

            // ③ tools/list 或 tools/call
            if (listMethod is not null)
                Send(JsonSerializer.Serialize(new { jsonrpc = "2.0", id = 1, method = listMethod }));
            else if (callTool is not null)
            {
                JsonElement callArgs;
                try
                {
                    callArgs = JsonSerializer.Deserialize<JsonElement>(string.IsNullOrWhiteSpace(argsJson) ? "{}" : argsJson);
                }
                catch
                {
                    callArgs = JsonSerializer.Deserialize<JsonElement>("{}");
                }
                Send(JsonSerializer.Serialize(new
                {
                    jsonrpc = "2.0", id = 2, method = "tools/call",
                    @params = new { name = callTool, arguments = callArgs },
                }));
            }

            results.AddRange(ReadUntilId(reader, listMethod is not null ? 1 : 2, 15000));
            if (results.Count == 0)
                AppLog.Info("MCP 超时无响应 stderr=" + stderrLog.ToString().Trim().Replace("\n", " ⏎ "));
            try { if (!p.HasExited) p.Kill(entireProcessTree: true); } catch { }
        }
        catch (Exception ex)
        {
            AppLog.Error("MCP stdio 会话失败", ex);
        }
        return results;
    }

    /// <summary>同步逐行读，直到读到目标 id 的响应（整段会话本身就跑在后台任务上）。</summary>
    private static List<JsonElement> ReadUntilId(StreamReader reader, int targetId, int timeoutMs)
    {
        var results = new List<JsonElement>();
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            string? line;
            try
            {
                line = reader.ReadLine();
            }
            catch
            {
                break;
            }
            if (line is null) break;
            if (string.IsNullOrWhiteSpace(line)) continue;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.Number && id.GetInt32() == targetId)
                {
                    results.Add(root.Clone());
                    return results;
                }
                // 通知（无 id）跳过
            }
            catch
            {
                // 不是 JSON 行，跳过
            }
        }
        return results;
    }

    // ---------------------------------------------------------------- streamable HTTP

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    private static async Task<List<JsonElement>> HttpRequestAsync(
        McpServerConfig server, string method, string? toolName, JsonElement? args)
    {
        var results = new List<JsonElement>();
        object? payload = method switch
        {
            "initialize" => new
            {
                jsonrpc = "2.0", id = 0, method,
                @params = new
                {
                    protocolVersion = "2024-11-05",
                    capabilities = new { },
                    clientInfo = new { name = "AgentTeams", version = "9.60" },
                },
            },
            "tools/call" => new
            {
                jsonrpc = "2.0", id = 2, method,
                @params = new { name = toolName, arguments = args ?? JsonSerializer.Deserialize<JsonElement>("{}") },
            },
            _ => new { jsonrpc = "2.0", id = 1, method },
        };

        // 先 initialize，再通知，再正式请求（无状态：每次调用都完整握手）
        foreach (var body in new[]
                 {
                     JsonSerializer.Serialize(new
                     {
                         jsonrpc = "2.0", id = 0, method = "initialize",
                         @params = new
                         {
                             protocolVersion = "2024-11-05",
                             capabilities = new { },
                             clientInfo = new { name = "AgentTeams", version = "9.60" },
                         },
                     }),
                     JsonSerializer.Serialize(new { jsonrpc = "2.0", method = "notifications/initialized" }),
                     JsonSerializer.Serialize(payload),
                 })
        {
            var req = new HttpRequestMessage(HttpMethod.Post, server.Url)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            };
            req.Headers.Accept.ParseAdd("application/json, text/event-stream");
            using var resp = await Http.SendAsync(req);
            if (!resp.IsSuccessStatusCode) return results;
            var text = await resp.Content.ReadAsStringAsync();
            foreach (var item in ParseSseOrJson(text))
                results.Add(item);
        }
        return results;
    }

    /// <summary>响应可能是 JSON，也可能是 SSE（event/data 行）。</summary>
    private static IEnumerable<JsonElement> ParseSseOrJson(string text)
    {
        var list = new List<JsonElement>();
        if (string.IsNullOrWhiteSpace(text)) return list;

        if (text.TrimStart().StartsWith("event:", StringComparison.OrdinalIgnoreCase)
            || text.TrimStart().StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var line in text.Split('\n'))
            {
                var t = line.Trim();
                if (!t.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) continue;
                var json = t[5..].Trim();
                try
                {
                    using var doc = JsonDocument.Parse(json);
                    list.Add(doc.RootElement.Clone());
                }
                catch { }
            }
            return list;
        }

        try
        {
            using var doc = JsonDocument.Parse(text);
            list.Add(doc.RootElement.Clone());
        }
        catch { }
        return list;
    }
}
