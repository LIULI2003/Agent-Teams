using System;
using System.Runtime.InteropServices;
using System.Text;

namespace AgentTeams.Services;

/// <summary>
/// DPAPI（CryptProtectData）封装：API Key 加密存储，绑定当前 Windows 用户。
/// 加密失败时降级为明文；解密失败（旧版明文数据）时原样返回。
/// </summary>
public static class CryptoService
{
    [StructLayout(LayoutKind.Sequential)]
    private struct DATA_BLOB
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true)]
    private static extern bool CryptProtectData(
        ref DATA_BLOB pDataIn, string? szDataDescr, IntPtr pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, out DATA_BLOB pDataOut);

    [DllImport("crypt32.dll", SetLastError = true)]
    private static extern bool CryptUnprotectData(
        ref DATA_BLOB pDataIn, out string? szDataDescr, IntPtr pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, out DATA_BLOB pDataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private const int CryptProtectUiForbidden = 0x1;

    /// <summary>加密明文 → Base64。空串或失败时返回原文。</summary>
    public static string Protect(string plain)
    {
        if (string.IsNullOrEmpty(plain)) return plain;
        try
        {
            var bytes = Encoding.UTF8.GetBytes(plain);
            var inBlob = new DATA_BLOB { cbData = bytes.Length, pbData = Marshal.AllocHGlobal(bytes.Length) };
            try
            {
                Marshal.Copy(bytes, 0, inBlob.pbData, bytes.Length);
                if (!CryptProtectData(ref inBlob, null, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                        CryptProtectUiForbidden, out var outBlob))
                    return plain;
                try
                {
                    var enc = new byte[outBlob.cbData];
                    Marshal.Copy(outBlob.pbData, enc, 0, outBlob.cbData);
                    return Convert.ToBase64String(enc);
                }
                finally { LocalFree(outBlob.pbData); }
            }
            finally { Marshal.FreeHGlobal(inBlob.pbData); }
        }
        catch
        {
            return plain;
        }
    }

    /// <summary>解密 Base64 → 明文。失败（旧版明文等）时返回原文。</summary>
    public static string Unprotect(string stored)
    {
        if (string.IsNullOrEmpty(stored)) return stored;
        try
        {
            var enc = Convert.FromBase64String(stored);
            var inBlob = new DATA_BLOB { cbData = enc.Length, pbData = Marshal.AllocHGlobal(enc.Length) };
            try
            {
                Marshal.Copy(enc, 0, inBlob.pbData, enc.Length);
                if (!CryptUnprotectData(ref inBlob, out _, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                        CryptProtectUiForbidden, out var outBlob))
                    return stored;
                try
                {
                    var dec = new byte[outBlob.cbData];
                    Marshal.Copy(outBlob.pbData, dec, 0, outBlob.cbData);
                    return Encoding.UTF8.GetString(dec);
                }
                finally { LocalFree(outBlob.pbData); }
            }
            finally { Marshal.FreeHGlobal(inBlob.pbData); }
        }
        catch
        {
            return stored;
        }
    }
}
