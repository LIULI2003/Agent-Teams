using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AgentTeamsSetup;

internal static class Program
{
    public const string AppName = "Agent Teams";
    public const string AppExe = "AgentTeams.exe";
    public const string AppVersion = "9.75.0";
    public const string Publisher = "AgentTeams";     // ← 卖的时候改成你的名字
    public const string PayloadResourceSuffix = "payload.zip";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentTeams";

    public static string DefaultDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "AgentTeams");

    [STAThread]
    private static int Main(string[] args)
    {
        // 注意：EnableVisualStyles 会在 %TEMP% 建激活上下文文件；
        // 静默安装（无人值守/受限环境）不能碰它，否则可能因临时目录不可写而崩。
        Log("args=[" + string.Join(",", args) + "] exe=" + (Environment.ProcessPath ?? "?"));
        var uninstall = args.Any(a => a.Equals("--uninstall", StringComparison.OrdinalIgnoreCase));
        var silent = args.Any(a => a.Equals("--silent", StringComparison.OrdinalIgnoreCase));

        if (uninstall)
        {
            try
            {
                return DoUninstall(args, silent);
            }
            catch (Exception ex)
            {
                Log("uninstall failed: " + ex);
                return 1;
            }
        }

        if (silent)
        {
            try
            {
                var dirArg = ParseDirArg(args) ?? DefaultDir;
                Log("silent install -> " + dirArg);
                Install(dirArg, desktop: false, startMenu: false, progress: null);
                Log("silent install done");
                return 0;
            }
            catch (Exception ex)
            {
                try
                {
                    File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "setup-error.txt"),
                        DateTime.Now + Environment.NewLine + ex);
                }
                catch { }
                return 1;
            }
        }

        // 受限环境（临时目录不可写）下 EnableVisualStyles 会抛异常 —— 视觉样式是锦上添花，不能因此装不了
        try { Application.SetHighDpiMode(HighDpiMode.PerMonitorV2); } catch { }
        try { Application.EnableVisualStyles(); } catch { }
        try { Application.SetCompatibleTextRenderingDefault(false); } catch { }
        Application.Run(new InstallerForm());
        return 0;
    }

    internal static void Log(string msg)
    {
        try
        {
            File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "setup-log.txt"),
                DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + Environment.NewLine);
        }
        catch { }
    }

    /// <summary>解析 --dir=<path> 或 --dir <path>。</summary>
    private static string? ParseDirArg(string[] args)
    {
        var eq = args.Select(a => a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)
                                     ? a["--dir=".Length..].Trim('"') : null)
                         .FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));
        if (!string.IsNullOrWhiteSpace(eq)) return eq;

        var di = Array.FindIndex(args, a => a.Equals("--dir", StringComparison.OrdinalIgnoreCase));
        if (di >= 0 && di + 1 < args.Length && args[di + 1].Length > 0)
            return args[di + 1].Trim('"');
        return null;
    }

    // ---------------------------------------------------------------- 卸载入口

    private static int DoUninstall(string[] args, bool silent)
    {
        var dir = ParseDirArg(args) ?? GetInstallDir();
        if (silent)
        {
            Uninstall(dir);
            return 0;
        }
        if (MessageBox.Show($"要卸载 {AppName} 吗？\n\n安装目录：{dir}\n\n（你的聊天记录和设置不会被删除，仍在 %LOCALAPPDATA%\\AgentTeams）",
                "卸载 " + AppName, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK)
            return 0;
        Uninstall(dir);
        MessageBox.Show("已卸载。", AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    // ---------------------------------------------------------------- 安装

    public static void Install(string targetDir, bool desktop, bool startMenu, Action<int, string>? progress)
    {
        progress?.Invoke(2, "准备安装目录…");
        Directory.CreateDirectory(targetDir);

        progress?.Invoke(5, "解压程序文件…");
        using var stream = OpenPayload();
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read);

        var total = Math.Max(1, zip.Entries.Count);
        var done = 0;
        foreach (var entry in zip.Entries)
        {
            var rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
            var target = Path.GetFullPath(Path.Combine(targetDir, rel));
            if (!target.StartsWith(Path.GetFullPath(targetDir), StringComparison.OrdinalIgnoreCase))
                continue;   // 防路径穿越

            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            entry.ExtractToFile(target, overwrite: true);

            done++;
            progress?.Invoke(5 + (int)(done * 82.0 / total), "解压 " + entry.Name);
        }

        progress?.Invoke(88, "创建快捷方式…");
        var notes = new List<string>();
        var exePath = Path.Combine(targetDir, AppExe);
        if (desktop) CreateShortcut(System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"), exePath, "");
        if (startMenu)
        {
            var menuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName);
            Directory.CreateDirectory(menuDir);
            CreateShortcut(Path.Combine(menuDir, AppName + ".lnk"), exePath, "");
            CreateShortcut(Path.Combine(menuDir, "卸载 " + AppName + ".lnk"),
                Path.Combine(targetDir, "uninstall.exe"), $"--uninstall --dir=\"{targetDir}\"");
        }

        progress?.Invoke(94, "写入卸载信息…");
        // v9.74：以下三步做 best-effort —— 注册表/快捷方式被组策略锁死时，安装仍应成功
        try { WriteUninstallRegistry(targetDir, exePath); }
        catch (Exception ex) { notes.Add("卸载信息未写入：" + ex.Message); }

        // 复制自身为卸载器
        try
        {
            var self = Environment.ProcessPath ?? Process.GetCurrentProcess().MainModule?.FileName;
            if (!string.IsNullOrEmpty(self))
                File.Copy(self, Path.Combine(targetDir, "uninstall.exe"), overwrite: true);
        }
        catch (Exception ex) { notes.Add("卸载器复制失败：" + ex.Message); }

        if (notes.Count > 0)
        {
            try
            {
                File.WriteAllText(Path.Combine(targetDir, "setup-notes.txt"),
                    "安装过程中的非致命问题（程序可用）：" + Environment.NewLine
                    + string.Join(Environment.NewLine, notes));
            }
            catch { }
        }

        progress?.Invoke(100, "完成");
    }

    private static Stream OpenPayload()
    {
        var asm = Assembly.GetExecutingAssembly();
        var name = asm.GetManifestResourceNames()
                      .FirstOrDefault(n => n.EndsWith(PayloadResourceSuffix, StringComparison.OrdinalIgnoreCase))
                  ?? throw new InvalidOperationException("安装包不完整：找不到内嵌的 payload.zip");
        return asm.GetManifestResourceStream(name)!;
    }

    // ---------------------------------------------------------------- 卸载

    public static void Uninstall(string installDir)
    {
        try
        {
            // 快捷方式
            var desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk");
            if (File.Exists(desktopLnk)) File.Delete(desktopLnk);

            var menuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName);
            if (Directory.Exists(menuDir)) Directory.Delete(menuDir, true);

            // 注册表
            using (var key = Registry.CurrentUser.OpenSubKey(UninstallKey, true))
                key?.DeleteSubKeyTree("AgentTeams", false);

            // 程序文件（先删快捷方式再删目录；正在运行的文件删不掉，提示用户）
            if (Directory.Exists(installDir))
            {
                foreach (var f in Directory.EnumerateFiles(installDir, "*", SearchOption.AllDirectories))
                {
                    try { File.Delete(f); } catch { }
                }
                try { Directory.Delete(installDir, true); } catch { }
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show("卸载时出错：" + ex.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    // ---------------------------------------------------------------- 辅助

    private static void CreateShortcut(string lnkPath, string target, string args)
    {
        try
        {
            var t = Type.GetTypeFromProgID("WScript.Shell");
            dynamic? shell = Activator.CreateInstance(t!);
            dynamic sc = shell!.CreateShortcut(lnkPath);
            sc.TargetPath = target;
            sc.Arguments = args;
            sc.WorkingDirectory = Path.GetDirectoryName(target) ?? "";
            sc.IconLocation = target + ",0";
            sc.Description = AppName;
            sc.Save();
        }
        catch { }
    }

    private static void WriteUninstallRegistry(string dir, string exePath)
    {
        using var key = Registry.CurrentUser.CreateSubKey(UninstallKey, true);
        key.SetValue("DisplayName", AppName);
        key.SetValue("DisplayVersion", AppVersion);
        key.SetValue("Publisher", Publisher);
        key.SetValue("InstallLocation", dir);
        key.SetValue("DisplayIcon", exePath);
        key.SetValue("UninstallString", $"\"{Path.Combine(dir, "uninstall.exe")}\" --uninstall --dir=\"{dir}\"");
        key.SetValue("QuietUninstallString", $"\"{Path.Combine(dir, "uninstall.exe")}\" --uninstall --silent --dir=\"{dir}\"");
        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        try
        {
            using var sizeKey = Registry.CurrentUser.CreateSubKey(UninstallKey, true);
            long size = 0;
            if (Directory.Exists(dir))
                foreach (var f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
                    try { size += new FileInfo(f).Length / 1024; } catch { }
            sizeKey.SetValue("EstimatedSize", (int)size, RegistryValueKind.DWord);
        }
        catch { }
    }

    private static string GetInstallDir()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(UninstallKey);
            var dir = key?.GetValue("InstallLocation") as string;
            return string.IsNullOrWhiteSpace(dir) ? DefaultDir : dir!;
        }
        catch
        {
            return DefaultDir;
        }
    }
}

/// <summary>极简安装向导。</summary>
internal sealed class InstallerForm : Form
{
    private readonly TextBox _pathBox;
    private readonly CheckBox _accept;
    private readonly CheckBox _desktop;
    private readonly CheckBox _startMenu;
    private readonly CheckBox _runAfter;
    private readonly ProgressBar _bar;
    private readonly Label _status;
    private readonly Button _installBtn;

    public InstallerForm()
    {
        Text = "安装 " + Program.AppName + " " + Program.AppVersion;
        Width = 560;
        Height = 430;
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9f);

        var title = new Label
        {
            Text = Program.AppName,
            Font = new Font("Microsoft YaHei UI", 16f, FontStyle.Bold),
            Location = new Point(28, 22),
            AutoSize = true,
        };
        var subtitle = new Label
        {
            Text = $"版本 {Program.AppVersion} · 多 AI 协作 + 工作区编码助手\n安装到当前用户，无需管理员权限。",
            Location = new Point(30, 58),
            Size = new Size(490, 44),
            ForeColor = Color.Gray,
        };

        var pathLabel = new Label { Text = "安装目录", Location = new Point(30, 112), AutoSize = true };
        _pathBox = new TextBox
        {
            Text = Program.DefaultDir,
            Location = new Point(30, 134),
            Width = 400,
            Font = new Font("Consolas", 9f),
        };
        var browse = new Button { Text = "浏览…", Location = new Point(438, 133), Width = 84, Height = 25 };
        browse.Click += (_, _) =>
        {
            using var dlg = new FolderBrowserDialog { SelectedPath = _pathBox.Text };
            if (dlg.ShowDialog(this) == DialogResult.OK) _pathBox.Text = dlg.SelectedPath;
        };

        _accept = new CheckBox
        {
            Text = "我已阅读并同意许可协议与隐私说明（安装后见程序目录 LICENSE.txt）",
            Location = new Point(30, 172),
            Size = new Size(490, 24),
        };
        _desktop = new CheckBox { Text = "创建桌面快捷方式", Location = new Point(30, 202), AutoSize = true, Checked = true };
        _startMenu = new CheckBox { Text = "创建开始菜单项", Location = new Point(220, 202), AutoSize = true, Checked = true };
        _runAfter = new CheckBox { Text = "安装完成后立即运行", Location = new Point(30, 228), AutoSize = true, Checked = true };

        _bar = new ProgressBar { Location = new Point(30, 264), Width = 492, Height = 18 };
        _status = new Label { Location = new Point(30, 288), Size = new Size(492, 20), ForeColor = Color.Gray, Text = "等待安装" };

        _installBtn = new Button
        {
            Text = "开始安装",
            Location = new Point(330, 330),
            Width = 100,
            Height = 34,
        };
        _installBtn.Click += (_, _) => RunInstall();

        var cancel = new Button { Text = "取消", Location = new Point(438, 330), Width = 84, Height = 34 };
        cancel.Click += (_, _) => Close();

        Controls.AddRange(new Control[]
        {
            title, subtitle, pathLabel, _pathBox, browse, _accept, _desktop, _startMenu, _runAfter,
            _bar, _status, _installBtn, cancel,
        });
    }

    private void RunInstall()
    {
        if (!_accept.Checked)
        {
            MessageBox.Show(this, "请先勾选同意许可协议。", Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var dir = _pathBox.Text.Trim();
        if (dir.Length == 0)
        {
            MessageBox.Show(this, "安装目录不能为空。", Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        _installBtn.Enabled = false;
        _pathBox.Enabled = _accept.Enabled = _desktop.Enabled = _startMenu.Enabled = false;

        var desktop = _desktop.Checked;
        var startMenu = _startMenu.Checked;

        Task.Run(() =>
        {
            try
            {
                Program.Install(dir, desktop, startMenu, (pct, msg) => BeginInvoke(new Action(() =>
                {
                    _bar.Value = Math.Clamp(pct, 0, 100);
                    _status.Text = msg;
                })));
                BeginInvoke(new Action(() =>
                {
                    _bar.Value = 100;
                    _status.Text = "安装完成";
                    var exe = System.IO.Path.Combine(dir, Program.AppExe);
                    if (_runAfter.Checked)
                    {
                        try { Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = dir }); }
                        catch { }
                    }
                    MessageBox.Show(this, $"安装完成！\n\n安装目录：{dir}\n\n快捷方式已创建；卸载可在「设置 → 应用」里找到「{Program.AppName}」。",
                        Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    Close();
                }));
            }
            catch (Exception ex)
            {
                BeginInvoke(new Action(() =>
                {
                    _status.Text = "安装失败";
                    _installBtn.Enabled = true;
                    MessageBox.Show(this, "安装失败：" + ex.Message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }));
            }
        });
    }
}
