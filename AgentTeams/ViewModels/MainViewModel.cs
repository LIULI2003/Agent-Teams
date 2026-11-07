using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;
using AgentTeams.Services;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Group = AgentTeams.Models.Group;

namespace AgentTeams.ViewModels;

public partial class MainViewModel : ObservableObject
{
    /// <summary>发给模型的最大历史消息条数（超出部分省略并提示）。</summary>
    private const int MaxHistoryMessages = 60;

    private readonly DatabaseService _db;
    // v9.09：路由分发 —— 配了 A2A 地址的成员走 A2A 协议，否则走 OpenAI 兼容接口
    /// <summary>v31.0：默认用 claw（他的后端）跑；设置 engine=local 时回退到我们自己的客户端。</summary>
    private ILLMClient _llm = new ClawLLMClient();
    public bool UseLocalEngine { get; private set; }

    public void SetEngine(bool useLocal)
    {
        UseLocalEngine = useLocal;
        _llm = useLocal ? new LlmRouter() : new ClawLLMClient();
        AppLog.Info($"[ENGINE] 对话引擎 = {(useLocal ? "本地客户端（我们的）" : "claw（他的）")}");
    }

    // 复用同一个工具循环客户端：每次 new 都会新建 HttpClient、丢掉 TCP 连接复用，明显拖慢首包
    private readonly ToolLoop _toolLoop = new();
    private readonly AgentGraph _agentGraph = new();
    private readonly Services.MemoryService _memory;

    private CancellationTokenSource? _sendCts;

    public MainViewModel(DatabaseService db)
    {
        _db = db;
        _memory = new Services.MemoryService(db.DbPath);

        ReloadAll();
        Groups.CollectionChanged += (_, _) => RefreshGroupPage();
        RefreshGroupPage();   // v9.56：ReloadAll 在这行之前就跑完了，启动时得手动填一次
        if (Groups.Count == 0)
        {
            // 首次启动创建一个引导群
            var g = new Group { Name = "示例群（编辑以加入 AI）", Description = "在这里与所有 AI 协作" };
            _db.UpsertGroup(g);
            Groups.Add(g);
            SelectedGroup = g;
        }
        else
        {
            SelectedGroup = Groups.FirstOrDefault();
        }
    }

    // ============ 数据集合 ============
    public ObservableCollection<Agent> Agents { get; } = new();

    /// <summary>v25.0：文件/代码面板的数据与服务（React 与后台宿主共用同一个实例）。</summary>
    public Services.FileBrowser FileBrowser { get; } = new();
    public ObservableCollection<Group> Groups { get; } = new();
    public ObservableCollection<ChatMessage> Messages { get; } = new();

    /// <summary>消息列表视图（带搜索过滤）。v36.0：不再用 WPF ICollectionView，改成惰性过滤的只读视图。</summary>
    public IEnumerable<ChatMessage> MessagesView => Messages.Where(FilterMessage);

    /// <summary>待发送的图片附件（本地路径）。</summary>
    public ObservableCollection<string> DraftImages { get; } = new();

    // ============ 群列表分页（每页 6 个） ============
    public const int GroupsPerPage = 3;   // 一页 3 个（每行一个，便于在卡片上显示成员头像）

    /// <summary>当前页（0 基）。</summary>
    [ObservableProperty] private int _groupPage;

    /// <summary>当前页展示的群（最多 <see cref="GroupsPerPage"/> 个）。</summary>
    public ObservableCollection<Group> GroupsView { get; } = new();

    // ============ Plan 审批（v9.57：计划要人点执行才动手） ============

    /// <summary>是否正卡在「等待确认计划」。</summary>
    [ObservableProperty] private bool _planAwaiting;

    /// <summary>v9.61：深度思考模式（计划更细、多轮修正、写完必验证）。</summary>
    [ObservableProperty] private bool _deepMode;

    /// <summary>v9.65：开工前是否要人工确认计划（默认关 = 直接开写；开了才弹审批条）。</summary>
    [ObservableProperty] private bool _confirmPlan;

    /// <summary>v9.71：聊天区用「卡片模式」（每个 AI 一张卡）还是「气泡模式」。</summary>
    // v11.0：单聊 / 群聊 / 工作区聊天 **各自** 记一份工作台开关与卡片内容，互不干涉
    private readonly Dictionary<string, bool> _cardModeByGroup = new();
    private readonly Dictionary<string, List<AgentCardViewModel>> _cardsByGroup = new();
    private string _cardModeGroupKey = "";

    private bool _cardMode = true;
    public bool CardMode
    {
        get => _cardMode;
        set
        {
            if (_cardMode == value) return;
            _cardMode = value;
            OnPropertyChanged();
            if (_cardModeGroupKey.Length > 0) _cardModeByGroup[_cardModeGroupKey] = value;
            try { SaveCardModeSetting(_cardModeGroupKey, value); } catch { }
        }
    }

    /// <summary>把当前会话的工作台开关写到设置里（重启也记得）。</summary>
    private void SaveCardModeSetting(string groupId, bool on)
    {
        if (string.IsNullOrEmpty(groupId)) return;
        _db.SetSetting($"workbench.{groupId}", on ? "1" : "0");
    }

    /// <summary>v9.71：每个群成员一张 AI 卡片。</summary>
    public ObservableCollection<AgentCardViewModel> AgentCards { get; } = new();

    /// <summary>按当前群重建卡片列表（名字/角色/初始字）。</summary>
    /// <summary>v11.0：工作台标题（单聊 / 群聊 / 工作区，三套互不干涉）。</summary>
    public string WorkbenchTitle
    {
        get
        {
            var g = SelectedGroup;
            if (g is null) return "工作台";
            if (g.IsWork) return "工作区工作台";
            return g.Kind == "direct" ? "单聊工作台" : "群聊工作台";
        }
    }

    /// <summary>v10.4：点击放大后的卡片（null = 没放大）。</summary>
    [ObservableProperty] private AgentCardViewModel? _zoomCard;

    /// <summary>v9.93：卡片区上方显示「你刚才说的话」。</summary>
    [ObservableProperty] private string _lastUserMessage = "";

    /// <summary>v9.92：卡片列数 —— 1~3 张时每张占一列（2 张就是左右各一半），4 张以上每行 3 列。</summary>
    [ObservableProperty]
    private int _cardColumns = 2;

    public void SyncAgentCards(bool force = false)
    {
        var group = SelectedGroup;

        // 先把上一个会话的卡片存起来（状态/输出都保留），再切到新会话自己的那份
        if (_cardModeGroupKey.Length > 0)
            _cardsByGroup[_cardModeGroupKey] = AgentCards.ToList();

        AgentCards.Clear();
        if (group is null) return;

        // 切会话：工作台开关 + 卡片内容都换成这个会话自己的
        if (_cardModeGroupKey != group.Id)
        {
            _cardModeGroupKey = group.Id;
            var stored = _db.GetSetting($"workbench.{group.Id}");
            _cardMode = stored is null ? _cardMode : stored == "1";
            OnPropertyChanged(nameof(CardMode));
            OnPropertyChanged(nameof(WorkbenchTitle));
        }

        // v16.2：工作区群聊如果自身成员表为空，用源群的成员兜底（否则一张卡都没有）
        var ids = group.AgentIds.Count > 0
            ? group.AgentIds
            : (Groups.FirstOrDefault(g => g.Id == group.WorkspaceGroupId)?.AgentIds ?? new List<string>());

        // v16.2：缓存命中条件改严 —— 必须**成员数量一致**才复用。
        // 之前只判断"缓存里的卡都在成员表里"，所以群从 1 人变回 2 人时缓存仍然命中，
        // 卡片数就停在 1（"群里 3 个 AI，工作区只有 2 个"的另一半原因）。
        if (!force && _cardsByGroup.TryGetValue(group.Id, out var cached) && cached.Count > 0 &&
            cached.Count == ids.Count && cached.All(c => ids.Contains(c.AgentId)))
        {
            foreach (var c in cached) AgentCards.Add(c);
            CardColumns = AgentCards.Count <= 3 ? Math.Max(1, AgentCards.Count) : 3;
            OnPropertyChanged(nameof(AgentCards));
            return;   // 复用这个会话上次的卡片（输出还在）
        }

        foreach (var a in Agents.Where(x => ids.Contains(x.Id)))
        {
            var name = DisplayName(group, a);
            AgentCards.Add(new AgentCardViewModel
            {
                AgentId = a.Id,
                Name = name,
                Initial = name.Length > 0 ? name[..1].ToUpperInvariant() : "?",
                Role = group.Roles.TryGetValue(a.Id, out var r) ? r : "",
                AvatarImage = a.AvatarImage ?? "",
            });
        }
        // v9.92：列数跟着卡片数走（1~3 张各占一列，4 张以上每行 3 列）
        CardColumns = AgentCards.Count <= 3 ? Math.Max(1, AgentCards.Count) : 3;
        OnPropertyChanged(nameof(AgentCards));
    }

    /// <summary>等待确认的计划文本。</summary>
    [ObservableProperty] private string _pendingPlan = "";

    private TaskCompletionSource<bool>? _planTcs;

    /// <summary>同一时刻只允许一个 agent 等审批（群聊里多个成员会并发流式）。</summary>
    private static readonly SemaphoreSlim PlanGateLock = new(1, 1);

    public void ApprovePlan()
    {
        _planTcs?.TrySetResult(true);
        PlanAwaiting = false;
    }

    public void RejectPlan()
    {
        _planTcs?.TrySetResult(false);
        PlanAwaiting = false;
    }

    /// <summary>把计划顶到输入框上方等用户点「执行/取消」。批准后**先给工作区拍快照**再放行。</summary>
    internal async Task<bool> WaitPlanApproval(string plan, string workspace, CancellationToken ct)
    {
        await PlanGateLock.WaitAsync(ct);
        try
        {
            PendingPlan = plan;
            PlanAwaiting = true;
            _planTcs = new TaskCompletionSource<bool>();
            using var reg = ct.Register(() => _planTcs.TrySetResult(false));
            var ok = await _planTcs.Task;
            PendingPlan = "";
            PlanAwaiting = false;

            // v9.57：人点了「执行」才动手 —— 动手前留个底，改坏能一键回滚
            if (ok && !string.IsNullOrWhiteSpace(workspace))
            {
                var snap = await Task.Run(() => Services.WorkspaceSnapshot.Capture(workspace));
                LastSnapshot = snap;
                SnapshotChanged?.Invoke();
            }
            return ok;
        }
        finally
        {
            _planTcs = null;
            PlanGateLock.Release();
        }
    }

