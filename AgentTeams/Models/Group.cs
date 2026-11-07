using System;
using System.Collections.Generic;

namespace AgentTeams.Models;

/// <summary>群协作模式。</summary>
public enum GroupMode
{
    /// <summary>并行独立：所有 AI 同时回答，互不可见。</summary>
    Parallel,

    /// <summary>串行接力：AI 依次发言，后面的能看到前面的回复。</summary>
    Sequential,

    /// <summary>主持人汇总：成员并行回答，最后由指定 AI 汇总。</summary>
    Host,

    /// <summary>团队模式：指定一个 AI 当团队负责人，负责人先出项目计划书，其余成员按计划分工执行。</summary>
    Team,
}

/// <summary>
/// 一个群组（会话），里面装了若干个 Agent。
/// </summary>
public class Group
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");

    /// <summary>群名</summary>
    public string Name { get; set; } = "新群组";

    /// <summary>
    /// 会话类型："group" = 多 AI 群聊；"direct" = 与单个成员的**单聊**。
    /// 单聊复用群的全部机制（成员、消息、发送），只是不出现在左侧群列表里。
    /// </summary>
    public string Kind { get; set; } = "group";

    public bool IsDirect => Kind == "direct";

    /// <summary>v8.81：工作区群聊（kind="work"）—— 同一个群在某个文件夹下的一段**独立对话**。</summary>
    public bool IsWork => Kind == "work";

    /// <summary>工作区群聊绑定的文件夹路径（只有 IsWork 时有值）。</summary>
    public string WorkspacePath { get; set; } = "";

    /// <summary>这个工作区群聊来自哪个群（退出工作窗口时回到它）。</summary>
    public string WorkspaceGroupId { get; set; } = "";

    /// <summary>文件夹名（从路径取最后一段），给聊天头部显示用。</summary>
    public string WorkspaceName
    {
        get
        {
            if (string.IsNullOrWhiteSpace(WorkspacePath)) return "";
            var t = WorkspacePath.TrimEnd('\\', '/');
            var i = t.LastIndexOfAny(new[] { '\\', '/' });
            return i >= 0 && i + 1 < t.Length ? t[(i + 1)..] : t;
        }
    }

    /// <summary>群描述 / 群公告 / 当前任务简述</summary>
    public string Description { get; set; } = "";

    /// <summary>群内 Agent ID 列表</summary>
    public List<string> AgentIds { get; set; } = new();

    /// <summary>群共享系统提示词，会附加到每个 Agent 的系统提示之后。</summary>
    public string GroupSystemPrompt { get; set; } = "";

    /// <summary>协作模式（并行 / 串行 / 主持人）。</summary>
    public GroupMode Mode { get; set; } = GroupMode.Parallel;

    /// <summary>主持人模式下负责汇总的 Agent Id（可空）。</summary>
    public string? HostAgentId { get; set; }

    /// <summary>被静音的成员（发言开关关闭，仍留在群里）。</summary>
    public List<string> MutedAgentIds { get; set; } = new();

    /// <summary>
    /// 群内昵称：agentId -> 昵称。用于"我是谁"身份注入、@ 点名匹配与消息署名。
    /// 空表示沿用 Agent 自己的名字。
    /// </summary>
    public Dictionary<string, string> Nicknames { get; set; } = new();

    /// <summary>
    /// v9.70：群内**分工角色**（agentId → 角色，如 "前端开发：Vue 页面 / 组件"）。
    /// 每轮作为最高优先级注入，避免 AI 忘记自己负责什么、抢别人的活。
    /// 来源：群设置里手填，或用户在聊天里说「kimi 负责前端」时自动记录。
    /// </summary>
    public Dictionary<string, string> Roles { get; set; } = new();

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
