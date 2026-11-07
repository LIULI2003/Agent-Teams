using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Models;

namespace AgentTeams.Services;

/// <summary>
/// 图编排的 Agent（v9.33，对应 LangGraph 的节点 + 条件边 + 状态循环）。
///
/// 图结构（完整版）：
///     Retrieve ─► Plan ─► Act ─► Verify ─(不通过)─► Act(带反馈) ─► Verify
///                                       └(通过)──► 完成
///
/// - Retrieve（RAG）：混合检索工作区相关上下文，注入；
/// - Plan：一次**非流式小调用**，让模型把任务拆成 3~7 步计划，注入后执行 —— 对应"先列步骤再动手"；
/// - Act：ToolLoop 工具循环（read/write/edit/list/grep/run_command）；
/// - Verify：检查是否真的落了盘；没落盘且是写代码任务 → 把"你上一轮没写文件"作为反馈回边重跑（最多 3 轮）。
///   写完必验证这一点由计划提示词兜底（"写完跑构建/测试，报错就修"），模型在 Act 里自己 run_command 验证。
/// </summary>
public sealed class AgentGraph
{
    private readonly RagIndex _rag = new();
    private readonly ToolLoop _toolLoop = new();
    private readonly HttpClient _http;

    private static readonly string[] CodeIntent =
    {
        "写", "新建", "创建", "生成", "实现", "开发", "做", "搭建", "重构", "修复", "改", "补",
        "函数", "类", "文件", "代码", "模块", "项目", "接口", "脚本", "配置", "后端", "前端",
        "build", "code", "file", "write", "create", "make", "implement", "refactor", "fix",
    };

    public AgentGraph()
    {
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("AgentTeams/1.0 (agent-graph)");
    }

    public async IAsyncEnumerable<string> RunAsync(
        Agent agent,
        IReadOnlyList<ChatTurn> history,
        string workspacePath,
        Action<string>? onStage,
        Action<string>? onTool,
        Func<string, bool>? confirmCommand,
        Func<string, Task<bool>>? planGate,
        bool deep,
        string agentName,
        [EnumeratorCancellation] CancellationToken ct)
    {
        var messages = new List<ChatTurn>(history);

        // v9.61：深度模式 —— 先想清楚再动手
        if (deep)
        {
            messages.Add(new ChatTurn("system",
                "【深度思考模式】先分析问题与约束再动手；计划要具体到文件；每步做完自检；"
                + "写完务必用 run_command 验证，报错就修到通过；收尾时明确说明验证结果。"));
        }

        var query = messages.LastOrDefault(x => x.Role == "user")?.Content ?? "";

        // ═══ ① Retrieve（RAG）═══
        onStage?.Invoke("🔎 检索工作区相关知识库…");
        List<RagHit> hits;
        try
        {
            hits = _rag.Retrieve(query, workspacePath, topK: 5);
        }
        catch (Exception ex)
        {
            AppLog.Error("RAG 检索失败", ex);
            hits = new List<RagHit>();
        }

        if (hits.Count > 0)
        {
            var sb = new StringBuilder();
            sb.AppendLine("【RAG：工作区里与本次任务相关的既有内容（先看这些，保持风格一致、别重复造）】");
            foreach (var h in hits)
                sb.AppendLine($"- {h.FilePath}：{h.Snippet}");
            messages.Insert(0, new ChatTurn("system", sb.ToString()));
            onStage?.Invoke($"🔎 命中 {hits.Count} 段相关上下文");
        }
        else
        {
            onStage?.Invoke("🔎 工作区暂无相关上下文");
        }

        // ═══ ② Plan（计划节点，非流式小调用；深度模式给更长更冷的计划）═══
        onStage?.Invoke("📋 制定计划…");
        var plan = await PlanAsync(agent, messages, deep, ct);

        // v9.57：计划审批闸门 —— 面向用户：计划要人点「执行」才动手
        if (!string.IsNullOrWhiteSpace(plan) && planGate is not null)
        {
            onStage?.Invoke("⏸ 等待确认计划…");
            var approved = await planGate(plan);
            if (!approved)
            {
                yield return "⏹ 计划已取消：你没有确认这次执行。可以换个说法再试，或手动改文件。";
                yield break;
            }
            onStage?.Invoke("✅ 计划已确认，开始执行…");
        }

        if (!string.IsNullOrWhiteSpace(plan))
        {
            messages.Add(new ChatTurn("system",
                "【你的执行计划（据实可调整，做完后检查是否完成）】\n" + plan + "\n\n"
                + "写完代码后务必验证：用 run_command 跑构建/测试，报错就 read 相关文件并修，直到通过或说明原因。"));
        }

        // v9.66：多人协作 —— 开工前先认领范围，并知道队友在干什么
        TeamBoard board;
        try { board = TeamBoard.For(workspacePath); } catch { board = TeamBoard.For(System.IO.Path.GetTempPath()); }
        board.SetBusy(agentName, "分析需求 / 制定计划");
        messages.Add(new ChatTurn("system",
            "【多人协作规则】你和队友在**同一个工作区**里同时干活，互不等待：\n"
            + "1. 动手前先用 team_claim 声明你负责的任务和文件/目录，避免与队友撞车；\n"
            + "2. 只改你认领的文件；需要改别人负责的文件时，先 read_file 看清再 edit_file，并在回复里说明；\n"
            + "3. 用 team_status 随时查看队友进度；别人正在写的文件别去覆盖；\n"
            + "4. 完成后用 team_status 确认，最后简短汇报你交付了哪些文件。"));

        // v9.65：边做边写 —— 不要等全部分析完再落盘（用户明确要求）
        messages.Add(new ChatTurn("system",
            "【边做边写】确定一个文件的完整内容就**立刻** write_file 落盘，不要等全部分析完、不要在回复里先长篇讲解再写；"
            + "每写完一个文件继续下一个；全部写完后统一 run_command 验证。"));


        // ═══ ③ Act + ④ Verify（条件回边；深度模式多给一轮修正机会）═══
        var written = new List<string>();
        var maxRounds = deep ? 4 : 3;
        for (var round = 0; round < maxRounds; round++)
        {
            // v9.66：每轮都把最新看板塞给模型 —— 队友写了什么、谁在忙，一眼可见
            try
            {
                var snapshot = board.Describe();
                messages.Add(new ChatTurn("system", snapshot));
            }
            catch { }

            onStage?.Invoke(round == 0 ? "⚙ 正在执行…" : $"♻ 修正中（第 {round + 1} 轮）…");

            await foreach (var tok in ActAsync(agent, messages, workspacePath, onTool, confirmCommand, written, ct))
                yield return tok;

            var feedback = Verify(round, written, query);
            if (feedback is null) break;   // 通过，结束

            messages.Add(new ChatTurn("system", feedback));
        }

        // v9.66：收工 —— 看板上标完成，队友能看到谁交付了
        try { board.SetDone(agentName, written.Count > 0 ? $"交付 {written.Count} 个文件" : "完成"); } catch { }
    }