    // ============ 工作区快照 / 回滚（v9.57） ============

    /// <summary>最近一次「动手前」的快照；非空时界面显示「回滚」按钮。</summary>
    public Services.SnapshotInfo? LastSnapshot { get; private set; }

    /// <summary>快照状态变化（出现/被消费）—— 让文件卡刷新按钮与目录。</summary>
    public event Action? SnapshotChanged;

    /// <summary>一键回滚到动手前的快照。</summary>
    public void RollbackWorkspace()
    {
        var snap = LastSnapshot;
        LastSnapshot = null;
        if (snap is null) return;

        var ok = Services.WorkspaceSnapshot.Rollback(snap);
        StatusText = ok ? $"已回滚到快照（{snap.Describe}）" : "回滚失败（快照不可用）";
        SnapshotChanged?.Invoke();
    }

    // ============ 工作区（右侧竖卡片：一个文件夹一张小卡片，可逐级展开） ============

    /// <summary>用户添加过的根文件夹清单（持久化到 JSON，重启后还在）。</summary>
    private string WorkspaceRootsFile =>
        System.IO.Path.Combine(DatabaseService.ResolvedDataDirectory, "workspace-folders.json");

    public ObservableCollection<WorkspaceFolder> WorkspaceFolders { get; } = new();

    public bool WorkspaceEmpty => WorkspaceFolders.Count == 0;

    /// <summary>启动时恢复上次添加的文件夹；不存在的目录自动跳过。
    /// v8.67：清单里每个条目是 {path, groupId}；同时兼容旧的纯字符串数组。</summary>
    public void LoadWorkspace()
    {
        WorkspaceFolders.Clear();
        try
        {
            if (System.IO.File.Exists(WorkspaceRootsFile))
            {
                var json = System.IO.File.ReadAllText(WorkspaceRootsFile);
                List<WorkspaceEntryDto> entries;
                try
                {
                    entries = System.Text.Json.JsonSerializer.Deserialize<List<WorkspaceEntryDto>>(json)
                              ?? new List<WorkspaceEntryDto>();
                }
                catch
                {
                    // 旧格式：["D:\\a", "D:\\b"]
                    entries = (System.Text.Json.JsonSerializer.Deserialize<List<string>>(json) ?? new List<string>())
                              .Select(p => new WorkspaceEntryDto { Path = p }).ToList();
                }

                foreach (var e in entries)
                    if (System.IO.Directory.Exists(e.Path))
                        WorkspaceFolders.Add(new WorkspaceFolder(e.Path, e.GroupId));
            }
        }
        catch (Exception ex) { AppLog.Error("读取工作区清单失败: " + ex.Message); }
        AppLog.Info($"工作区：{WorkspaceFolders.Count} 个文件夹");
        OnPropertyChanged(nameof(WorkspaceEmpty));
    }

    /// <summary>粗判"这是不是写代码的活"（v9.23）：决定要不要走工具循环（多一轮 = 多一次等待）。</summary>
    private static readonly string[] CodeIntentWords =
    {
        "写", "新建", "创建", "修改", "改", "加", "添加", "删除", "重构", "修复", "补",
        "函数", "方法", "类", "文件", "代码", "实现", "生成", "测试", "运行", "构建", "编译",
        "bug", "报错", "错误", "接口", "脚本", "配置",
        "build", "run", "test", "refactor", "fix", "add", "write", "create", "edit", "file", "code",
    };

    private static bool LooksLikeCodeTask(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        var t = text.ToLowerInvariant();
        foreach (var w in CodeIntentWords)
            if (t.Contains(w, StringComparison.OrdinalIgnoreCase))
                return true;
        return false;
    }

    /// <summary>
    /// 工具循环里要跑命令时的确认（v9.22）：run_command 会真的执行 PowerShell，
    /// 所以必须先让用户点一下 Yes。
    /// </summary>
    private bool ConfirmToolCommand(string command)
    {
        try
        {
            // v36.0：命令运行确认交给 React 弹层；无界面/自动模式下一律放行（由 claw 自己的权限策略把关）
            // 只读群/纯问答不放行命令
            var canRun = SelectedGroup?.IsWork == true;
            if (!canRun) return false;
            AgentTeams.Views.GlassDialog.Show("AI 想在这个工作区里运行命令：\n\n" + command, "运行命令");
            return true;
        }
        catch (Exception ex)
        {
            AppLog.Error("确认命令失败", ex);
            return false;
        }
    }

    // ==================== 工作区身份（v9.08）====================

    /// <summary>读某 AI 在某工作区的身份设定（没有则 null）。</summary>
    public WorkspaceIdentity? GetWorkspaceIdentity(string workspacePath, string agentId)
        => _db.GetWorkspaceIdentity(workspacePath, agentId);

    /// <summary>保存某 AI 在某工作区的身份 + 检索知识。</summary>
    public void SaveWorkspaceIdentity(string workspacePath, string agentId, string persona, string knowledge,
        string skills = "")
    {
        _db.UpsertWorkspaceIdentity(new WorkspaceIdentity
        {
            WorkspacePath = workspacePath,
            AgentId = agentId,
            Persona = persona?.Trim() ?? "",
            Knowledge = knowledge?.Trim() ?? "",
            Skills = skills ?? "",
            UpdatedAt = DateTime.UtcNow.ToString("O"),
        });
        AppLog.Info($"已保存工作区身份：{agentId} @ {workspacePath}（persona {persona?.Length ?? 0} 字 / knowledge {knowledge?.Length ?? 0} 字）");
    }

    // ==================== 三种聊天（v8.81）====================
    // ① 单聊（kind=direct）② 群聊（kind=group）③ **工作区群聊**（kind=work）
    // 工作区群聊 = 某个群 × 某个文件夹 的一段独立对话：消息按群 id 存，互不混淆。
    [ObservableProperty] private WorkspaceFolder? _activeWorkspace;

    public bool HasActiveWorkspace => ActiveWorkspace is not null;

    partial void OnActiveWorkspaceChanged(WorkspaceFolder? value)
        => OnPropertyChanged(nameof(HasActiveWorkspace));

    /// <summary>在某个文件夹上点「开始」：开/进它对应的工作区群聊，并切过去。</summary>
    public void OpenWorkChat(WorkspaceFolder folder)
    {
        // 用文件夹指定的群；没指定就用当前选中的群（得是多人群）
        var src = Groups.FirstOrDefault(g => g.Id == folder.GroupId)
                  ?? (SelectedGroup is { IsDirect: false, IsWork: false } ? SelectedGroup : null)
                  ?? Groups.FirstOrDefault(g => !g.IsDirect && !g.IsWork);

        var existing = Groups.FirstOrDefault(g => g.IsWork
                       && string.Equals(g.WorkspacePath, folder.Path, StringComparison.OrdinalIgnoreCase));
        if (existing is not null && src is not null)
        {
            existing.WorkspaceGroupId = src.Id;   // 允许换群
            // v16.2：**成员也跟着源群走**。之前这里只换 GroupId，AgentIds 还是创建那一刻的快照，
            // 源群后加了第 3 个 AI，工作区聊天里仍然是 2 个（不是硬编码，是没同步）。
            CopyMembersFrom(src, existing);
            _db.UpsertGroup(existing);
            SelectedGroup = existing;
        }
        else
        {
            var g = new Group
            {
                Name = src is null ? folder.Name : $"{src.Name} · {folder.Name}",
                Kind = "work",
                WorkspacePath = folder.Path,
                WorkspaceGroupId = src?.Id ?? "",
                Description = $"工作区：{folder.Path}",
                Mode = src?.Mode ?? GroupMode.Parallel,
                GroupSystemPrompt = src?.GroupSystemPrompt ?? "",
                HostAgentId = src?.HostAgentId,
            };
            if (src is not null) foreach (var id in src.AgentIds) g.AgentIds.Add(id);
            Groups.Add(g);
            _db.UpsertGroup(g);
            SelectedGroup = g;
        }

        ActiveWorkspace = folder;
        AppLog.Info($"工作区群聊：{folder.Name}（源群 {src?.Name ?? "无"}）");
    }

    /// <summary>v16.2：把源群的成员与协作模式拷到工作区群（工作区群不维护自己的成员表）。</summary>
    private static void CopyMembersFrom(Group src, Group work)
    {
        work.AgentIds.Clear();
        foreach (var id in src.AgentIds) work.AgentIds.Add(id);
        work.Mode = src.Mode;
        work.HostAgentId = src.HostAgentId;
        work.GroupSystemPrompt = src.GroupSystemPrompt;
    }

    /// <summary>v16.2：源群的成员/模式变了，把所有指向它的工作区群一起更新（并刷新当前卡片）。</summary>
    private void SyncWorkGroupsFromSource(Group src)
    {
        if (src is null || src.IsWork || src.IsDirect) return;
        var targets = Groups
            .Where(g => g.IsWork && string.Equals(g.WorkspaceGroupId, src.Id, StringComparison.OrdinalIgnoreCase))
            .ToList();
        if (targets.Count == 0) return;

        foreach (var work in targets)
        {
            CopyMembersFrom(src, work);
            try { _db.UpsertGroup(work); } catch (Exception ex) { AppLog.Error("工作区群同步失败", ex); }
            if (SelectedGroup?.Id == work.Id)
            {
                SyncAgentCards(force: true);
                AppLog.Info($"工作区群已同步：{work.Name} → {work.AgentIds.Count} 名成员");
            }
        }
    }

    /// <summary>退出工作窗口：回到它的来源群。</summary>
    public void ExitWork()
    {
        var cur = SelectedGroup;
        ActiveWorkspace = null;
        if (cur is not { IsWork: true }) return;

        var back = Groups.FirstOrDefault(g => g.Id == cur.WorkspaceGroupId)
                   ?? Groups.FirstOrDefault(g => !g.IsDirect && !g.IsWork);
        if (back is not null) SelectedGroup = back;
        AppLog.Info($"退出工作区群聊：{cur.Name}");
    }

