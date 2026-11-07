using System;
using System.Linq;
using AgentTeams.ViewModels;

namespace AgentTeams.Services;

/// <summary>
/// v25.1：**后台宿主**（原来挂在 MainWindow.Loaded 里）。
/// 只做与界面无关的事情：工作区加载、文件监听、命令输出回流。
/// 这样 WPF 主窗可以彻底删除，进程仍然完整可用。
/// </summary>
public sealed class HostService
{
    private readonly MainViewModel _vm;
    private bool _inited;

    public HostService(MainViewModel vm) => _vm = vm;

    /// <summary>幂等初始化。</summary>
    public void Initialize()
    {
        if (_inited) return;
        _inited = true;

        try
        {
            _vm.ViewMode = "chat";
            _vm.LoadWorkspace();

            var fb = _vm.FileBrowser;

            // 选中文件变化 → 需要诊断时跑一次（React 侧会轮询 problems）
            fb.PropertyChanged += (_, e) =>
            {
                if (e.PropertyName is nameof(FileBrowser.SelectedPath) or nameof(FileBrowser.SelectedExt))
                {
                    if (fb.SelectedExt is ".cs" or ".js" or ".mjs" or ".cjs" or ".jsx" or ".py")
                        fb.ScheduleDiagnostics();
                }
            };

            // 命令（编译 / 运行）的输出 → 回填到 FileBrowser（React 的问题列表用它）
            WorkspaceTools.CommandExecuted += out_ => fb.ReportOutput(out_);

            // AI 写了文件 → 刷新文件树并选中它（React 文件面板会跟着看到）
            WorkspaceTools.FileWritten += rel =>
            {
                try
                {
                    var wp = _vm.SelectedGroup?.WorkspacePath;
                    if (string.IsNullOrWhiteSpace(wp)) return;
                    fb.RefreshTreeAndSelect(rel);
                }
                catch (Exception ex) { AppLog.Error("刷新文件树失败", ex); }
            };

            AppLog.Info("[HOST] 后台初始化完成（工作区 / 文件监听 / 命令输出）");
        }
        catch (Exception ex)
        {
            AppLog.Error("[HOST] 后台初始化失败", ex);
        }
    }
}
