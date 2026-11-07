using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;

namespace AgentTeams.Services;

/// <summary>一次工作区快照。</summary>
public sealed class SnapshotInfo
{
    public string Workspace = "";
    /// <summary>git commit 哈希（kind=git）或 zip 文件路径（kind=zip）。</summary>
    public string Id = "";
    public string Kind = "zip";
    public DateTime Time = DateTime.Now;
    public string Describe => $"{Time:HH:mm:ss}";
}

/// <summary>
/// 工作区快照 / 一键回滚（v9.57）：agent 动手前留个底，改坏了能还原。
///
/// ① 工作区是 git 仓库且装了 git：
///    `git add -A` → `git write-tree` → `git commit-tree`（挂到 HEAD 之后的**游离提交**，
///    不落任何分支，不进用户历史）；回滚 = `reset --hard <提交>` + `clean -fd`。
/// ② 否则：zip 备份（排除 .git/bin/obj/node_modules 等，单文件 ≤20MB、总量 ≤80MB），
///    回滚 = 清空工作区（保留 .git）后解压覆盖。
/// </summary>
public static class WorkspaceSnapshot
{
    private static readonly string[] SkipDirs =
    {
        ".git", "bin", "obj", "node_modules", ".vs", "dist", "build", ".next", "__pycache__",
    };

    private const long MaxFileBytes = 20L * 1024 * 1024;
    private const long MaxTotalBytes = 80L * 1024 * 1024;

    private static bool? _gitOk;

    public static string SnapshotDir
        => Path.Combine(AppContext.BaseDirectory, "data", "snapshots");

    /// <summary>拍一张快照；失败返回 null（不打断主流程）。</summary>
    public static SnapshotInfo? Capture(string workspace)
    {
        if (string.IsNullOrWhiteSpace(workspace) || !Directory.Exists(workspace)) return null;
        try
        {
            if (Directory.Exists(Path.Combine(workspace, ".git")) && GitAvailable)
            {
                RunGit(workspace, "add", "-A");
                var tree = RunGit(workspace, "write-tree")?.Trim();
                var head = RunGit(workspace, "rev-parse", "HEAD")?.Trim();
                if (!string.IsNullOrWhiteSpace(tree) && !string.IsNullOrWhiteSpace(head))
                {
                    // 游离提交：挂在 HEAD 之后，但不落在任何分支上（干净、可 GC）
                    var commit = RunGit(workspace, "commit-tree", tree, "-p", head, "-m",
                        $"AgentTeams 快照 {DateTime.Now:yyyy-MM-dd HH:mm:ss}")?.Trim();
                    if (!string.IsNullOrWhiteSpace(commit))
                        return new SnapshotInfo { Workspace = workspace, Id = commit, Kind = "git" };
                }
            }

            // ---- zip 兜底 ----
            var dir = Path.Combine(SnapshotDir, Sanitize(workspace));
            Directory.CreateDirectory(dir);
            var zip = Path.Combine(dir, DateTime.Now.ToString("yyyyMMddHHmmssfff") + ".zip");
            ZipWorkspace(workspace, zip);
            if (File.Exists(zip))
                return new SnapshotInfo { Workspace = workspace, Id = zip, Kind = "zip" };
        }
        catch (Exception ex)
        {
            AppLog.Error("工作区快照失败", ex);
        }
        return null;
    }

    /// <summary>回滚到快照；返回是否成功。</summary>
    public static bool Rollback(SnapshotInfo snap)
    {
        if (snap is null || !Directory.Exists(snap.Workspace)) return false;
        try
        {
            if (snap.Kind == "git" && GitAvailable)
            {
                RunGit(snap.Workspace, "reset", "--hard", snap.Id);
                RunGit(snap.Workspace, "clean", "-fd");
                return true;
            }

            if (snap.Kind == "zip" && File.Exists(snap.Id))
            {
                foreach (var entry in Directory.EnumerateFileSystemEntries(snap.Workspace))
                {
                    var name = Path.GetFileName(entry);
                    if (name.Equals(".git", StringComparison.OrdinalIgnoreCase)) continue;
                    if (Directory.Exists(entry)) Directory.Delete(entry, true);
                    else File.Delete(entry);
                }
                ZipFile.ExtractToDirectory(snap.Id, snap.Workspace, true);
                return true;
            }
        }
        catch (Exception ex)
        {
            AppLog.Error("工作区回滚失败", ex);
        }
        return false;
    }

    // ---------------------------------------------------------------- 内部

    private static bool GitAvailable
    {
        get
        {
            if (_gitOk is not null) return _gitOk.Value;
            try
            {
                var psi = new ProcessStartInfo("git")
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                psi.ArgumentList.Add("--version");
                using var p = Process.Start(psi);
                _gitOk = p is not null && p.WaitForExit(3000) && p.ExitCode == 0;
            }
            catch
            {
                _gitOk = false;
            }
            return _gitOk.Value;
        }
    }

    private static string? RunGit(string workspace, params string[] args)
    {
        try
        {
            var psi = new ProcessStartInfo("git")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
                StandardErrorEncoding = System.Text.Encoding.UTF8,
            };
            psi.ArgumentList.Add("-C");
            psi.ArgumentList.Add(workspace);
            foreach (var a in args)
                psi.ArgumentList.Add(a);

            using var p = Process.Start(psi);
            if (p is null) return null;
            var stdout = p.StandardOutput.ReadToEnd();
            _ = p.StandardError.ReadToEnd();
            p.WaitForExit(8000);
            return p.ExitCode == 0 ? stdout : null;
        }
        catch
        {
            return null;
        }
    }

    private static string Sanitize(string path)
    {
        var hash = path.GetHashCode().ToString("x8");
        var name = Path.GetFileName(path.TrimEnd(Path.DirectorySeparatorChar));
        foreach (var c in Path.GetInvalidFileNameChars())
            name = name.Replace(c, '_');
        return string.IsNullOrWhiteSpace(name) ? hash : name + "-" + hash;
    }

    private static void ZipWorkspace(string root, string zipPath)
    {
        long total = 0;
        using var zip = ZipFile.Open(zipPath, ZipArchiveMode.Create);

        void Walk(string dir, string prefix)
        {
            if (total >= MaxTotalBytes) return;
            foreach (var d in Directory.EnumerateDirectories(dir))
            {
                if (SkipDirs.Contains(Path.GetFileName(d), StringComparer.OrdinalIgnoreCase)) continue;
                Walk(d, prefix + Path.GetFileName(d) + "/");
            }
            foreach (var f in Directory.EnumerateFiles(dir))
            {
                if (total >= MaxTotalBytes) return;
                var fi = new FileInfo(f);
                if (fi.Length > MaxFileBytes) continue;
                total += fi.Length;
                zip.CreateEntryFromFile(f, prefix + Path.GetFileName(f), CompressionLevel.Fastest);
            }
        }

        Walk(root, "");
    }
}
