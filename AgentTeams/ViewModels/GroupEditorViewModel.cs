using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Linq;
using AgentTeams.Models;
using CommunityToolkit.Mvvm.ComponentModel;

namespace AgentTeams.ViewModels;

public partial class GroupEditorViewModel : ObservableObject
{
    public record ModeOption(GroupMode Value, string Label);

    public Group Group { get; }
    public ObservableCollection<Agent> AllAgents { get; }

    /// <summary>主持人候选 = 勾选为成员的 Agent（v36.0：惰性过滤，不再用 WPF ICollectionView）。</summary>
    public IEnumerable<Agent> MemberCandidates => AllAgents.Where(a => a.IsSelected);

    /// <summary>true = 新建模式（群尚未入库，保存时才创建）。</summary>
    public bool IsNew { get; }

    public GroupEditorViewModel(Group group, IEnumerable<Agent> allAgents, bool isNew = false)
    {
        Group = group;
        IsNew = isNew;
        AllAgents = new ObservableCollection<Agent>(allAgents);
        _name = group.Name;
        _description = group.Description;
        _groupSystemPrompt = group.GroupSystemPrompt;
        _mode = Modes.First(o => o.Value == group.Mode);
        _hostAgentId = group.HostAgentId;

        foreach (var a in AllAgents)
        {
            a.IsSelected = group.AgentIds.Contains(a.Id);
            a.IsMuted = group.MutedAgentIds.Contains(a.Id);
            a.Nickname = group.Nicknames.TryGetValue(a.Id, out var nk) ? nk : "";
            a.Role = group.Roles.TryGetValue(a.Id, out var rl) ? rl : "";
        }

        // v36.0：原来这里用 WPF 的 CollectionViewSource 做"只显示已勾选成员"的过滤视图，
        // 那是给已删除的 WPF 弹窗用的；现在界面在 React，MemberCandidates 直接惰性过滤即可。

        IsHostMode = group.Mode is GroupMode.Host or GroupMode.Team;
        IsTeamMode = group.Mode == GroupMode.Team;
    }

    [ObservableProperty] private string _name;
    [ObservableProperty] private string _description;
    [ObservableProperty] private string _groupSystemPrompt;
    [ObservableProperty] private ModeOption _mode;
    [ObservableProperty] private bool _isHostMode;
    [ObservableProperty] private bool _isTeamMode;   // v9.95：团队模式（显示"负责人"文案）
    [ObservableProperty] private string? _hostAgentId;

    public List<ModeOption> Modes { get; } = new()
    {
        new(GroupMode.Parallel, "并行独立（互不可见）"),
        new(GroupMode.Sequential, "串行接力（依次发言、互相可见）"),
        new(GroupMode.Host, "主持人汇总（指定一个 AI 总结）"),
        new(GroupMode.Team, "团队模式（负责人先出项目计划书）"),   // v9.95
    };

    /// <summary>一个 Agent 都没有时，弹窗里显示空状态指引而不是一片空白。</summary>
    public bool HasNoAgentCandidates => AllAgents.Count == 0;

    public string Title => IsNew ? "新建群" : $"编辑群 · {Group.Name}";

    partial void OnModeChanged(ModeOption value)
    {
        IsHostMode = value.Value is GroupMode.Host or GroupMode.Team;
        IsTeamMode = value.Value == GroupMode.Team;
        if (!IsHostMode)
            HostAgentId = null;
        else
            HostAgentId ??= AllAgents.FirstOrDefault(a => a.IsSelected)?.Id;
    }

    public void ApplyToGroup()
    {
        Group.Name = Name;
        Group.Description = Description;
        Group.GroupSystemPrompt = GroupSystemPrompt;
        Group.Mode = Mode.Value;
        Group.HostAgentId = IsHostMode ? HostAgentId : null;   // 团队模式下这个字段就是"负责人"
        Group.AgentIds = AllAgents.Where(a => a.IsSelected).Select(a => a.Id).ToList();
        Group.MutedAgentIds = AllAgents.Where(a => a.IsSelected && a.IsMuted).Select(a => a.Id).ToList();
        // 群内昵称：只保留真正填了内容的（空 = 沿用 Agent 自己的名字）
        Group.Nicknames = AllAgents
            .Where(a => a.IsSelected && !string.IsNullOrWhiteSpace(a.Nickname))
            .ToDictionary(a => a.Id, a => a.Nickname.Trim());

        // v9.70：角色分工（空 = 不设）
        Group.Roles = AllAgents
            .Where(a => a.IsSelected && !string.IsNullOrWhiteSpace(a.Role))
            .ToDictionary(a => a.Id, a => a.Role.Trim());
    }
}
