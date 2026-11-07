using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentTeams.Services;

/// <summary>从回复里识别出来的一个文件。</summary>
public sealed record ExtractedFile(string RelativePath, string Content);

/// <summary>
/// 工作区写文件（v9.20 / v9.24）：
/// 让 AI 真的把代码写进工作区文件，而不是在聊天里刷一大片代码。
///
/// 支持两种写法（模型不用被逼着记一种语法）：
///   ① 约定格式：```file:相对路径 … ```
///   ② 常见习惯：先写 `### 相对路径` / `**相对路径**`，紧跟一个普通代码块 —— 自动认成该文件
/// </summary>
public static class WorkspaceWriter
{
    private static readonly Regex FileBlock = new(
        @"```[ \t]*file[ \t]*[:：][ \t]*(?<path>[^\r\n`]+?)[ \t]*\r?\n(?<body>[\s\S]*?)\r?\n?```",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>“文件名行 + 代码块”的常见写法。</summary>
    private static readonly Regex HeadingThenFence = new(
        @"(?m)^[ \t]*(?:#{1,6}[ \t]*|\*\*|`)[ \t]*(?<path>[A-Za-z0-9_\-./\\]+\.[A-Za-z0-9]{1,8})[ \t]*(?:\*\*|`)?[ \t]*:?[ \t]*\r?\n[ \t]*```[^\r\n]*\r?\n(?<body>[\s\S]*?)\r?\n?```",
        RegexOptions.Compiled);

    /// <summary>任意代码块（用于从聊天显示里剔除大段代码）。</summary>
    private static readonly Regex AnyFence = new(
        @"```[^\r\n]*\r?\n(?<body>[\s\S]*?)```",
        RegexOptions.Compiled);

    /// <summary>写文件协议（注入到工作区群聊的系统提示）。</summary>
    public static string BuildProtocol(string workspacePath) =>
        "【工作区写文件协议 —— 必须遵守】\n"
        + $"你正在一个真实的工作区目录里工作：{workspacePath}\n"
        + "要产出或修改文件时，用下面任意一种写法把**完整文件内容**交给应用，应用会自动落盘：\n"
        + "写法一（推荐）：\n"
        + "```file:相对路径\n文件的完整内容\n```\n"
        + "写法二：先单独一行写文件名，紧跟一个普通代码块，例如：\n"
        + "### src/main.py\n"
        + "```python\n文件的完整内容\n```\n"
        + "规则：\n"
        + "1. 路径相对工作区（如 src/main.py、README.md），不要绝对路径、不要 ../；\n"
        + "2. 内容必须是完整文件（不是片段）；改已有文件用 edit_file 更省时间；\n"
        + "3. **回复正文不要重复粘贴代码**：写完只需说明「写了哪些文件、各自作用、怎么运行」。\n";

    /// <summary>工作区目录快照（给模型看有哪些文件，便于改对文件名）。</summary>
    public static string BuildDirectoryContext(string workspacePath, int maxEntries = 20)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(workspacePath) || !Directory.Exists(workspacePath))
                return "";

            var sb = new StringBuilder();
            sb.AppendLine("【工作区现有文件（最多 " + maxEntries + " 项）】");
            var count = 0;

            void Walk(string dir, int depth, string prefix)
            {
                if (count >= maxEntries || depth > 2) return;
                foreach (var d in Directory.EnumerateDirectories(dir).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                {
                    var name = Path.GetFileName(d);
                    if (name is ".git" or "bin" or "obj" or "node_modules" or ".vs" or "__pycache__") continue;
                    if (count++ >= maxEntries) return;
                    sb.AppendLine(prefix + "- " + name + "/");
                    Walk(d, depth + 1, prefix + "  ");
                }
                foreach (var f in Directory.EnumerateFiles(dir).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                {
                    if (count++ >= maxEntries) return;
                    sb.AppendLine(prefix + "- " + Path.GetFileName(f));
                }
            }

            Walk(workspacePath, 0, "");
            return count == 0 ? "" : sb.ToString();
        }
        catch (Exception ex)
        {
            AppLog.Error("读取工作区目录失败", ex);
            return "";
        }
    }

