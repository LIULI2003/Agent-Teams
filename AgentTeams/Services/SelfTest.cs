using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace AgentTeams.Services;

/// <summary>
/// 自检（v9.74）：`AgentTeams.exe --selftest` 跑一组纯逻辑断言，结果写文件并设置退出码。
/// 用途：发布前回归、CI 里跑（不需要 UI、不需要网络、不需要 API Key）。
/// </summary>
public static class SelfTest
{
    private static readonly List<(string Name, Func<string?> Run)> Tests = new();
    private static readonly List<string> Log = new();
    private static int _failed;

    private static void Check(string name, Func<string?> run) => Tests.Add((name, run));

    private static string? Assert(bool cond, string message) => cond ? null : message;

    public static int RunAndExit()
    {
        AppLog.Info("[selftest] 开始自检");
        Register();
        foreach (var (name, run) in Tests)
        {
            try
            {
                var err = run();
                if (err is null)
                {
                    Log.Add($"PASS  {name}");
                }
                else
                {
                    _failed++;
                    Log.Add($"FAIL  {name}  →  {err}");
                }
            }
            catch (Exception ex)
            {
                _failed++;
                Log.Add($"FAIL  {name}  →  异常 {ex.GetType().Name}: {ex.Message}");
            }
        }

        var total = Tests.Count;
        var header = $"AgentTeams 自检 {total - _failed}/{total} 通过";
        var body = header + Environment.NewLine + Environment.NewLine
                   + string.Join(Environment.NewLine, Log) + Environment.NewLine;

        try
        {
            var path = Path.Combine(AppContext.BaseDirectory, "selftest-result.txt");
            File.WriteAllText(path, body, new UTF8Encoding(false));
            Console.WriteLine(body);
            Console.WriteLine("结果文件：" + path);
        }
        catch
        {
            // 写不了文件也不影响退出码
        }

        AppLog.Info($"[selftest] 结束：{(total - _failed)}/{total} 通过");
        return _failed == 0 ? 0 : 1;
    }

    // ------------------------------------------------------------------ 用例

    private static void Register()
    {
        Check("中文滑动二字组分词 + 重叠率", () =>
        {
            var a = TextTools.Tokenize("实现要简单一点");
            var b = TextTools.Tokenize("喜欢简单直接的实现");
            var overlap = TextTools.Overlap("实现要简单一点", "喜欢简单直接的实现");
            return Assert(a.Contains("简单") && b.Contains("简单") && overlap > 0.05,
                $"分词/重叠异常：overlap={overlap:F3}");
        });

        Check("无关文本重叠率为 0", () =>
        {
            var overlap = TextTools.Overlap("随便聊点别的", "用户讨厌过度设计");
            return Assert(overlap == 0, $"应无重叠，实际 {overlap:F3}");
        });

        Check("团队看板：认领冲突检测", () =>
        {
            var dir = Path.Combine(AppContext.BaseDirectory, "selftest-tmp", "board-" + Guid.NewGuid().ToString("N")[..6]);
            Directory.CreateDirectory(dir);
            try
            {
                var board = TeamBoard.For(dir);
                var c1 = board.ClaimScope("Kimi", "前端", new[] { "src/frontend" });
                var c2 = board.ClaimScope("DeepSeek", "后端", new[] { "src/backend" });
                var c3 = board.ClaimScope("DeepSeek", "抢前端", new[] { "src/frontend/App.vue" });
                if (c1.Count != 0) return "第一个认领不应冲突";
                if (c2.Count != 0) return "不重叠的认领不应冲突";
                if (c3.Count == 0) return "重叠路径应立即报冲突";
                return null;
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        });

        Check("路径安全：拒绝 .. 与绝对路径", () =>
        {
            var root = Path.Combine(AppContext.BaseDirectory, "selftest-tmp");
            Directory.CreateDirectory(root);
            var bad1 = WorkspaceTools.TestResolve(root, "../escape.txt");
            var bad2 = WorkspaceTools.TestResolve(root, @"C:\Windows\system32\x.txt");
            var good = WorkspaceTools.TestResolve(root, "sub/ok.txt");
            if (bad1 is not null) return "上跳路径应被拒绝";
            if (bad2 is not null) return "绝对路径应被拒绝";
            if (good is null) return "正常相对路径应被接受";
            return null;
        });

        Check("SKILL.md 解析（frontmatter）", () =>
        {
            var dir = Path.Combine(AppContext.BaseDirectory, "selftest-tmp", "skill-" + Guid.NewGuid().ToString("N")[..6]);
            var skillDir = Path.Combine(dir, "skills", "pdf-tools");
            Directory.CreateDirectory(skillDir);
            try
            {
                var skillName = "selftest-skill-" + Guid.NewGuid().ToString("N")[..6];
                File.WriteAllText(Path.Combine(skillDir, "SKILL.md"),
                    $"---\nname: {skillName}\ndescription: 自检用的技能描述 UNIQUE-{skillName}\n---\n正文步骤\n");
                var skills = SkillCatalog.Load(dir);
                var mine = skills.FirstOrDefault(x => x.Name == skillName);
                if (mine is null) return $"没解析出 {skillName}（共 {skills.Count} 个技能）";
                if (!mine.Description.Contains("UNIQUE-" + skillName))
                    return "description 解析错误：" + mine.Description;
                return null;
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        });

        Check("授权：伪造/篡改的 .lic 必须被拒绝", () =>
        {
            var bogus = "{\"product\":\"AgentTeams\",\"edition\":\"pro\",\"machine\":\"0000-0000-0000-0000\","
                        + "\"issued\":\"2026-01-01\",\"expires\":\"2099-01-01\",\"name\":\"Cracker\",\"sig\":\"AAAA\"}";
            var info = LicenseService.Verify(bogus);
            return Assert(!info.Valid && info.Error.Length > 0, "伪造授权竟然通过了校验");
        });

        Check("授权：机器码格式", () =>
        {
            var mc = LicenseService.MachineCode();
            var ok = System.Text.RegularExpressions.Regex.IsMatch(mc, "^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$");
            return Assert(ok, "机器码格式不对：" + mc);
        });

        Check("API 重试：分类判断（429/5xx 重试，4xx 不重试）", () =>
        {
            // 通过反射调用私有 ShouldRetry，保证策略可回归
            var mi = typeof(ApiRetry).GetMethod("ShouldRetry", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
            if (mi is null) return "找不到 ShouldRetry";
            bool Call(int code) => (bool)mi.Invoke(null, new object[] { (System.Net.HttpStatusCode)code })!;
            if (!Call(429)) return "429 应重试";
            if (!Call(500) || !Call(503)) return "5xx 应重试";
            if (Call(400) || Call(401) || Call(404)) return "4xx 不应重试";
            return null;
        });
    }
}
