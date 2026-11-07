using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// v31.0：**引擎换成他的** —— 实现 ILLMClient，把整条对话链路（单聊 / 并行 / 串行 / 团队 / 总负责人）
/// 全部交给 claw-code 的二进制执行：它自己做会话循环、调工具、管权限。
/// 我们只负责：把历史 + 身份设定 + RAG 参考拼成一次 prompt，把它的输出当流式返回。
/// </summary>
public sealed class ClawLLMClient : ILLMClient
{
    /// <summary>v39.0：输入框里选的模型（"跟随 AI 配置" 时为 null）。</summary>
    public static string? ModelOverride { get; set; }

    /// <summary>v46.0：本群权限模式（read-only / workspace-write / danger-full-access）。</summary>
    public static string PermissionMode { get; set; } = "workspace-write";

    /// <summary>v46.0：只读群限制工具集（null = 全放开）。</summary>
    public static IReadOnlyList<string>? AllowedTools { get; set; }

    public async IAsyncEnumerable<string> StreamChatAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        CancellationToken ct,
        ChatUsage? usage = null)
    {
        var prompt = Compose(agent, history);
        if (string.IsNullOrWhiteSpace(prompt))
        {
            yield return "（没有可发送的内容）";
            yield break;
        }

        var collected = new List<string>();
        var env = BuildEnv(agent, out var model);

        var exit = await ClawService.RunOnceAsync(
            prompt,
            null,                 // cwd 由调用方工作区决定，这里用程序目录兜底
            model,
            env,
            line => collected.Add(line),
            ct,
            PermissionMode,
            AllowedTools).ConfigureAwait(false);

        var answer = ClawService.ExtractAnswer(collected);
        if (string.IsNullOrWhiteSpace(answer))
        {
            var raw = string.Join("\n", collected).Trim();
            answer = raw.Length > 0 ? raw : $"[claw 无输出，退出码 {exit}]";
        }

        // 前端按流式渲染：这里按行切块吐出（claw 非交互模式是整体返回）
        foreach (var chunk in ChunkByLines(answer))
            yield return chunk;

        await Task.CompletedTask;
    }

    /// <summary>把历史拼成一条 prompt（claw 非交互模式只吃一条提示）。</summary>
    private static string Compose(Agent agent, IReadOnlyList<ChatTurn> history)
    {
        var sb = new StringBuilder();

        if (!string.IsNullOrWhiteSpace(agent.SystemPrompt))
        {
            sb.AppendLine("## 你的身份设定");
            sb.AppendLine(agent.SystemPrompt);
            sb.AppendLine();
        }

        var lastUser = history.LastOrDefault(h => h.Role == "user")?.Content ?? "";
        var systems = history.Where(h => h.Role == "system").Select(h => h.Content).ToList();
        if (systems.Count > 0)
        {
            sb.AppendLine("## 参考信息（记忆 / 技能 / 检索）");
            foreach (var s in systems) sb.AppendLine(s);
            sb.AppendLine();
        }

        var dialogue = history.Where(h => h.Role is "user" or "assistant").ToList();
        if (dialogue.Count > 1)
        {
            sb.AppendLine("## 对话上文");
            foreach (var turn in dialogue.SkipLast(1).TakeLast(10))
                sb.AppendLine($"{(turn.Role == "user" ? "用户" : "助手")}: {turn.Content}");
            sb.AppendLine();
        }

        sb.AppendLine("## 当前请求");
        sb.AppendLine(string.IsNullOrWhiteSpace(lastUser) ? "（空）" : lastUser);
        return sb.ToString();
    }

    /// <summary>把 AI 的 BaseUrl/ApiKey/Model 映射成 claw 需要的环境变量。</summary>
    internal static Dictionary<string, string> BuildEnv(Agent agent, out string model)
    {
        var env = new Dictionary<string, string>();
        var baseUrl = agent.BaseUrl ?? "";
        var rawModel = (agent.Model ?? "").Trim();
        if (rawModel.Contains('/')) rawModel = rawModel[(rawModel.IndexOf('/') + 1)..];

        if (baseUrl.Contains("anthropic", StringComparison.OrdinalIgnoreCase))
        {
            env["ANTHROPIC_BASE_URL"] = baseUrl;
            env["ANTHROPIC_API_KEY"] = agent.ApiKey ?? "";
            model = "anthropic/" + rawModel;
        }
        else if (baseUrl.Contains("dashscope", StringComparison.OrdinalIgnoreCase))
        {
            env["DASHSCOPE_BASE_URL"] = baseUrl;
            env["DASHSCOPE_API_KEY"] = agent.ApiKey ?? "";
            model = "dashscope/" + rawModel;
        }
        else
        {
            env["OPENAI_BASE_URL"] = baseUrl;
            env["OPENAI_API_KEY"] = agent.ApiKey ?? "";
            model = "local/" + rawModel;
        }

        // 输入框里选了别的模型：带 provider 前缀的直接用，裸模型名走 local/（claw 会剥掉前缀）
        var ov = ModelOverride?.Trim();
        if (!string.IsNullOrEmpty(ov))
            model = ov.Contains('/') ? ov : "local/" + ov;

        return env;
    }

    private static IEnumerable<string> ChunkByLines(string text)
    {
        var start = 0;
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] != '\n') continue;
            yield return text[start..(i + 1)];
            start = i + 1;
        }
        if (start < text.Length) yield return text[start..];
    }
}
