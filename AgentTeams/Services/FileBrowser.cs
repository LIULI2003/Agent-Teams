using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.IO;
using System.Linq;

namespace AgentTeams.Services;

/// <summary>一条报错 / 警告。</summary>
public sealed class Problem
{
    // v9.69：必须是**属性**，字段绑不上（之前粉色空行就是这么来的）
    public string Level { get; set; } = "";     // "error" / "warning"
    public string Text { get; set; } = "";
}

/// <summary>
/// 工作区「文件夹」看板（v9.35）：左侧可折叠目录树（一级文件夹=小卡片，点击展开/收起）、
/// 右侧可编辑代码 + 语法高亮 + 保存；最近改动的文件带绿色高亮；附报错/警告列表。
/// </summary>
public sealed class FileBrowser : INotifyPropertyChanged, IDisposable
{
    public FileBrowser()
    {
        HookRunner();
    }

    private FileSystemWatcher? _watcher;
    private UiTimer? _debounce;
    private UiTimer? _recentTimer;
    private readonly Dictionary<string, DateTime> _changedAt = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _expanded = new(StringComparer.OrdinalIgnoreCase);

    private static readonly HashSet<string> SkipDirs = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", ".vs", "bin", "obj", "node_modules", ".idea", "dist", "build", ".next", "__pycache__",
    };

    private const int MaxNodes = 4000;
    /// <summary>v9.67：树的深度上限（Java 的 com/xxx/controller/impl 轻松到 9 层）。</summary>
    private const int MaxDepth = 14;
    private const int MaxLines = 2000;

    private readonly List<FileNode> _tree = new();

    /// <summary>可见节点（折叠树拍平）。</summary>
    public ObservableCollection<FileNode> Nodes { get; } = new();

    /// <summary>报错 / 警告列表（命令输出）。</summary>
    public ObservableCollection<Problem> Problems { get; } = new();

    /// <summary>精确语义诊断（Roslyn）。</summary>
    public ObservableCollection<DiagnosticItem> Diagnostics { get; } = new();
    private UiTimer? _diagTimer;

    private string _root = "";
    public string Root { get => _root; private set { _root = value; Raise(nameof(Root)); } }

    /// <summary>git 状态：相对路径 → (字母, 颜色)。v9.48</summary>
    private readonly Dictionary<string, (string Letter, string Color)> _git =
        new(StringComparer.OrdinalIgnoreCase);
    private int _gitGeneration;

    private string _status = "未绑定工作区";
    public string Status { get => _status; private set { _status = value; Raise(nameof(Status)); } }

    private string _selectedTitle = "";
    public string SelectedTitle { get => _selectedTitle; private set { _selectedTitle = value; Raise(nameof(SelectedTitle)); } }

    private string _selectedCode = "";
    public string SelectedCode { get => _selectedCode; private set { _selectedCode = value; Raise(nameof(SelectedCode)); } }

    private string _selectedPath = "";
    public string SelectedPath { get => _selectedPath; private set { _selectedPath = value; Raise(nameof(SelectedPath)); } }

    /// <summary>当前选中文件的扩展名（决定高亮语言）。</summary>
    public string SelectedExt => string.IsNullOrEmpty(_selectedPath) ? "" : Path.GetExtension(_selectedPath);

    private bool _isEditing;
    public bool IsEditing { get => _isEditing; private set { _isEditing = value; Raise(nameof(IsEditing)); } }

    /// <summary>进入编辑态。</summary>
    public void BeginEdit()
    {
        if (string.IsNullOrEmpty(SelectedPath)) return;
        IsEditing = true;
    }

    /// <summary>退出编辑态（不保存）。</summary>
    public void EndEdit() => IsEditing = false;

    private string _saveHint = "";
    public string SaveHint { get => _saveHint; private set { _saveHint = value; Raise(nameof(SaveHint)); } }

    public event PropertyChangedEventHandler? PropertyChanged;
    private void Raise(string n) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(n));

    // ==================== 加载 ====================

    public void Load(string? path)
    {
        _tree.Clear();
        Nodes.Clear();
        SelectedCode = "";
        SelectedTitle = "";
        SelectedPath = "";
        IsEditing = false;

        if (string.IsNullOrWhiteSpace(path) || !Directory.Exists(path))
        {
            Root = path ?? "";
            Status = string.IsNullOrWhiteSpace(path) ? "未绑定工作区（先点「开始」）" : "文件夹不存在";
            return;
        }

        Root = path;
        StartWatcher(path);
        StartRecentTimer();
        try
        {
            BuildTree(path, 0);
            RebuildVisible();
            Status = CountNodes(_tree) == 0 ? "空目录" : $"{CountNodes(_tree)} 项";
            RefreshGitStatus();
            // v9.68：识别可编译/可运行目标
            DetectBuildTargets();
        }
        catch (Exception ex)
        {
            AppLog.Error("文件夹看板：读取失败", ex);
            Status = "读取失败：" + ex.Message;
        }
    }

    private int CountNodes(List<FileNode> list)
    {
        var n = list.Count;
        foreach (var f in list.Where(x => x.IsFolder)) n += CountNodes(f.Children);
        return n;
    }

    private void BuildTree(string dir, int depth)
    {
        if (depth > MaxDepth || CountNodes(_tree) >= MaxNodes) return;

        List<string> dirs, files;
        try
        {
            dirs = Directory.EnumerateDirectories(dir)
                .Where(d => !SkipDirs.Contains(Path.GetFileName(d)))
                .OrderBy(d => d, StringComparer.OrdinalIgnoreCase).ToList();
            files = Directory.EnumerateFiles(dir)
                .OrderBy(f => f, StringComparer.OrdinalIgnoreCase).ToList();
        }
        catch { return; }

        foreach (var d in dirs)
        {
            var node = new FileNode
            {
                Name = Path.GetFileName(d), Path = d, Depth = depth, IsFolder = true,
                IsExpanded = _expanded.Contains(d),
                LastWriteUtc = SafeWriteTime(d),
            };
            _tree.Add(node);
            BuildTreeInto(node, d, depth + 1);
        }

        foreach (var f in files)
        {
            _tree.Add(new FileNode
            {
                Name = Path.GetFileName(f), Path = f, Depth = depth, IsFolder = false,
                LastWriteUtc = SafeWriteTime(f),
            });
        }
    }

    private void BuildTreeInto(FileNode parent, string dir, int depth)
    {
        if (depth > MaxDepth) return;

        List<string> dirs, files;
        try
        {
            dirs = Directory.EnumerateDirectories(dir)
                .Where(d => !SkipDirs.Contains(Path.GetFileName(d)))
                .OrderBy(d => d, StringComparer.OrdinalIgnoreCase).ToList();
            files = Directory.EnumerateFiles(dir)
                .OrderBy(f => f, StringComparer.OrdinalIgnoreCase).ToList();
        }
        catch { return; }

        foreach (var d in dirs)
        {
            var node = new FileNode
            {
                Name = Path.GetFileName(d), Path = d, Depth = depth, IsFolder = true,
                IsExpanded = _expanded.Contains(d),
                LastWriteUtc = SafeWriteTime(d),
            };
            parent.Children.Add(node);
            BuildTreeInto(node, d, depth + 1);
        }
        foreach (var f in files)
        {
            parent.Children.Add(new FileNode
            {
                Name = Path.GetFileName(f), Path = f, Depth = depth, IsFolder = false,
                LastWriteUtc = SafeWriteTime(f),
            });
        }
    }

    private static DateTime SafeWriteTime(string path)
    {
        try { return File.GetLastWriteTimeUtc(path); }
        catch { return DateTime.MinValue; }
    }

    private void RebuildVisible()
    {
        Nodes.Clear();
        foreach (var n in _tree) AppendVisible(n);
        ApplySelection();
    }

    // ==================== git 状态（v9.48） ====================

    /// <summary>后台刷新 git 状态（不是仓库 / 没装 git 时静默为空，不影响使用）。</summary>
    private void RefreshGitStatus()
    {
        var root = Root;
        if (string.IsNullOrWhiteSpace(root)) return;

        var gen = ++_gitGeneration;
        Task.Run(() =>
        {
            var map = new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var psi = new System.Diagnostics.ProcessStartInfo("git")
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    StandardOutputEncoding = System.Text.Encoding.UTF8,
                    StandardErrorEncoding = System.Text.Encoding.UTF8,
                };
                psi.ArgumentList.Add("-C");
                psi.ArgumentList.Add(root);
                psi.ArgumentList.Add("status");
                psi.ArgumentList.Add("--porcelain");

                using var p = System.Diagnostics.Process.Start(psi);
                if (p is null) return;
                var text = p.StandardOutput.ReadToEnd();
                _ = p.StandardError.ReadToEnd();
                p.WaitForExit(8000);
                if (p.ExitCode != 0) return;

                foreach (var raw in text.Split('\n'))
                {
                    var line = raw.TrimEnd('\r');
                    if (line.Length < 4) continue;

                    var xy = line[..2];
                    var path = line[3..].Trim();
                    var arrow = path.IndexOf(" -> ", StringComparison.Ordinal);
                    if (arrow >= 0) path = path[(arrow + 4)..];
                    path = path.Trim('"').Replace('\\', '/');

                    var (letter, brush) = xy switch
                    {
                        "??" => ("U", Brushes2.GitNew),
                        _ when xy.Contains('D') => ("D", Brushes2.GitDeleted),
                        _ when xy.Contains('R') => ("R", Brushes2.GitRenamed),
                        _ when xy.Contains('A') => ("A", Brushes2.GitNew),
                        _ when xy.Contains('M') => ("M", Brushes2.GitModified),
                        _ => ("", Brushes2.Subtle),
                    };
                    if (letter.Length > 0) map[path] = (letter, brush);
                }
            }
            catch
            {
                // 没装 git / 不是仓库：静默
            }

            Services.UiDispatch.Post(() =>
            {
                if (gen != _gitGeneration) return; // 已经切了工作区，丢弃过期结果
                _git.Clear();
                foreach (var kv in map) _git[kv.Key] = kv.Value;
                ApplyGitStatus();
            });
        });
    }

    /// <summary>把 git 状态贴到节点上（目录按"里面有没有改动"聚合，和 VSCode 一致）。</summary>
    private void ApplyGitStatus()
    {
        foreach (var n in AllNodes())
        {
            var rel = string.IsNullOrEmpty(Root) ? "" : Path.GetRelativePath(Root, n.Path).Replace('\\', '/');

            if (n.IsFolder)
            {
                var prefix = rel.Length == 0 ? "" : rel + "/";
                var hit = _git.Keys.FirstOrDefault(k => k.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
                n.GitLetter = hit is null ? "" : "•";
                n.GitColor = hit is null ? Brushes2.Subtle : _git[hit].Color;
                continue;
            }

            if (_git.TryGetValue(rel, out var st))
            {
                n.GitLetter = st.Letter;
                n.GitColor = st.Color;
            }
            else
            {
                n.GitLetter = "";
                n.GitColor = Brushes2.Subtle;
            }
        }
    }

    /// <summary>重载/展开收起后按 SelectedPath 复原选中高亮（因为重载会重建 FileNode 实例）。</summary>
    private void ApplySelection()
    {
        var keep = SelectedPath;
        if (string.IsNullOrEmpty(keep)) return;
        foreach (var n in AllNodes())
            n.IsSelected = string.Equals(n.Path, keep, StringComparison.OrdinalIgnoreCase);
    }

    private void AppendVisible(FileNode n)
    {
        Nodes.Add(n);
        if (n.IsFolder && n.IsExpanded)
            foreach (var c in n.Children) AppendVisible(c);
    }

    // ==================== 交互 ====================

    /// <summary>
    /// 点目录里的某一行：文件夹 → 展开/收起（**增量**插入/移除，不重建整个列表，避免整片闪烁）；
    /// 文件 → 打开。返回本次新增/待移除的行，交给 UI 做与「工作区卡片」一致的滑入/滑出动画。
    /// 收起时**不立即移除**，由 UI 播放完退出动画后再调 <see cref="RemoveNodes"/>。
    /// </summary>
    public (List<FileNode> Added, List<FileNode> Removed, bool Expanding) Toggle(FileNode node)
    {
        var added = new List<FileNode>();
        var removed = new List<FileNode>();
        if (node is null) return (added, removed, false);

        if (!node.IsFolder)
        {
            Select(node);
            return (added, removed, false);
        }

        var idx = Nodes.IndexOf(node);
        if (idx < 0) return (added, removed, false);

        if (node.IsExpanded)
        {
            node.IsExpanded = false;
            _expanded.Remove(node.Path);

            // 收集紧随其后的所有后代行（深度更大）
            for (var i = idx + 1; i < Nodes.Count && Nodes[i].Depth > node.Depth; i++)
                removed.Add(Nodes[i]);

            return (added, removed, false);
        }

        node.IsExpanded = true;
        _expanded.Add(node.Path);

        var insertAt = idx + 1;
        foreach (var child in VisibleDescendants(node))
        {
            Nodes.Insert(insertAt++, child);
            added.Add(child);
        }

        return (added, removed, true);
    }

    /// <summary>把一批行从可见列表移除（UI 播放完退出动画后调用）。</summary>
    public void RemoveNodes(IEnumerable<FileNode> nodes)
    {
        foreach (var n in nodes)
        {
            var i = Nodes.IndexOf(n);
            if (i >= 0) Nodes.RemoveAt(i);
        }
    }

    private static IEnumerable<FileNode> VisibleDescendants(FileNode parent)
    {
        foreach (var c in parent.Children)
        {
            yield return c;
            if (c.IsFolder && c.IsExpanded)
                foreach (var d in VisibleDescendants(c)) yield return d;
        }
    }

    public void Select(FileNode node)
    {
        if (node is null || node.IsFolder) return;
        SelectedTitle = node.Name;
        SelectedPath = node.Path;
        foreach (var n in AllNodes()) n.IsSelected = n == node;
        IsEditing = false;
        SaveHint = "";
        try
        {
            using var fs = new FileStream(node.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var reader = new StreamReader(fs);
            var lines = new List<string>();
            while (!reader.EndOfStream && lines.Count < MaxLines)
            {
                var line = reader.ReadLine();
                if (line is null) break;
                lines.Add(line);
            }
            SelectedCode = string.Join("\n", lines) + (reader.EndOfStream ? "" : "\n…（已截断）");
        }
        catch (Exception ex)
        {
            SelectedCode = "无法读取：" + ex.Message;
        }
    }

    /// <summary>按相对路径定位文件：展开所有文件夹使其可见，然后选中。</summary>
    /// <summary>
    /// v9.65：AI 写了某个文件 → 只展开它的祖先链、选中它（不展开整棵树），
    /// 让文件夹卡和代码卡跟着 AI 的写入实时走。
    /// </summary>
    // ---------------- v9.68：编译 / 运行 ----------------
    private readonly BuildRunner _runner = new();
    public System.Collections.ObjectModel.ObservableCollection<BuildTarget> BuildTargets { get; } = new();

    private BuildTarget? _selectedBuildTarget;
    public BuildTarget? SelectedBuildTarget
    {
        get => _selectedBuildTarget;
        set { _selectedBuildTarget = value; Raise(nameof(SelectedBuildTarget)); }
    }

    private string _runOutput = "";
    public string RunOutput
    {
        get => _runOutput;
        set { _runOutput = value; Raise(nameof(RunOutput)); }
    }

    private bool _isRunning;
    public bool IsRunning
    {
        get => _isRunning;
        set { _isRunning = value; Raise(nameof(IsRunning)); }
    }

    private string _runStatus = "";
    public string RunStatus
    {
        get => _runStatus;
        set { _runStatus = value; Raise(nameof(RunStatus)); }
    }

    private readonly List<BuildTarget> _allTargets = new();

    /// <summary>重新识别工作区里的可编译/可运行目标。</summary>
    public void DetectBuildTargets()
    {
        _allTargets.Clear();
        _allTargets.AddRange(BuildRunner.Detect(Root));
        BuildTargets.Clear();
        foreach (var t in _allTargets) BuildTargets.Add(t);
        SelectedBuildTarget = BuildTargets.FirstOrDefault();
        Raise(nameof(BuildTargets));
    }

    /// <summary>编译：用选中目标的 BuildCommand。</summary>
    public void Build() => StartTarget(t => t.BuildCommand, "编译");

    /// <summary>运行：用选中目标的 RunCommand。</summary>
    public void Run() => StartTarget(t => t.RunCommand, "运行");

    private void StartTarget(Func<BuildTarget, string> pick, string what)
    {
        var t = SelectedBuildTarget;
        if (t is null) { RunStatus = "没有可执行目标"; return; }
        var cmd = pick(t);
        RunOutput = "";
        RunStatus = $"{what}：{t.Name}";
        AppLog.Info($"编译运行：{what} {t.Name} → {cmd}（目录 {t.Dir}）");
        var ok = _runner.Start(t.Dir, cmd);
        if (!ok) RunStatus = "启动失败（可能已有任务在跑）";
        IsRunning = _runner.IsRunning;
    }

    public void StopRun()
    {
        _runner.Stop();
        IsRunning = false;
    }

    private void HookRunner()
    {
        _runner.Output += text => Services.UiDispatch.Post(
            new Action(() =>
            {
                var merged = (RunOutput + text);
                if (merged.Length > 20000) merged = merged[^20000..];
                RunOutput = merged;
            }));
        _runner.StateChanged += (running, status) => Services.UiDispatch.Post(
            new Action(() => { IsRunning = running; RunStatus = status; }));
    }

    private string _teamBrief = "";
    /// <summary>v9.66：团队看板实时状态（谁在写什么），由 MainWindow 定时刷新。</summary>
    public string TeamBrief
    {
        get => _teamBrief;
        set { _teamBrief = value; Raise(nameof(TeamBrief)); }
    }

    public void RevealFile(string relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath)) return;
        var parts = relativePath.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        var prefix = "";
        for (var i = 0; i < parts.Length - 1; i++)
        {
            prefix = i == 0 ? parts[0] : prefix + "/" + parts[i];
            var dir = FindNode(prefix);
            if (dir is { IsFolder: true })
            {
                dir.IsExpanded = true;
                _expanded.Add(dir.Path);
            }
        }
        RebuildVisible();
        var node = FindNode(relativePath);
        if (node is not null) Select(node);
    }

    /// <summary>v25.1：AI 写完文件后刷新树并选中它（原 MainWindow 的逻辑搬到这里）。</summary>
    public void RefreshTreeAndSelect(string relativePath)
    {
        try
        {
            var keep = SelectedPath;
            Load(Root);
            if (!string.IsNullOrWhiteSpace(relativePath)) RevealAndSelect(relativePath);
            else if (!string.IsNullOrWhiteSpace(keep)) RevealAndSelect(keep);
        }
        catch (Exception ex) { AppLog.Error("刷新文件树失败", ex); }
    }

    public void RevealAndSelect(string relativePath)
    {
        var node = FindNode(relativePath);
        if (node is null) return;
        foreach (var n in AllNodes().Where(x => x.IsFolder))
            n.IsExpanded = true;
        _expanded.Clear();
        foreach (var n in AllNodes().Where(x => x.IsFolder))
            _expanded.Add(n.Path);
        RebuildVisible();
        Select(node);
    }

    private FileNode? FindNode(string relativePath)
    {
        var norm = relativePath.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
        var full = Path.GetFullPath(Path.Combine(Root, norm));
        return AllNodes().FirstOrDefault(n => string.Equals(n.Path, full, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>保存编辑后的内容。</summary>
    public void SaveSelected(string newText)
    {
        if (string.IsNullOrEmpty(SelectedPath)) return;
        try
        {
            File.WriteAllText(SelectedPath, newText ?? "", new System.Text.UTF8Encoding(false));
            _changedAt[SelectedPath] = DateTime.UtcNow;
            MarkRecent(SelectedPath);
            SelectedCode = newText ?? "";
            SaveHint = "✓ 已保存 " + SelectedTitle + " · " + DateTime.Now.ToString("HH:mm:ss");
        }
        catch (Exception ex)
        {
            SaveHint = "保存失败：" + ex.Message;
            AppLog.Error($"保存文件失败：{SelectedPath}", ex);
        }
        IsEditing = false;
        RebuildVisible();
    }

    // ==================== 最近改动（绿色高亮） ====================

    /// <summary>周期刷新 IsRecent，让"绿色发光"在改动后 ~12 秒内自动淡出。</summary>
    private void StartRecentTimer()
    {
        if (_recentTimer is not null) return;
        _recentTimer = new UiTimer(TimeSpan.FromMilliseconds(1500));
        _recentTimer.Tick += (_, _) =>
        {
            var now = DateTime.UtcNow;
            foreach (var n in AllNodes())
            {
                var recent = (now - n.LastWriteUtc) < TimeSpan.FromSeconds(12);
                if (n.IsRecent != recent) n.IsRecent = recent;
            }
        };
        _recentTimer.Start();
    }

    private void MarkRecent(string path)
    {
        foreach (var n in AllNodes())
            if (string.Equals(n.Path, path, StringComparison.OrdinalIgnoreCase))
                n.LastWriteUtc = DateTime.UtcNow;
        // 不重建列表：IsRecent 由定时器刷新，避免保存时整棵树闪一下
    }

    private IEnumerable<FileNode> AllNodes()
    {
        foreach (var n in _tree)
        {
            yield return n;
            foreach (var c in Flatten(n.Children)) yield return c;
        }
    }

    private static IEnumerable<FileNode> Flatten(List<FileNode> list)
    {
        foreach (var n in list)
        {
            yield return n;
            foreach (var c in Flatten(n.Children)) yield return c;
        }
    }

    // ==================== 报错 / 警告 ====================

    /// <summary>解析一段命令输出（构建/测试），提取报错与警告。</summary>
    public void ReportOutput(string output)
    {
        if (string.IsNullOrWhiteSpace(output)) return;
        foreach (var line in output.Split('\n'))
        {
            var t = line.Trim();
            if (t.Length == 0 || t.Length > 400) continue;
            if (t.Contains("error", StringComparison.OrdinalIgnoreCase))
                Problems.Insert(0, new Problem { Level = "error", Text = t });
            else if (t.Contains("warning", StringComparison.OrdinalIgnoreCase))
                Problems.Insert(0, new Problem { Level = "warning", Text = t });
        }
        while (Problems.Count > 30) Problems.RemoveAt(Problems.Count - 1);
    }

    public void ClearProblems() => Problems.Clear();

    // ==================== 语义诊断（Roslyn） ====================

    /// <summary>防抖触发 Roslyn 诊断（工作区 .cs 整体编译）。</summary>
    public void ScheduleDiagnostics()
    {
        if (_diagTimer is null)
        {
            _diagTimer = new UiTimer(TimeSpan.FromMilliseconds(700));
            _diagTimer.Tick += async (_, _) =>
            {
                _diagTimer.Stop();
                await RunDiagnosticsAsync();
            };
        }
        _diagTimer.Stop();
        _diagTimer.Start();
    }

    private async Task RunDiagnosticsAsync()
    {
        var root = Root;
        if (string.IsNullOrEmpty(root)) return;
        try
        {
            List<DiagnosticItem> items;
            var ext = SelectedExt;
            if (ext == ".cs")
                items = await Task.Run(() => CodeDiagnostics.DiagnoseWorkspace(root));
            else if (ext is ".js" or ".mjs" or ".cjs" or ".jsx" or ".py")
                items = await Task.Run(() => CodeDiagnostics.DiagnoseFile(SelectedPath));
            else
                items = new List<DiagnosticItem>();

            Diagnostics.Clear();
            foreach (var it in items) Diagnostics.Add(it);
            ApplyDiagnosticsToTree(items);
        }
        catch (Exception ex)
        {
            AppLog.Error("诊断调度失败", ex);
        }
    }

    /// <summary>v9.69：把诊断结果标到文件树节点上（文件显示错误数，文件夹汇总子项）。</summary>
    private void ApplyDiagnosticsToTree(List<DiagnosticItem> items)
    {
        try
        {
            var map = new Dictionary<string, (int E, int W)>(StringComparer.OrdinalIgnoreCase);
            foreach (var d in items)
            {
                if (string.IsNullOrWhiteSpace(d.File)) continue;
                string full;
                try { full = Path.GetFullPath(Path.Combine(Root, d.File)); }
                catch { continue; }
                map.TryGetValue(full, out var cur);
                if (string.Equals(d.Severity, "error", StringComparison.OrdinalIgnoreCase)) cur.E++;
                else cur.W++;
                map[full] = cur;
            }

            int Walk(FileNode n)
            {
                var e = 0; var w = 0;
                if (!n.IsFolder)
                {
                    if (map.TryGetValue(n.Path, out var c)) { e = c.E; w = c.W; }
                }
                else
                {
                    foreach (var ch in n.Children) { Walk(ch); e += ch.Errors; w += ch.Warnings; }
                }
                n.Errors = e;
                n.Warnings = w;
                return e + w;
            }

            foreach (var n in _tree) Walk(n);
        }
        catch (Exception ex)
        {
            AppLog.Error("诊断标记回填失败", ex);
        }
    }

    /// <summary>某个相对路径文件 → 行号 → severity（供行内红/橙底色标记）。</summary>
    public Dictionary<int, string> DiagnosticLines(string relativeFile)
    {
        var map = new Dictionary<int, string>();
        foreach (var d in Diagnostics)
        {
            if (!string.Equals(d.File, relativeFile, StringComparison.OrdinalIgnoreCase)) continue;
            if (!map.TryGetValue(d.Line, out var cur))
            {
                map[d.Line] = d.Severity;
            }
            else if (cur != "error" && d.Severity == "error")
            {
                map[d.Line] = "error"; // error 优先于 warning
            }
        }
        return map;
    }

    // ==================== 监听 ====================

    private void StartWatcher(string path)
    {
        StopWatcher();
        try
        {
            _watcher = new FileSystemWatcher(path)
            {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName
                               | NotifyFilters.LastWrite | NotifyFilters.Size,
                EnableRaisingEvents = true,
            };
            _watcher.Created += OnChanged;
            _watcher.Changed += OnChanged;
            _watcher.Deleted += OnChanged;
            _watcher.Renamed += OnChanged;
        }
        catch (Exception ex)
        {
            AppLog.Error("文件夹看板：监听失败", ex);
        }
    }

    private void OnChanged(object sender, FileSystemEventArgs e)
    {
        Services.UiDispatch.Post(() =>
        {
            var full = e.FullPath;
            if (!string.IsNullOrEmpty(full))
            {
                _changedAt[full] = DateTime.UtcNow;
                var node = AllNodes().FirstOrDefault(n => string.Equals(n.Path, full, StringComparison.OrdinalIgnoreCase));
                if (node is not null) node.LastWriteUtc = DateTime.UtcNow;
            }

            _debounce ??= new UiTimer(TimeSpan.FromMilliseconds(500));
            _debounce.Stop();
            _debounce.Tick -= OnDebounceTick;
            _debounce.Tick += OnDebounceTick;
            _debounce.Start();
        });
    }

    private void OnDebounceTick(object? sender, EventArgs e)
    {
        _debounce?.Stop();
        var root = Root;
        if (string.IsNullOrWhiteSpace(root)) return;
        var keep = SelectedPath;
        _tree.Clear();
        try { BuildTree(root, 0); RebuildVisible(); } catch { }
        RefreshGitStatus();
        if (!string.IsNullOrEmpty(keep))
        {
            var n = AllNodes().FirstOrDefault(x => string.Equals(x.Path, keep, StringComparison.OrdinalIgnoreCase));
            if (n is not null) { SelectedTitle = n.Name; }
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

    public void Dispose()
    {
        StopWatcher();
        _debounce?.Dispose(); _debounce = null;
        _diagTimer?.Dispose(); _diagTimer = null;
        _recentTimer?.Stop();
        _recentTimer?.Dispose();
        _recentTimer = null;
    }
}

/// <summary>目录里的一行（现在带折叠状态 + 子节点 + 最近改动时间）。</summary>
public sealed class FileNode : INotifyPropertyChanged
{
    public string Name { get; init; } = "";
    public string Path { get; init; } = "";
    public int Depth { get; init; }
    public bool IsFolder { get; init; }
    public List<FileNode> Children { get; } = new();
    public DateTime LastWriteUtc { get; set; } = DateTime.MinValue;

    private bool _isExpanded;
    public bool IsExpanded
    {
        get => _isExpanded;
        set { _isExpanded = value; Raise(nameof(IsExpanded)); Raise(nameof(Arrow)); }
    }

    private bool _isRecent;
    /// <summary>最近被改动（绿色发光，约 12 秒后自动熄灭）。</summary>
    public bool IsRecent
    {
        get => _isRecent;
        set { if (_isRecent != value) { _isRecent = value; Raise(nameof(IsRecent)); } }
    }

    private bool _isSelected;
    /// <summary>当前被选中（右侧正在显示它的代码）—— 行底色高亮。</summary>
    public bool IsSelected
    {
        get => _isSelected;
        set { if (_isSelected != value) { _isSelected = value; Raise(nameof(IsSelected)); } }
    }

    // ---------------- v9.69：代码错误/警告标记 ----------------
    private int _errors;
    public int Errors
    {
        get => _errors;
        set
        {
            if (_errors == value) return;
            _errors = value;
            Raise(nameof(Errors));
            Raise(nameof(DiagVisibility));
            Raise(nameof(DiagBrush));
            Raise(nameof(DiagBackBrush));
            Raise(nameof(DiagText));
        }
    }

    private int _warnings;
    public int Warnings
    {
        get => _warnings;
        set
        {
            if (_warnings == value) return;
            _warnings = value;
            Raise(nameof(Warnings));
            Raise(nameof(DiagVisibility));
            Raise(nameof(DiagBrush));
            Raise(nameof(DiagBackBrush));
            Raise(nameof(DiagText));
        }
    }

    public Visibility DiagVisibility
        => (_errors > 0 || _warnings > 0) ? Visibility.Visible : Visibility.Collapsed;

    /// <summary>有错=红，只有警告=橙。</summary>
    public string DiagBrush
        => _errors > 0 ? Brushes2.ErrorDot : Brushes2.WarnDot;

    /// <summary>徽章底色（红/橙淡染）。</summary>
    public string DiagBackBrush
        => _errors > 0 ? Brushes2.ErrorBack : Brushes2.WarnBack;

    /// <summary>错误数（>9 显示 9+）。</summary>
    public string DiagText => _errors > 0
        ? (_errors > 9 ? "9+" : _errors.ToString())
        : (_warnings > 0 ? (_warnings > 9 ? "9+" : _warnings.ToString()) : "");


    private string _gitLetter = "";
    /// <summary>git 状态字母（M/A/U/D/R，文件夹为 •），空表示干净。</summary>
    public string GitLetter
    {
        get => _gitLetter;
        set { if (_gitLetter != value) { _gitLetter = value; Raise(nameof(GitLetter)); } }
    }

    private string _gitColor = Brushes2.Subtle;
    /// <summary>git 状态字母的颜色。</summary>
    public string GitColor
    {
        get => _gitColor;
        set { if (_gitColor != value) { _gitColor = value; Raise(nameof(GitColor)); Raise(nameof(NameColor)); } }
    }

    /// <summary>文件名的颜色：有改动时跟随 git 颜色（黄=修改 / 绿=新增 / 红=删除 / 蓝=重命名）。</summary>
    public string NameColor => _gitColor == Brushes2.Subtle ? Brushes2.Text : _gitColor;

    public event PropertyChangedEventHandler? PropertyChanged;
    private void Raise(string n) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(n));

    /// <summary>整行左缩进（层级 × 16px）：层级缩进作用在整行上，文件和文件夹才能对齐。
    /// v36.0：原来是 WPF 的 Thickness（Margin），零 WPF 后只留像素值，React 侧用 padding-left。</summary>
    public int IndentLeft => Depth * 16;

    // ---------------- 图标（v9.49：参照 IntelliJ IDEA 的图标体系） ----------------
    // 两类画法：彩色圆角「徽章 + 白色缩写」（JS/TS/Py/C#…），以及线性图形（Java 咖啡杯、JSON 花括号、MD 文档箭头…）

    private string? _visualStyle;
    private string _badgeText = "";
    private string _glyph = "";
    private string _iconBrush = Brushes2.Subtle;

    private void ComputeVisual()
    {
        if (_visualStyle is not null) return;

        if (IsFolder)
        {
            _visualStyle = "glyph";
            _glyph = FolderGlyph;
            _iconBrush = Brushes2.Subtle;
            return;
        }

        var ext = System.IO.Path.GetExtension(Name).ToLowerInvariant();

        void Badge(string text, string brush)
        {
            _visualStyle = "badge";
            _badgeText = text;
            _iconBrush = brush;
        }

        void Glyph(string path, string brush)
        {
            _visualStyle = "glyph";
            _glyph = path;
            _iconBrush = brush;
        }

        switch (ext)
        {
            case ".java": Glyph(CupGlyph, Brushes2.Java); return;
            case ".cs": Badge("C#", Brushes2.CSharp); return;
            case ".py": Badge("Py", Brushes2.Python); return;
            case ".js" or ".mjs" or ".cjs" or ".jsx": Badge("JS", Brushes2.Js); return;
            case ".ts" or ".tsx": Badge("TS", Brushes2.Ts); return;
            case ".go": Badge("Go", Brushes2.Go); return;
            case ".rs": Badge("RS", Brushes2.Rust); return;
            case ".kt" or ".kts": Badge("KT", Brushes2.Kotlin); return;
            case ".rb": Badge("RB", Brushes2.Ruby); return;
            case ".php": Badge("PHP", Brushes2.Php); return;
            case ".sql": Badge("SQL", Brushes2.Sql); return;
            case ".swift": Badge("Sw", Brushes2.Swift); return;
            case ".json" or ".jsonc": Glyph(BracesGlyph, Brushes2.Json); return;
            case ".xml" or ".html" or ".htm" or ".xaml" or ".svg" or ".csproj" or ".sln" or ".vue":
                Glyph(TagGlyph, Brushes2.Markup); return;
            case ".css" or ".scss" or ".sass" or ".less": Glyph(HashGlyph, Brushes2.Style); return;
            case ".md" or ".markdown": Glyph(MarkdownGlyph, Brushes2.Doc); return;
            case ".txt" or ".log": Glyph(DocGlyph, Brushes2.Text); return;
            case ".sh" or ".bash" or ".ps1" or ".bat" or ".cmd": Glyph(TerminalGlyph, Brushes2.Script); return;
            case ".png" or ".jpg" or ".jpeg" or ".gif" or ".webp" or ".ico" or ".bmp": Glyph(ImageGlyph, Brushes2.Script); return;
            case ".yml" or ".yaml": Glyph(SliderGlyph, Brushes2.Yaml); return;
            case ".toml" or ".ini" or ".conf" or ".properties" or ".env": Glyph(SliderGlyph, Brushes2.Subtle); return;
            default: Glyph(DocGlyph, Brushes2.Subtle); return;
        }
    }

    // ---- 图形（16x16 坐标系） ----
    private const string FolderGlyph = "M1,3 H6.5 L8.5,6 H15 V13 H1 Z";
    private const string CupGlyph = "M4.5,6.5 H10.5 V10.5 A2,2 0 0,1 8.5,12.5 H6.5 A2,2 0 0,1 4.5,10.5 Z M10.5,7.5 H12 A1.5,1.5 0 0,1 12,10.5 H10.5 M3.5,14 H11.5";
    private const string BracesGlyph = "M4.5,2.5 C3,2.5 3,7 2,8 C3,9 3,13.5 4.5,13.5 M11.5,2.5 C13,2.5 13,7 14,8 C13,9 13,13.5 11.5,13.5";
    private const string TagGlyph = "M5,3 L1.4,6.5 L5,10 M11,3 L14.6,6.5 L11,10 M9.2,2 L6.8,11";
    private const string HashGlyph = "M6,2 L5,14 M11,2 L10,14 M2,6 H14 M2,10.5 H14";
    private const string MarkdownGlyph = "M3,1.5 H9 L12.5,5 V14.5 H3 Z M9,1.5 V5 H12.5 M6,7.8 V12 M4.7,10.6 L6,12 L7.3,10.6";
    private const string DocGlyph = "M3,1.5 H9 L12.5,5 V14.5 H3 Z M9,1.5 V5 H12.5 M5,8 H11 M5,10.5 H11 M5,13 H9";
    private const string TerminalGlyph = "M2,3 H14 V13 H2 Z M4.2,6.2 L6.2,8 L4.2,9.8 M8,10 H11.8";
    private const string ImageGlyph = "M2,3 H14 V13 H2 Z M5,6.5 A1.2,1.2 0 1,0 5,6.4 M2,11 L6,8 L9,11 L11.5,9.2 L14,11";
    private const string SliderGlyph = "M2,4.5 H14 M2,11 H14 M5.5,2.5 V6.5 M11,9 V13";

    /// <summary>线性图形路径（徽章类为空）。</summary>
    public string Icon { get { ComputeVisual(); return _visualStyle == "glyph" ? _glyph : ""; } }

    /// <summary>图形描边色 / 徽章底色。</summary>
    public string IconBrush { get { ComputeVisual(); return _iconBrush; } }

    /// <summary>徽章文字（JS / TS / Py / C# …），空表示用线性图形。</summary>
    public string BadgeText { get { ComputeVisual(); return _badgeText; } }

    public string BadgeBrush => BadgeText.Length == 0 ? Brushes2.Subtle : _iconBrush;

    public Visibility BadgeVisibility => BadgeText.Length > 0 ? Visibility.Visible : Visibility.Collapsed;

    public Visibility GlyphVisibility => BadgeText.Length > 0 ? Visibility.Collapsed : Visibility.Visible;

    /// <summary>展开箭头（▸ / ▾）。</summary>
    public string Arrow => !IsFolder ? "" : (IsExpanded ? "▾" : "▸");
}

/// <summary>文件类型图标色（v9.47，静态冻结画笔）。</summary>
internal static class Brushes2
{
    public static readonly string Subtle = "#8A9099";
    public static readonly string CSharp = "#6A3FD8";
    public static readonly string Java = "#C0392B";
    public static readonly string Python = "#3B78C3";
    public static readonly string Js = "#C9A227";
    public static readonly string Json = "#B35C00";
    public static readonly string Markup = "#C0392B";
    public static readonly string Style = "#1F5BC4";
    public static readonly string Doc = "#4A8DFF";
    public static readonly string Script = "#2E7D32";

    // git 状态色（参考 VSCode 浅色主题）
    public static readonly string Text = "#2B2E31";
    public static readonly string GitModified = "#9A6700";
    public static readonly string GitNew = "#2E7D32";
    public static readonly string GitDeleted = "#C0392B";
    public static readonly string GitRenamed = "#1F5BC4";

    // v9.49：IntelliJ 风格的类型色
    public static readonly string Ts = "#3178C6";
    public static readonly string Go = "#00ADD8";
    public static readonly string Rust = "#B7410E";
    public static readonly string Kotlin = "#A97BFF";
    public static readonly string Ruby = "#CC342D";
    public static readonly string Php = "#777BB4";
    public static readonly string Sql = "#E38C00";
    public static readonly string Swift = "#F05138";
    public static readonly string Yaml = "#CB171E";

    // v9.69：树上的错误/警告点
    public static readonly string ErrorDot = "#E53935";
    public static readonly string WarnDot = "#FB8C00";
    public static readonly string ErrorBack = "#1FE53935";
    public static readonly string WarnBack = "#1FFB8C00";
}
