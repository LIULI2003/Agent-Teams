using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace AgentTeams.Models;

/// <summary>A2A 技能（来自对端 Agent 卡片的 skills 数组，v9.13）。</summary>
public sealed class WorkspaceSkill
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
}

/// <summary>某个 AI 在某个工作区里设定的"身份"（v9.08）：
/// persona = 身份设定文本；knowledge = 联网检索到的相关知识库（RAG 上下文）；
/// skills = 允许它调用的 A2A 技能快照（v9.13）。</summary>
public sealed class WorkspaceIdentity
{
    public string WorkspacePath { get; set; } = "";
    public string AgentId { get; set; } = "";
    public string Persona { get; set; } = "";
    public string Knowledge { get; set; } = "";

    /// <summary>技能快照的 JSON（[{id,name,description}, …]），v9.13。</summary>
    public string Skills { get; set; } = "";

    public string UpdatedAt { get; set; } = "";

    public bool HasPersona => !string.IsNullOrWhiteSpace(Persona);
    public bool HasKnowledge => !string.IsNullOrWhiteSpace(Knowledge);
    public bool HasSkills => !string.IsNullOrWhiteSpace(Skills) && Skills.Trim() != "[]";

    /// <summary>解析技能快照。</summary>
    public List<WorkspaceSkill> ParseSkills()
    {
        if (!HasSkills) return new();
        try
        {
            return JsonSerializer.Deserialize<List<WorkspaceSkill>>(Skills) ?? new();
        }
        catch
        {
            return new();
        }
    }

    /// <summary>把技能写成 JSON（给保存用）。</summary>
    public static string SkillsToJson(IEnumerable<WorkspaceSkill> skills)
        => JsonSerializer.Serialize(skills.ToList());
}
