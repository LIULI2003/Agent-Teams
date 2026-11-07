using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace AgentTeams.Services;

/// <summary>
/// 离线授权（v9.73）：机器码 + RSA 签名的 .lic 文件。
///
/// 发单流程（你自己操作，不要把这个流程/私钥发给客户）：
///   1. 客户启动程序 → 「授权」窗口 → 复制机器码发给你；
///   2. 你运行 .run\issue-license.ps1 -Machine XXXX-... -Name 客户名 -Days 365 → 生成 .lic；
///   3. 客户在「授权」窗口导入 .lic → 立即生效。
///
/// 公钥硬编码在程序里；私钥只在你本机 .run\license-keys\ 下（**绝不能随程序发布**）。
/// </summary>
public static class LicenseService
{
    public const string ProductName = "AgentTeams";
    private const int TrialDays = 14;

    // ⬇⬇ 公钥（RSA-2048，PKCS#1 模/指数；由 .NET 8 生成）
    private const string PubModulus = "rUS12QktTNkwZNsDZtvTlt0sTCKPZJZ0MaSMOENxUyGyc5cUT/go95Mp0/qaJo5IbWg3GCinBwXLvRX2irqbqErhk8NkpZfpsqt8JCiA7tLDqie4zsgYrhWEUByi+URAESU2SCWYMfzFGtmWXl61K3J3OEuFnstw6ei6mcpeJI/dHVffJsLyga0QrRZoTeMi+tmkDJxScQntjMyKcNM5vMHNL/DMbgYG/5K5VNOU26e4rSQE/BVF4wtE7fT/0BhxF4SHwU/gcZoCFCw6f6kzUluVxBvU4PNPgtPf8Iom2FUcZ59Ta1l0byBsktPtX9pjt5JnDErMc5J2jCUQes81oQ==";
    private const string PubExponent = "AQAB";

    public sealed class LicenseInfo
    {
        public bool Valid { get; set; }
        public string Edition { get; set; } = "";
        public string Customer { get; set; } = "";
        public string Machine { get; set; } = "";
        public DateTime? Expires { get; set; }
        public string Error { get; set; } = "";
        public bool IsTrial => Edition == "trial";
    }

    /// <summary>机器码（绑定主板/系统 + C 盘卷序列，格式 XXXX-XXXX-XXXX-XXXX）。</summary>
    public static string MachineCode()
    {
        try
        {
            var guid = "";
            using (var key = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.LocalMachine, Microsoft.Win32.RegistryView.Registry64)
                       .OpenSubKey(@"SOFTWARE\Microsoft\Cryptography", false))
            {
                guid = key?.GetValue("MachineGuid")?.ToString() ?? "";
            }
            var vol = "";
            try { vol = new DriveInfo("C").VolumeLabel + Environment.OSVersion.VersionString; } catch { }

            var raw = guid + "|" + vol + "|" + Environment.MachineName;
            var hash = SHA256.HashData(Encoding.UTF8.GetBytes(raw));
            var hex = Convert.ToHexString(hash)[..16];
            return $"{hex[..4]}-{hex[4..8]}-{hex[8..12]}-{hex[12..]}";
        }
        catch
        {
            return "UNKNOWN-MACHINE";
        }
    }

    /// <summary>正式授权校验（签名 + 机器码 + 有效期）。</summary>
    public static LicenseInfo Verify(string json)
    {
        var info = new LicenseInfo();
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            string Get(string k) => root.TryGetProperty(k, out var v) ? v.GetString() ?? "" : "";

            info.Edition = Get("edition");
            info.Customer = Get("name");
            info.Machine = Get("machine");
            var issued = Get("issued");
            var expires = Get("expires");
            var sig = Get("sig");

            var payload = string.Join("|", ProductName, info.Edition, info.Machine, issued, expires, info.Customer);

            if (!VerifySignature(payload, sig))
            {
                info.Error = "签名无效（不是本程序签发的授权文件，或被篡改）";
                return info;
            }

            var mine = MachineCode();
            if (!string.Equals(info.Machine, mine, StringComparison.OrdinalIgnoreCase))
            {
                info.Error = $"授权绑定的是另一台机器（{info.Machine}），本机是 {mine}";
                return info;
            }

            if (DateTime.TryParse(expires, out var exp) && exp.Date < DateTime.Today)
            {
                info.Error = $"授权已于 {exp:yyyy-MM-dd} 到期";
                return info;
            }

            info.Expires = DateTime.TryParse(expires, out var e2) ? e2 : null;
            info.Valid = true;
            return info;
        }
        catch (Exception ex)
        {
            info.Error = "授权文件格式错误：" + ex.Message;
            return info;
        }
    }

    private static bool VerifySignature(string payload, string sigBase64)
    {
        try
        {
            using var rsa = RSA.Create();
            rsa.ImportParameters(new RSAParameters
            {
                Modulus = Convert.FromBase64String(PubModulus),
                Exponent = Convert.FromBase64String(PubExponent),
            });
            return rsa.VerifyData(Encoding.UTF8.GetBytes(payload), Convert.FromBase64String(sigBase64),
                HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>当前授权状态（导入的 .lic + 首次运行日期）。</summary>
    public sealed class LicenseState
    {
        public bool Valid { get; set; }
        public bool IsTrial { get; set; }
        public int TrialDaysLeft { get; set; }
        public LicenseInfo License { get; set; } = new();
    }

    public static LicenseState Current(string? savedLicenseJson, string? firstRunIso)
    {
        var state = new LicenseState();

#if DEBUG
        // 仅调试版放行（Release 构建里没有这个分支，不构成后门）
        state.Valid = true;
        state.License = new LicenseInfo { Valid = true, Edition = "debug", Customer = "开发者" };
        return state;
#endif

        if (!string.IsNullOrWhiteSpace(savedLicenseJson))
        {
            var info = Verify(savedLicenseJson);
            if (info.Valid)
            {
                state.Valid = true;
                state.License = info;
                return state;
            }
            state.License = info;
        }

        var left = TrialDaysLeft(firstRunIso);
        state.TrialDaysLeft = left;
        state.IsTrial = left > 0;
        return state;
    }

    /// <summary>试用天数（首次运行日期存在 settings 里）。</summary>
    public static int TrialDaysLeft(string? firstRunIso)
    {
        if (string.IsNullOrWhiteSpace(firstRunIso) || !DateTime.TryParse(firstRunIso, out var first))
            return TrialDays;
        var used = (DateTime.Today - first.Date).Days;
        return Math.Max(0, TrialDays - used);
    }

    public const int TotalTrialDays = TrialDays;
}