    /// <summary>给工作区里的某个文件夹指定"在这里工作的群"（null = 取消指定），并持久化。</summary>
    public void AssignWorkspaceGroup(WorkspaceFolder folder, string? groupId)
    {
        folder.SetGroup(groupId);
        SaveWorkspace();
        AppLog.Info($"工作区：{folder.Name} → 群 {(groupId ?? "(未指定)")}");
    }

    /// <summary>加入若干根文件夹（去重、持久化）。</summary>
    public int AddWorkspaceFolders(IEnumerable<string> dirs)
    {
        var n = 0;
        foreach (var d in dirs)
        {
            if (string.IsNullOrWhiteSpace(d) || !System.IO.Directory.Exists(d)) continue;
            if (WorkspaceFolders.Any(x => string.Equals(x.Path, d, StringComparison.OrdinalIgnoreCase))) continue;
            WorkspaceFolders.Add(new WorkspaceFolder(d));
            n++;
        }
        if (n > 0) SaveWorkspace();
        OnPropertyChanged(nameof(WorkspaceEmpty));
        return n;
    }

    /// <summary>从工作区移除一张文件夹卡片。</summary>
    public void RemoveWorkspaceFolder(WorkspaceFolder f)
    {
        WorkspaceFolders.Remove(f);
        SaveWorkspace();
        OnPropertyChanged(nameof(WorkspaceEmpty));
    }