    /// <summary>Plan 节点：非流式、低 token、温度低，只产计划不产代码；失败返回 null 不阻塞主流程。</summary>
    private async Task<string?> PlanAsync(Agent agent, List<ChatTurn> messages, bool deep, CancellationToken ct)
    {
        try
        {
            var url = (agent.BaseUrl ?? "").TrimEnd('/') + "/chat/completions";
            var msgs = new List<object>
            {
                new { role = "system", content = deep
                    ? "你是任务规划器。把用户的任务拆成 4~8 个简明执行步骤，每行一个编号，只写要做什么（动词+对象，尽量具体到文件名），不写代码、不解释。"
                    : "你是任务规划器。把用户的任务拆成 3~7 个简明执行步骤，每行一个编号，只写要做什么（动词+对象），不写代码、不解释。" },
            };
            foreach (var t in messages.TakeLast(6))
                if (t.Role is "system" or "user" or "assistant")
                    msgs.Add(new { role = t.Role, content = t.Content });

            var payload = new Dictionary<string, object?>
            {
                ["model"] = agent.Model,
                ["messages"] = msgs,
                ["max_tokens"] = deep ? 600 : 300,
                ["temperature"] = deep ? 0.2 : 0.3,
            };

            // v9.72：计划节点也带重试（429 时不至于直接没有计划）
            using var resp = await ApiRetry.SendAsync(
                () =>
                {
                    var req = new HttpRequestMessage(HttpMethod.Post, url)
                    {
                        Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
                    };
                    if (!string.IsNullOrWhiteSpace(agent.ApiKey))
                        req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", agent.ApiKey);
                    return req;
                },
                _http, HttpCompletionOption.ResponseContentRead, ct,
                msg => AppLog.Info("计划重试：" + msg));
            if (!resp.IsSuccessStatusCode) return null;

            var body = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("choices", out var choices) ||
                choices.GetArrayLength() == 0) return null;
            var content = choices[0].TryGetProperty("message", out var m) && m.TryGetProperty("content", out var c)
                ? c.GetString() : null;
            return string.IsNullOrWhiteSpace(content) ? null : content.Trim();
        }
        catch (Exception ex)
        {
            AppLog.Error("计划节点失败（不阻塞）", ex);
            return null;
        }
    }

    /// <summary>Verify 节点：检查是否落盘；没落盘且是写代码任务 → 返回反馈（回边），否则通过。</summary>
    private static string? Verify(int round, List<string> written, string query)
    {
        if (round == 0 && written.Count == 0 && LooksCodeLike(query))
            return "上一轮你没有用 write_file/edit_file 真正把文件写进工作区。"
                   + "请务必把要交付的内容落盘，正文只写交付说明，不要贴代码。";
        return null;
    }

    /// <summary>Act 节点：跑工具循环，同时把 write_file/edit_file 记录进 written。</summary>
    private async IAsyncEnumerable<string> ActAsync(
        Agent agent,
        List<ChatTurn> messages,
        string workspacePath,
        Action<string>? onTool,
        Func<string, bool>? confirmCommand,
        List<string> written,
        [EnumeratorCancellation] CancellationToken ct)
    {
        Action<string>? tap = onTool is null && written.Count == 0
            ? null
            : msg =>
            {
                onTool?.Invoke(msg);
                if (msg.StartsWith("🔧 write_file ", StringComparison.Ordinal))
                {
                    var p = msg["🔧 write_file ".Length..];
                    var cut = p.IndexOf('（');
                    var path = (cut > 0 ? p[..cut] : p).Trim();
                    if (!written.Contains(path, StringComparer.OrdinalIgnoreCase)) written.Add(path);
                }
                else if (msg.StartsWith("🔧 edit_file ", StringComparison.Ordinal))
                {
                    var path = msg["🔧 edit_file ".Length..].Trim();
                    if (!written.Contains(path, StringComparer.OrdinalIgnoreCase)) written.Add(path);
                }
            };

        await foreach (var tok in _toolLoop.RunAsync(agent, messages, workspacePath, tap, confirmCommand, ct))
            yield return tok;
    }

    private static bool LooksCodeLike(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        var t = text.ToLowerInvariant();
        foreach (var w in CodeIntent)
            if (t.Contains(w, StringComparison.OrdinalIgnoreCase))
                return true;
        return false;
    }
}
