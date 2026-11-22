const { app, BrowserWindow, ipcMain, shell } = require("electron");

// ★ Electron 是 GUI 程序，console 不进控制台；先建日志文件，后面所有步骤都记录
const fsLog = require("fs");
const pathMod = require("path");
const logPath = pathMod.join(__dirname, "startup.log");
function log() {
  try {
    fsLog.appendFileSync(logPath, new Date().toISOString() + " " +
      Array.prototype.map.call(arguments, (a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
  } catch { /* ignore */ }
}
// 端口：可用环境变量覆盖，避免端口被占时整个应用起不来
const BACKEND_PORT = Number(process.env.AGENTTEAMS_PORT || 47822);
const CDP_PORT = String(process.env.AGENTTEAMS_CDP_PORT || "9222");
// 运行时数据（会话存档 / 沙箱 HOME/TMP）统一放到工作区之外，工作区只留工程文件
// 打包后不能写 D:\AgentTeamsRuntime（新电脑可能没有 D 盘/权限），放 userData。
const RUNTIME_DIR =
  process.env.AGENTTEAMS_RUNTIME_DIR ||
  (app.isPackaged ? pathMod.join(app.getPath("userData"), "runtime") : "D:\\AgentTeamsRuntime");

/** 打包后 backend-ts / vendor 在 resources 下；开发时在项目根。 */
function runtimeRoot() {
  const res = process.resourcesPath || "";
  if (res && fsLog.existsSync(pathMod.join(res, "backend-ts", "server.ts"))) return res;
  return pathMod.join(__dirname, "..");
}

/** 可写数据库：开发用 Release/data；打包后复制 seed 到 userData。 */
function resolveDbPath() {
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

app.setPath("userData", pathMod.join(__dirname, "userdata"));
  log("userData =", app.getPath("userData"));
} catch (e) { log("setPath userData 失败", String(e)); }
try {
  app.setPath("sessionData", pathMod.join(__dirname, "userdata"));
  log("sessionData ok");
  // 打包版里可能没有 userdata 目录：Chromium 写 DevToolsActivePort 会失败
  try {
    fsLog.mkdirSync(pathMod.join(__dirname, "userdata"), { recursive: true });
  } catch (e) { log("建 userdata 目录失败", String(e)); }
} catch (e) { log("setPath sessionData 失败", String(e)); }
log("electron", process.versions.electron, "chromium", process.versions.chrome);

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

// 后端可执行文件：优先同级目录，其次开发目录
function backendPath() {
  // ★ 优先用 Release（发布版、也是用户数据目录），Debug 只做开发兜底，
  //   否则 Electron 起的后端会读另一套 data（会话/身份卡/记忆都对不上）
  const candidates = [
    path.join(process.resourcesPath || "", "backend", "AgentTeams.exe"),
    path.join(__dirname, "..", "Release", "AgentTeams.exe"),
    path.join(__dirname, "..", "AgentTeams", "bin", "Debug", "net8.0-windows", "AgentTeams.exe"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function readBridgeInfo(exe) {
  const dir = path.dirname(exe);
  const candidates = [
    path.join(dir, "data", "agentteams-bridge.json"),
    path.join(require("os").tmpdir(), "agentteams-bridge.json"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      /* ignore */
    }
  }
  return null;
}

async function waitForBridge(exe, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const info = readBridgeInfo(exe);
    // ★ 桥文件可能是上一次运行留下的（端口/令牌都对不上）——必须真发一次 ping 才算就绪
    if (info?.port && info?.token) {
      try {
        const r = await invoke(info, "ping");
        if (r?.data?.ok === true) return info;
        log("桥文件存在但 ping 不通，继续等…");
      } catch (e) {
        log("桥文件存在但连接失败：", String(e));
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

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
let backend = null;
let tsBackend = null;

// Win11：给无边框窗口上 DWM 圆角 —— Electron 33 的 roundedCorners 是 macOS 专属，
// 这里直接调 dwmapi 设 CORNER_PREFERENCE=ROUND（隐藏 PowerShell 一次性调用）。
// 最大化时系统一律不给圆角，与原生应用行为一致。
function applyDwmRound(w) {
  try {
    const hwnd = w.getNativeWindowHandle().readBigUInt64LE(0);
    // ★ 本机 %TEMP% 的 ACL 对 Electron 的子进程有限制，Add-Type 编译会「访问被拒绝」
    //   （WebView2 当年就是这个问题）——把临时目录指到应用自己的 userdata（必然可写）。
    const tmp = path.join(__dirname, "userdata");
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
  const exe = backendPath();   // C# 后端（--classic 回退用）

  // ── 后端选择：只走 TypeScript（backend-ts/server.ts）──
  // Rust 的 at-server 已彻底移除：它把输出预算硬编码成 4096 / 800，
  // 与 TS 侧按模式分预算（工作 16384 / 聊天 4096）不一致，
  // 而且同一份库里还留着第二套命令实现，容易出现"两套后端行为不同"的坑。
  // --classic / AT_BACKEND=csharp 仍可回退到 C# 后端。
  let info;

  {
    const db = resolveDbPath();
    const tsPort = await startTsBackend(db);
    if (tsPort) {
      info = { port: tsPort, token: "", exe: "typescript" };
    } else {
      log("TS 后端启动失败，回退 C# 后端");
    }
  }

  if (!info) {
    // C# 后端（无窗口模式）
    if (!exe) {
      log("找不到任何后端（没有 AgentTeams.exe）");
      app.quit();
      return;
    }
    log("backend exe =", exe);
    backend = spawn(exe, ["--serve"], {
      cwd: path.dirname(exe),
      windowsHide: true,
      env: Object.assign({}, process.env, { AGENTTEAMS_MULTI: "1" }),
    });
    backend.on("exit", (code) => console.log("后端退出", code));

    info = await waitForBridge(exe);
    if (!info) {
      log("后端桥没有起来（20s 超时）"); console.error("后端桥没有起来");
      app.quit();
      return;
    }
  }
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

  const uiIndex = path.join(__dirname, "ui", "index.html");
  log("loadFile", uiIndex);
  await win.loadFile(uiIndex);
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

// ★ v37.0：文件夹选择 / 资源管理器 —— 后端的 pickFolder 在无窗口模式下不工作，
//   Electron 有原生对话框，直接把**真实路径**交给 React（工作区必须绑定真实路径）
ipcMain.handle("app:openExternal", async (_e, url) => {
  const { shell } = require("electron");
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

// 选文件（默认文本/文档类），返回绝对路径数组
ipcMain.handle("fs:pickFile", async (_e, opts) => {
  const { dialog } = require("electron");
  const filters = (opts && opts.filters) || [
    { name: "文档", extensions: ["md", "txt", "json", "yaml", "yml", "csv", "log"] },
    { name: "全部", extensions: ["*"] },
  ];
  const r = await dialog.showOpenDialog(win, {
    properties: opts && opts.multi ? ["openFile", "multiSelections"] : ["openFile"],
    filters,
  });
  return r.canceled ? [] : r.filePaths;
});

// 读文本文件（限制 2MB）
ipcMain.handle("fs:readText", async (_e, target) => {
  try {
    const st = fs.statSync(target);
    // 不限长度：整份读入（用户要求不截断）
    return { ok: true, text: fs.readFileSync(target, "utf8"), name: path.basename(target), size: st.size };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// 扫描本机 skill 目录（每个 skill = 含 SKILL.md 的子目录）
ipcMain.handle("skills:list", async (_e, extraRoots) => {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const roots = [
    path.join(app.getPath("userData"), "skills"),   // 应用自己的（导入的 skill 落这里，一定可写）
    path.join(home, ".dsh", "skills"),
    path.join(home, ".claude", "skills"),
    path.join(home, ".codex", "skills"),
    path.join(home, ".claw", "skills"),
  ];
  // 调用方（前端）可以额外传目录进来（例如工作区路径）
  for (const p of Array.isArray(extraRoots) ? extraRoots : []) {
    if (p) roots.push(p);
  }
  // 各磁盘根下找名字里带 skill 的目录（深度 2，带数量上限，避免扫盘卡顿）
  const SKIP = new Set(["Windows", "Program Files", "Program Files (x86)", "ProgramData", "$Recycle.Bin", "node_modules", "System Volume Information"]);
  const cap = { n: 0 };
  const looksLikeSkills = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true });

 } catch { return false; }
    let skillMd = 0, sub = 0;
    for (const e of ents.slice(0, 300)) {
      if (e.isFile() && e.name.toLowerCase() === "skill.md") skillMd++;
      if (e.isDirectory()) {
        sub++;
        if (fs.existsSync(path.join(dir, e.name, "SKILL.md"))) skillMd++;
      }
    }
    return skillMd > 0 && (skillMd >= 1 && sub >= 1);
  };
  try {
    for (const d of fs.readdirSync("D:\\", { withFileTypes: true })) {
      if (!d.isDirectory() || SKIP.has(d.name) || cap.n > 250) continue;
      const lvl1 = path.join("D:\\", d.name);
      cap.n++;
      if (/skill/i.test(d.name) && looksLikeSkills(lvl1)) { roots.push(lvl1); continue; }
      let subs = [];
      try { subs = fs.readdirSync(lvl1, { withFileTypes: true }); } catch { continue; }
      for (const sd of subs) {
        if (!sd.isDirectory() || cap.n > 250) continue;
        if (!/skill/i.test(sd.name)) continue;
        const lvl2 = path.join(lvl1, sd.name);
        cap.n++;
        if (looksLikeSkills(lvl2)) roots.push(lvl2);
      }
    }
  } catch { /* ignore */ }

  const out = [];
  const seen = new Set();
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const md = path.join(root, d.name, "SKILL.md");
      if (!fs.existsSync(md)) continue;
      const key = d.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let meta = {};
      try {
        const head = fs.readFileSync(md, "utf8").slice(0, 4000);
        const fm = head.match(/^---\n([\s\S]*?)\n---/);
        if (fm) {
          for (const line of fm[1].split("\n")) {
            const kv = line.match(/^([a-zA-Z_-]+):\s*(.+)$/);
            if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
          }
        }
      } catch { /* ignore */ }
      out.push({ name: meta.name || d.name, description: (meta.description || "").slice(0, 160), path: md, root });
    }
  }
  return out;
});

// 导入一个 skill 文件：读 front matter 的 name → ~/.dsh/skills/<name>/SKILL.md
ipcMain.handle("skills:import", async (_e, files) => {
  const list = Array.isArray(files) ? files : files ? [files] : [];
  const root = path.join(app.getPath("userData"), "skills");
  const out = [];
  for (const file of list) {
    try {
      const text = fs.readFileSync(file, "utf8");
      const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      let name = "";
      if (fm) {
        const hit = fm[1].match(/^name:\s*(.+)$/m);
        if (hit) name = hit[1].trim().replace(/^["']|["']$/g, "");
      }
      if (!name) name = path.basename(file).replace(/\.md$/i, "").replace(/\.skill$/i, "");
      name = name.replace(/[\\/:*?"<>|]/g, "-").trim();
      if (!name) { out.push({ ok: false, file, error: "读不到 skill 名字" }); continue; }
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), text, "utf8");
      out.push({ ok: true, name, path: path.join(dir, "SKILL.md") });
    } catch (err) {
      out.push({ ok: false, file, error: String((err && err.message) || err) });
    }
  }
  return out;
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

ipcMain.handle("fs:openPath", async (_e, target) => {
  try {
    if (!target) return { ok: false };
    const err = await shell.openPath(target);
    return { ok: !err, error: err || "" };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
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

ipcMain.handle("at:bridge", () => {
  const info = global.__bridge;
  return info ? { url: `http://127.0.0.1:${info.port}`, token: info.token } : null;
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
  } catch {
    /* ignore */
  }
  try {
    backend?.kill();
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
  } catch {
    /* ignore */
  }
  try {
    backend?.kill();
  } catch {
    /* ignore */
  }
});