    private void SaveWorkspace()
    {
        try
        {
            System.IO.File.WriteAllText(WorkspaceRootsFile,
                System.Text.Json.JsonSerializer.Serialize(
                    WorkspaceFolders.Select(x => new WorkspaceEntryDto { Path = x.Path, GroupId = x.GroupId }).ToList(),
                    new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
        }
        catch (Exception ex) { AppLog.Error("保存工作区清单失败: " + ex.Message); }
    }

﻿

    /// <summary>左侧群列表只显示真正的群；单聊会话（kind=direct）不在里面出现。</summary>
    public IEnumerable<Group> ChatGroups => Groups.Where(g => !g.IsDirect && !g.IsWork);

    public int GroupPageCount
        => Math.Max(1, (int)Math.Ceiling(ChatGroups.Count() / (double)GroupsPerPage));

    /// <summary>与某个成员单聊：没有会话就新建一个（复用群的全部机制），然后选中它。</summary>
    public Group OpenDirectChat(Agent agent)
    {
        var g = Groups.FirstOrDefault(x => x.IsDirect && x.AgentIds.Contains(agent.Id));
        if (g is null)
        {
            g = new Group
            {
                Name = agent.Name,                       // 顶部卡片直接显示这位成员的名字
                Kind = "direct",
                AgentIds = new List<string> { agent.Id },
            };
            Groups.Add(g);
            _db.UpsertGroup(g);
        }
        SelectedGroup = g;                               // 顶部"长条卡片"随 SelectedGroup 变化
        ViewMode = "chat";
        RefreshGroupPage();
        return g;
    }

    public bool CanGoPrevGroupPage => GroupPage > 0;
    public bool CanGoNextGroupPage => GroupPage < GroupPageCount - 1;
    public string GroupPageText => $"第 {GroupPage + 1} / {GroupPageCount} 页";

    partial void OnGroupPageChanged(int value) => RefreshGroupPage();

    /// <summary>按当前页重建列表，并通知分页控件相关的派生属性。</summary>
    public void RefreshGroupPage()
    {
        if (GroupPage >= GroupPageCount) GroupPage = GroupPageCount - 1;
        if (GroupPage < 0) GroupPage = 0;

        // v9.56：取消分页 —— 一次列出全部群聊，由列表自己滚动
        GroupPage = 0;
        GroupsView.Clear();
        foreach (var g in ChatGroups) GroupsView.Add(g);

        OnPropertyChanged(nameof(GroupPageCount));
        OnPropertyChanged(nameof(CanGoPrevGroupPage));
        OnPropertyChanged(nameof(CanGoNextGroupPage));
        OnPropertyChanged(nameof(GroupPageText));
        SyncAgentCards();   // v9.82：改完成员/角色后卡片跟着刷新
    }

    public void PrevGroupPage()
    {
        if (CanGoPrevGroupPage) GroupPage--;
    }

    public void NextGroupPage()
    {
        if (CanGoNextGroupPage) GroupPage++;
    }

    // ============ 选区 ============
    [ObservableProperty] private Group? _selectedGroup;
    [ObservableProperty] private string _draftText = "";
    [ObservableProperty] private bool _isBusy;

    /// <summary>发送按钮的文字（v8.59）：生成中是"停止"，其余时候是"发送"。
    /// 取消按钮已去掉 —— 同一个按钮兼任发送 / 停止，点它=中止全部正在生成的回复。</summary>
    public string SendButtonText => IsBusy ? "停止" : "发送";
    [ObservableProperty] private string _statusText = "就绪";
    [ObservableProperty] private string _searchText = "";

    // ============ 前台导航 ============
    /// <summary>当前主视图："chat" / "groups" / "agents"。</summary>
    [ObservableProperty] private string _viewMode = "chat";

    /// <summary>标题栏信息条是否展开。</summary>
    [ObservableProperty] private bool _infoBarOpen = true;

    public bool IsChatView => ViewMode == "chat";
    public bool IsGroupsView => ViewMode == "groups";
    public bool IsAgentsView => ViewMode == "agents";
    public bool IsListView => ViewMode is "groups" or "agents";
    public string ViewTitle => ViewMode switch
    {
        "groups" => "群组",
        "agents" => "AI 成员",
        _ => "对话",
    };

    partial void OnViewModeChanged(string value)
    {
        OnPropertyChanged(nameof(IsChatView));
        OnPropertyChanged(nameof(IsGroupsView));
        OnPropertyChanged(nameof(IsAgentsView));
        OnPropertyChanged(nameof(IsListView));
        OnPropertyChanged(nameof(ViewTitle));
    }

    partial void OnSelectedGroupChanged(Group? value)
    {
        Messages.Clear();
        if (value is null) return;
        foreach (var m in _db.ListMessages(value.Id))
        {
            // 挂上 Agent 对象，消息头像才能跟着 Agent.AvatarImage 实时刷新
            m.Agent = string.IsNullOrEmpty(m.AgentId) ? null : Agents.FirstOrDefault(a => a.Id == m.AgentId);
            Messages.Add(m);
        }
        StatusText = $"群「{value.Name}」 · {value.AgentIds.Count} 名 AI";
        RefreshLastUserMessage();
        SyncAgentCards();   // v9.82：切群/进工作区时重建 AI 卡片（v9.71 漏了这句，卡片区一直是空的）
    }

    /// <summary>从消息表里取最后一条用户发言。</summary>
    public void RefreshLastUserMessage()
    {
        var g = SelectedGroup;
        if (g is null) { LastUserMessage = ""; return; }
        LastUserMessage = Messages.LastOrDefault(m => m.Role == MessageRole.User && !string.IsNullOrWhiteSpace(m.Content))?.Content ?? "";
    }

    partial void OnIsBusyChanged(bool value)
    {
        SendCommand.NotifyCanExecuteChanged();
        OnPropertyChanged(nameof(SendButtonText));   // 发送 / 停止 文字跟着切换
    }

    partial void OnSearchTextChanged(string value) => OnPropertyChanged(nameof(MessagesView));

    private bool FilterMessage(ChatMessage m)
    {
        return string.IsNullOrWhiteSpace(SearchText)
            || m.Content.Contains(SearchText.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    // ============ 加载 ============
    private void ReloadAll()
    {
        Agents.Clear();
        foreach (var a in _db.ListAgents()) Agents.Add(a);
        Groups.Clear();
        foreach (var g in _db.ListGroups()) Groups.Add(g);
    }

    // ============ Agent 编辑 ============
    [RelayCommand]
    public void SaveAgent(Agent agent)
    {
        if (string.IsNullOrWhiteSpace(agent.Name)) agent.Name = "(未命名 Agent)";
        if (string.IsNullOrWhiteSpace(agent.BaseUrl)) agent.BaseUrl = "https://api.openai.com/v1";
        _db.UpsertAgent(agent);

        if (!Agents.Any(a => a.Id == agent.Id))
            Agents.Add(agent);
        StatusText = $"已保存 Agent：{agent.Name}";
    }

    [RelayCommand]
    public void DeleteAgent(Agent agent)
    {
        _db.DeleteAgent(agent.Id);
        Agents.Remove(agent);
        // 同步从所有群中移除
        foreach (var g in Groups)
        {
            if (g.AgentIds.Remove(agent.Id))
            {
                g.MutedAgentIds.Remove(agent.Id);
                if (g.HostAgentId == agent.Id) g.HostAgentId = null;
                _db.UpsertGroup(g);
            }
        }
        StatusText = $"已删除 Agent：{agent.Name}";
    }

    // ============ Group 编辑 ============
    [RelayCommand]
    public void SaveGroup(Group group)
    {
        if (string.IsNullOrWhiteSpace(group.Name)) group.Name = "(未命名群)";
        _db.UpsertGroup(group);
        var wasSelected = SelectedGroup?.Id == group.Id;
        var existing = Groups.FirstOrDefault(g => g.Id == group.Id);
        if (existing is null)
        {
            Groups.Add(group);
            // 新建的群直接选中，用户立刻在右侧看到它。
            // （此前这里不选中，新建后"当前群"仍是原来那个 —— 会让后续操作作用在错误的群上。）
            SelectedGroup = group;
        }
        else
        {
            Groups[Groups.IndexOf(existing)] = group;
            // 替换集合元素会丢失 ListBox 选区，重新挂上
            if (wasSelected) SelectedGroup = group;
        }
        SelectedGroup ??= group;
        SyncWorkGroupsFromSource(group);   // v16.2：群成员改了，工作区聊天跟着变
        StatusText = $"已保存群：{group.Name}";
    }

    [RelayCommand]
    public void DeleteGroup(Group group)
    {
        // 正在给这个群生成回复时先取消
        if (IsBusy && SelectedGroup?.Id == group.Id)
            _sendCts?.Cancel();
        _db.DeleteGroup(group.Id);
        Groups.Remove(group);
        if (SelectedGroup == group)
            SelectedGroup = Groups.FirstOrDefault();
        StatusText = $"已删除群：{group.Name}";
    }

    // ============ 发送消息 ============
    [RelayCommand(CanExecute = nameof(CanSend))]
    public async Task SendAsync()
    {
        var group = SelectedGroup;
        if (group is null || string.IsNullOrWhiteSpace(DraftText) || IsBusy) return;

        var groupAgents = Agents.Where(a => group.AgentIds.Contains(a.Id)).ToList();
        if (groupAgents.Count == 0)
        {
            StatusText = "当前群里没有 Agent。请先在「群设置」里把 AI 拉进群。";
            return;
        }

        var userText = DraftText.Trim();
        DraftText = "";

        // @ 定向提问 / 静音过滤
        var targets = ResolveTargets(userText, groupAgents, group);
        if (targets.Count == 0)
        {
            StatusText = "群里的 AI 都被静音了（或 @ 的名字没有匹配）。";
            return;
        }

        // 1. 用户消息入库并显示（附带图片附件）
        var userMsg = new ChatMessage
        {
            GroupId = group.Id,
            Role = MessageRole.User,
            Content = userText,
            Images = DraftImages.ToList(),
        };
        DraftImages.Clear();
        _db.InsertMessage(userMsg);
        Messages.Add(userMsg);
        LastUserMessage = userMsg.Content;   // v9.93：卡片区上方显示你刚说的话

        // v9.70：用户说「kimi 负责前端，deepseek 负责后端」→ 记进群分工，之后每轮注入
        try { CaptureRolesFromUser(group, groupAgents, userText); }
        catch (Exception ex) { AppLog.Error("分工解析失败", ex); }

        // 2. 基础历史快照（含本次用户消息；此刻没有并发写，遍历安全）
        var baseHistory = BuildHistory(group, Messages);

        // v9.58：注入长期记忆（用户/项目此前说过的事实，AI 会优先遵守）
        try
        {
            var mems = _memory.Recall(userText, group.Id, topK: 3);
            if (mems.Count > 0)
            {
                baseHistory.Insert(0, new ChatTurn("system",
                    "【长期记忆：关于用户 / 这个项目的既有事实（优先遵守，与事实冲突时以事实为准）】\n"
                    + string.Join("\n", mems.Select(m => "- " + m))));
            }
        }
        catch (Exception ex)
        {
            AppLog.Error("记忆注入失败", ex);
        }

        // v9.59：技能渐进披露（仅工作区群聊）—— 清单总是给，命中的技能给正文
        var isWorkChat = group.IsWork
                         && !string.IsNullOrWhiteSpace(group.WorkspacePath)
                         && System.IO.Directory.Exists(group.WorkspacePath);
        if (isWorkChat)
        {
            try
            {
                var skills = Services.SkillCatalog.Load(group.WorkspacePath);
                if (skills.Count > 0)
                {
                    var listText = string.Join("\n", skills.Select(s => $"- {s.Name}：{s.Description}"));
                    var hits = Services.SkillCatalog.Match(skills, userText);
                    var sb = new StringBuilder("【可用技能（需要时按说明使用，不要无脑调用）】\n" + listText);
                    if (hits.Count > 0)
                    {
                        sb.Append("\n\n【本次任务命中的技能详情（严格遵守里面的步骤）】");
                        foreach (var h in hits)
                            sb.Append("\n\n## " + h.Name + "\n" + h.Body);
                    }
                    baseHistory.Insert(0, new ChatTurn("system", sb.ToString()));
                }
            }
            catch (Exception ex)
            {
                AppLog.Error("技能注入失败", ex);
            }
        }

        IsBusy = true;
        _sendCts = new CancellationTokenSource();
        var ct = _sendCts.Token;

        var finalStatus = "就绪";
        try
        {
            switch (group.Mode)
            {
                case GroupMode.Sequential:
                    await RunSequential(group, targets, baseHistory, ct);
                    break;
                case GroupMode.Host:
                    await RunHost(group, targets, baseHistory, ct);
                    break;
                case GroupMode.Team:
                    await RunTeam(group, targets, baseHistory, ct);
                    break;
                default:
                    await RunParallel(group, targets, baseHistory, ct);
                    break;
            }
        }
        catch (OperationCanceledException)
        {
            finalStatus = "已取消生成";
        }
        catch (Exception ex)
        {
            finalStatus = "出错：" + ex.Message;
        }
        finally
        {
            IsBusy = false;
            _sendCts.Dispose();
            _sendCts = null;
            StatusText = finalStatus;

            // v9.58：后台从这轮对话里抽记忆（失败静默，不挡 UI）
            try
            {
                var recent = baseHistory.Where(t => t.Role is "user" or "assistant").TakeLast(8).ToList();
                var extractor = groupAgents.FirstOrDefault();
                if (extractor is not null && recent.Count > 0)
                    _ = Task.Run(() => _memory.ExtractAsync(extractor, recent, group.Id));
            }
            catch (Exception ex)
            {
                AppLog.Error("记忆抽取调度失败", ex);
            }
        }
    }

    private bool CanSend() => !IsBusy && SelectedGroup is not null;

    /// <summary>
    /// 群内显示名：优先用群设置里给该成员设的**昵称**，其次用 Agent 自己的名字。
    /// 昵称会用于：身份注入（"我是谁"）、@ 点名匹配、消息署名。
    /// </summary>
    private static string DisplayName(Group group, Agent agent)
        => group.Nicknames.TryGetValue(agent.Id, out var n) && !string.IsNullOrWhiteSpace(n)
            ? n.Trim()
            : agent.Name;

    /// <summary>v9.70：从用户消息里识别「X 负责 Y」/「X 来做 Y」，记录成员分工。</summary>
    private void CaptureRolesFromUser(Group group, List<Agent> agents, string text)
    {
        if (string.IsNullOrWhiteSpace(text) || agents.Count == 0) return;
        var changed = false;

        foreach (Match m in Regex.Matches(text, @"([^\s，,。；;：:@]{1,16}?)\s*(?:负责|来做|做|管|搞定|处理)\s*([^，,。；;\n]{1,40})"))
        {
            var who = m.Groups[1].Value.Trim();
            var what = m.Groups[2].Value.Trim();
            if (who.Length == 0 || what.Length == 0) continue;
            if (who is "我" or "我们" or "大家" or "谁" or "你" or "你们") continue;

            var hit = agents.FirstOrDefault(a =>
                Aliases(group, a).Any(al => string.Equals(al, who, StringComparison.OrdinalIgnoreCase)
                                            || who.EndsWith(al, StringComparison.OrdinalIgnoreCase)));
            if (hit is null) continue;

            var role = what.Trim().TrimEnd('。', '，', ',', '.');
            if (role.Length < 2 || role.Length > 60) continue;
            if (group.Roles.TryGetValue(hit.Id, out var old) && old == role) continue;

            group.Roles[hit.Id] = role;
            changed = true;
            AppLog.Info($"分工记录：{DisplayName(group, hit)} → {role}");
        }

        if (!changed) return;
        try { _db.UpsertGroup(group); } catch (Exception ex) { AppLog.Error("分工保存失败", ex); }
        try { RefreshGroupPage(); } catch { }
    }

    /// <summary>该成员在群里可以被叫到的所有称呼（昵称 + 本名）。</summary>
    private static List<string> Aliases(Group group, Agent agent)
    {
        var list = new List<string>();
        if (group.Nicknames.TryGetValue(agent.Id, out var n) && !string.IsNullOrWhiteSpace(n))
            list.Add(n.Trim());
        if (!string.IsNullOrWhiteSpace(agent.Name) && !list.Contains(agent.Name.Trim(), StringComparer.OrdinalIgnoreCase))
            list.Add(agent.Name.Trim());
        return list;
    }

    /// <summary>
    /// 解析 @ 定向提问：消息中含 @名字 时只让被点名的 AI 回答；
    /// @所有人/@all 或没有 @ 时按「未静音成员」广播。
    /// </summary>
    private static List<Agent> ResolveTargets(string text, List<Agent> groupAgents, Group group)
    {
        var nonMuted = groupAgents.Where(a => !group.MutedAgentIds.Contains(a.Id)).ToList();

        // ① 显式 @ 点名：优先级最高
        var tokens = Regex.Matches(text, @"@([^\s@，。,.!?！？、]+)")
            .Select(m => m.Groups[1].Value.Trim())
            .Where(t => t.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (tokens.Any(t => t is "所有人" or "all" or "全部"))
            return nonMuted;

        if (tokens.Count > 0)
        {
            var mentioned = nonMuted
                .Where(a => Aliases(group, a).Any(al =>
                    tokens.Any(t => string.Equals(t, al, StringComparison.OrdinalIgnoreCase))))
                .ToList();
            return mentioned.Count > 0 ? mentioned : nonMuted;
        }

        // ② 没有 @ 时：正文里直接出现某个成员的名字，同样视为点名
        //    （"kimi 你好" / "我叫 kimi" 都只让 kimi 回答，其它成员保持安静）。
        //    名字长度需 >= 2，避免单字名字在正文里误命中。
        var named = nonMuted
            .Where(a => Aliases(group, a).Any(al =>
                al.Length >= 2 && text.Contains(al, StringComparison.OrdinalIgnoreCase)))
            .ToList();
        return named.Count > 0 ? named : nonMuted;
    }

    // ============ 三种协作模式 ============
    private async Task RunParallel(Group group, List<Agent> agents, List<ChatTurn> baseHistory, CancellationToken ct)
    {
        var tasks = agents
            .Select(a => Task.Run(() => StreamSingle(group, a, baseHistory, new ChatUsage(), ct), ct))
            .ToArray();
        await Task.WhenAll(tasks);
    }

    private async Task RunSequential(Group group, List<Agent> agents, List<ChatTurn> baseHistory, CancellationToken ct)
    {
        var prior = new List<string>();
        foreach (var agent in agents)
        {
            var history = new List<ChatTurn>(baseHistory);
            foreach (var p in prior)
                history.Add(new ChatTurn("assistant", p));
            history.Add(new ChatTurn("system",
                "这是串行接力模式：在你之前的 AI 已经依次发言（见上方以 [名字]: 开头的 assistant 消息）。请参考它们的观点作答，可引用或反驳。"));
            var text = await StreamSingle(group, agent, history, new ChatUsage(), ct);
            prior.Add($"[{agent.Name}]: {text}");
        }
    }

    /// <summary>
    /// v9.95 团队模式：指定一个 AI 当**团队负责人**。
    /// ① 负责人先产出「项目计划书」（目标/里程碑/任务拆解/风险/验收）；
    /// ② 其余成员按计划依次认领并执行自己的部分（能看到计划书）；
    /// ③ 负责人最后汇总进度。
    /// </summary>
    private async Task RunTeam(Group group, List<Agent> agents, List<ChatTurn> baseHistory, CancellationToken ct)
    {
        var leader = agents.FirstOrDefault(a => a.Id == group.HostAgentId);
        var members = agents.Where(a => a.Id != group.HostAgentId).ToList();

        if (leader is null || members.Count == 0)
        {
            AppLog.Info("团队模式缺少负责人/成员，降级为串行接力");
            await RunSequential(group, agents, baseHistory, ct);
            return;
        }

        var leaderName = DisplayName(group, leader);

        StatusText = $"团队模式：{leaderName} 正在制定项目计划…";
        var planHistory = new List<ChatTurn>(baseHistory)
        {
            new("system",
                "【团队模式 · 你是团队负责人】现在是项目启动阶段，请先产出**项目计划书**，包含：\n" +
                "1) 目标与范围（做什么、不做什么）；\n" +
                "2) 阶段划分与里程碑（含顺序和依赖）；\n" +
                "3) 任务拆解：每个任务写明「建议谁做」，成员用群内昵称点名；\n" +
                "4) 风险与需要的决策；\n" +
                "5) 验收标准。\n" +
                "只输出计划书本身，不要写实现代码。"),
        };
        var plan = await StreamSingle(group, leader, planHistory, new ChatUsage(), ct);
        if (string.IsNullOrWhiteSpace(plan))
        {
            AppLog.Info("团队模式：负责人没产出计划，结束本轮");
            return;
        }

        // v9.96：成员**同时执行**（并行），每个人都能看到同一份计划书
        StatusText = $"团队模式：{members.Count} 名成员正在按计划同时执行…";
        var replies = new string[members.Count];
        await Task.WhenAll(members.Select((m, i) => Task.Run(async () =>
        {
            if (ct.IsCancellationRequested) return;

            var mName = DisplayName(group, m);
            var role = group.Roles.TryGetValue(m.Id, out var r) ? r : "";

            var h = new List<ChatTurn>(baseHistory)
            {
                new("assistant", $"【{leaderName}（团队负责人）的项目计划书】\n{plan}"),
                new("system",
                    $"你是团队成员「{mName}」{(string.IsNullOrWhiteSpace(role) ? "" : $"，角色：{role}")}。\n" +
                    "上面是负责人的项目计划书。团队其他成员**正在和你同时开工**，各自做各自那部分，不要越界。请：\n" +
                    "1) 一句话确认你负责哪部分（按计划书分工；没点名你就挑与角色最相关的）；\n" +
                    "2) 直接产出你这部分的成果 —— 具体文件路径、关键代码/配置、执行步骤；\n" +
                    "3) 不要重复计划书内容，不要做别人的任务。"),
            };
            var text = await StreamSingle(group, m, h, new ChatUsage(), ct);
            replies[i] = string.IsNullOrWhiteSpace(text) ? null : $"[{mName}]: {text}";
        }, ct)).ToArray());

        if (!ct.IsCancellationRequested)
        {
            StatusText = $"团队模式：{leaderName} 正在汇总进度…";
            var wrap = new List<ChatTurn>(baseHistory)
            {
                new("assistant", $"【{leaderName}（团队负责人）的项目计划书】\n{plan}"),
            };
            foreach (var r in replies.Where(x => !string.IsNullOrEmpty(x)))
                wrap.Add(new ChatTurn("assistant", r!));
            wrap.Add(new ChatTurn("system",
                "各成员已并行执行完毕（上面是他们的产出）。请用简短清单汇总：\n" +
                "1) 已完成；2) 未完成/待确认；3) 下一步。控制在 15 行以内。"));
            await StreamSingle(group, leader, wrap, new ChatUsage(), ct);
        }
    }

    private async Task RunHost(Group group, List<Agent> agents, List<ChatTurn> baseHistory, CancellationToken ct)
    {
        var host = agents.FirstOrDefault(a => a.Id == group.HostAgentId);
        var members = agents.Where(a => a.Id != group.HostAgentId).ToList();
        if (host is null || members.Count == 0)
        {
            // 主持人未配置或群里只剩主持人 → 降级为并行
            await RunParallel(group, agents, baseHistory, ct);
            return;
        }

        // v21.6：**总负责人先按身份卡分派任务**，再让成员带着各自任务作答。
        var assignments = new Dictionary<string, string>();
        try
        {
            var planHistory = new List<ChatTurn>(baseHistory);
            planHistory.Add(new ChatTurn("system",
                "你是这个团队的总负责人。请根据每位成员的身份卡，把用户这件事拆成具体任务。\n"
                + "只输出任务分配，每位成员一行，格式严格如下（不要解释、不要客套）：\n"
                + "@成员名: 任务内容\n"
                + "可分配的成员：" + string.Join("、", members.Select(m => DisplayName(group, m)))));
            var plan = await StreamSingle(group, host, planHistory, new ChatUsage(), ct);
            assignments = ParseAssignments(plan, members, group);
            AppLog.Info($"[TEAM] 总负责人 {host.Name} 分派了 {assignments.Count} 项任务");
        }
        catch (Exception ex) { AppLog.Error("[TEAM] 分派失败（改为直接并行）", ex); }

        // 成员并行作答（有分工就带上分工）
        var replies = new string[members.Count];
        await Task.WhenAll(members.Select((m, i) => Task.Run(async () =>
        {
            var h = new List<ChatTurn>(baseHistory);
            if (assignments.TryGetValue(m.Id, out var task) && !string.IsNullOrWhiteSpace(task))
                h.Add(new ChatTurn("system",
                    $"【总负责人给你分配的任务】\n{task}\n"
                    + "请严格按你的身份卡完成这部分，不要越界做别人的任务；完成后简述你做了什么。"));
            else
                h.Add(new ChatTurn("system",
                    "【团队协作】总负责人没有单独给你派活，请按你的身份卡判断自己能贡献什么，简短补充。"));

            var text = await StreamSingle(group, m, h, new ChatUsage(), ct);
            replies[i] = $"[{m.Name}]: {text}";
        }, ct)).ToArray());

        // 主持人汇总
        var hostHistory = new List<ChatTurn>(baseHistory);
        foreach (var r in replies.Where(x => !string.IsNullOrEmpty(x)))
            hostHistory.Add(new ChatTurn("assistant", r));
        hostHistory.Add(new ChatTurn("system",
            "你是本群主持人。上面是其他 AI 的发言。请综合各方观点给出结构化总结：核心结论、共识、分歧点，必要时给出建议。"));
        await StreamSingle(group, host, hostHistory, new ChatUsage(), ct);
    }

    private static readonly System.Text.RegularExpressions.Regex AssignRx = new(
        @"@\s*([^\s:：@]+)\s*[:：]\s*(.+)",
        System.Text.RegularExpressions.RegexOptions.Compiled);

    /// <summary>
    /// v21.6：解析总负责人的分工（每行 "@成员名: 任务"）。
    /// 名字按"群内昵称"匹配；解析不到任何一行就返回空表（调用方会退回直接并行）。
    /// </summary>
    public static Dictionary<string, string> ParseAssignments(string plan, List<Agent> members, Group group)
    {
        var map = new Dictionary<string, string>();
        if (string.IsNullOrWhiteSpace(plan)) return map;

        foreach (var raw in plan.Replace("\r\n", "\n").Split('\n'))
        {
            var m = AssignRx.Match(raw.Trim());
            if (!m.Success) continue;
            var who = m.Groups[1].Value.Trim();
            var what = m.Groups[2].Value.Trim();
            if (what.Length == 0) continue;

            var target = members.FirstOrDefault(x =>
                string.Equals(DisplayName(group, x), who, StringComparison.OrdinalIgnoreCase)
                || string.Equals(x.Name, who, StringComparison.OrdinalIgnoreCase));
            if (target is null) continue;

            map[target.Id] = map.TryGetValue(target.Id, out var prev) && prev.Length > 0
                ? prev + "\n" + what
                : what;
        }
        return map;
    }

    /// <summary>
    /// 单个 Agent 流式回复。返回最终文本（失败/取消返回空串）。
    /// </summary>
    private async Task<string> StreamSingle(Group group, Agent agent, List<ChatTurn> history, ChatUsage usage, CancellationToken ct)
    {
        // 身份提示用**群内昵称**（群设置里可改），所以每个群可以给同一个 Agent 起不同名字。
        var displayName = DisplayName(group, agent);

        var agentHistory = new List<ChatTurn>(history.Count + 3);

        // v21.4（P3）：身份卡知识库检索（RAG）—— 命中就把资料作为 system 依据注入。
        // 只影响这一个成员这一次回答，不跨会话、不写回数据库。
        try
        {
            var lastUser = _db.ListMessages(group.Id)
                .LastOrDefault(m => m.Role == MessageRole.User)?.Content ?? "";
            if (!string.IsNullOrWhiteSpace(lastUser))
            {
                var refText = await BuildMemberReferenceAsync(group, agent, lastUser, ct);
                if (!string.IsNullOrWhiteSpace(refText))
                {
                    agentHistory.Add(new ChatTurn("system", "【身份卡知识库检索结果】\n" + refText));
                    AppLog.Info($"[RAG] 为 {agent.Name} 注入了知识库资料（{refText.Length} 字符）");
                }
            }
        }
        catch (Exception ex) { AppLog.Error("[RAG] 注入失败", ex); }

        // v9.08：工作区群聊里，该 AI 设过"身份"的话，把身份 + 检索到的知识作为**最高优先级指令**注入。
        // 相当于 langchain 的 "persona system prompt + RAG context"：AI 必须完全按这个身份生成内容。
        if (group.IsWork && !string.IsNullOrWhiteSpace(group.WorkspacePath))
        {
            var identity = _db.GetWorkspaceIdentity(group.WorkspacePath, agent.Id);
            if (identity is not null)
            {
                if (identity.HasPersona)
                    agentHistory.Add(new ChatTurn("system",
                        $"【你在工作区「{group.WorkspaceName}」里的身份设定 —— 必须严格遵守】\n{identity.Persona}\n"
                        + "你要完全以这个身份自居：用它的视角、专业背景、语气和立场来回答；"
                        + "任何问题都从这个身份出发，不要跳出身份、不要声明自己是个通用助手。"));
                if (identity.HasKnowledge)
                    agentHistory.Add(new ChatTurn("system",
                        $"【已联网检索到的相关知识库（优先依据这些知识回答）】\n{identity.Knowledge}\n"
                        + "回答时优先使用以上知识；知识里没有覆盖到的，再用你的通识补充，并在必要时说明。"));

                // v9.13：允许它调用的 A2A 技能（skills）
                if (identity.HasSkills)
                {
                    var skills = identity.ParseSkills();
                    if (skills.Count > 0)
                    {
                        var skillText = new StringBuilder();
                        skillText.AppendLine("【你可以调用的技能（skills）—— 需要时请主动使用】");
                        foreach (var s in skills.Take(12))
                            skillText.AppendLine($"- {s.Name}：{s.Description}");
                        skillText.AppendLine("做任务时如果某个技能正好适用，就按该技能的要求执行，并说明你用的是哪个技能。");
                        agentHistory.Add(new ChatTurn("system", skillText.ToString()));
                    }
                }
            }

            // v9.22/9.25：工作方式 —— 像工程师那样直接交付到文件里，不要"聊着给代码"
            agentHistory.Add(new ChatTurn("system",
                "【工作方式 —— 直接交付，不要聊天式给代码】\n"
                + "用户给的是任务，不是闲聊。请像资深工程师那样自己判断、自己动手：\n"
                + "1. 直接开始做：用 write_file 把文件写进工作区（一条回复里可以连续发起多个 write_file，一次把项目文件都建好）；\n"
                + "2. **不要征求确认**、不要问\"要不要我帮你写\"、不要先贴一段代码再问是否继续；能自己定的技术选型就自己定；\n"
                + "3. 改已有文件用 edit_file（精确替换），不要整文件重写；不确定内容时才 read_file，别反复读；\n"
                + "4. 项目要**可运行**：该有的配置、依赖、入口、README 一并写好；\n"
                + "5. 除非用户明确要求，不要 run_command（构建/运行很慢）；\n"
                + "6. **正文里不要粘贴代码**：最后用 3~6 行说明「项目结构 / 怎么运行 / 下一步建议」即可。"));

            // v9.20：要求模型把代码"写进工作区文件"（file 块协议），并给它工作区目录快照
            agentHistory.Add(new ChatTurn("system", WorkspaceWriter.BuildProtocol(group.WorkspacePath)));
            var dirContext = WorkspaceWriter.BuildDirectoryContext(group.WorkspacePath);
            if (!string.IsNullOrWhiteSpace(dirContext))
                agentHistory.Add(new ChatTurn("system", dirContext));
        }

        // v9.70：角色分工（每轮都注入 —— AI 很容易忘记自己负责什么，甚至抢别人的活）
        try
        {
            if (group.Roles.Count > 0)
            {
                var roleSb = new System.Text.StringBuilder();
                if (group.Roles.TryGetValue(agent.Id, out var ownRole) && ownRole.Length > 0)
                    roleSb.AppendLine($"【你在本群的角色 —— 必须遵守，不要改口】{ownRole}。"
                                + "只做这个方向的事，属于队友的部分不要抢；被问到范围外的问题，就说「这块由队友负责」。");
                var peers = Agents
                    .Where(a => group.AgentIds.Contains(a.Id) && a.Id != agent.Id && group.Roles.ContainsKey(a.Id))
                    .Select(a => $"· {DisplayName(group, a)} 负责 {group.Roles[a.Id]}")
                    .ToList();
                if (peers.Count > 0)
                {
                    roleSb.AppendLine("【队友分工（别重复做，也别替他们做）】");
                    foreach (var line in peers) roleSb.AppendLine(line);
                }
                agentHistory.Add(new ChatTurn("system", roleSb.ToString().TrimEnd()));
            }
        }
        catch (Exception ex) { AppLog.Error("角色注入失败", ex); }

        agentHistory.Add(new("system", $"你在群「{group.Name}」里的名字是「{displayName}」，你是这个群里的 AI 成员之一。"
                          + $"请始终以「{displayName}」的身份回答，不要否认或猜测自己的名字，也不要扮演其它成员。"));
        agentHistory.AddRange(history);
        history = agentHistory;

        // v9.71：卡片模式下这张卡就是它这次的输出面板
        var card = AgentCards.FirstOrDefault(x => x.AgentId == agent.Id);
        if (card is not null)
        {
            card.Reset();
            card.IsBusy = true;
            card.Status = "分析中…";
        }

        // 占位 assistant 气泡（流式期间先显示 "…" 与“正在输入”动画）
        var placeholder = new ChatMessage
        {
            GroupId = group.Id,
            Role = MessageRole.Assistant,
            AgentId = agent.Id,
            AgentName = DisplayName(group, agent),
            Agent = agent,
            Content = "…",
            IsStreaming = true,
        };
        await UiAsync(() =>
        {
            if (SelectedGroup?.Id == group.Id)
                Messages.Add(placeholder);
        });

        var sb = new StringBuilder();
        var firstToken = true;

        // v9.22：工作区群聊 + 非 A2A 成员 → 走 **工具循环**（read/write/edit/list/grep/run_command），
        // 这才是"真的在写代码"：模型自己看文件、改文件、跑构建，而不是只在聊天里贴代码。
        var lastUserText = history.LastOrDefault(x => x.Role == "user")?.Content ?? "";

        // v9.26：工作区不可写时立刻在气泡里提示（否则用户会以为"AI 写了但没落盘"）
        var workspaceWritable = true;
        if (group.IsWork && !string.IsNullOrWhiteSpace(group.WorkspacePath))
        {
            workspaceWritable = WorkspaceWriter.ProbeWritable(group.WorkspacePath!);
            if (!workspaceWritable)
            {
                AppLog.Info($"工作区不可写：{group.WorkspacePath} —— 文件不会落盘（气泡里已提示用户）");
                await UiAsync(() =>
                {
                    if (SelectedGroup?.Id == group.Id)
                        placeholder.Content = $"⚠ 工作区目录不可写：{group.WorkspacePath}\n\n（AI 仍会回答，但文件写不进去；请检查该目录权限，或用资源管理器/VS Code 确认。）";
                });
            }
        }
        // v9.30：工作区群聊**一律**走工具循环（直连模型 + 工具），不再用关键词判断。
        // 之前 "做一个商城后端" 因不含关键词而走了 A2A/文件块老路径，既慢又写不进（还撞 A2A 断流）。
        // 工作区就是让 AI 动手写文件的，纯问答模型也会在第 1 轮直接答完，没有额外代价。
        // v32.0：工具循环交给**他的引擎**（claw 自带 55 个工具 + 权限），我们自己的 ToolLoop/AgentGraph 不再参与对话
        var useToolLoop = false;

        // 工具循环里实际写过的文件（用于正文末尾回执 + 剔除聊天里的代码）
        var toolWritten = new List<string>();

        var toolSteps = 0;

        Action<string>? onTool = useToolLoop
            ? msg =>
            {
                if (msg.StartsWith("🔧 write_file ", StringComparison.Ordinal))
                {
                    var p = msg["🔧 write_file ".Length..];
                    var cut = p.IndexOf('（');
                    var rel = (cut > 0 ? p[..cut] : p).Trim();
                    toolWritten.Add(rel);
                    if (card is not null)
                    {
                        card.Files = card.Files.Length == 0 ? "📄 " + rel : card.Files + "\n📄 " + rel;
                        card.Status = "写 " + rel;
                    }
                }
                else if (msg.StartsWith("🔧 edit_file ", StringComparison.Ordinal))
                {
                    toolWritten.Add(msg["🔧 edit_file ".Length..].Trim());
                }
                else return;

                if (!msg.StartsWith("🔧", StringComparison.Ordinal)) return;

                toolSteps++;
                // 气泡保持一句"正在工作…"，细节留在日志里（用户要的是：对话简洁、文件在卡片里看）
                _ = UiAsync(() =>
                {
                    if (SelectedGroup?.Id == group.Id)
                        placeholder.Content = $"正在工作…（第 {toolSteps} 步）";
                });
            }
            : null;

        if (useToolLoop)
        {
            // 第一轮模型只回 tool_calls（没有正文），先给个进度，避免一直显示"正在输入…"
            placeholder.Content = $"正在分析工作区（{agent.Model}）…";
        }

        // v9.31：图编排 Agent（RAG 检索 → 执行 → 反思回边），阶段通过 onStage 显示在气泡里
        Action<string>? onStage = useToolLoop
            ? stage => _ = UiAsync(() =>
            {
                if (SelectedGroup?.Id == group.Id)
                    placeholder.Content = stage;
                if (card is not null) card.Status = stage;
            })
            : null;

        // v9.57：计划审批闸门；v9.65 起**默认关闭**（用户要求"直接开始"），开了才在开工前弹审批条
        Func<string, Task<bool>>? planGate = useToolLoop && ConfirmPlan
            ? plan => WaitPlanApproval(plan, group.WorkspacePath!, ct)
            : null;

        var tokenSource = useToolLoop
            ? _agentGraph.RunAsync(agent, history, group.WorkspacePath!, onStage, onTool, ConfirmToolCommand, planGate, DeepMode, DisplayName(group, agent), ct)
            : _llm.StreamChatAsync(agent, history, ct, usage);

        try
        {
            await foreach (var token in tokenSource)
            {
                sb.Append(token);
                await UiAsync(() =>
                {
                    if (SelectedGroup?.Id == group.Id)
                        placeholder.Content = sb.ToString();
                    if (card is not null)
                    {
                        card.Output = sb.ToString();
                        if (!card.IsBusy) { card.IsBusy = true; card.Status = "输出中…"; }
                    }
                });
            }

            placeholder.IsStreaming = false;
            if (card is not null)
            {
                card.IsBusy = false;
                card.Status = "完成";
            }

            // v9.20/9.24：把回复里的文件块真正写进工作区
            // （工具循环已经通过 write_file/edit_file 落过盘了，这里只处理 A2A / 纯文本协议的情况）
            var rawText = sb.ToString();
            var writtenFiles = new List<string>(toolWritten);
            var inWorkspace = group.IsWork && !string.IsNullOrWhiteSpace(group.WorkspacePath);

            if (!useToolLoop && inWorkspace && rawText.Length > 0)
            {
                try
                {
                    writtenFiles = WorkspaceWriter.ExtractAndWrite(rawText, group.WorkspacePath!);
                }
                catch (Exception ex)
                {
                    AppLog.Error("工作区写文件失败", ex);
                }
            }

            var finalText = rawText.Trim().Length == 0
                ? (toolWritten.Count > 0 ? "已把文件写进工作区。" : "（无回复内容）")
                : rawText;

            // v9.26：识别到文件块却没写成功（权限/路径）时，必须在聊天里说出来，不能假装成功
            if (!useToolLoop && inWorkspace && writtenFiles.Count == 0)
            {
                var detected = WorkspaceWriter.ExtractFiles(rawText).Count;
                if (detected > 0)
                {
                    AppLog.Error($"识别到 {detected} 个文件块，但写入工作区失败（{group.WorkspacePath}）");
                    finalText += "\n\n⚠ 识别到 " + detected +
                                 " 个文件块，但写入工作区失败（目录不可写或路径不合法），详见 logs\\app.log。";
                }
            }

            // 工作区里：聊天只留说明，大段代码一律剔除（代码已经在文件里）
            if (inWorkspace)
                finalText = WorkspaceWriter.StripCodeForDisplay(finalText, writtenFiles);

            placeholder.Content = finalText;
            placeholder.PromptTokens = usage.PromptTokens;
            placeholder.CompletionTokens = usage.CompletionTokens;
            _db.InsertMessage(placeholder);
            await UiAsync(() =>
            {
                var idx = Messages.IndexOf(placeholder);
                if (idx >= 0) Messages[idx] = placeholder;
            });
            return placeholder.Content;
        }
        catch (OperationCanceledException)
        {
            // 已生成部分内容则入库，占位气泡从界面移除
            if (sb.Length > 0)
            {
                placeholder.IsStreaming = false;
                placeholder.Content = sb.ToString();
                _db.InsertMessage(placeholder);
            }
            await UiAsync(() => Messages.Remove(placeholder));
            return "";
        }
        catch (Exception ex)
        {
            // 失败必须落日志：否则用户只看到界面上一句提示，排查时无从下手
            AppLog.Error($"Agent「{agent.Name}」调用失败（{agent.Provider} / {agent.Model} / {agent.BaseUrl}）", ex);
            // 占位气泡就地变成错误提示，不入库
            await UiAsync(() =>
            {
                var idx = Messages.IndexOf(placeholder);
                placeholder.IsStreaming = false;
                placeholder.Content = $"⚠ {agent.Name} 调用失败：{ex.Message}";
                if (idx >= 0) Messages[idx] = placeholder;
            });
            return "";
        }
    }

    // ============ 消息操作 ============
    [RelayCommand]
    public void DeleteMessage(ChatMessage m)
    {
        _db.DeleteMessage(m.Id);
        Messages.Remove(m);
        StatusText = "已删除一条消息";
    }

    /// <summary>
    /// 重新生成：用户消息 → 删除其后所有回复并重新广播；
    /// AI 消息 → 仅重跑该 Agent，历史截止到这条消息之前。
    /// </summary>
    public async Task RegenerateAsync(ChatMessage target)
    {
        if (IsBusy) return;
        var group = Groups.FirstOrDefault(g => g.Id == target.GroupId);
        if (group is null) return;

        if (target.Role == MessageRole.User)
        {
            var text = target.Content;
            var idx = Messages.IndexOf(target);
            if (idx < 0) return;
            var toRemove = Messages.Skip(idx).ToList();
            foreach (var m in toRemove)
            {
                _db.DeleteMessage(m.Id);
                Messages.Remove(m);
            }
            DraftText = text;
            await SendAsync();
            return;
        }

        var agent = Agents.FirstOrDefault(a => a.Id == target.AgentId);
        if (agent is null)
        {
            StatusText = "该回复对应的 Agent 已被删除，无法重新生成。";
            return;
        }

        // 历史截止到这条消息之前
        var dbMessages = _db.ListMessages(group.Id);
        var cutoff = dbMessages.FindIndex(m => m.Id == target.Id);
        var history = BuildHistory(group, cutoff <= 0 ? new List<ChatMessage>() : dbMessages.Take(cutoff));

        _db.DeleteMessage(target.Id);
        await UiAsync(() => Messages.Remove(target));

        IsBusy = true;
        _sendCts = new CancellationTokenSource();
        try
        {
            await StreamSingle(group, agent, history, new ChatUsage(), _sendCts.Token);
            StatusText = "已重新生成";
        }
        catch (Exception ex)
        {
            StatusText = "出错：" + ex.Message;
        }
        finally
        {
            IsBusy = false;
            _sendCts.Dispose();
            _sendCts = null;
        }
    }

    /// <summary>把当前群消息导出为 Markdown 文本。</summary>
    public string BuildGroupMarkdown(Group group)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"# {group.Name}");
        if (!string.IsNullOrWhiteSpace(group.Description))
            sb.AppendLine($"> {group.Description}");
        sb.AppendLine();
        foreach (var m in _db.ListMessages(group.Id))
        {
            var author = m.Role == MessageRole.User ? "你" : (m.AgentName ?? "AI");
            sb.AppendLine($"**{author}** （{m.CreatedAt.ToLocalTime():yyyy-MM-dd HH:mm}）");
            sb.AppendLine();
            sb.AppendLine(m.Content);
            sb.AppendLine();
        }
        return sb.ToString();
    }

    // ============ 历史构建 ============
    /// <summary>
    /// 群共享提示 + 消息流快照。Agent 各自的系统提示词由 OpenAIClient 单独注入。
    /// 历史过长时只取最近 MaxHistoryMessages 条并附说明。
    /// </summary>
    private List<ChatTurn> BuildHistory(Group group, IEnumerable<ChatMessage> source)
    {
        var history = new List<ChatTurn>();
        if (!string.IsNullOrWhiteSpace(group.GroupSystemPrompt))
            history.Add(new ChatTurn("system", $"你所在的群「{group.Name}」的共享提示：{group.GroupSystemPrompt}"));
        history.Add(new ChatTurn("system",
            "你正在一个多 AI 协作群聊中。用户可能点名某个 AI（直接叫名字或 @ 名字），此时只有被点名的 AI 会收到这条消息；如果你收到了，说明这条就是发给你的，请直接以你的身份回答。"));

        var msgs = source.Where(m => m.Role != MessageRole.System).ToList();
        var start = msgs.Count > MaxHistoryMessages ? msgs.Count - MaxHistoryMessages : 0;
        if (start > 0)
            history.Add(new ChatTurn("system", $"（历史较长，已省略较早的 {start} 条消息）"));

        foreach (var m in msgs.Skip(start))
        {
            var role = m.Role switch
            {
                MessageRole.User => "user",
                MessageRole.Assistant => "assistant",
                _ => "user",
            };
            history.Add(new ChatTurn(role, m.Content,
                m.Role == MessageRole.User && m.Images.Count > 0 ? m.Images : null));
        }
        return history;
    }

    // ============ 设置 / 统计 / 版本提示 ============
    public void SaveSetting(string key, string value) => _db.SetSetting(key, value);

    /// <summary>v9.72：读设置（A2A token 等多处要用）。</summary>
    public string? GetSetting(string key) => _db.GetSetting(key);

    /// <summary>
    /// 动效设置："on" 强制完整动效、"off" 强制减少动态效果、null 表示跟随系统设置。
    /// </summary>
    public string? AnimationSetting => _db.GetSetting("animation");

    /// <summary>按 Agent 汇总的 token 用量行。</summary>
    public sealed record AgentUsageRow(
        string AgentName, int Messages, long PromptTokens, long CompletionTokens)
    {
        public long TotalTokens => PromptTokens + CompletionTokens;
    }

    /// <summary>统计所有群中每个 Agent 的 token 用量（按总量降序）。</summary>
    public List<AgentUsageRow> BuildAgentUsage()
    {
        var nameById = Agents.ToDictionary(a => a.Id, a => a.Name);
        var rows = new List<AgentUsageRow>();

        foreach (var g in Groups)
        {
            var msgs = _db.ListMessages(g.Id).Where(m => m.AgentId is not null);
            foreach (var grp in msgs.GroupBy(m => m.AgentId!))
            {
                var name = nameById.TryGetValue(grp.Key, out var n)
                    ? n
                    : (grp.First().AgentName ?? "（已删除）");
                rows.Add(new AgentUsageRow(
                    name,
                    grp.Count(),
                    grp.Sum(m => (long)(m.PromptTokens ?? 0)),
                    grp.Sum(m => (long)(m.CompletionTokens ?? 0))));
            }
        }

        return rows
            .GroupBy(r => r.AgentName)
            .Select(g => new AgentUsageRow(
                g.Key, g.Sum(x => x.Messages), g.Sum(x => x.PromptTokens), g.Sum(x => x.CompletionTokens)))
            .OrderByDescending(r => r.TotalTokens)
            .ToList();
    }

    // ============ v17.1：Token 数据平台（按模型统计） ============

    /// <summary>数据平台里的一行：模型名 + 用量 + 条形图宽度。</summary>
    public sealed class TokenUsageBar
    {
        public string Name { get; init; } = "";
        public string TotalText { get; init; } = "0";
        public string ShareText { get; init; } = "0%";
        public double BarWidth { get; init; }
        public string BarColor { get; init; } = "#9AA0A6";
    }

    /// <summary>数据平台条形图的可用宽度（弹层内容宽固定 232）。</summary>
    private const double TokenBarTrack = 232d;

    private static readonly string[] TokenPalette =
    {
        "#4D6BFE",   // 品牌蓝
        "#35A37A",   // 绿
        "#E08A3C",   // 琥珀
        "#8B5CF6",   // 紫
        "#2E9BB5",   // 青
        "#D9534F",   // 红
    };

    [ObservableProperty] private System.Collections.ObjectModel.ObservableCollection<TokenUsageBar> _tokenBars = new();
    [ObservableProperty] private string _tokenTotalText = "0";
    [ObservableProperty] private string _tokenSubtitleText = "还没有用量数据";
    [ObservableProperty] private bool _tokenHasData;

    /// <summary>
    /// v17.1：把各成员的 token 用量**按模型聚合**，产出数据平台用的行。
    /// 同一个模型被多个成员使用时会合并；成员没填模型名就用成员名。
    /// </summary>
    public void RefreshTokenUsage()
    {
        List<AgentUsageRow> usage;
        try { usage = BuildAgentUsage(); }
        catch (Exception ex) { AppLog.Error("统计 token 用量失败", ex); usage = new List<AgentUsageRow>(); }

        // 成员名 → 模型名（模型为空则回落到成员名）
        var modelByAgent = Agents.ToDictionary(
            a => a.Name,
            a => string.IsNullOrWhiteSpace(a.Model) ? a.Name : a.Model.Trim());

        var grouped = usage
            .GroupBy(r => modelByAgent.TryGetValue(r.AgentName, out var m) ? m : r.AgentName)
            .Select(g => new { Model = g.Key, Total = g.Sum(x => x.TotalTokens), Msgs = g.Sum(x => x.Messages) })
            .OrderByDescending(x => x.Total)
            .ToList();

        var grand = grouped.Sum(x => x.Total);
        var max = grouped.Count == 0 ? 0 : grouped.Max(x => x.Total);

        var bars = new System.Collections.ObjectModel.ObservableCollection<TokenUsageBar>();
        for (var i = 0; i < grouped.Count; i++)
        {
            var g = grouped[i];
            var share = grand <= 0 ? 0 : g.Total * 100.0 / grand;
            var width = max <= 0 ? 2 : Math.Max(3, TokenBarTrack * g.Total / max);
            bars.Add(new TokenUsageBar
            {
                Name = g.Model,
                TotalText = FormatTokens(g.Total),
                ShareText = share >= 10 ? $"{share:F0}%" : $"{share:F1}%",
                BarWidth = width,
                BarColor = TokenPalette[i % TokenPalette.Length],
            });
        }

        TokenBars = bars;
        TokenHasData = bars.Count > 0 && grand > 0;
        TokenTotalText = FormatTokens(grand);
        TokenSubtitleText = TokenHasData
            ? $"{bars.Count} 个模型 · {usage.Sum(u => u.Messages):N0} 条回复"
            : "还没有用量数据";
    }

    /// <summary>大数格式化：1.2M / 34.5K / 987。</summary>
    public static string FormatTokens(long v)
    {
        if (v >= 100_000_000) return $"{v / 100_000_000d:F1}亿";
        if (v >= 10_000) return $"{v / 1_000d:F1}K";
        return v.ToString("N0");
    }

    // ============ v21.3（P2）：身份库 ============

    /// <summary>身份卡：名字 + 职责说明（P3 会在这里加 RAG 知识库引用）。</summary>
    public sealed class IdentityCard
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        public string Prompt { get; set; } = "";
    }

    private const string IdentityCardsKey = "identity_cards";

    /// <summary>读身份库（存成 settings 里的一段 JSON，零迁移）。</summary>
    public List<IdentityCard> LoadIdentityCards()
    {
        try
        {
            var json = GetSetting(IdentityCardsKey);
            if (string.IsNullOrWhiteSpace(json)) return new List<IdentityCard>();
            return System.Text.Json.JsonSerializer.Deserialize<List<IdentityCard>>(json) ?? new();
        }
        catch (Exception ex) { AppLog.Error("读身份库失败", ex); return new List<IdentityCard>(); }
    }

    /// <summary>写身份库。</summary>
    public void SaveIdentityCards(List<IdentityCard> cards)
    {
        try
        {
            SaveSetting(IdentityCardsKey, System.Text.Json.JsonSerializer.Serialize(cards));
        }
        catch (Exception ex) { AppLog.Error("写身份库失败", ex); }
    }

    // ============ v21.4（P3）：身份卡知识库（RAG） ============

    /// <summary>知识库总开关（设置里可关）。</summary>
    public bool RagEnabled
    {
        get => GetSetting("rag_enabled") != "0";
        set { SaveSetting("rag_enabled", value ? "1" : "0"); OnPropertyChanged(); }
    }

    /// <summary>检索条数（设置里可改）。</summary>
    public int RagTopK
    {
        get => int.TryParse(GetSetting("rag_topk"), out var v) && v > 0 ? v : 5;
        set { SaveSetting("rag_topk", value.ToString()); OnPropertyChanged(); }
    }

    /// <summary>embedding 模型名（留空用默认 text-embedding-3-small）。</summary>
    public string EmbeddingModel
    {
        get => GetSetting("embedding_model") ?? EmbeddingService.DefaultModel;
        set { SaveSetting("embedding_model", value); OnPropertyChanged(); }
    }

    /// <summary>导入若干文档到某张身份卡的知识库；返回成功的切片总数。</summary>
    public async Task<int> IngestKnowledgeAsync(string cardId, IEnumerable<string> files)
    {
        if (string.IsNullOrWhiteSpace(cardId)) return 0;
        var a = Agents.FirstOrDefault();
        var total = 0;
        foreach (var f in files)
            total += await RagService.IngestFileAsync(_db, cardId, f, a?.BaseUrl, a?.ApiKey, EmbeddingModel);
        StatusText = total > 0 ? $"知识库已导入 {total} 个片段" : "知识库导入失败（格式不支持或文件为空）";
        return total;
    }

    /// <summary>某张身份卡下已导入的文档（含片段数）。</summary>
    // ============ v46.0：长期记忆的界面入口 ============

    /// <summary>按关键词（空 = 全部）列出记忆，供设置里的「记忆」页展示。</summary>
    public List<object> RecallMemories(string query, int topK = 50)
    {
        try
        {
            var key = SelectedGroup?.Id ?? "global";
            var items = string.IsNullOrWhiteSpace(query)
                ? _memory.Recent(topK)
                : _memory.Recall(query, key, topK);
            return items.Select(x => (object)new { content = x }).ToList();
        }
        catch (Exception ex)
        {
            AppLog.Error("列记忆失败", ex);
            return new List<object>();
        }
    }

    /// <summary>手动记一条（会参与后续对话的 system 注入）。</summary>
    public void StoreMemory(string kind, string key, string content, double importance)
    {
        try { _memory.Store(kind, key, content, importance); }
        catch (Exception ex) { AppLog.Error("写记忆失败", ex); }
    }

    /// <summary>清空全部记忆。</summary>
    public void ClearMemories()
    {
        try { _memory.Clear(); }
        catch (Exception ex) { AppLog.Error("清记忆失败", ex); }
    }

    /// <summary>把一段文本作为文档入库到某张身份卡的知识库；返回切片数。</summary>
    public async Task<int> IngestKnowledgeTextAsync(string cardId, string name, string text)
    {
        if (string.IsNullOrWhiteSpace(cardId) || string.IsNullOrWhiteSpace(text)) return 0;
        try
        {
            var tmp = System.IO.Path.Combine(System.IO.Path.GetTempPath(),
                "at-kb-" + Guid.NewGuid().ToString("N") + ".txt");
            System.IO.File.WriteAllText(tmp, text);
            try { return await IngestKnowledgeAsync(cardId, new[] { tmp }); }
            finally { try { System.IO.File.Delete(tmp); } catch { } }
        }
        catch (Exception ex)
        {
            AppLog.Error("知识入库失败", ex);
            return 0;
        }
    }

    public List<DatabaseService.IdentityDoc> ListKnowledgeDocs(string cardId)
        => string.IsNullOrWhiteSpace(cardId) ? new() : _db.ListIdentityDocs(cardId);

    /// <summary>删掉知识库里的一份文档（连同片段）。</summary>
    public void DeleteKnowledgeDoc(string docId)
    {
        if (string.IsNullOrWhiteSpace(docId)) return;
        _db.DeleteIdentityDoc(docId);
    }

    /// <summary>清空某张身份卡的知识库。</summary>
    public void ClearKnowledge(string cardId)
    {
        if (string.IsNullOrWhiteSpace(cardId)) return;
        _db.ClearIdentityDocs(cardId);
        StatusText = "知识库已清空";
    }

    /// <summary>
    /// 发消息时用：按成员身份卡文案检索资料，拼进该成员的 system prompt。
    /// 关闭开关 / 没有身份卡 / 没有资料 → 返回 null（不影响正常对话）。
    /// </summary>
    public async Task<string?> BuildMemberReferenceAsync(Group group, Agent agent, string query, CancellationToken ct)
    {
        try
        {
            if (!RagEnabled) return null;
            if (!group.Roles.TryGetValue(agent.Id, out var role) || string.IsNullOrWhiteSpace(role)) return null;

            // 身份卡文案 == 身份库里某张卡的 Prompt 时，用那张卡的知识库
            var card = LoadIdentityCards().FirstOrDefault(x =>
                string.Equals(x.Prompt?.Trim(), role.Trim(), StringComparison.Ordinal));
            if (card is null) return null;

            return await RagService.BuildReferenceAsync(
                _db, card.Id, query, agent.BaseUrl, agent.ApiKey, EmbeddingModel, RagTopK, ct);
        }
        catch (Exception ex)
        {
            AppLog.Error("检索身份卡知识库失败", ex);
            return null;
        }
    }

    /// <summary>版本检查发现新版本时的状态栏提示。</summary>
    public void NotifyUpdate(string version, string url)
        => StatusText = string.IsNullOrWhiteSpace(url)
            ? $"发现新版本 v{version}"
            : $"发现新版本 v{version}：{url}";

    private static Task UiAsync(Action act) => Services.UiDispatch.InvokeAsync(act);

    [RelayCommand]
    public void Cancel()
    {
        _sendCts?.Cancel();
        StatusText = "正在取消…";
    }
}
