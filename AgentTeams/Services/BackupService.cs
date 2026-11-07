using System;
using System.IO;
using System.IO.Compression;
using System.Linq;

namespace AgentTeams.Services;

/// <summary>
/// 数据备份 / 恢复（v9.74，正式发布要有）。
/// 备份 = 把数据目录打包成 zip（数据库 + 头像 + 截图等，跳过 logs 与备份目录本身）。
/// 恢复 = 先把当前数据再备份一份，然后解压覆盖（需要重启程序生效）。
/// </summary>
public static class BackupService
{
    public static string BackupDir
        => Path.GetFullPath(Path.Combine(DatabaseService.ResolvedDataDirectory, "..", "data-backups"));

    /// <summary>立即备份，返回 zip 路径。</summary>
    public static string Backup(string? label = null)
    {
        var dataDir = DatabaseService.ResolvedDataDirectory;
        if (string.IsNullOrEmpty(dataDir) || !Directory.Exists(dataDir))
            throw new DirectoryNotFoundException("数据目录不存在：" + dataDir);

        Directory.CreateDirectory(BackupDir);
        var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        var name = $"AgentTeams-{(string.IsNullOrWhiteSpace(label) ? "backup" : label)}-{stamp}.zip";
        var zipPath = Path.Combine(BackupDir, name);

        using (var zip = ZipFile.Open(zipPath, ZipArchiveMode.Create))
        {
            foreach (var file in Directory.EnumerateFiles(dataDir, "*", SearchOption.AllDirectories))
            {
                var rel = Path.GetRelativePath(dataDir, file);
                // 跳过日志、临时截图、嵌套备份
                if (rel.StartsWith("logs" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) continue;
                if (rel.StartsWith("data-backups", StringComparison.OrdinalIgnoreCase)) continue;
                if (rel.EndsWith("shot.trigger", StringComparison.OrdinalIgnoreCase)) continue;
                if (rel.EndsWith(".png.tmp", StringComparison.OrdinalIgnoreCase)) continue;

                try { zip.CreateEntryFromFile(file, rel, CompressionLevel.Optimal); }
                catch { /* 单个文件失败不影响整体 */ }
            }
        }

        PruneOld(keep: 10);
        AppLog.Info($"已备份数据：{zipPath}（{new FileInfo(zipPath).Length / 1024} KB）");
        return zipPath;
    }

    /// <summary>从 zip 恢复（会先自动备份当前数据）。返回“恢复前备份”的路径。</summary>
    public static string Restore(string zipPath)
    {
        if (!File.Exists(zipPath)) throw new FileNotFoundException("备份文件不存在", zipPath);
        var pre = Backup("pre-restore");

        var dataDir = DatabaseService.ResolvedDataDirectory;
        using var zip = ZipFile.OpenRead(zipPath);
        foreach (var entry in zip.Entries)
        {
            if (string.IsNullOrEmpty(entry.Name)) continue;   // 目录项
            var target = Path.GetFullPath(Path.Combine(dataDir, entry.FullName));
            if (!target.StartsWith(Path.GetFullPath(dataDir), StringComparison.OrdinalIgnoreCase)) continue; // 防路径穿越

            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            try { entry.ExtractToFile(target, overwrite: true); }
            catch (IOException)
            {
                // 数据库文件可能被占用：跳过（提示用户重启后再恢复更彻底的清单）
                AppLog.Error($"恢复时跳过被占用的文件：{target}");
            }
        }

        AppLog.Info($"已从备份恢复：{zipPath}（恢复前备份：{pre}）");
        return pre;
    }

    /// <summary>列出可用备份（新的在前）。</summary>
    public static (string Path, DateTime Time, long Size)[] List()
    {
        try
        {
            if (!Directory.Exists(BackupDir)) return Array.Empty<(string, DateTime, long)>();
            return Directory.EnumerateFiles(BackupDir, "*.zip")
                .Select(f => (f, File.GetLastWriteTime(f), new FileInfo(f).Length))
                .OrderByDescending(x => x.Item2)
                .ToArray();
        }
        catch
        {
            return Array.Empty<(string, DateTime, long)>();
        }
    }

    private static void PruneOld(int keep)
    {
        try
        {
            var all = Directory.EnumerateFiles(BackupDir, "*.zip")
                .Select(f => (f, File.GetLastWriteTime(f)))
                .OrderByDescending(x => x.Item2)
                .Skip(keep)
                .ToList();
            foreach (var (f, _) in all) File.Delete(f);
        }
        catch { }
    }
}
