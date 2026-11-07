using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AgentTeams.Services;

/// <summary>
/// v21.4（P3）：身份卡 RAG。
/// 切片（段落聚合 + 重叠 + 行号）→ 入库（带向量）→ 发消息时 top-K 检索 → 拼"参考资料"。
/// embedding 不可用（没 key / 失败 / 老库无向量）时自动退回关键词匹配。
/// </summary>
public static class RagService
{
    /// <summary>v33.0：他的 RAG 服务（claw-rag-service.exe），懒启动。</summary>
    private static ClawRagService? _hisRag;
    private static readonly object _ragLock = new();

    internal static ClawRagService HisRag
    {
        get
        {
            lock (_ragLock)
            {
                if (_hisRag is null)
                {
                    var dbPath = System.IO.Path.Combine(
                        string.IsNullOrWhiteSpace(DatabaseService.ResolvedDataDirectory)
                            ? AppContext.BaseDirectory
                            : DatabaseService.ResolvedDataDirectory,
                        "claw-rag.db");
                    _hisRag = new ClawRagService(dbPath);
                }
                return _hisRag;
            }
        }
    }

    public const int ChunkSize = 800;
    public const int Overlap = 120;

    /// <summary>把长文本切成片段：按段落聚合到 size 字符，片段间重叠 overlap 个字符，记录起始行号。</summary>
    public static List<(int ChunkNo, string Text, int LineFrom)> Chunk(string text)
    {
        var result = new List<(int, string, int)>();
        if (string.IsNullOrWhiteSpace(text)) return result;

        var lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        var sb = new StringBuilder();
        var startLine = 1;
        var chunkNo = 0;

        void Flush()
        {
            var body = sb.ToString().Trim();
            if (body.Length == 0) { sb.Clear(); return; }
            result.Add((chunkNo++, body, startLine));

            // 保留尾部 overlap 作为下一块开头（按行切，尽量不在句子中间断）
            if (body.Length > Overlap)
            {
                var tail = body[^Overlap..];
                var nl = tail.IndexOf('\n');
                if (nl >= 0 && nl < tail.Length - 1) tail = tail[(nl + 1)..];
                sb.Clear();
                sb.Append(tail);
                startLine = Math.Max(1, startLine + Math.Max(1, body[..^tail.Length].Count(ch => ch == '\n')));
            }
            else
            {
                sb.Clear();
                startLine += body.Count(ch => ch == '\n');
            }
        }

        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i];
            if (sb.Length == 0) startLine = i + 1;
            sb.AppendLine(line);
            if (sb.Length >= ChunkSize) Flush();
        }
        if (sb.ToString().Trim().Length > 0) Flush();
        return result;
    }

    /// <summary>导入一个文件到身份卡知识库，返回切片数（0 = 失败/不支持）。</summary>
    public static async Task<int> IngestFileAsync(
        DatabaseService db, string cardId, string filePath,
        string? baseUrl, string? apiKey, string? model, CancellationToken ct = default)
    {
        try
        {
            var ext = Path.GetExtension(filePath).ToLowerInvariant();
            if (ext is not (".md" or ".txt" or ".json" or ".csv"))
            {
                AppLog.Info($"[RAG] 暂不支持 {ext}（当前支持 md/txt/json/csv）");
                return 0;
            }

            var text = await File.ReadAllTextAsync(filePath, ct);
            var chunks = Chunk(text);
            if (chunks.Count == 0) return 0;

            var vecs = await EmbeddingService.EmbedAsync(
                baseUrl ?? "", apiKey ?? "", model ?? EmbeddingService.DefaultModel,
                chunks.Select(c => c.Text).ToList(), ct);

            var payload = chunks
                .Select((c, i) => (c.ChunkNo, c.Text, c.LineFrom, Vec: i < vecs.Length ? vecs[i] : Array.Empty<float>()))
                .ToList();

            db.AddIdentityDoc(cardId, Path.GetFileName(filePath), filePath, payload);
            var withVec = payload.Count(p => p.Vec.Length > 0);
            AppLog.Info($"[RAG] 导入 {Path.GetFileName(filePath)}：{chunks.Count} 片，其中 {withVec} 片带向量");
            return chunks.Count;
        }
        catch (Exception ex)
        {
            AppLog.Error("[RAG] 导入失败", ex);
            return 0;
        }
    }

    /// <summary>
    /// 按问题检索该身份卡的 top-K 片段，拼成"参考资料"文本；没有可用片段返回 null。
    /// </summary>
    public static async Task<string?> BuildReferenceAsync(
        DatabaseService db, string cardId, string query,
        string? baseUrl, string? apiKey, string? model, int topK = 5, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(cardId) || string.IsNullOrWhiteSpace(query)) return null;

        // v33.0：**优先用他的 RAG 服务**（claw-rag-service：分块/向量/检索都在他那边）
        try
        {
            var hits = await HisRag.QueryAsync(query, topK, baseUrl, apiKey, model);
            if (hits.Count > 0)
            {
                var hisSb = new System.Text.StringBuilder();
                hisSb.AppendLine("【参考：工作区检索结果（来自 claw-rag-service）】");
                foreach (var (path, snippet, score) in hits)
                {
                    var head = string.IsNullOrWhiteSpace(path) ? "(未标注文件)" : path;
                    hisSb.AppendLine($"- {head}" + (score is null ? "" : $"（相关度 {score:0.00}）"));
                    if (!string.IsNullOrWhiteSpace(snippet)) hisSb.AppendLine("  " + snippet.Replace("\n", "\n  ").Trim());
                }
                AppLog.Info($"[RAG] 他的服务命中 {hits.Count} 条");
                return hisSb.ToString();
            }
        }
        catch (Exception ex) { AppLog.Error("[RAG] 他的服务检索失败，回退本地", ex); }


        List<DatabaseService.IdentityChunk> all;
        try { all = db.ListIdentityChunks(cardId); }
        catch (Exception ex) { AppLog.Error("[RAG] 读片段失败", ex); return null; }
        if (all.Count == 0) return null;

        List<(DatabaseService.IdentityChunk Chunk, double Score)> ranked;

        // ① 优先向量检索
        var hasVec = all.Any(c => c.Vec.Length > 0);
        var qVec = Array.Empty<float>();
        if (hasVec)
        {
            var q = await EmbeddingService.EmbedAsync(
                baseUrl ?? "", apiKey ?? "", model ?? EmbeddingService.DefaultModel,
                new[] { query }, ct);
            if (q.Length > 0) qVec = q[0];
        }

        if (qVec.Length > 0)
        {
            ranked = all
                .Select(c => (Chunk: c, Score: EmbeddingService.Cosine(qVec, c.Vec)))
                .Where(x => x.Score > 0.15)
                .OrderByDescending(x => x.Score)
                .ToList();
        }
        else
        {
            // ② 降级：关键词（CJK 2-gram + 英文单词）命中数
            var tokens = Tokens(query);
            ranked = all
                .Select(c => (Chunk: c, Score: (double)Score(tokens, c.Text)))
                .Where(x => x.Score > 0)
                .OrderByDescending(x => x.Score)
                .ToList();
        }

        if (ranked.Count == 0) return null;

        var sb = new StringBuilder();
        sb.AppendLine("以下是从你的身份卡知识库检索到的资料，回答时优先依据它们（可指出出自哪个文档）：");
        foreach (var (chunk, _) in ranked.Take(Math.Max(1, topK)))
        {
            sb.AppendLine();
            sb.AppendLine($"【{chunk.DocName} · 第 {chunk.LineFrom} 行起】");
            sb.AppendLine(chunk.Text.Trim());
        }
        return sb.ToString();
    }

    private static readonly Regex WordRx = new(@"[A-Za-z0-9_]{2,}", RegexOptions.Compiled);

    private static HashSet<string> Tokens(string text)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match m in WordRx.Matches(text)) set.Add(m.Value.ToLowerInvariant());
        var cjk = new string(text.Where(ch => ch >= 0x4E00 && ch <= 0x9FFF).ToArray());
        for (var i = 0; i + 2 <= cjk.Length; i++) set.Add(cjk.Substring(i, 2));
        return set;
    }

    private static int Score(HashSet<string> tokens, string text)
    {
        if (tokens.Count == 0) return 0;
        var lower = text.ToLowerInvariant();
        var hit = 0;
        foreach (var t in tokens)
            if (lower.Contains(t, StringComparison.OrdinalIgnoreCase)) hit++;
        return hit;
    }
}
