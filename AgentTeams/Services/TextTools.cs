using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace AgentTeams.Services;

/// <summary>轻量分词（v9.59，与 MemoryService 共用）：英文单词 + 中文滑动二字组。</summary>
public static class TextTools
{
    public static HashSet<string> Tokenize(string text)
    {
        var set = new HashSet<string>();
        if (string.IsNullOrWhiteSpace(text)) return set;
        var lower = text.ToLowerInvariant();
        foreach (Match m in Regex.Matches(lower, @"[a-z0-9_]{2,}")) set.Add(m.Value);
        foreach (Match seg in Regex.Matches(lower, @"[\u4e00-\u9fff]+"))
        {
            var s = seg.Value;
            for (var i = 0; i < s.Length - 1; i++) set.Add(s.Substring(i, 2));
        }
        return set;
    }

    /// <summary>两段文本的词重叠率（0~1，双方词集平均）。</summary>
    public static double Overlap(string a, string b)
    {
        var ta = Tokenize(a);
        var tb = Tokenize(b);
        if (ta.Count == 0 || tb.Count == 0) return 0;
        var hit = 0;
        foreach (var t in ta)
            if (tb.Contains(t)) hit++;
        return 2.0 * hit / (ta.Count + tb.Count);
    }
}