    /// <summary>探测工作区是否可写（v9.26）：不可写就在聊天里明说，别让用户以为写了。</summary>
    public static bool ProbeWritable(string workspacePath)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(workspacePath))
            {
                AppLog.Info("工作区路径为空，跳过可写探测");
                return false;
            }

            // v24.6：目录不存在属于"用户配置问题"，不是程序错误 —— 记 Info 一行，不打印堆栈
            if (!Directory.Exists(workspacePath))
            {
                AppLog.Info($"工作区目录不存在：{workspacePath}（跳过，文件不会落盘）");
                return false;
            }

            var probe = Path.Combine(workspacePath, ".agentteams-write-test-" + Guid.NewGuid().ToString("N")[..6]);
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        }
        catch (Exception ex)
        {
            AppLog.Info($"工作区不可写：{workspacePath} —— {ex.GetType().Name}: {ex.Message}");
            return false;
        }
    }

    /// <summary>从回复里抽出所有文件（两种写法都认）。</summary>
    public static List<ExtractedFile> ExtractFiles(string reply)
    {
        var result = new List<ExtractedFile>();
        if (string.IsNullOrWhiteSpace(reply)) return result;

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (Match m in FileBlock.Matches(reply))
        {
            var path = CleanPath(m.Groups["path"].Value);
            if (path.Length == 0 || !seen.Add(path)) continue;
            result.Add(new ExtractedFile(path, m.Groups["body"].Value));
        }

        foreach (Match m in HeadingThenFence.Matches(reply))
        {
            var path = CleanPath(m.Groups["path"].Value);
            if (path.Length == 0 || !seen.Add(path)) continue;
            result.Add(new ExtractedFile(path, m.Groups["body"].Value));
        }

        return result;
    }

    private static string CleanPath(string raw)
    {
        var p = (raw ?? "").Trim().Trim('"', '\'', '`', ' ', ':');
        p = p.Replace('\\', '/').TrimStart('/');
        return p;
    }

    /// <summary>把抽出来的文件写进工作区，返回写成功的相对路径。</summary>
    public static List<string> WriteFiles(IEnumerable<ExtractedFile> files, string workspacePath)
    {
        var written = new List<string>();
        if (string.IsNullOrWhiteSpace(workspacePath)) return written;

        string root;
        try
        {
            if (!Directory.Exists(workspacePath)) return written;
            root = Path.GetFullPath(workspacePath).TrimEnd(Path.DirectorySeparatorChar);
        }
        catch
        {
            return written;
        }

        foreach (var f in files)
        {
            var rel = f.RelativePath;
            if (rel.Length == 0) continue;
            if (rel.Contains("..", StringComparison.Ordinal) || Path.IsPathRooted(rel))
            {
                AppLog.Error($"拒绝写入越界路径：{rel}");
                continue;
            }

            try
            {
                var full = Path.GetFullPath(Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)));
                if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
                {
                    AppLog.Error($"拒绝写入工作区外：{full}");
                    continue;
                }

                var dir = Path.GetDirectoryName(full);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                var content = (f.Content ?? "").Trim('\n');
                File.WriteAllText(full, content, new UTF8Encoding(false));
                written.Add(rel.Replace('/', '\\'));
                AppLog.Info($"已写入工作区文件：{rel}（{content.Length} 字符）");
            }
            catch (Exception ex)
            {
                AppLog.Error($"写入工作区文件失败：{rel}", ex);
            }
        }

        return written;
    }

    /// <summary>兼容旧调用：抽出来直接写。</summary>
    public static List<string> ExtractAndWrite(string reply, string workspacePath)
        => WriteFiles(ExtractFiles(reply), workspacePath);

    public static bool HasFileBlocks(string reply) => ExtractFiles(reply).Count > 0;

    /// <summary>
    /// 从"给用户看"的正文里剔除大段代码（v9.24）：
    /// 代码已经落盘了，聊天里只留说明 —— 超过 2 行的代码块替换成一句占位。
    /// </summary>
    public static string StripCodeForDisplay(string text, IReadOnlyList<string> writtenFiles)
    {
        if (string.IsNullOrWhiteSpace(text)) return text;

        var stripped = AnyFence.Replace(text, m =>
        {
            var body = m.Groups["body"].Value;
            var lines = body.Count(c => c == '\n') + 1;
            if (lines <= 2) return m.Value;                  // 短片段保留（命令、行内示例）
            return "\n> （代码已写入工作区文件，这里省略）\n";
        });

        stripped = Regex.Replace(stripped, @"\n{3,}", "\n\n").Trim();

        if (writtenFiles.Count > 0)
            stripped += "\n\n✅ 已写入工作区：" + string.Join("、", writtenFiles);

        return stripped;
    }
}
