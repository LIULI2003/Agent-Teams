using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.CompilerServices;

namespace AgentTeams.Models;

/// <summary>
/// 工作区里的一个**根文件夹**（最左侧工作区卡里的一张"浮动小白卡"）。
/// v8.67：点击不再直接把路径写进输入框，而是**弹出一张卡片**：
/// 可以给这个文件夹指定一个"在这里工作的群"，也可以把路径写进输入框 / 移出工作区。
/// </summary>
public class WorkspaceFolder : INotifyPropertyChanged
{
    public WorkspaceFolder(string path, string? groupId = null)
    {
        Path = path;
        GroupId = groupId;
        Name = new DirectoryInfo(path).Name;
        if (string.IsNullOrEmpty(Name)) Name = path;
    }

    public string Path { get; }
    public string Name { get; }

    /// <summary>绑定到这个文件夹的群（在它里面工作时用这个目录）。null = 未指定。</summary>
    public string? GroupId { get; private set; }

    public bool HasGroup => !string.IsNullOrEmpty(GroupId);

    /// <summary>悬停提示：路径 + 用法。</summary>
    public string ToolTip => $"{Path}\n点击 = 打开卡片（指定工作群 / 把路径写进输入框）；Ctrl+点击 = 移出工作区";

    /// <summary>设置/清除绑定的群（持久化由 ViewModel 负责）。</summary>
    public void SetGroup(string? groupId)
    {
        if (string.Equals(GroupId, groupId, StringComparison.Ordinal)) return;
        GroupId = string.IsNullOrWhiteSpace(groupId) ? null : groupId;
        OnPropertyChanged(nameof(GroupId));
        OnPropertyChanged(nameof(HasGroup));
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    private void OnPropertyChanged([CallerMemberName] string? n = null)
        => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(n));
}

/// <summary>工作区清单的持久化格式（v8.67 起带 groupId；旧的纯字符串数组仍能读）。</summary>
public sealed class WorkspaceEntryDto
{
    public string Path { get; set; } = "";
    public string? GroupId { get; set; }
}
