using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

namespace AgentTeams.Services;

/// <summary>一个可执行的目标（编译 / 运行）。</summary>
public sealed class BuildTarget
{
    public string Name { get; set; } = "";        // 显示名，如 "mail-backend（Maven）"
    public string Dir { get; set; } = "";         // 工作目录
    public string BuildCommand { get; set; } = "";
    public string RunCommand { get; set; } = "";
    public string Kind { get; set; } = "";        // maven / npm / dotnet / python / gradle / generic

    public override string ToString() => Name;
}

/// <summary>
/// 编译 / 运行（v9.68）：扫描工作区识别项目类型，生成命令，起进程并把输出流式回传。
/// 支持 Maven、npm、.NET、Gradle、Python；识别不到就给个通用 shell。
/// </summary>
public sealed class BuildRunner : IDisposable
{
    private Process? _process;

    public event Action<string>? Output;
    public event Action<bool, string>? StateChanged;   // (running, status)

    public bool IsRunning => _process is { HasExited: false };

    // ---------------------------------------------------------------- 识别

    public static List<BuildTarget> Detect(string workspace)
    {
        var list = new List<BuildTarget>();
        if (string.IsNullOrWhiteSpace(workspace) || !Directory.Exists(workspace)) return list;

        void Scan(string dir, string label)
        {
            bool Has(string f) => File.Exists(Path.Combine(dir, f));

            if (Has("pom.xml"))
            {
                list.Add(new BuildTarget
                {
                    Name = label + "Maven", Dir = dir, Kind = "maven",
                    BuildCommand = "mvn -B -DskipTests package",
                    RunCommand = "mvn -B spring-boot:run",
                });
            }
            else if (Has("build.gradle") || Has("build.gradle.kts") || Has("gradlew.bat"))
            {
                var g = Has("gradlew.bat") ? ".\\gradlew.bat" : "gradle";
                list.Add(new BuildTarget
                {
                    Name = label + "Gradle", Dir = dir, Kind = "gradle",
                    BuildCommand = $"{g} build",
                    RunCommand = $"{g} bootRun",
                });
            }

            if (Has("package.json"))
            {
                list.Add(new BuildTarget
                {
                    Name = label + "npm", Dir = dir, Kind = "npm",
                    BuildCommand = "npm install; npm run build",
                    RunCommand = "npm run dev",
                });
            }

            var csproj = Directory.EnumerateFiles(dir, "*.csproj").FirstOrDefault()
                         ?? Directory.EnumerateFiles(dir, "*.sln").FirstOrDefault();
            if (csproj is not null)
            {
                var proj = Path.GetFileName(csproj);
                list.Add(new BuildTarget
                {
                    Name = label + ".NET", Dir = dir, Kind = "dotnet",
                    BuildCommand = $"dotnet build \"{proj}\"",
                    RunCommand = $"dotnet run --project \"{proj}\"",
                });
            }

            if (File.Exists(Path.Combine(dir, "manage.py")))
                list.Add(new BuildTarget { Name = label + "Django", Dir = dir, Kind = "python", BuildCommand = "python -m py_compile manage.py", RunCommand = "python manage.py runserver" });
            else if (Has("main.py") || Has("app.py"))
                list.Add(new BuildTarget { Name = label + "Python", Dir = dir, Kind = "python", BuildCommand = "python -m pip install -r requirements.txt", RunCommand = Has("main.py") ? "python main.py" : "python app.py" });
        }

        try
        {
            Scan(workspace, "");
            foreach (var sub in Directory.EnumerateDirectories(workspace)
                         .Where(d => !SkipDirs.Contains(Path.GetFileName(d)))
                         .OrderBy(d => d, StringComparer.OrdinalIgnoreCase)
                         .Take(12))
            {
                Scan(sub, Path.GetFileName(sub) + " · ");
            }
        }
        catch { }



        if (list.Count == 0)
            list.Add(new BuildTarget
            {
                Name = "通用命令", Dir = workspace, Kind = "generic",
                BuildCommand = "echo 未识别到项目类型，请把 pom.xml 或 package.json 放在工作区根目录",
                RunCommand = "echo 未识别到项目类型，请把 pom.xml 或 package.json 放在工作区根目录",
            });

        return list;
    }

    private static readonly HashSet<string> SkipDirs = new(StringComparer.OrdinalIgnoreCase)
    { ".git", "bin", "obj", "node_modules", "dist", "target", ".idea", ".vs", ".agentteams" };

    // ---------------------------------------------------------------- 运行

    /// <summary>执行命令（流式输出）。返回 false = 已有任务在跑。</summary>
    public bool Start(string workDir, string command)
    {
        if (IsRunning) return false;
        if (string.IsNullOrWhiteSpace(command)) return false;

        try
        {
            var psi = new ProcessStartInfo("powershell.exe")
            {
                WorkingDirectory = workDir,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = new UTF8Encoding(false),
                StandardErrorEncoding = new UTF8Encoding(false),
            };
            var wrapped = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + command;
            foreach (var a in new[] { "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", wrapped })
                psi.ArgumentList.Add(a);

            _process = Process.Start(psi);
            if (_process is null) return false;

            _process.OutputDataReceived += (_, e) => Append(e.Data);
            _process.ErrorDataReceived += (_, e) => Append(e.Data);
            _process.BeginOutputReadLine();
            _process.BeginErrorReadLine();
            _process.EnableRaisingEvents = true;
            _process.Exited += (_, _) =>
            {
                Append($"—— 进程已退出（代码 {_process.ExitCode}）——");
                StateChanged?.Invoke(false, _process.ExitCode == 0 ? "完成" : "退出码 " + _process.ExitCode);
            };

            StateChanged?.Invoke(true, "运行中…");
            return true;
        }
        catch (Exception ex)
        {
            Append("启动失败：" + ex.Message);
            StateChanged?.Invoke(false, "启动失败");
            return false;
        }
    }

    public void Stop()
    {
        try
        {
            if (_process is { HasExited: false })
            {
                _process.Kill(entireProcessTree: true);
                Append("—— 已停止 ——");
            }
        }
        catch (Exception ex)
        {
            Append("停止失败：" + ex.Message);
        }
        finally
        {
            StateChanged?.Invoke(false, "已停止");
        }
    }

    private void Append(string? line)
    {
        if (line is null) return;
        // v9.68 修正：之前按 250ms 节流，但没有定时补偿 —— 最后几行永远卡在缓冲里。
        // 现在逐行直出（构建输出几百行，完全扛得住）。
        try { Output?.Invoke(line + "\n"); } catch { }
    }

    public void Dispose()
    {
        try { if (_process is { HasExited: false }) _process.Kill(entireProcessTree: true); } catch { }
        _process?.Dispose();
    }
}
