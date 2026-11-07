using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentTeams.Services;

/// <summary>RAG 命中片段。</summary>
public sealed record RagHit(string FilePath, int Score, string Snippet);

/// <summary>
/// 本地 RAG 检索器（v9.32）：**混合检索**（dense + sparse + RRF 融合）。
///
/// - sparse（精确词匹配）：BM25（TF-IDF），对代码标识符/关键词命中稳；
/// - dense（语义近似）：**feature hashing 嵌入** —— 把文本的字符/词 n-gram 哈希进固定维度向量
///   （带符号投影降低碰撞偏差），L2 归一化后用余弦相似度 —— 能捕捉"登录/login/auth"这类近义；
/// - 融合：**RRF（Reciprocal Rank Fusion）**，业界标准混合检索公式 `Σ 1/(k + rank)`。
///
/// 说明：dense 侧用的是哈希嵌入（轻量替代），不是神经语言模型嵌入（如 bge/MiniLM）。
/// 但"混合检索 + RRF"这套**架构**就是现代生产 RAG 的标准；以后接入 ONNX 嵌入模型时，
/// 只需替换 Embed() 一个方法，其余不动。
/// </summary>
public sealed class RagIndex
{
    private const int Dim = 512;
    private const double RrfK = 60.0;

    private static readonly HashSet<string> SkipDirs = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", "bin", "obj", "node_modules", ".vs", "dist", "build", ".next", "__pycache__",
    };

    private static readonly HashSet<string> StopWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "for", "and", "or",
        "的", "了", "是", "在", "和", "与", "要", "你", "我", "他", "它", "这", "那", "把", "被", "就",
    };

    private sealed class Chunk
    {
        public string File = "";
        public string Text = "";
        public List<string> Terms = new();
        public double[] Vector = Array.Empty<double>();
    }

    /// <summary>工作区 → 分块索引缓存（按根目录最近修改时间失效）。</summary>
    private static readonly ConcurrentDictionary<string, (DateTime Stamp, List<Chunk> Chunks)> _cache = new();

    /// <summary>混合检索：返回最相关的 topK 片段。</summary>
    public List<RagHit> Retrieve(string query, string workspacePath, int topK = 5, int maxFiles = 200)
    {
        var result = new List<RagHit>();
        if (string.IsNullOrWhiteSpace(query) || string.IsNullOrWhiteSpace(workspacePath)) return result;

        var chunks = GetChunks(workspacePath, maxFiles);
        if (chunks.Count == 0) return result;

        var qTerms = Tokenize(query);
        var qVec = Embed(query);

        var n = chunks.Count;

        // 文档频率（BM25 用）
        var df = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var c in chunks)
            foreach (var t in c.Terms.Distinct(StringComparer.OrdinalIgnoreCase))
                df[t] = df.TryGetValue(t, out var v) ? v + 1 : 1;

        var sparse = new double[n];
        var dense = new double[n];
        for (var i = 0; i < n; i++)
        {
            sparse[i] = Bm25(qTerms, chunks[i], df, n);
            dense[i] = Cosine(qVec, chunks[i].Vector);
        }

        var sparseRank = RankOf(sparse);
        var denseRank = RankOf(dense);

        var top = Enumerable.Range(0, n)
            .Select(i => new { i, s = Rrf(sparseRank[i], denseRank[i]) })
            .OrderByDescending(x => x.s)
            .Take(topK);

        foreach (var t in top)
        {
            var c = chunks[t.i];
            result.Add(new RagHit(c.File, (int)Math.Round(t.s * 1000), c.Text));
        }
        return result;
    }

    // ==================== 分块 ====================

    private static List<Chunk> GetChunks(string workspacePath, int maxFiles)
    {
        try
        {
            var stamp = LatestWrite(workspacePath);
            if (_cache.TryGetValue(workspacePath, out var hit) && hit.Stamp == stamp)
                return hit.Chunks;

            var chunks = new List<Chunk>();
            foreach (var f in EnumerateFiles(workspacePath).Take(maxFiles))
            {
                string text;
                try { text = File.ReadAllText(f); }
                catch { continue; }
                if (text.Length == 0 || text.Length > 400_000) continue;

                var rel = Path.GetRelativePath(workspacePath, f);
                foreach (var block in SplitBlocks(text))
                {
                    if (block.Length == 0) continue;
                    chunks.Add(new Chunk
                    {
                        File = rel,
                        Text = block,
                        Terms = Tokenize(block),
                        Vector = Embed(block),
                    });
                }
            }

            _cache[workspacePath] = (stamp, chunks);
            return chunks;
        }
        catch (Exception ex)
        {
            AppLog.Error("RAG 索引构建失败", ex);
            return new List<Chunk>();
        }
    }

    private static DateTime LatestWrite(string root)
    {
        var latest = DateTime.MinValue;
        try
        {
            foreach (var f in EnumerateFiles(root).Take(400))
            {
                try { var w = File.GetLastWriteTimeUtc(f); if (w > latest) latest = w; } catch { }
            }
        }
        catch { }
        return latest;
    }

    /// <summary>按空行/标题切块，块间保留少量重叠，控制块大小。</summary>
    private static IEnumerable<string> SplitBlocks(string text)
    {
        var parts = Regex.Split(text, @"(\r?\n){2,}|\n(?=#{1,6}\s)", RegexOptions.Compiled);
        var sb = new StringBuilder();
        foreach (var p in parts)
        {
            var s = p.Trim();
            if (s.Length == 0) continue;

            if (s.Length > 1400)
            {
                // 长块再按 1400 字符窗口切，带 120 重叠
                for (var start = 0; start < s.Length; start += 1280)
                {
                    var len = Math.Min(1400, s.Length - start);
                    if (len < 80) { if (sb.Length > 0) { yield return sb.ToString(); sb.Clear(); } break; }
                    yield return s.Substring(start, len);
                }
                continue;
            }

            if (sb.Length + s.Length > 1400)
            {
                yield return sb.ToString();
                sb.Clear();
            }
            if (sb.Length > 0) sb.Append("\n");
            sb.Append(s);
        }
        if (sb.Length > 0) yield return sb.ToString();
    }

    // ==================== 评分 ====================

    private static double Bm25(List<string> q, Chunk c, Dictionary<string, int> df, int n)
    {
        if (q.Count == 0 || c.Terms.Count == 0) return 0;
        var dl = c.Terms.Count;
        double score = 0;
        foreach (var term in q)
        {
            var tf = 0;
            foreach (var t in c.Terms) if (t == term) tf++;
            if (tf == 0) continue;
            var d = df.TryGetValue(term, out var x) ? x : 1;
            var idf = Math.Log(1.0 + (n - d + 0.5) / (d + 0.5));
            score += idf * (tf * 2.2) / (tf + 2.2 * (0.25 + 0.75 * dl / Math.Max(1, dl)));
        }
        return score;
    }

    private static double Cosine(double[] a, double[] b)
    {
        if (a.Length == 0 || b.Length == 0 || a.Length != b.Length) return 0;
        double dot = 0;
        for (var i = 0; i < a.Length; i++) dot += a[i] * b[i];
        return dot; // 已 L2 归一
    }

    /// <summary>分数 → 排名（1 = 最高；未命中取 N；并列取平均；NaN 当 0 防死循环）。</summary>
    private static int[] RankOf(double[] scores)
    {
        var n = scores.Length;
        var safe = new double[n];
        for (var i = 0; i < n; i++) safe[i] = double.IsNaN(scores[i]) ? 0 : scores[i];
        var order = Enumerable.Range(0, n).OrderByDescending(i => safe[i]).ToArray();
        var rank = new int[n];
        var r = 0;
        for (var j = 0; j < n;)
        {
            var k = j;
            while (k < n && safe[order[k]] == safe[order[j]]) k++;
            var avg = r + 1 + (k - j - 1) / 2.0;
            for (var m = j; m < k; m++) rank[order[m]] = (int)Math.Round(avg);
            r = k;
            j = k;
        }
        for (var i = 0; i < n; i++) if (safe[i] <= 0) rank[i] = n;
        return rank;
    }

    private static double Rrf(int sparseRank, int denseRank)
        => 1.0 / (RrfK + sparseRank) + 1.0 / (RrfK + denseRank);

    // ==================== 分词 + 嵌入 ====================

    private static List<string> Tokenize(string text)
    {
        var result = new List<string>();
        if (string.IsNullOrWhiteSpace(text)) return result;

        foreach (Match m in Regex.Matches(text, @"[a-zA-Z][a-zA-Z0-9_]{1,}"))
        {
            var w = m.Value.ToLowerInvariant();
            if (!StopWords.Contains(w)) result.Add(w);
        }
        foreach (Match seg in Regex.Matches(text, @"[\u4e00-\u9fff]{2,}"))
        {
            var s = seg.Value;
            for (var i = 0; i + 1 < s.Length; i++)
            {
                var bi = s.Substring(i, 2);
                if (!StopWords.Contains(bi)) result.Add(bi);
            }
        }
        return result;
    }

    /// <summary>feature hashing 嵌入：字符 3-gram + 词 unigram/bigram，带符号投影，L2 归一。</summary>
    private static double[] Embed(string text)
    {
        var vec = new double[Dim];

        // 词 unigram + bigram
        var words = Regex.Matches(text, @"[a-zA-Z][a-zA-Z0-9_]{1,}|[\u4e00-\u9fff]{1,}")
            .Cast<Match>().Select(m => m.Value.ToLowerInvariant()).ToList();
        foreach (var w in words)
        {
            if (w.Length == 0 || StopWords.Contains(w)) continue;
            Add(vec, w);
            foreach (var bg in Bigrams(w)) Add(vec, bg);
        }

        // 字符 3-gram（跨语言，捕捉拼写/词干近似）
        var compact = Regex.Replace(text, @"\s+", "");
        for (var i = 0; i + 3 <= compact.Length; i++)
            Add(vec, compact.Substring(i, 3).ToLowerInvariant());

        // 次线性 tf（带符号投影可能产生负值，须保符号取绝对值的开方）+ L2 归一
        for (var i = 0; i < Dim; i++)
            vec[i] = Math.Sign(vec[i]) * Math.Sqrt(Math.Abs(vec[i]));
        var norm = 0.0;
        for (var i = 0; i < Dim; i++) norm += vec[i] * vec[i];
        norm = Math.Sqrt(norm);
        if (norm > 0)
            for (var i = 0; i < Dim; i++) vec[i] /= norm;

        return vec;
    }

    private static IEnumerable<string> Bigrams(string w)
    {
        for (var i = 0; i + 1 < w.Length; i++) yield return w.Substring(i, 2);
    }

    /// <summary>带符号投影：一个桶累加 sign(hash2)，抵消哈希碰撞偏差。</summary>
    private static void Add(double[] vec, string gram)
    {
        var h1 = Fnv1a(gram);
        var h2 = Fnv1a(gram + "\u0001");
        var bucket = (int)((uint)h1 % Dim);
        var sign = ((h2 & 1) == 0) ? 1.0 : -1.0;
        vec[bucket] += sign;
    }

    private static uint Fnv1a(string s)
    {
        uint h = 2166136261;
        foreach (var ch in s)
        {
            h ^= ch;
            h *= 16777619;
        }
        return h;
    }

    private static IEnumerable<string> EnumerateFiles(string dir)
    {
        foreach (var d in Directory.EnumerateDirectories(dir))
        {
            if (SkipDirs.Contains(Path.GetFileName(d))) continue;
            foreach (var f in EnumerateFiles(d)) yield return f;
        }
        foreach (var f in Directory.EnumerateFiles(dir)) yield return f;
    }
}
