const { app, BrowserWindow, ipcMain, shell, screen } = require("electron");

// ★ Electron 是 GUI 程序，console 不进控制台；先建日志文件，后面所有步骤都记录
const fsLog = require("fs");
const pathMod = require("path");

/** 打包态默认 userData：不能调 app.getPath（Electron 44 在 ready 前会原生崩溃）。 */
function defaultUserDataDir() {
  if (!app.isPackaged) return pathMod.join(__dirname, "userdata");
  const base =
    process.env.APPDATA || process.env.LOCALAPPDATA || process.env.USERPROFILE || process.cwd();
  return pathMod.join(base, "AgentTeams");
}
let startupLogPath = null;
function logPathResolve() {
  if (startupLogPath) return startupLogPath;
  try {
    const envDir = process.env.AGENTTEAMS_USERDATA;
    startupLogPath = envDir
      ? pathMod.join(envDir, "startup.log")
      : app.isPackaged
        ? pathMod.join(defaultUserDataDir(), "startup.log")
        : pathMod.join(__dirname, "startup.log");
  } catch {
    startupLogPath = pathMod.join(process.env.TEMP || process.cwd(), "agentteams-startup.log");
  }
  return startupLogPath;
}
function log() {
  try {
    fsLog.appendFileSync(logPathResolve(), new Date().toISOString() + " " +
      Array.prototype.map.call(arguments, (a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
  } catch { /* ignore */ }
}

// 桌面快捷方式继承的是 Explorer 的环境；从注册表刷新 PATH，
// 等价于“从新终端启动”，不扫描磁盘、不猜安装目录。
try {
  const { refreshWindowsEnv } = require("./env-refresh");
  const env = refreshWindowsEnv(log);
  if (env.changed) log("env-refresh", env);
} catch (e) {
  log("env-refresh failed", String(e));
}
// 端口：可用环境变量覆盖，避免端口被占时整个应用起不来
const BACKEND_PORT = Number(process.env.AGENTTEAMS_PORT || 47822);
const CDP_PORT = String(process.env.AGENTTEAMS_CDP_PORT || "9222");
// 运行时数据（会话存档 / 沙箱 HOME/TMP）统一放到工作区之外，工作区只留工程文件
// 打包后不能写 D:\AgentTeamsRuntime（新电脑可能没有 D 盘/权限），放 userData。
const RUNTIME_DIR =
  process.env.AGENTTEAMS_RUNTIME_DIR ||
  (app.isPackaged ? pathMod.join(defaultUserDataDir(), "runtime") : "D:\\AgentTeamsRuntime");

/** 打包后 backend-ts / vendor 在 resources 下；开发时在项目根。 */
function runtimeRoot() {
  const res = process.resourcesPath || "";
  if (res && fsLog.existsSync(pathMod.join(res, "backend-ts", "server.ts"))) return res;
  return pathMod.join(__dirname, "..");
}

/** 可写数据库：开发用 Release/data；打包后复制 seed 到 userData。 */
function resolveDbPath() {
  if (process.env.AGENTTEAMS_DB) return process.env.AGENTTEAMS_DB;
  if (!app.isPackaged) return pathMod.join(__dirname, "..", "Release", "data", "agentteams.db");
  const dir = pathMod.join(app.getPath("userData"), "data");
  const target = pathMod.join(dir, "agentteams.db");
  try {
    fsLog.mkdirSync(dir, { recursive: true });
    if (!fsLog.existsSync(target)) {
      const seed = pathMod.join(process.resourcesPath || "", "seed", "agentteams.db");
      if (fsLog.existsSync(seed)) fsLog.copyFileSync(seed, target);
    }
  } catch (e) {
    log("准备数据库失败", String(e));
  }
  return target;
}
try {
  fsLog.mkdirSync(RUNTIME_DIR, { recursive: true });
  fsLog.mkdirSync(pathMod.join(RUNTIME_DIR, "sandbox-home"), { recursive: true });
  fsLog.mkdirSync(pathMod.join(RUNTIME_DIR, "sandbox-tmp"), { recursive: true });
  fsLog.mkdirSync(pathMod.join(RUNTIME_DIR, ".claw"), { recursive: true });
} catch (e) {
  log("建运行时目录失败", String(e));
}
const net = require("net");

/** 端口是否可用（能 bind 就算空闲） */
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

/** 从 start 开始找一个空闲端口（最多试 20 个） */
async function findFreePort(start) {
  for (let p = start; p < start + 20; p++) {
    if (await portFree(p)) return p;
  }
  return start;
}

log("=== main.js loaded ===", "backend_port=" + BACKEND_PORT, "cdp_port=" + CDP_PORT);
process.on("uncaughtException", (e) => { log("uncaughtException", (e && e.stack) || String(e)); });
process.on("unhandledRejection", (e) => { log("unhandledRejection", (e && e.stack) || String(e)); });

// ★ 本机 %APPDATA%/%LOCALAPPDATA% 的 ACL 有限制（WebView2 就栽在这上面），
//   Electron 也需要可写的 userData，否则会静默崩溃退出。统一放到程序目录下。
try {
  app.commandLine.appendSwitch("enable-gpu-rasterization");
  app.commandLine.appendSwitch("enable-zero-copy");
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
  // 开发态开启 CDP：外部可用 http://127.0.0.1:9222 直接连接当前窗口，
  // 不必再另起一个 Electron 实例（另起会抢端口/干扰正在用的窗口）
  if (!app.isPackaged) {
    app.commandLine.appendSwitch("remote-debugging-port", CDP_PORT);
  }
  log("GPU switches applied");
} catch (e) { log("gpu switch 失败", String(e)); }

// 任务栏分组：必须显式设置，否则 Windows 会显示默认图标/重复分组
try {
  app.setAppUserModelId("AgentTeams.Desktop");
  log("AppUserModelId set");
} catch (e) { log("setAppUserModelId 失败", String(e)); }

try {
  // 测试/多实例：允许用环境变量把 userData 挪走，避免抢同一个 Chromium profile。
  // 打包态不能放 __dirname（在 app.asar 里，不是真实目录）。
  const defaultUserData = defaultUserDataDir();
  const userDataDir = process.env.AGENTTEAMS_USERDATA || defaultUserData;
  app.setPath("userData", userDataDir);
  log("userData =", app.getPath("userData"));
} catch (e) { log("setPath userData 失败", String(e)); }
try {
  const defaultSessionData = defaultUserDataDir();
  const sessionDataDir = process.env.AGENTTEAMS_USERDATA || defaultSessionData;
  app.setPath("sessionData", sessionDataDir);
  log("sessionData ok");
  // 打包版里可能没有 userdata 目录：Chromium 写 DevToolsActivePort 会失败
  try {
    fsLog.mkdirSync(sessionDataDir, { recursive: true });
  } catch (e) { log("建 userdata 目录失败", String(e)); }
} catch (e) { log("setPath sessionData 失败", String(e)); }
log("electron", process.versions.electron, "chromium", process.versions.chrome);

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { connectLsp, closeAllLsp, writeLspReport } = require("./lsp-host");
// DAP 调试器宿主（2026-12-22）：起调试适配器子进程，把端口交给渲染进程
const { connectDap, closeAllDap } = require("./dap-host");

async function invoke(info, cmd, payload = {}) {
  const res = await fetch(`http://127.0.0.1:${info.port}/cmd`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-AT-Token": info.token },
    body: JSON.stringify({ cmd, id: `${cmd}#${Date.now()}`, ...payload }),
  });
  const j = await res.json();
  // 新协议 { rpcId, ok, value | error }：这里转回渲染层一直用的 { data, error }
  if (j && typeof j.ok === "boolean") {
    if (j.ok) return { cmd, data: j.value, error: null, id: j.rpcId || "" };
    return {
      cmd,
      data: null,
      error: j.error?.message || `HTTP ${res.status}`,
      code: j.error?.code || "",
      id: j.rpcId || "",
    };
  }
  return j;
}

let win = null;
let tsBackend = null;

// Win11：给无边框窗口上 DWM 圆角 —— Electron 33 的 roundedCorners 是 macOS 专属，
// 这里直接调 dwmapi 设 CORNER_PREFERENCE=ROUND（隐藏 PowerShell 一次性调用）。
// 最大化时系统一律不给圆角，与原生应用行为一致。
function applyDwmRound(w) {
  try {
    const hwnd = w.getNativeWindowHandle().readBigUInt64LE(0);
    // ★ 本机 %TEMP% 的 ACL 对 Electron 的子进程有限制，Add-Type 编译会「访问被拒绝」
    //   （WebView2 当年就是这个问题）——把临时目录指到应用自己的 userdata（必然可写）。
    const tmp = path.join(app.getPath("userData"), "dwm-tmp");
    try { fs.mkdirSync(tmp, { recursive: true }); } catch { /* ignore */ }
    const script =
      `$env:TMP='${tmp}';$env:TEMP='${tmp}';` +
      "Add-Type -Namespace W -Name D -MemberDefinition '[DllImport(\"dwmapi.dll\")]public static extern int DwmSetWindowAttribute(IntPtr h,int a,ref int v,int s);';" +
      `[W.D]::DwmSetWindowAttribute([IntPtr]${hwnd},33,[ref]2,4)`;
    const b64 = Buffer.from(script, "utf16le").toString("base64");
    const p = spawn("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", b64],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let errTxt = "";
    p.stdout?.on("data", () => {});
    p.stderr?.on("data", (d) => (errTxt += d));
    p.on("error", (e) => log("dwm spawn error", String(e)));
    p.on("exit", (code) => log("dwm round hwnd=" + hwnd, "exit=" + code, errTxt.trim() || "ok"));
  } catch (e) { log("dwm round 异常", String(e)); }
}

// ================================================================
// 面板入口悬浮窗（2026-12-24）
//
// ★ 为什么必须是真窗口，不能是主窗口里的一块 DOM：
//   Electron 只在窗口矩形里画内容，窗口边界外的像素根本不渲染；主窗口的
//   .app 又是 overflow:hidden，CSS 负偏移一律被裁掉（用户两次看到「被切掉」
//   就是这么来的）。所以「放到主窗口外」只能靠一个独立的 BrowserWindow。
//
// ★ 形状：白色圆角卡片（用户同日追加：「不要长方形，加上圆角，还是改为白色卡片」，
//   之后又给了参考图：「参考这个改」→ 圆角方块 chip；2026-12-25「有点太大了」
//   → 整体缩回 44×268、圆角 22、30×30 chip）。
//   窗口本身**透明**、hasShadow 关掉，卡片的圆角与投影全部由 CSS 画 ——
//   窗口矩形是方的，系统阴影/系统材质都跟着矩形走，只会得到一块方块。
//   所以窗口比卡片四周各大 RAIL_PAD，那一圈透明区专门留给投影。
//
// ★ 位置：卡片贴主窗口右缘外 RAIL_GAP，**垂直居中**；主窗口移动/缩放时跟着走；
//   屏幕右边放不下就换到主窗口左侧；主窗口最大化（左右都没空间）就压在窗口右缘内侧。
//
// ★ 焦点：focusable:false → 点浮窗不抢主窗口焦点，聊天输入不会被打断；
//   Windows 上这个选项顺带等于 skipTaskbar（浮窗不出现在任务栏 / Alt-Tab）。
// ================================================================
let railWin = null;
let railState = { visible: false };
const RAIL_CARD_W = 44; // 卡片宽（CSS 里 44px，圆角 22 = 上下两端全圆的胶囊）
const RAIL_CARD_H = 268; // 卡片高（CSS 里 268px：边框 2 + 内边距 12 + 7×30 + 分隔线 9 + 7 个 5px 间隙）
const RAIL_PAD = 8; // 卡片四周留给投影的透明边
const RAIL_GAP = 6; // 卡片与主窗口边缘的间隙（用户：「再靠近一点」）
const RAIL_WIN_W = RAIL_CARD_W + RAIL_PAD * 2;
const RAIL_WIN_H = RAIL_CARD_H + RAIL_PAD * 2;

function createRailWindow() {
  if (railWin && !railWin.isDestroyed()) return railWin;
  try {
    railWin = new BrowserWindow({
      width: RAIL_WIN_W,
      height: RAIL_WIN_H,
      show: false,
      frame: false,
      transparent: true, // 圆角只能靠 CSS 画 → 窗口必须透明
      hasShadow: false, // 系统阴影是方的，会把圆角漏出来
      alwaysOnTop: true,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      fullscreenable: false,
      roundedCorners: false,
      backgroundColor: "#00000000",
      title: "面板页面",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
  } catch (e) {
    log("rail window 创建失败", String(e));
    railWin = null;
    return null;
  }
  railWin.on("closed", () => { railWin = null; });
  try {
    railWin.loadFile(path.join(__dirname, "rail", "rail.html")).catch((e) => log("rail load 失败", String(e)));
  } catch (e) {
    log("rail load 异常", String(e));
  }
  log("rail window 已创建", "card=" + RAIL_CARD_W + "x" + RAIL_CARD_H, "win=" + RAIL_WIN_W + "x" + RAIL_WIN_H);
  return railWin;
}

/** 卡片贴主窗口右缘外侧并垂直居中；右边放不下换左边；都没有就压在窗口右缘内侧。 */
function positionRail() {
  if (!win || win.isDestroyed() || !railWin || railWin.isDestroyed()) return;
  const b = win.getBounds();
  let wa = b;
  try { wa = screen.getDisplayMatching(b).workArea; } catch { /* ignore */ }
  // 卡片在窗口里居中 → 窗口左缘 = 卡片左缘 - RAIL_PAD
  const rightX = b.x + b.width + RAIL_GAP - RAIL_PAD;
  const leftX = b.x - RAIL_GAP - RAIL_CARD_W - RAIL_PAD;
  let x;
  if (rightX + RAIL_WIN_W <= wa.x + wa.width) x = rightX;
  else if (leftX >= wa.x) x = leftX;
  else x = wa.x + wa.width - RAIL_WIN_W - 4;
  // 垂直居中：让卡片的中心对准主窗口的中心
  let y = b.y + Math.round((b.height - RAIL_CARD_H) / 2) - RAIL_PAD;
  if (y + RAIL_WIN_H > wa.y + wa.height) y = wa.y + wa.height - RAIL_WIN_H;
  if (y < wa.y) y = wa.y;
  try {
    railWin.setBounds({ x: Math.round(x), y: Math.round(y), width: RAIL_WIN_W, height: RAIL_WIN_H });
  } catch { /* ignore */ }
}

/** 只有主窗口在前台时才显示浮窗 —— 否则它会孤零零飘在别的应用上面。 */
function applyRailVisibility() {
  if (!railWin || railWin.isDestroyed()) return;
  const focused = !!win && !win.isDestroyed() && win.isFocused() && !win.isMinimized();
  if (railState.visible && focused) {
    positionRail();
    if (!railWin.isVisible()) {
      try { railWin.showInactive(); } catch { /* ignore */ }
    }
  } else if (railWin.isVisible()) {
    try { railWin.hide(); } catch { /* ignore */ }
  }
}

/** 主进程 → 浮窗：当前该高亮哪个页面 / 外部编辑器能不能用。 */
function pushRailState() {
  if (!railWin || railWin.isDestroyed()) return;
  try { railWin.webContents.send("rail:state", { ...railState }); } catch { /* ignore */ }
}

/**
 * 启动 TypeScript 后端（backend-ts/server.ts）。
 *
 * ★ 进程守护（P1，2026-11-13）
 *   以前后端一崩，Electron 只会打一行 "TS 后端退出"，然后：
 *     · global.__bridge 还指着死端口 → 界面所有按钮无响应；
 *     · 没有重启 → 用户只能关掉应用重开，"无人值守"根本谈不上。
 *   现在：
 *     · 意外退出 → 按 1s / 2s / 4s … 退避重启（10 分钟内最多 5 次）；
 *     · 重启成功 → 更新 bridge 并刷新窗口（前端重新握手）；
 *     · 主动退出（关窗 / Cmd+Q）→ 不重启，避免"关不掉"。
 *   服务端那边配合做"重启后按账本恢复"（server.ts 的 recoverRunsOnBoot）。
 */

let quitting = false;
/** @type {null | { db: string, port: number, child: any, restarts: number[], timer: any }} */
let tsSupervisor = null;

function tsLogToFile(tag, text) {
  try {
    const tsLogPath = pathMod.join(__dirname, "..", "Release", "data", "ts-backend.log");
    fs.appendFileSync(
      tsLogPath,
      `[${new Date().toISOString()}] ${tag} ${String(text).slice(0, 800)}\n`,
      "utf8",
    );
  } catch {
    /* ignore */
  }
}

/**
 * 起一个 TS 后端进程并等它健康。
 * @returns {Promise<{child: any, port: number}|null>}
 */
async function launchTsBackend(db, preferredPort) {
  const root = runtimeRoot();
  const tsEntry = pathMod.join(root, "backend-ts", "server.ts");
  if (!fs.existsSync(tsEntry)) {
    log("找不到 TS 后端入口", tsEntry);
    return null;
  }
  // 优先用随包 Node 24；没有就用 Electron 自己的 Node（需要 ELECTRON_RUN_AS_NODE）
  const bundledNode = pathMod.join(root, "vendor", "node", "node.exe");
  const useBundled = fs.existsSync(bundledNode);
  const nodeExe = useBundled ? bundledNode : process.execPath;
  const port = await findFreePort(preferredPort || BACKEND_PORT);

  const child = spawn(
    nodeExe,
    // --expose-internals：harness 的 native 插件（node-addon-require-builtin）需要它
    ["--expose-internals", "--experimental-strip-types", tsEntry],
    {
      cwd: root,
      windowsHide: true,
      env: Object.assign({}, process.env, {
        ELECTRON_RUN_AS_NODE: useBundled ? "" : "1",
        AT_ROOT: root,
        AT_DB: db,
        AT_TS_PORT: String(port),
        AT_NODE_EXE: process.execPath,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  tsBackend = child;
  child.stdout.on("data", (d) => {
    const line = String(d).trim();
    if (line) { log("[ts]", line.slice(0, 300)); tsLogToFile("[out]", line); }
  });
  child.stderr.on("data", (d) => {
    const line = String(d).trim();
    if (line && !line.includes("ExperimentalWarning")) { log("[ts!]", line.slice(0, 300)); tsLogToFile("[err]", line); }
  });

  log("TS 后端监听", port);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return { child, port };
    } catch {
      /* 还没起来 */
    }
    if (child.exitCode !== null) break;
  }
  try { child.kill(); } catch { /* ignore */ }
  return null;
}

/** 后端意外退出：退避重启；主动退出则什么都不做 */
function onTsBackendExit(code) {
  const sup = tsSupervisor;
  if (!sup) return;
  tsLogToFile("[exit]", String(code));
  // 端口没了：先让渲染进程的所有调用立刻失败，而不是等 90s 超时
  global.__bridge = null;
  if (quitting) return;

  const now = Date.now();
  sup.restarts = sup.restarts.filter((t) => now - t < 10 * 60 * 1000);
  if (sup.restarts.length >= 5) {
    log("TS 后端 10 分钟内崩了 5 次，停止自动重启（请查看 Release/data/ts-backend.log）");
    tsLogToFile("[restart]", "give-up after 5 crashes");
    return;
  }
  sup.restarts.push(now);
  const delay = Math.min(30000, 1000 * Math.pow(2, sup.restarts.length - 1));
  log(`TS 后端退出（${code}），${delay}ms 后第 ${sup.restarts.length} 次重启`);
  clearTimeout(sup.timer);
  sup.timer = setTimeout(async () => {
    if (quitting) return;
    const r = await launchTsBackend(sup.db, sup.port);
    if (!r) {
      // 起不来也算一次失败，继续退避（不无限递归：restarts 会累积到上限）
      onTsBackendExit("launch-failed");
      return;
    }
    sup.child = r.child;
    sup.port = r.port;
    r.child.on("exit", (c) => onTsBackendExit(c));
    global.__bridge = { port: r.port, token: "", exe: "typescript" };
    log("TS 后端已恢复", r.port);
    tsLogToFile("[restart]", "ok port=" + r.port);
    // 让前端重新握手/拉一次全量状态（内存里的流已经随进程没了）
    try { win?.webContents.reloadIgnoringCache(); } catch { /* ignore */ }
  }, delay);
}

async function startTsBackend(db) {
  const r = await launchTsBackend(db, BACKEND_PORT);
  if (!r) return null;
  tsSupervisor = { db, port: r.port, child: r.child, restarts: [], timer: null };
  r.child.on("exit", (code) => onTsBackendExit(code));
  return r.port;
}
async function createWindow() {
  // ── 后端：只有 TypeScript（backend-ts/server.ts）──
  // 2026-11-24：C# 旧后端（AgentTeams/）已删除，Rust 的 at-server 更早就没了。
  // 现在没有任何回退后端：TS 起不来就明确报错退出，不再偷偷起一套行为不同的实现。
  const db = resolveDbPath();
  const tsPort = await startTsBackend(db);
  if (!tsPort) {
    log("TS 后端启动失败（见 Release/data/ts-backend.log）");
    app.quit();
    return;
  }
  const info = { port: tsPort, token: "", exe: "typescript" };
  global.__bridge = info;
  log("后端就绪 port =", info.port, info.exe === "typescript" ? "(TypeScript)" : "(C#)");

  win = new BrowserWindow({
    width: 1520, // 初始宽度回到 1520：卡片墙靠左排正方形卡，右侧空间先空着
    height: 880,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#00000000",
    transparent: true,   // 透明窗口：窗口外形 = 卡片弧线
    hasShadow: false,
    icon: path.join(__dirname, "icon", "icon.ico"), // 应用图标：任务栏 / 窗口（electron/icon/）
    title: "Agent Teams",
    frame: false, // 无边框玻璃壳：React 顶栏即标题栏（拖拽区 + 最小化/最大化/关闭）
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // ★ 2026-11-22：内置浏览器标签要能开 localhost 的页面（照 DSH 的做法：
      //   Desktop 用 Electron <webview>，Web 用 iframe）。不开这个开关，
      //   前端写 <webview src="http://localhost:5173"> 只会渲染成一个空占位。
      webviewTag: true,
    },
  });

  // 最大化状态变化（双击拖拽区 / Win11 贴靠）时同步给渲染进程
  const pushMax = () => {
    try {
      win?.webContents.send("at:push", { push: "win", data: { max: win.isMaximized() } });
    } catch {
      /* ignore */
    }
  };
  win.on("maximize", pushMax);
  win.on("unmaximize", pushMax);
  applyDwmRound(win);

  // 面板入口悬浮窗：独立原生小窗，钉在主窗口右侧外缘（说明见上方那段注释）
  createRailWindow();
  win.on("move", positionRail);
  win.on("resize", positionRail);
  win.on("focus", applyRailVisibility);
  win.on("blur", applyRailVisibility);
  win.on("minimize", applyRailVisibility);
  win.on("restore", applyRailVisibility);
  // ★ 2026-12-25：关主窗口必须把浮窗一起带走。
  //   以前只在 "closed" 里 railWin.close() —— 可浮窗是 closable:false（不让用户关），
  //   程序化 close() 在 Windows 上关不掉它：用户点右上角 X 后，浮窗留在桌面上不消失，
  //   后端也还活着（浮窗不关，window-all-closed 就一直不来，app.quit() 永远不执行）。
  //   现在：close 阶段先藏（退出过程里别闪一下），closed 阶段 destroy 强拆，
  //   并显式退出应用，不再指望 window-all-closed。
  win.on("close", () => {
    try { if (railWin && !railWin.isDestroyed()) railWin.hide(); } catch { /* ignore */ }
  });
  win.on("closed", () => {
    try { if (railWin && !railWin.isDestroyed()) railWin.destroy(); } catch { /* ignore */ }
    railWin = null;
    if (!quitting) {
      quitting = true;
      try { app.quit(); } catch { /* ignore */ }
    }
  });

  const uiIndex = path.join(__dirname, "ui", "index.html");
  log("loadFile", uiIndex);
  await win.loadFile(uiIndex);
  // 把实际后端端口注入页面：/events、/pty 都靠它；以前写死 47900，
  // 主进程换端口（默认 47822）后终端一直“连接中”。
  try {
    await win.webContents.executeJavaScript(
      `window.__AT_BRIDGE__ = ${JSON.stringify({ url: `http://127.0.0.1:${BACKEND_PORT}` })};`,
    );
  } catch {
    /* 注入失败不阻塞 UI */
  }
  win.setMenuBarVisibility(false);

  // ui 产物更新时自动刷新窗口（构建同步到 electron/ui 后无需手动重启）
  let reloadTimer = null;
  try {
    fs.watch(path.join(__dirname, "ui"), { recursive: true }, () => {
      clearTimeout(reloadTimer);
      // 防抖：一次同步（删 assets + 拷贝）会触发一连串事件，静默 300ms 后只重载一次
      reloadTimer = setTimeout(() => {
        try {
          win?.webContents.reloadIgnoringCache();   // 忽略缓存，保证拿到新构建
          console.log("[hot] ui 已更新，窗口已刷新");
        } catch { /* ignore */ }
      }, 300);
    });
  } catch { /* ignore */ }
}

// 窗口控制：无边框壳没有系统标题栏，React 顶栏按钮经此驱动
ipcMain.handle("win:min", () => win?.minimize());
ipcMain.handle("win:max", () => {
  if (!win) return false;
  if (win.isMaximized()) {
    win.unmaximize();
    return false;
  }
  win.maximize();
  return true;
});
ipcMain.handle("win:state", () => (win ? win.isMaximized() : false));
ipcMain.handle("win:close", () => win?.close());

// ── 面板入口悬浮窗（2026-12-24）────────────────────────────────────
// 浮窗点按钮 → 动作转给主窗口的 React（主窗口在 at:push 通道里收 "paneRail"）；
// 主窗口把「当前该高亮哪个页面」推回来 → 主进程再转给浮窗。
ipcMain.handle("rail:action", (_e, action) => {
  const a = String(action || "");
  try {
    win?.webContents.send("at:push", { push: "paneRail", data: { action: a } });
  } catch { /* ignore */ }
  return true;
});
ipcMain.handle("rail:state", (_e, state) => {
  railState = { ...(state || {}) };
  pushRailState();
  applyRailVisibility();
  return true;
});

// ★ v37.0：文件夹选择 / 资源管理器 —— 后端的 pickFolder 在无窗口模式下不工作，
//   Electron 有原生对话框，直接把**真实路径**交给 React（工作区必须绑定真实路径）
ipcMain.handle("app:openExternal", async (_e, url) => {  const { shell } = require("electron");
  const u = String(url || "");
  if (!/^https?:\/\//i.test(u)) return false;
  await shell.openExternal(u);
  return true;
});

ipcMain.handle("fs:pickFolder", async () => {
  const { dialog } = require("electron");
  const r = await dialog.showOpenDialog(win, {
    title: "选择工作文件夹",
    properties: ["openDirectory", "createDirectory"],
  });
  return r.canceled ? null : r.filePaths[0];
});


ipcMain.handle("fs:reveal", async (_e, target) => {
  try {
    if (!target) return { ok: false };
    const stat = fs.existsSync(target) ? fs.statSync(target) : null;
    if (stat && stat.isDirectory()) {
      const err = await shell.openPath(target);
      return { ok: !err, error: err || "" };
    }
    shell.showItemInFolder(target);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// 外部编辑器（2026-12-19）：渲染进程只给「选哪个」和「打开哪个路径」，
// 命令与可执行文件路径全在 editors.js 的白名单 / 用户挑的那个里，主进程不拼命令行、不走 shell。
const { createEditorRegistry } = require("./editors");
const editorRegistry = () =>
  createEditorRegistry({ storeFile: pathMod.join(defaultUserDataDir(), "editors.json") });
ipcMain.handle("editor:list", () => editorRegistry().list());
ipcMain.handle("editor:open", (_e, payload) =>
  editorRegistry().open(String(payload?.id || ""), String(payload?.target || ""), {
    line: payload?.line,
    column: payload?.column,
  }),
);
ipcMain.handle("editor:choose", async () => {
  const { dialog } = require("electron");
  const r = await dialog.showOpenDialog(win, {
    title: "选择编辑器",
    properties: ["openFile"],
    filters:
      process.platform === "win32"
        ? [{ name: "可执行文件", extensions: ["exe"] }]
        : [{ name: "所有文件", extensions: ["*"] }],
  });
  const picked = r?.filePaths?.[0];
  if (r?.canceled || !picked) return { ok: false, canceled: true };
  return editorRegistry().setCustom(picked);
});

// 渲染进程 → 后端
ipcMain.handle("at:invoke", async (_e, cmd, payload) => {
  const info = global.__bridge;
  if (!info) return null;
  try {
    return await invoke(info, cmd, payload);
  } catch {
    return null;
  }
});

// Monaco / LSP：主进程起语言服务器，stdin/stdout 经过 MessagePort 交给页面
ipcMain.handle("lsp:connect", connectLsp);
ipcMain.handle("lsp:report", (_event, lang) => writeLspReport(lang));

// DAP 调试器：dap:connect 起适配器，dap:port 把端口转交给页面（见 preload.js）
// 故意写成 ipcMain.handle 字面量 —— 和上面的 lsp:connect 一个路子，
// 这样 verify-electron-ipc 的三向对账能直接扫到（它只认 main.js 里的字面量）。
ipcMain.handle("dap:connect", connectDap);

ipcMain.handle("app:restart", async () => {
  // 页面主动重启：让新的 main/preload 生效（例如 LSP 更新后）。
  setImmediate(() => {
    try {
      app.relaunch({ args: process.argv.slice(1) });
    } catch {
      /* ignore */
    }
    app.exit(0);
  });
  return { ok: true };
});

// 每 90ms 推一次会话流：300ms 会让流式文字一跳一跳，看起来“卡顿”
setInterval(async () => {
  const info = global.__bridge;
  if (!info || !win) return;
  try {
    const msg = await invoke(info, "thread");
    if (msg?.data) win.webContents.send("at:push", { push: "thread", data: msg.data });
  } catch {
    /* ignore */
  }
}, 90);

app.whenReady().then(createWindow);
app.on("child-process-gone", (_e, details) => {
  log("child-process-gone", details && details.type, details && details.reason, details && details.exitCode);
});
app.on("window-all-closed", () => {
  log("window-all-closed，应用退出");
  quitting = true;
  try {
    if (tsSupervisor) {
      clearTimeout(tsSupervisor.timer);
      tsSupervisor.child?.kill();
    }
    closeAllLsp();
    closeAllDap();
  } catch {
    /* ignore */
  }

  app.quit();
});
app.on("before-quit", () => {
  quitting = true;
  try {
    if (tsSupervisor) {
      clearTimeout(tsSupervisor.timer);
      tsSupervisor.child?.kill();
    }
    closeAllLsp();
    closeAllDap();
  } catch {
    /* ignore */
  }

});
