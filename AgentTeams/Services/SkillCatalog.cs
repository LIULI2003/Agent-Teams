using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace AgentTeams.Services;

/// <summary>一个技能（Agent Skills / SKILL.md 风格）。</summary>
public sealed class SkillInfo
{
    public string Name = "";
    public string Description = "";
    public string Body = "";
    public string Path = "";
}

/// <summary>
/// 技能目录（v9.59，渐进式披露，对齐 Anthropic Agent Skills 的 SKILL.md 约定）：
/// 一个技能 = 一个文件夹，里面一张 `SKILL.md`：
///   ---
///   name: 技能名
///   description: 一行说明（什么时候用这个技能）
///   ---
///   技能正文（给模型看的详细步骤）……
///
/// 扫描位置：应用 data/skills/、工作区 .skills/ 与 skills/（各取 */SKILL.md）。
/// 注入方式：每轮只给「名字 + 描述」清单；当前消息与某技能词重叠时再注入正文（省 token）。
/// </summary>
public static class SkillCatalog
{
    public static string AppSkillsDir
        => Path.Combine(AppContext.BaseDirectory, "data", "skills");

    /// <summary>扫描应用级 + 工作区级技能。</summary>
    public static List<SkillInfo> Load(string? workspacePath)
    {
        var result = new List<SkillInfo>();
        var roots = new List<string> { AppSkillsDir };
        if (!string.IsNullOrWhiteSpace(workspacePath))
        {
            roots.Add(Path.Combine(workspacePath, ".skills"));
            roots.Add(Path.Combine(workspacePath, "skills"));
        }

        foreach (var root in roots)
        {
            if (!Directory.Exists(root)) continue;
            foreach (var dir in Directory.EnumerateDirectories(root))
            {
                var skillFile = Path.Combine(dir, "SKILL.md");
                if (!File.Exists(skillFile)) continue;
                var skill = Parse(skillFile);
                if (skill is not null) result.Add(skill);
            }
        }

        return result
            .GroupBy(s => s.Name, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.First())
            .ToList();
    }

    private static SkillInfo? Parse(string file)
    {
        try
        {
            var text = File.ReadAllText(file);
            var info = new SkillInfo
            {
                Path = file,
                Name = Path.GetFileName(Path.GetDirectoryName(file)) ?? "技能",
                Body = text,
            };

            // frontmatter：--- 开头，到下一个 --- 结束
            var lines = text.Replace("\r\n", "\n").Split('\n');
            if (lines.Length > 0 && lines[0].Trim() == "---")
            {
                var end = Array.FindIndex(lines, 1, l => l.Trim() == "---");
                if (end > 0)
                {
                    for (var i = 1; i < end; i++)
                    {
                        var colon = lines[i].IndexOf(':');
                        if (colon <= 0) continue;
                        var key = lines[i][..colon].Trim().ToLowerInvariant();
                        var value = lines[i][(colon + 1)..].Trim();
                        if (key == "name" && value.Length > 0) info.Name = value;
                        if (key == "description" && value.Length > 0) info.Description = value;
                    }
                    info.Body = string.Join("\n", lines.Skip(end + 1)).Trim();
                }
            }

            if (string.IsNullOrWhiteSpace(info.Description))
                info.Description = info.Body.Length > 80 ? info.Body[..80] + "…" : info.Body;

            return info;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>当前消息命中哪些技能（词重叠 > 阈值才注入正文）。</summary>
    public static List<SkillInfo> Match(List<SkillInfo> skills, string query, double threshold = 0.12)
    {
        var result = new List<SkillInfo>();
        foreach (var s in skills)
        {
            var score = Math.Max(
                TextTools.Overlap(query, s.Name),
                TextTools.Overlap(query, s.Description));
            if (score >= threshold) result.Add(s);
        }
        return result.OrderByDescending(s => Math.Max(
            TextTools.Overlap(query, s.Name), TextTools.Overlap(query, s.Description))).ToList();
    }
}
