using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentTeams.Services;

/// <summary>
/// 工作区工具集（v9.22）：Claude Code 那套工具循环的执行端。
///
/// 六个工具：read_file / write_file / edit_file / list_dir / grep / run_command。
/// 所有路径都限制在工作区内（拒绝对路径与 ..），命令在工作区目录下执行。
/// </summary>
public sealed class WorkspaceTools
{
    /// <summary>一次 run_command 完成时触发（参数=完整输出），供 UI 解析报错/警告。</summary>
    public static event Action<string>? CommandExecuted;

    /// <summary>v9.65：AI 写文件成功（参数 = 相对路径）—— 供文件夹卡实时刷新。</summary>
    public static event Action<string>? FileWritten;

    private static readonly HashSet<string> SkipDirs = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", "bin", "obj", "node_modules", ".vs", "dist", "build", ".next", "__pycache__",
    };

    /// <summary>工具 JSON Schema（喂给 OpenAI 兼容接口的 tools 参数）。</summary>
    public static List<object> Schemas() => new()
    {
        Tool("read_file", "读取工作区里的文件内容。用于看清现有代码再改。", new()
        {
            ["path"] = Prop("string", "相对于工作区的文件路径，例如 src/main.py"),
        }, "path"),
        Tool("write_file", "在工作区里新建或整体覆盖一个文件（目录会自动创建）。", new()
        {
            ["path"] = Prop("string", "相对于工作区的文件路径"),
            ["content"] = Prop("string", "文件的完整内容"),
        }, "path", "content"),
        Tool("edit_file", "精确修改文件：把 old_string 替换成 new_string（old_string 必须在文件里唯一，或至少存在）。", new()
        {
            ["path"] = Prop("string", "相对于工作区的文件路径"),
            ["old_string"] = Prop("string", "要被替换的原文（含缩进，尽量带上上下文确保唯一）"),
            ["new_string"] = Prop("string", "替换后的新内容"),
        }, "path", "old_string", "new_string"),
        Tool("list_dir", "列出目录内容（默认工作区根目录），看目录结构用。", new()
        {
            ["path"] = Prop("string", "相对于工作区的目录路径，可留空表示根目录"),
        }),
        Tool("grep", "在工作区里按正则搜索文本（跳过 .git/bin/obj/node_modules）。", new()
        {
            ["pattern"] = Prop("string", "正则表达式"),
            ["path"] = Prop("string", "搜索起点目录，可留空表示根目录"),
        }, "pattern"),
        Tool("run_command", "在工作区目录下执行 PowerShell 命令（构建、跑测试、看版本）。输出会在聊天里显示。", new()
        {
            ["command"] = Prop("string", "要执行的命令，例如 dotnet build 或 python main.py"),
        }, "command"),
        Tool("team_claim", "多人协作必备：动手前先声明你负责什么（任务 + 文件/目录/模块），队友会看到，避免互相覆盖同一批文件。", new()
        {
            ["task"] = Prop("string", "你负责的任务，一句话"),
            ["paths"] = Prop("string", "你负责的路径（逗号分隔，可写目录如 src/main/java/com/mall 或单文件）"),
        }, "task"),
        Tool("team_status", "查看团队看板：队友正在写什么、谁认领了哪块、最近写了哪些文件。", new()
        {
        }),
        Tool("mcp_list_tools", "列出某个 MCP 服务器（data/mcp-servers.json 里配置的）提供的工具；server 留空则列出所有服务器名。", new()
        {
            ["server"] = Prop("string", "服务器名，可留空"),
        }),
        Tool("mcp_call_tool", "调用 MCP 服务器上的一个工具（先用 mcp_list_tools 看名字和参数）。", new()
        {
            ["server"] = Prop("string", "服务器名（data/mcp-servers.json 里的 name）"),
            ["tool"] = Prop("string", "工具名"),
            ["arguments"] = Prop("string", "JSON 对象字符串，例如 {\"path\":\"C:/a.txt\"}；无参数传 {}"),
        }, "server", "tool"),
    };

    private static object Tool(string name, string desc, Dictionary<string, object> props, params string[] required) => new
    {
        type = "function",
        function = new
        {
            name,
            description = desc,
            parameters = new
            {
                type = "object",
                properties = props,
                required,
            },
        },
    };

    private static object Prop(string type, string desc) => new { type, description = desc };

    /// <summary>
    /// 执行一次工具调用。返回给模型看的文本结果（成功/失败都要可读）。
    /// requiresConfirm 用于 run_command：返回 false 就中止（模型会收到"用户拒绝"）。
    /// </summary>
    public static string Execute(string name, string argsJson, string workspaceRoot,
        Func<string, bool>? confirmCommand, string agentName = "")
    {
        var root = SafeRoot(workspaceRoot);
        if (root is null) return "错误：工作区目录不存在";

        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(
                string.IsNullOrWhiteSpace(argsJson) ? "{}" : argsJson);
            var a = doc.RootElement;

            string S(string key) => a.TryGetProperty(key, out var v) ? (v.GetString() ?? "") : "";

            switch (name)
            {
                case "read_file":
                    {
                        var full = Resolve(root, S("path"), out var err);
                        if (full is null) return err;
                        if (!File.Exists(full)) return $"错误：文件不存在 {S("path")}";
                        var text = File.ReadAllText(full);
                        var cut = text.Length > 120_000 ? text[..120_000] + "\n…（已截断）" : text;
                        return cut.Length == 0 ? "（空文件）" : cut;
                    }

                case "write_file":
                    {
                        var full = Resolve(root, S("path"), out var err);
                        if (full is null) return err;
                        try
                        {
                            var dir = Path.GetDirectoryName(full);
                            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                            File.WriteAllText(full, S("content"), new UTF8Encoding(false));
                            try { FileWritten?.Invoke(S("path")); } catch { }
                            try
                            {
                                if (agentName.Length > 0)
                                {
                                    var tb = TeamBoard.For(root);
                                    tb.SetBusy(agentName, "写 " + S("path"));
                                    tb.NoteFile(agentName, S("path"));
                                }
                            }
                            catch { }
                            return $"已写入 {S("path")}（{S("content").Length} 字符）";
                        }
                        catch (UnauthorizedAccessException ex)
                        {
                            // v9.64：把"写不进去"翻译成用户能处理的话（不再只说"权限问题"）
                            return PermissionHint(full, ex);
                        }
                    }

                case "edit_file":
                    {
                        var full = Resolve(root, S("path"), out var err);
                        if (full is null) return err;
                        if (!File.Exists(full)) return $"错误：文件不存在 {S("path")}";

                        var original = File.ReadAllText(full);
                        var oldStr = S("old_string");
                        var newStr = S("new_string");
                        if (oldStr.Length == 0) return "错误：old_string 不能为空";

                        var idx = original.IndexOf(oldStr, StringComparison.Ordinal);
                        if (idx < 0) return "错误：文件里找不到 old_string（请先用 read_file 看清原文）";

                        var count = CountOccurrences(original, oldStr);
                        var updated = original[..idx] + newStr + original[(idx + oldStr.Length)..];
                        File.WriteAllText(full, updated, new UTF8Encoding(false));
                        try { FileWritten?.Invoke(S("path")); } catch { }
                        return count > 1
                            ? $"已替换 {S("path")} 中的第 1 处（共 {count} 处匹配，其余未改）"
                            : $"已修改 {S("path")}";
                    }

                case "list_dir":
                    {
                        var rel = S("path");
                        string err = "";
                        var full = rel.Length == 0 ? root : Resolve(root, rel, out err);
                        if (full is null) return err;
                        if (!Directory.Exists(full)) return $"错误：目录不存在 {rel}";
                        var sb = new StringBuilder();
                        var n = 0;
                        Walk(full, root, 0, sb, ref n, 200);
                        return sb.Length == 0 ? "（空目录）" : sb.ToString();
                    }

                case "grep":
                    {
                        var pattern = S("pattern");
                        if (pattern.Length == 0) return "错误：pattern 不能为空";
                        var start = S("path");
                        string err = "";
                        var startDir = start.Length == 0 ? root : Resolve(root, start, out err);
                        if (startDir is null) return err;
                        if (!Directory.Exists(startDir)) return $"错误：目录不存在 {start}";

                        Regex rx;
                        try { rx = new Regex(pattern, RegexOptions.Compiled | RegexOptions.IgnoreCase); }
                        catch (Exception ex) { return "错误：正则无效 " + ex.Message; }

                        var sb = new StringBuilder();
                        var matches = 0;
                        foreach (var f in EnumerateFiles(startDir).Take(2000))
                        {
                            if (matches >= 60) break;
                            try
                            {
                                var content = File.ReadAllText(f);
                                if (content.Length > 300_000) continue;
                                var lines = content.Split('\n');
                                for (var i = 0; i < lines.Length && matches < 60; i++)
                                {
                                    if (!rx.IsMatch(lines[i])) continue;
                                    sb.AppendLine($"{Path.GetRelativePath(root, f)}:{i + 1}: {lines[i].Trim()}");
                                    matches++;
                                }
                            }
                            catch { }
                        }
                        return matches == 0 ? "没有匹配" : sb.ToString();
                    }

                case "run_command":
                    {
                        var cmd = S("command");
                        if (cmd.Trim().Length == 0) return "错误：command 不能为空";
                        if (confirmCommand is not null && !confirmCommand(cmd))
                            return "用户拒绝了这条命令（可以换个更小范围的命令，或直接说明你想做什么）";
                        var out_ = RunPowerShell(cmd, root, TimeSpan.FromSeconds(45));
                        // v9.35：把命令输出抛出去，供"文件夹看板"解析报错/警告
                        try { CommandExecuted?.Invoke(out_); } catch { }
                        return out_;
                    }

                case "team_claim":
                    {
                        var task = S("task");
                        var raw = S("paths");
                        var paths = raw.Split(new[] { ',', '，', ';', '；', ' ' }, StringSplitOptions.RemoveEmptyEntries)
                                       .Select(x => x.Trim()).Where(x => x.Length > 0).ToList();
                        if (task.Trim().Length == 0) return "错误：task 不能为空";
                        var board = TeamBoard.For(root);
                        var conflicts = board.ClaimScope(agentName.Length > 0 ? agentName : "我", task.Trim(), paths);
                        var head = conflicts.Count == 0
                            ? "已认领：" + task.Trim() + (paths.Count > 0 ? "（" + string.Join("、", paths) + "）" : "")
                            : "⚠ 有重叠，请避开或先沟通：" + string.Join("；", conflicts);
                        return head + "\n\n" + board.Describe();
                    }

                case "team_status":
                    return TeamBoard.For(root).Describe();

                case "mcp_list_tools":
                    {
                        var server = S("server");
                        var servers = McpClient.LoadServers();
                        if (servers.Count == 0)
                            return "没有配置任何 MCP 服务器（在 data/mcp-servers.json 里加，格式见文档）";

                        if (server.Trim().Length == 0)
                            return "已配置的 MCP 服务器：" + string.Join("、", servers.Select(s => s.Name));

                        var tools = McpClient.ListToolsAsync(server.Trim()).GetAwaiter().GetResult();
                        if (tools.Count == 0)
                            return $"服务器 {server} 没有工具或连不上";
                        return string.Join("\n", tools.Select(t => $"- {t.Name}：{t.Description}"));
                    }

                case "mcp_call_tool":
                    {
                        var server = S("server");
                        var tool = S("tool");
                        var arguments = S("arguments");
                        if (server.Trim().Length == 0 || tool.Trim().Length == 0)
                            return "错误：server 和 tool 不能为空";
                        return McpClient.CallToolAsync(server.Trim(), tool.Trim(), arguments).GetAwaiter().GetResult();
                    }

                default:
                    return "错误：未知工具 " + name;
            }
        }
        catch (Exception ex)
        {
            AppLog.Error($"工具执行失败：{name}", ex);
            return "错误：" + ex.Message;
        }
    }

    private static int CountOccurrences(string text, string needle)
    {
        var count = 0;
        var i = 0;
        while ((i = text.IndexOf(needle, i, StringComparison.Ordinal)) >= 0)
        {
            count++;
            i += needle.Length;
        }
        return count;
    }

    private static void Walk(string dir, string root, int depth, StringBuilder sb, ref int count, int max)
    {
        if (count >= max || depth > 2) return;
        foreach (var d in Directory.EnumerateDirectories(dir).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
        {
            if (SkipDirs.Contains(Path.GetFileName(d))) continue;
            if (count++ >= max) return;
            sb.AppendLine(Path.GetRelativePath(root, d).Replace('\\', '/') + "/");
            Walk(d, root, depth + 1, sb, ref count, max);
        }
        foreach (var f in Directory.EnumerateFiles(dir).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
        {
            if (count++ >= max) return;
            var fi = new FileInfo(f);
            sb.AppendLine($"{Path.GetRelativePath(root, f).Replace('\\', '/')}  ({fi.Length} B)");
        }
    }

    private static IEnumerable<string> EnumerateFiles(string dir)
    {
        foreach (var d in Directory.EnumerateDirectories(dir))
        {
            if (SkipDirs.Contains(Path.GetFileName(d))) continue;
            foreach (var f in EnumerateFiles(d)) yield return f;
        }
        foreach (var f in Directory.EnumerateFiles(dir)) yield return f;
    }

    /// <summary>v9.74：给自检用的路径解析包装（生产代码不走这里）。</summary>
    internal static string? TestResolve(string root, string rel)
        => Resolve(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), rel, out _);

    private static string? SafeRoot(string workspacePath)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(workspacePath) || !Directory.Exists(workspacePath)) return null;
            return Path.GetFullPath(workspacePath).TrimEnd(Path.DirectorySeparatorChar);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>把相对路径解析成工作区内的绝对路径（越界返回 null + 错误文案）。</summary>
    private static string? Resolve(string root, string rel, out string error)
    {
        error = "";
        var raw = (rel ?? "").Trim().Trim('"', '\'', '`', ' ');
        if (raw.Length == 0) { error = "错误：path 不能为空"; return null; }
        if (Path.IsPathRooted(raw)) { error = "错误：不允许绝对路径"; return null; }

        var cleaned = raw.Replace('\\', '/').TrimStart('/');
        if (cleaned.Contains("..", StringComparison.Ordinal)) { error = "错误：不允许 .. 越界"; return null; }

        var full = Path.GetFullPath(Path.Combine(root, cleaned.Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
        {
            error = "错误：路径超出工作区";
            return null;
        }
        return full;
    }

    private static string RunPowerShell(string command, string workDir, TimeSpan timeout)
    {
        try
        {
            var psi = new ProcessStartInfo("powershell.exe")
            {
                WorkingDirectory = workDir,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            psi.ArgumentList.Add("-NoProfile");
            psi.ArgumentList.Add("-NonInteractive");
            psi.ArgumentList.Add("-Command");
            psi.ArgumentList.Add(command);

            using var p = Process.Start(psi);
            if (p is null) return "错误：无法启动 powershell";

            var stdout = p.StandardOutput.ReadToEndAsync();
            var stderr = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit((int)timeout.TotalMilliseconds))
            {
                try { p.Kill(true); } catch { }
                return $"（命令超时 {timeout.TotalSeconds:F0}s 已终止）\n" + SafeText(stdout, 4000);
            }

            var o = SafeText(stdout, 6000);
            var e = SafeText(stderr, 2000);
            var text = $"exit={p.ExitCode}\n" + o;
            if (!string.IsNullOrWhiteSpace(e)) text += "\n[stderr]\n" + e;
            return text.Length > 8000 ? text[..8000] + "\n…（已截断）" : text;
        }
        catch (Exception ex)
        {
            AppLog.Error("run_command 失败", ex);
            return "错误：" + ex.Message;
        }
    }

    /// <summary>v35.0：用 Win32 令牌判断管理员，不再依赖 WPF。</summary>
    private static bool IsRunningAsAdmin()
    {
        try
        {
            using var identity = System.Security.Principal.WindowsIdentity.GetCurrent();
            var principal = new System.Security.Principal.WindowsPrincipal(identity);
            return principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    /// <summary>把权限异常翻译成可执行的提示（v9.64）。</summary>
    private static string PermissionHint(string full, Exception ex)
    {
        AppLog.Error($"写入被拒绝：{full}", ex);
        var admin = IsRunningAsAdmin() ? "当前已是管理员" : "当前不是管理员";
        return $"权限不足，写不进去：{full}\n"
             + $"系统返回：{ex.Message}\n"
             + $"（{admin}）处理办法（任选一个）：\n"
             + "1) 点「文件夹」卡右上角的 🛡 按钮 → 以管理员身份重启，再重试；\n"
             + "2) 把工作区换到可写目录（例如「文档」下的新建文件夹），不要用盘符根目录或系统目录；\n"
             + "3) 检查 Windows 安全中心「受控文件夹访问」/ 杀毒软件是否拦了本程序。";
    }

    private static string SafeText(Task<string> task, int max)
    {
        try
        {
            var s = task.Wait(2000) ? (task.Result ?? "") : "";
            return s.Length > max ? s[..max] + "\n…（已截断）" : s;
        }
        catch
        {
            return "";
        }
    }
}
