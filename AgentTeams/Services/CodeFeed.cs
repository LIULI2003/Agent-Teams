using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.IO;
using System.Linq;

namespace AgentTeams.Services;

/// <summary>
/// 工作区「代码」实时看板（v9.05）。
/// 监听 AI 群组在工作区文件夹里生成的代码文件（FileSystemWatcher + 防抖），
/// 把最近改动的若干文件连同片段吐给工作台里的「代码」卡片。
/// </summary>
public sealed class CodeFeed : INotifyPropertyChanged
{
    /// <summary>认作"代码"的扩展名（含常见配置/脚本）。</summary>
    private static readonly HashSet<string> Extensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".cs", ".py", ".js", ".ts", ".tsx", ".jsx", ".java", ".go", ".rs", ".c", ".h", ".cpp", ".hpp",
        ".html", ".css", ".scss", ".vue", ".php", ".rb", ".sh", ".ps1", ".sql",
        ".json", ".yml", ".yaml", ".toml", ".md", ".xml",
    };

    private const int MaxFiles = 8;       // 最多展示几个文件
    private const int MaxLines = 40;      // 每个文件展示前多少行
    private const int MaxBytes = 512_000; // 超过就只读开头，避免卡住

    private FileSystemWatcher? _watcher;
    private UiTimer? _debounce;

    public ObservableCollection<CodeEntry> Entries { get; } = new();

    /// <summary>
    /// 作者解析：给一个文件的"最后修改时间"，返回那会儿正在产出内容的 AI。
    /// 由 MainWindow 注入（它才知道消息流）。返回 null 就不显示归属。
    /// </summary>
    public Func<DateTime, CodeAuthor?>? AuthorResolver { get; set; }

    private string _status = "未绑定工作区";
    public string Status
    {
        get => _status;
        private set { _status = value; Raise(nameof(Status)); }
    }

    private string _workspace = "";
    public string Workspace
    {
        get => _workspace;
        private set { _workspace = value; Raise(nameof(Workspace)); }
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    private void Raise(string name) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));

    /// <summary>绑定到某个工作区文件夹并立刻刷新一次；空路径则解绑。</summary>
    public void Bind(string? path)
    {
        StopWatcher();

        if (string.IsNullOrWhiteSpace(path) || !Directory.Exists(path))
        {
            Workspace = path ?? "";
            Entries.Clear();
            Status = string.IsNullOrWhiteSpace(path) ? "未绑定工作区（先在文件夹卡上点「开始」）" : "文件夹不存在";
            return;
        }

        Workspace = path;
        Refresh();

        try
        {
            _watcher = new FileSystemWatcher(path)
            {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size,
                EnableRaisingEvents = true,
            };
            _watcher.Created += OnChanged;
            _watcher.Changed += OnChanged;
            _watcher.Deleted += OnChanged;
            _watcher.Renamed += OnChanged;
        }
        catch (Exception ex)
        {
            AppLog.Error("代码看板：监听失败", ex);
            Status = "监听失败（仍可手动刷新）";
        }
    }

    private void OnChanged(object sender, FileSystemEventArgs e)
    {
        // 防抖：AI 连续写多个文件时不要每个都刷一次
        Services.UiDispatch.Post(() =>
        {
            _debounce ??= new UiTimer(TimeSpan.FromMilliseconds(450));
            _debounce.Stop();
            _debounce.Tick -= OnDebounceTick;
            _debounce.Tick += OnDebounceTick;
            _debounce.Start();
        });
    }

    private void OnDebounceTick(object? sender, EventArgs e)
    {
        _debounce?.Stop();
        Refresh();
    }

    // 必须在 UI 线程调用（结果要更新绑定集合）
    private void Refresh()
    {
        try
        {
            if (!Directory.Exists(Workspace)) { Status = "文件夹不存在"; return; }

            var files = Directory
                .EnumerateFiles(Workspace, "*.*", SearchOption.AllDirectories)
                .Where(f => Extensions.Contains(Path.GetExtension(f)))
                .Where(f => !f.Contains(@"\.git\", StringComparison.OrdinalIgnoreCase))
                .Where(f => !f.Contains(@"\bin\", StringComparison.OrdinalIgnoreCase))
                .Where(f => !f.Contains(@"\obj\", StringComparison.OrdinalIgnoreCase))
                .Select(f => new FileInfo(f))
                .OrderByDescending(f => f.LastWriteTime)
                .Take(MaxFiles)
                .ToList();

            Entries.Clear();
            foreach (var f in files)
            {
                var author = AuthorResolver?.Invoke(f.LastWriteTime);
                Entries.Add(new CodeEntry
                {
                    Name = f.Name,
                    RelativePath = Path.GetRelativePath(Workspace, f.FullName),
                    Time = f.LastWriteTime.ToString("HH:mm:ss"),
                    Code = ReadHead(f),
                    AuthorName = author?.Name ?? "",
                    AuthorImage = author?.AvatarImage ?? "",
                    AuthorColor = author?.Color ?? "#8A9099",
                    AuthorInitial = string.IsNullOrEmpty(author?.Name) ? "?" : author!.Name[..1].ToUpperInvariant(),
                    HasAuthor = author is not null,
                });
            }

            Status = files.Count == 0
                ? "工作区里还没有代码文件"
                : $"实时 · 最近 {files.Count} 个文件 · {files[0].LastWriteTime:HH:mm:ss} 更新";
        }
        catch (Exception ex)
        {
            AppLog.Error("代码看板：刷新失败", ex);
            Status = "读取失败：" + ex.Message;
        }
    }

    private static string ReadHead(FileInfo f)
    {
        try
        {
            using var fs = new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var reader = new StreamReader(fs);
            var lines = new List<string>();
            int byteBudget = MaxBytes;
            while (!reader.EndOfStream && lines.Count < MaxLines && byteBudget > 0)
            {
                var line = reader.ReadLine();
                if (line is null) break;
                byteBudget -= line.Length + 2;
                lines.Add(line);
            }
            var text = string.Join("\n", lines);
            return f.Length > MaxBytes || lines.Count >= MaxLines ? text + "\n…" : text;
        }
        catch
        {
            return "(无法读取)";
        }
    }

    private void StopWatcher()
    {
        try
        {
            if (_watcher is not null)
            {
                _watcher.EnableRaisingEvents = false;
                _watcher.Created -= OnChanged;
                _watcher.Changed -= OnChanged;
                _watcher.Deleted -= OnChanged;
                _watcher.Renamed -= OnChanged;
                _watcher.Dispose();
            }
        }
        catch { }
        _watcher = null;
        _debounce?.Stop();
    }
}

/// <summary>代码看板里的一条：文件名 + 时间 + 片段。</summary>
public sealed class CodeEntry
{
    public string Name { get; init; } = "";
    public string RelativePath { get; init; } = "";
    public string Time { get; init; } = "";
    public string Code { get; init; } = "";

    /// <summary>扩展名（喂给语法高亮用，v9.44）。</summary>
    public string Ext => System.IO.Path.GetExtension(Name);

    // ---- 归属：这段代码是哪个 AI 写的（v9.06）----
    public string AuthorName { get; init; } = "";
    public string AuthorImage { get; init; } = "";
    public string AuthorColor { get; init; } = "#8A9099";
    public string AuthorInitial { get; init; } = "?";
    public bool HasAuthor { get; init; }

    /// <summary>有头像图就显图，没有就显首字（绑定用：Visibility）。</summary>
    public Visibility AuthorChipVisibility
        => HasAuthor ? Visibility.Visible : Visibility.Collapsed;
}

/// <summary>归属信息（AI 名字 / 头像 / 主题色）。</summary>
public sealed record CodeAuthor(string Name, string? AvatarImage, string Color);
