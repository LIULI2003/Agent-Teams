/**
 * LSP host（Electron 主进程）。
 *
 * 职责：把语言服务器子进程的 stdio 接到一个 MessagePort 上，端口交给渲染进程。
 * 渲染进程用 vscode-jsonrpc/browser 在端口上跑 JSON-RPC（见 ui-react/src/monaco/lsp.js）。
 *
 * 为什么放在主进程：渲染进程没有 Node，起不了 tsserver/jdtls；主进程有。
 * 为什么不用后端 /cmd：LSP 是长连接 + 服务端主动推诊断，不是一次请求一次响应。
 */
const { MessageChannelMain, BrowserWindow, app } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const RES = process.resourcesPath || "";
const SUPPORTED = new Set(["typescript", "javascript", "java"]);
let seq = 0;

function isPackaged() {
  try {
    return !!app?.isPackaged;
  } catch {
    return false;
  }
}

/** 临时目录：开发态 .run/tmp；打包后 userData（asar 内不可写）。 */
function tmpDir() {
  const dir = isPackaged() ? path.join(app.getPath("userData"), "lsp-tmp") : path.join(ROOT, ".run", "tmp");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

/** LSP 资产：开发态 .run/ls；打包后 resources/ls。 */
function lspBase() {
  const dev = path.join(ROOT, ".run", "ls");
  if (exists(dev)) return dev;
  return path.join(RES, "ls");
}

/** 随包 node：开发态 vendor/node；打包后 resources/vendor/node。 */
function nodeExe() {
  for (const cand of [
    path.join(ROOT, "vendor", "node", "node.exe"),
    path.join(RES, "vendor", "node", "node.exe"),
  ]) {
    if (exists(cand)) return cand;
  }
  return null;
}

function jdtlsDataDir() {
  const suffix = path.basename(jdtlsBase()) === "jdtls131" ? "jdtls-workspace131" : "jdtls-workspace";
  const dir =
    process.env.AGENTTEAMS_JDTLS_DATA ||
    (isPackaged() ? path.join(app.getPath("userData"), suffix) : path.join(ROOT, ".run", "ls", suffix));
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

/** Maven 本地仓库：本机 C:\Users\LIU\.m2 有 ACL 限制（jdtls m2e 会 AccessDenied），
 *  统一指到工作区/用户目录下的 .run/m2。 */
function mavenRepoDir() {
  const dir = isPackaged() ? path.join(app.getPath("userData"), "m2") : path.join(ROOT, ".run", "m2");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

/** m2e 会读 ~/.m2/settings.xml；把 user.home 指到工作区，避免本机 C:\Users\LIU\.m2 的 ACL。 */
function mavenHomeDir() {
  const home = isPackaged() ? path.join(app.getPath("userData"), "m2home") : path.join(ROOT, ".run", "m2home");
  const dotM2 = path.join(home, ".m2");
  try {
    fs.mkdirSync(dotM2, { recursive: true });
    const settings = path.join(dotM2, "settings.xml");
    if (!exists(settings)) {
      fs.writeFileSync(
        settings,
        `<?xml version="1.0" encoding="UTF-8"?>\n<settings><localRepository>${mavenRepoDir()}</localRepository></settings>\n`,
        "utf8",
      );
    }
  } catch {
    /* ignore */
  }
  return home;
}

const log = (...a) => {
  try {
    fs.appendFileSync(
      path.join(tmpDir(), "lsp-host.log"),
      `${new Date().toISOString()} ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`,
    );
  } catch {
    /* ignore */
  }
};

function ensureTmp() {
  tmpDir();
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/** 从文件往上找工程根（Java / TS / 常见工程标记）。 */
function projectRoot(file) {
  const marks = [
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
    ".project",
    ".classpath",
    "tsconfig.json",
    "jsconfig.json",
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    ".git",
  ];
  let cur = path.dirname(path.resolve(file));
  for (let i = 0; i < 40; i++) {
    for (const mark of marks) if (exists(path.join(cur, mark))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.dirname(path.resolve(file));
}

function firstJavaExe() {
  const explicit = process.env.AGENTTEAMS_JAVA;
  if (explicit) {
    const cand = /java(\.exe)?$/i.test(explicit) ? explicit : path.join(explicit, "bin", "java.exe");
    if (exists(cand)) return cand;
  }
  // jdtls 1.31（ls/jdtls131）搭配 JDK 21 是验证过的组合；JDK 25 会让旧 ASM 报
  // "Unsupported class file major version 69"。优先 JDK21，没有再退回 JDK25。
  for (const base of [path.join(ROOT, ".run"), lspBase()]) {
    for (const dir of ["jdk21", "jdk25"]) {
      try {
        for (const entry of fs.readdirSync(path.join(base, dir))) {
          const cand = path.join(base, dir, entry, "bin", "java.exe");
          if (exists(cand)) return cand;
        }
      } catch {
        /* ignore */
      }
    }
  }
  for (const cand of ["D:/JDK25/bin/java.exe", "D:/JDK21/bin/java.exe", "D:/JDK21/bin/java"]) {
    if (exists(cand)) return cand;
  }
  const envJava = process.env.JAVA_HOME;
  if (envJava) {
    const cand = /java(\.exe)?$/i.test(envJava) ? envJava : path.join(envJava, "bin", "java.exe");
    if (exists(cand)) return cand;
  }
  return null;
}

/** 语言 → 启动参数。只允许白名单，避免渲染进程随便起进程。 */
function jdtlsBase() {
  const alt = path.join(lspBase(), "jdtls131");
  if (exists(path.join(alt, "plugins"))) return alt;
  return path.join(lspBase(), "jdtls");
}

function serverSpec(lang) {
  if (lang === "typescript" || lang === "javascript") {
    const node = nodeExe();
    const cli = path.join(lspBase(), "node_modules/typescript-language-server/lib/cli.mjs");
    if (!node) return { error: "未找到 node（vendor/node 或 resources/vendor/node）" };
    if (!exists(cli)) return { error: "未安装 typescript-language-server（ls/node_modules）" };
    return { program: node, args: [cli, "--stdio"] };
  }
  if (lang === "java") {
    const base = jdtlsBase();
    const launcher = path.join(base, "bin", "jdtls");
    if (!exists(launcher)) return { error: "未安装 jdtls（ls/jdtls）" };
    let launcherJar = "";
    try {
      launcherJar = fs
        .readdirSync(path.join(base, "plugins"))
        .filter((n) => n.startsWith("org.eclipse.equinox.launcher_") && n.endsWith(".jar"))
        .map((n) => path.join(base, "plugins", n))[0] || "";
    } catch {
      launcherJar = "";
    }
    if (!launcherJar) return { error: "jdtls 缺少 launcher jar（ls/jdtls/plugins）" };
    const java = firstJavaExe();
    if (!java) return { error: "未找到 JDK（.run/jdk25、ls/jdk25、JAVA_HOME 或 AGENTTEAMS_JAVA）" };
    const config = path.join(base, "config_win");
    const data = jdtlsDataDir();
    // 直接起 Java，不再依赖 Python 启动器（打包机器不一定有 Python）
    const args = [
      "-Declipse.application=org.eclipse.jdt.ls.core.id1",
      "-Dosgi.bundles.defaultStartLevel=4",
      "-Declipse.product=org.eclipse.jdt.ls.core.product",
      "-Dosgi.checkConfiguration=true",
      `-Dosgi.sharedConfiguration.area=${config}`,
      "-Dosgi.sharedConfiguration.area.readOnly=true",
      "-Dosgi.configuration.cascaded=true",
      `-Dmaven.repo.local=${mavenRepoDir()}`,
      `-Duser.home=${mavenHomeDir()}`,
      "-Xms1G",
      "-Xmx1g",
      "--add-modules=ALL-SYSTEM",
      "--add-opens",
      "java.base/java.util=ALL-UNNAMED",
      "--add-opens",
      "java.base/java.lang=ALL-UNNAMED",
      "-jar",
      launcherJar,
      "-data",
      data,
    ];
    return { program: java, args };
  }
  return { error: `不支持的 LSP 语言: ${lang}` };
}

function writeFrame(stream, msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  try {
    stream.write(`Content-Length: ${body.length}\r\n\r\n`);
    stream.write(body);
  } catch {
    /* 对端已退出 */
  }
}

function readFrames(stream, onMessage) {
  let buf = Buffer.alloc(0);
  let need = -1;
  stream.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (need < 0) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx < 0) return;
        const head = buf.subarray(0, idx).toString("utf8");
        const m = /Content-Length:\s*(\d+)/i.exec(head);
        buf = buf.subarray(idx + 4);
        if (!m) continue;
        need = Number(m[1]);
      }
      if (buf.length < need) return;
      const body = buf.subarray(0, need).toString("utf8");
      buf = buf.subarray(need);
      need = -1;
      try {
        onMessage(JSON.parse(body));
      } catch (e) {
        log("bad frame", String(e));
      }
    }
  });
}

function closeSession(session, reason) {
  if (!session || session.closed) return;
  session.closed = true;
  log("close session", session.lang, session.id, reason || "");
  try {
    session.port.close();
  } catch {
    /* ignore */
  }
  try {
    session.child.kill();
  } catch {
    /* ignore */
  }
  sessions.delete(session.id);
}

const sessions = new Map();

/**
 * 渲染进程请求连接：spawn 服务端 + 建 MessageChannel，把 port2 交给页面。
 * 返回值只带元信息；端口走 webContents.postMessage('lsp:port')，由 preload 转交。
 */
function connectLsp(event, payload = {}) {
  ensureTmp();
  const lang = String(payload.lang || "");
  const file = String(payload.file || "");
  if (!SUPPORTED.has(lang)) return { ok: false, error: `不支持的 LSP 语言: ${lang}` };
  if (!file || !exists(file)) return { ok: false, error: `文件不存在: ${file}` };
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { ok: false, error: "窗口不存在" };

  const root = projectRoot(file);
  const spec = serverSpec(lang);
  if (spec.error) return { ok: false, error: spec.error };

  const id = `lsp-${Date.now()}-${++seq}`;
  const { port1, port2 } = new MessageChannelMain();
  let child;
  try {
    child = spawn(spec.program, spec.args, {
      cwd: spec.cwd || root,
      env: {
        ...process.env,
        TMP: tmpDir(),
        TEMP: tmpDir(),
        TMPDIR: tmpDir(),
        ELECTRON_RUN_AS_NODE: undefined,
        ...(lang === "java" ? { USERPROFILE: mavenHomeDir(), HOME: mavenHomeDir() } : {}),
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    return { ok: false, error: String(e) };
  }

  const session = { id, lang, root, child, port: port1, closed: false, spec };
  sessions.set(id, session);

  const logPath = path.join(tmpDir(), `lsp-${lang}.log`);
  try {
    fs.writeFileSync(logPath, "", "utf8");
  } catch {
    /* ignore */
  }
  session.logPath = logPath;
  child.stderr?.on("data", (d) => {
    try {
      fs.appendFileSync(logPath, d);
    } catch {
      /* ignore */
    }
  });
  child.stdin?.on("error", () => {
    /* 页面先关时 stdin 会 EPIPE，不让它冒成 uncaught */
  });
  child.on("error", (e) => {
    log("child error", lang, String(e));
    try {
      port1.postMessage({ jsonrpc: "2.0", method: "$/agentteams/lspExit", params: { error: String(e) } });
    } catch {
      /* ignore */
    }
    closeSession(session, "spawn-error");
  });
  child.on("exit", (code, signal) => {
    log("child exit", lang, code, signal);
    try {
      port1.postMessage({ jsonrpc: "2.0", method: "$/agentteams/lspExit", params: { code, signal } });
    } catch {
      /* ignore */
    }
    closeSession(session, "exit");
  });

  readFrames(child.stdout, (msg) => {
    try {
      port1.postMessage(msg);
    } catch {
      /* 页面已关 */
    }
  });
  port1.on("message", (e) => writeFrame(child.stdin, e.data));
  port1.on("close", () => closeSession(session, "port-close"));
  port1.start();

  // 等 renderer 把监听挂好再给端口（invoke 返回前会先发；renderer 用 pending 表兜住）
  try {
    win.webContents.postMessage("lsp:port", { id, lang, root }, [port2]);
  } catch (e) {
    closeSession(session, "postMessage-failed");
    return { ok: false, error: String(e) };
  }
  log("start", id, lang, root, spec.program);
  return { ok: true, id, lang, root, logPath };
}

/** 在 main.js 里调用一次。 */
/** 把当前 LSP 会话信息 + 日志尾部写成 JSON，供“报告”按钮导出。
 *  设置 AGENTTEAMS_REPORT_URL 时再 POST 到远端（失败不影响本地文件）。 */
async function writeLspReport(lang = "") {
  const wanted = String(lang || "");
  let session = null;
  for (const s of sessions.values()) {
    if (!wanted || s.lang === wanted) session = s;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(tmpDir(), `lsp-report-${wanted || "unknown"}-${stamp}.json`);
  let logText = "";
  if (session?.logPath) {
    try {
      logText = fs.readFileSync(session.logPath, "utf8");
    } catch {
      /* ignore */
    }
  }
  const data = {
    time: new Date().toISOString(),
    lang: wanted,
    sessionId: session?.id || "",
    root: session?.root || "",
    program: session?.spec?.program || "",
    args: session?.spec?.args || [],
    pid: session?.child?.pid || 0,
    closed: session?.closed ?? null,
    log: logText.slice(-20000),
  };
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
  } catch (e) {
    return { ok: false, error: String(e) };
  }
  let uploaded = false;
  let uploadError = "";
  const url = process.env.AGENTTEAMS_REPORT_URL;
  if (url && /^https?:\/\//i.test(url)) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
      uploaded = res.ok;
      if (!res.ok) uploadError = `HTTP ${res.status}`;
    } catch (e) {
      uploadError = String(e?.message || e);
    }
  }
  return { ok: true, path: file, uploaded, uploadError };
}

function registerLspHost({ ipcMain }) {
  ensureTmp();
  ipcMain.handle("lsp:connect", connectLsp);
  ipcMain.handle("lsp:report", (_event, lang) => writeLspReport(lang));
}

/** 应用退出时杀干净，别留 jdtls/tsserver 孤儿进程。 */
function closeAllLsp() {
  for (const s of [...sessions.values()]) closeSession(s, "app-quit");
}

module.exports = { registerLspHost, connectLsp, closeAllLsp, writeLspReport, projectRoot, serverSpec };
