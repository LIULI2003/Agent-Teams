using CommunityToolkit.Mvvm.ComponentModel;

namespace AgentTeams.ViewModels;

/// <summary>
/// 聊天区里的「AI 卡片」（v9.71）：每个群成员一张卡，
/// 卡片上实时显示它的状态（分析中/写文件/执行中/完成）和输出内容。
/// </summary>
public partial class AgentCardViewModel : ObservableObject
{
    public string AgentId { get; init; } = "";

    [ObservableProperty] private string _name = "";
    [ObservableProperty] private string _initial = "";
    [ObservableProperty] private string _avatarImage = "";   // v10.1：联网抓到的品牌头像（空则用首字）

    /// <summary>头像文件真实存在才算"有图"，避免路径失效时显示空白。</summary>
    public bool HasAvatarImage
    {
        get
        {
            if (string.IsNullOrWhiteSpace(AvatarImage)) return false;
            try { return System.IO.File.Exists(AvatarImage); } catch { return false; }
        }
    }
    [ObservableProperty] private string _role = "";
    [ObservableProperty] private string _status = "待命";
    [ObservableProperty] private string _output = "";
    [ObservableProperty] private string _files = "";

    private bool _isBusy;
    public bool IsBusy
    {
        get => _isBusy;
        set
        {
            if (_isBusy == value) return;
            _isBusy = value;
            OnPropertyChanged();
            OnPropertyChanged(nameof(StatusBrush));
        }
    }

    /// <summary>正在工作时高亮，空闲时灰。</summary>
    public string StatusBrush => _isBusy ? "#1F6FEB" : "#8A9099";

    /// <summary>头像底色（按名字散列，稳定）。</summary>
    public string Brush
    {
        get
        {
            var palette = new[] { "#5B8DEF", "#E0736B", "#8C6BD8", "#3FA98A", "#D89A4A", "#4AA3D8", "#C05B9E", "#6B8E4A" };
            var h = 0;
            foreach (var c in (AgentId.Length > 0 ? AgentId : Name)) h = (h * 31 + c) & 0x7fffffff;
            return palette[h % palette.Length];
        }
    }

    public void Reset()
    {
        Status = "待命";
        IsBusy = false;
        Output = "";
        Files = "";
    }
}
