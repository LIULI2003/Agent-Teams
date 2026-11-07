using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace AgentTeams.Services;

/// <summary>一条语义诊断（Roslyn 输出）。</summary>
public sealed class DiagnosticItem
{
    // v9.69：必须是**属性**，字段绑不上（WPF 只绑定属性）
    public string File { get; set; } = "";        // 相对工作区路径
    public int Line { get; set; } = 1;            // 1-based
    public int Column { get; set; } = 1;          // 1-based
    public string Severity { get; set; } = "error";  // error / warning
    public string Code { get; set; } = "";
    public string Message { get; set; } = "";
}

/// <summary>
/// 精确 C# 语义诊断（v9.36，进程内 Roslyn，零外部进程）。
/// 把工作区里的 .cs 文件当"松散项目"整体编译（OutputKind=DynamicallyLinkedLibrary，避免 Main 误报），
/// 引用 = TPA（框架程序集）+ 工作区内 *.dll（本地项目输出 / 拷贝的包）。
/// 局限：不解析 csproj/nuget 图，缺的外部引用会误报"类型找不到"——UI 会注明。
/// </summary>
public static class CodeDiagnostics
{
    private static List<MetadataReference>? _refsCache;

    public static List<DiagnosticItem> DiagnoseWorkspace(string workspacePath)
    {
        var result = new List<DiagnosticItem>();
        try
        {
            var csFiles = Directory.EnumerateFiles(workspacePath, "*.cs", SearchOption.AllDirectories)
                .Where(f => !f.Contains(@"\obj\") && !f.Contains(@"\bin\") && !f.Contains(@"\.git\"))
                .Take(300)
                .ToList();
            if (csFiles.Count == 0) return result;

            var refs = GetReferences(workspacePath);
            var trees = csFiles.Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(f), path: f)).ToList();
            var comp = CSharpCompilation.Create("workspace", trees, refs,
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

            // v9.69 修正：Compilation.GetDiagnostics() 不含语法树自身的 Parse 错误（如 int x = ;）
            var all = comp.GetDiagnostics()
                .Concat(trees.SelectMany(t => t.GetDiagnostics()))
                .GroupBy(d => (d.Id, d.Location.SourceTree?.FilePath, d.Location.SourceSpan.Start))
                .Select(g => g.First())
                .OrderBy(d => d.Location.SourceTree?.FilePath)
                .ThenBy(d => d.Location.SourceSpan.Start);

            foreach (var d in all)
            {
                if (d.Severity < DiagnosticSeverity.Warning) continue; // 跳过 Info/Hidden
                var span = d.Location.GetLineSpan();
                var path = span.Path;
                if (string.IsNullOrEmpty(path)) continue;
                result.Add(new DiagnosticItem
                {
                    File = Path.GetRelativePath(workspacePath, path).Replace('\\', '/'),
                    Line = span.StartLinePosition.Line + 1,
                    Column = span.StartLinePosition.Character + 1,
                    Severity = d.Severity == DiagnosticSeverity.Error ? "error" : "warning",
                    Code = d.Id,
                    Message = d.GetMessage(),
                });
            }

            return result
                .OrderBy(x => x.File, StringComparer.OrdinalIgnoreCase)
                .ThenBy(x => x.Line).ThenBy(x => x.Column)
                .ToList();
        }
        catch (Exception ex)
        {
            AppLog.Error("Roslyn 诊断失败", ex);
            return result;
        }
    }

    private static List<MetadataReference> GetReferences(string workspacePath)
    {
        if (_refsCache is not null && _refsCache.Count > 0) return _refsCache;

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var list = new List<MetadataReference>();

        void Add(string path)
        {
            try
            {
                var full = Path.GetFullPath(path);
                if (!File.Exists(full) || !seen.Add(full)) return;
                list.Add(MetadataReference.CreateFromFile(full));
            }
            catch { }
        }

        try
        {
            var tpa = (string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES");
            if (!string.IsNullOrEmpty(tpa))
                foreach (var p in tpa.Split(Path.PathSeparator))
                    Add(p);
        }
        catch { }

        try
        {
            foreach (var dll in Directory.EnumerateFiles(workspacePath, "*.dll", SearchOption.AllDirectories)
                         .Where(f => !f.Contains(@"\obj\"))
                         .Take(200))
                Add(dll);
        }
        catch { }

        _refsCache = list;
        return list;
    }

    // ==================== JS / Python 语法检查（外部运行时，可用则启用） ====================

    /// <summary>单文件语法检查（.js 用 node --check，.py 用 py_compile）。</summary>
    public static List<DiagnosticItem> DiagnoseFile(string filePath)
    {
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        return ext switch
        {
            ".js" or ".mjs" or ".cjs" or ".jsx" => RunSyntaxCheck("node", new[] { "--check", filePath },
                NodeParse, filePath),
            ".py" => RunSyntaxCheck("python", new[] { "-m", "py_compile", filePath },
                PythonParse, filePath),
            _ => new List<DiagnosticItem>(),
        };
    }

    private static bool? _nodeOk, _pythonOk;

    private static bool RuntimeAvailable(string exe)
    {
        if (exe == "node") { if (_nodeOk is not null) return _nodeOk.Value; }
        if (exe == "python") { if (_pythonOk is not null) return _pythonOk.Value; }
        try
        {
            var psi = new ProcessStartInfo(exe) { ArgumentList = { "--version" },
                RedirectStandardOutput = true, RedirectStandardError = true,
                UseShellExecute = false, CreateNoWindow = true };
            using var p = Process.Start(psi);
            var ok = p is not null && p.WaitForExit(3000) && p.ExitCode == 0;
            if (exe == "node") _nodeOk = ok; else _pythonOk = ok;
            return ok;
        }
        catch
        {
            if (exe == "node") _nodeOk = false; else _pythonOk = false;
            return false;
        }
    }

    private static List<DiagnosticItem> RunSyntaxCheck(string exe, string[] args,
        Func<string, string, List<DiagnosticItem>> parse, string filePath)
    {
        var list = new List<DiagnosticItem>();
        if (!RuntimeAvailable(exe)) return list;
        try
        {
            var psi = new ProcessStartInfo(exe)
            {
                RedirectStandardOutput = true, RedirectStandardError = true,
                UseShellExecute = false, CreateNoWindow = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
                StandardErrorEncoding = System.Text.Encoding.UTF8,
            };
            foreach (var a in args) psi.ArgumentList.Add(a);
            using var p = Process.Start(psi);
            if (p is null) return list;
            var stderr = p.StandardError.ReadToEnd();
            var stdout = p.StandardOutput.ReadToEnd();
            p.WaitForExit(8000);
            var text = (stderr.Length > 0 ? stderr : stdout);
            if (p.ExitCode == 0 && text.Length == 0) return list;
            return parse(text, filePath);
        }
        catch (Exception ex)
        {
            AppLog.Error("语法检查失败", ex);
            return list;
        }
    }

    /// <summary>解析 node --check 的输出。</summary>
    private static List<DiagnosticItem> NodeParse(string text, string file)
    {
        var list = new List<DiagnosticItem>();
        var msg = Regex.Match(text, @"SyntaxError:\s*(?<m>[^\r\n]+)").Groups["m"].Value.Trim();
        var loc = Regex.Match(text, @"(?m)^(?<path>.*?):(?<line>\d+)$");
        var line = loc.Success && int.TryParse(loc.Groups["line"].Value, out var l) ? l : 1;
        var col = 1;
        // 找 caret 行算出列
        var lines = text.Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            if (lines[i].Contains("^"))
            {
                col = lines[i].IndexOf('^') + 1;
                break;
            }
        }
        list.Add(new DiagnosticItem
        {
            File = Path.GetFileName(file), Line = line, Column = Math.Max(1, col),
            Severity = "error", Code = "node", Message = string.IsNullOrEmpty(msg) ? "语法错误" : msg,
        });
        return list;
    }

    /// <summary>解析 python -m py_compile 的输出。</summary>
    private static List<DiagnosticItem> PythonParse(string text, string file)
    {
        var list = new List<DiagnosticItem>();
        var line = 1;
        var col = 1;
        var m = Regex.Match(text, @"line\s+(?<l>\d+)");
        if (m.Success) line = int.Parse(m.Groups["l"].Value);

        var lines = text.Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            if (lines[i].Contains("^") && i + 1 < lines.Length && lines[i + 1].Contains("Error"))
            {
                col = lines[i].IndexOf('^') + 1;
                break;
            }
        }

        var msg = Regex.Match(text, @"(?m)^(?<type>\w+Error):\s*(?<m>[^\r\n]+)");
        var code = msg.Success ? msg.Groups["type"].Value : "SyntaxError";
        var text2 = msg.Success ? msg.Groups["m"].Value.Trim() : "语法错误";
        if (text2.Length == 0) text2 = "语法错误";

        list.Add(new DiagnosticItem
        {
            File = Path.GetFileName(file), Line = line, Column = Math.Max(1, col),
            Severity = "error", Code = code, Message = text2,
        });
        return list;
    }
}
