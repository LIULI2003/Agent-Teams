using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AgentTeams.Services;
using AgentTeams.ViewModels;

namespace AgentTeams;

/// <summary>
/// v36.0：**进程入口（零 WPF）** —— 进程只做无界面后端，不创建任何窗口：
///   单实例互斥 → 日志/全局异常 → 构建 MainViewModel（数据目录）→ HostService 初始化
///   → 本地 HTTP 桥（BridgeServer）→ 阻塞等待退出信号 → 优雅退出。
///
/// 界面由外部壳加载：Electron（默认）或浏览器直连 http://127.0.0.1:47821/ 。
/// 原来 App.xaml.cs 里的托盘、更新检查、WPF 窗口流程已删除（v36.0 起项目不再引用 WPF）。
/// </summary>
public static class Program
{
    /// <summary>单实例互斥量名（与旧版 App.xaml.cs 保持同名，升级期间不会互相当成"另一个程序"）。</summary>
    private const string MutexName = "AgentTeams_SingleInstance";

    /// <summary>阻塞等待用：收到 Ctrl+C / 进程退出信号后置位。</summary>
    private static readonly ManualResetEventSlim ExitSignal = new(false);

    private static Mutex? _singleInstanceMutex;

    [STAThread]
    public static int Main(string[] args)
    {
        AppLog.Init();
        AppLog.Info($"[MAIN] 启动 v{MyVersion}（无窗口入口），参数：{(args.Length == 0 ? "(无)" : string.Join(" ", args))}");

        // 自检模式（CI / 发布前回归）：不建窗口、跑完直接退出
        if (args.Any(x => string.Equals(x, "--selftest", StringComparison.OrdinalIgnoreCase)))
            return SelfTest.RunAndExit();

        RegisterCrashHandlers();

        // 单实例：防止多开导致数据竞争（调试用逃生口：AGENTTEAMS_MULTI=1 跳过检查）
        if (!AcquireSingleInstance(out var createdNew))
            return 0;

        WriteInstanceInfo();

        BridgeServer? bridge = null;
        try
        {
            var serverMode = args.Any(x => string.Equals(x, "--serve", StringComparison.OrdinalIgnoreCase));

            // v35.0：UI 调度抽象 —— 无 WPF 时没有 Dispatcher，投递即直接执行
            UiDispatch.Scheduler = null;
            UiDispatch.Headless = true;

            var db = new DatabaseService();
            AppLog.Info($"启动成功，数据目录：{db.DataDirectory}");

            var vm = new MainViewModel(db);

            // 后台职责：工作区加载、文件监听、命令输出回流（与界面无关）
            var host = new HostService(vm);
            host.Initialize();

            // 本地 HTTP 桥：Electron / 浏览器前端的唯一入口
            bridge = new BridgeServer(vm);
            bridge.Start();

            AppLog.Info(serverMode
                ? "[MAIN] 无窗口模式（--serve）：只跑服务与桥，不创建任何窗口"
                : "[MAIN] 服务就绪（未传 --serve）：桥照常启动，界面由外部壳加载");

            WaitForExitSignal();

            AppLog.Info("[MAIN] 收到退出信号，正在优雅退出");
            bridge.Stop();
            AppLog.Info("[MAIN] 已退出");
            return 0;
        }
        catch (Exception ex)
        {
            AppLog.Error("[MAIN] 启动失败", ex);
            return 1;
        }
        finally
        {
            try { bridge?.Stop(); } catch { }
            CleanupInstanceFile();
            try { _singleInstanceMutex?.Dispose(); } catch { }
        }
    }

    // ---------------------------------------------------------------- 单实例

    /// <summary>
    /// 拿单实例锁。返回 false = 已有实例在跑，本进程应直接退出（没有窗口可唤出）。
    /// AGENTTEAMS_MULTI=1 时跳过多实例检查（调试 / 并行实测用）。
    /// </summary>
    private static bool AcquireSingleInstance(out bool createdNew)
    {
        createdNew = true;
        if (Environment.GetEnvironmentVariable("AGENTTEAMS_MULTI") == "1")
        {
            AppLog.Info("[MAIN] AGENTTEAMS_MULTI=1：跳过多实例检查");
            return true;
        }

        try
        {
            _singleInstanceMutex = new Mutex(true, MutexName, out createdNew);
        }
        catch (Exception ex)
        {
            AppLog.Error("[MAIN] 创建单实例互斥量失败，继续启动", ex);
            return true;
        }

        if (createdNew) return true;

        AppLog.Info("[MAIN] 已有实例在运行，本进程直接退出");
        return false;
    }

    // ---------------------------------------------------------------- 实例信息（版本守卫用）

    private static string InstanceFile
    {
        get
        {
            // 测试用逃生口：可用环境变量指定实例文件位置（正常使用不设）
            var over = Environment.GetEnvironmentVariable("AGENTTEAMS_INSTANCE_FILE");
            if (!string.IsNullOrWhiteSpace(over)) return over!;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                "AgentTeams", "instance.json");
        }
    }

    private static string MyVersion
        => (System.Reflection.Assembly.GetExecutingAssembly().GetName().Version ?? new Version(0, 0)).ToString(3);

    /// <summary>把「我正在运行的版本/路径/PID」写到实例文件，供外部壳与运维脚本判断。</summary>
    private static void WriteInstanceInfo()
    {
        try
        {
            var dir = Path.GetDirectoryName(InstanceFile)!;
            Directory.CreateDirectory(dir);
            File.WriteAllText(InstanceFile,
                JsonSerializer.Serialize(new
                {
                    pid = Environment.ProcessId,
                    version = MyVersion,
                    path = Environment.ProcessPath ?? "",
                }));
        }
        catch (Exception ex) { AppLog.Info("[MAIN] 写实例信息失败：" + ex.Message); }
    }

    private static void CleanupInstanceFile()
    {
        try
        {
            if (!File.Exists(InstanceFile)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(InstanceFile));
            if (doc.RootElement.TryGetProperty("pid", out var pidEl)
                && pidEl.TryGetInt32(out var pid)
                && pid == Environment.ProcessId)
                File.Delete(InstanceFile);
        }
        catch { }
    }

    // ---------------------------------------------------------------- 阻塞与退出

    private static void WaitForExitSignal()
    {
        try
        {
            Console.CancelKeyPress += (_, e) =>
            {
                e.Cancel = true;       // 不让运行时硬杀，走优雅退出
                AppLog.Info("[MAIN] 收到 Ctrl+C");
                ExitSignal.Set();
            };
        }
        catch (Exception ex) { AppLog.Info("[MAIN] 注册 Ctrl+C 失败：" + ex.Message); }

        // 控制台关闭 / 外部 kill：能收到就尽量留一条日志
        try
        {
            AppDomain.CurrentDomain.ProcessExit += (_, _) =>
            {
                AppLog.Info("[MAIN] 收到 ProcessExit 信号");
                ExitSignal.Set();
            };
        }
        catch (Exception ex) { AppLog.Info("[MAIN] 注册 ProcessExit 失败：" + ex.Message); }

        AppLog.Info("[MAIN] 进程进入阻塞等待（Ctrl+C / 结束进程 即退出）");
        ExitSignal.Wait();
    }

    // ---------------------------------------------------------------- 崩溃日志

    private static void RegisterCrashHandlers()
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
            AppLog.Error("[CRASH] AppDomain 未处理异常", e.ExceptionObject as Exception);

        TaskScheduler.UnobservedTaskException += (_, e) =>
        {
            AppLog.Error("[CRASH] 后台任务未观察异常", e.Exception);
            e.SetObserved();
        };
    }
}
