/**
 * 外部编辑器（2026-12-19）
 *
 * 渲染进程只传「选哪个编辑器」和「打开哪个路径」；命令、参数、可执行文件路径
 * 全部由主进程这边给，不接受任意命令行，也不走 shell —— 路径里带空格、& 、
 * 括号都不会被解释成命令。
 *
 * 两种来源：
 *   1. 白名单探测（VS Code / Cursor / Trae / Windsurf / Sublime / Notepad++ / JetBrains）
 *      —— 只认绝对路径的 .exe，不查 PATH（PATH 上的 code 多半是 .cmd 垫片，
 *      spawn 它必须 shell:true，那就没有安全性可言了）。
 *   2. 用户自己挑的一个 .exe（主进程弹原生对话框选的，存在 userData/editors.json），
 *      渲染进程只拿得到 id = "custom"，碰不到那个路径。
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

/** 白名单：id → 人话名 + 常见安装位置（%VAR% 由 env 展开，装在别的盘也认） */
const CANDIDATES = [
  {
    id: "vscode",
    label: "VS Code",
    paths: [
      "%LOCALAPPDATA%/Programs/Microsoft VS Code/Code.exe",
      "%ProgramFiles%/Microsoft VS Code/Code.exe",
    ],
  },
  {
    id: "cursor",
    label: "Cursor",
    paths: [
      "%LOCALAPPDATA%/Programs/cursor/Cursor.exe",
      "%LOCALAPPDATA%/Programs/Cursor/Cursor.exe",
      "%ProgramFiles%/Cursor/Cursor.exe",
    ],
  },
  {
    id: "trae",
    label: "Trae",
    paths: [
      "%LOCALAPPDATA%/Programs/Trae/Trae.exe",
      "%ProgramFiles%/Trae/Trae.exe",
    ],
  },
  {
    id: "windsurf",
    label: "Windsurf",
    paths: [
      "%LOCALAPPDATA%/Programs/Windsurf/Windsurf.exe",
      "%ProgramFiles%/Windsurf/Windsurf.exe",
    ],
  },
  {
    id: "sublime",
    label: "Sublime Text",
    paths: [
      "%ProgramFiles%/Sublime Text/sublime_text.exe",
      "%ProgramFiles(x86)%/Sublime Text/sublime_text.exe",
    ],
  },
  {
    id: "notepadpp",
    label: "Notepad++",
    paths: [
      "%ProgramFiles%/Notepad++/notepad++.exe",
      "%ProgramFiles(x86)%/Notepad++/notepad++.exe",
    ],
  },
  {
    id: "webstorm",
    label: "WebStorm",
    paths: ["%ProgramFiles%/JetBrains/WebStorm/bin/webstorm64.exe"],
  },
  {
    id: "idea",
    label: "IntelliJ IDEA",
    paths: ["%ProgramFiles%/JetBrains/IntelliJ IDEA/bin/idea64.exe"],
  },
  {
    // ★ 2026-12-22：OpenIDEA（l0ng-ai/openidea，Rust + Tauri 的 IDEA 风格原生 IDE）。
    //   它不在标准安装目录，多数人装在 D:\应用\OpenIDEA 这类地方，
    //   所以标准路径之外还要做一次「盘根 + 常见应用目录」的有界扫描（见 scanOpenidea）。
    //   openidea.exe 的 CLI 模式会把参数转发给正在运行的实例（没有就拉起来），
    //   所以直接 spawn 就能把文件/目录交给它打开，行为跟其它白名单编辑器一致。
    id: "openidea",
    label: "OpenIDEA",
    paths: [
      "%LOCALAPPDATA%/Programs/OpenIDEA/OpenIDEA.exe",
      "%LOCALAPPDATA%/Programs/openidea/openidea.exe",
      "%ProgramFiles%/OpenIDEA/OpenIDEA.exe",
      "%ProgramFiles%/OpenIDEA/openidea.exe",
    ],
  },
];

/* ── OpenIDEA 探测 ─────────────────────────────────────────────────────── */

/** 可执行文件名（Windows 不区分大小写，但写全两种更省事） */
const OPENIDEA_EXE_NAMES = ["openidea.exe", "OpenIDEA.exe"];

/**
 * 常见安装位置（相对盘根）。
 * 只查这些固定组合，不做全盘遍历 —— 一次探测是几十次 stat，不该让 UI 卡住。
 */
const OPENIDEA_DIR_HINTS = [
  "OpenIDEA",
  "openidea",
  "应用/OpenIDEA",
  "应用/openidea",
  "Applications/OpenIDEA",
  "Apps/OpenIDEA",
  "Programs/OpenIDEA",
  "Program Files/OpenIDEA",
  "Software/OpenIDEA",
];

/** 盘符列表（只取本地固定盘，不含网络映射盘 —— 断开的映射盘会 stat 卡死）。 */
let driveCache = null;
function fixedDrives() {
  if (driveCache) return driveCache;
  const out = [];
  const sys = String(process.env.SystemDrive || "C:").replace(/[:\\]/g, "");
  if (sys) out.push(`${sys.toUpperCase()}:\\`);
  try {
    const txt = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -match '^[A-Za-z]:\\\\$' }).Name",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 5000 },
    );
    for (const line of String(txt || "").split(/\r?\n/)) {
      // PowerShell 的 PSDrive.Name 只给盘符字母（"C"），不带冒号 —— 两种都认
      const m = /^([A-Za-z]):?$/.exec(line.trim());
      if (m) out.push(`${m[1].toUpperCase()}:\\`);
    }
  } catch (e) {
    /* 拿不到盘符就用 SystemDrive 一个，不影响正确性 */
    if (process.env.AGENTTEAMS_DEBUG_EDITORS) {
      console.error("[editors] 枚举盘符失败:", String((e && e.message) || e));
    }
  }
  driveCache = [...new Set(out)];
  return driveCache;
}

/** 在给定根目录里找 openidea.exe；找到返回绝对路径，否则空串。 */
function scanOpenidea(roots) {
  for (const root of roots || []) {
    for (const hint of OPENIDEA_DIR_HINTS) {
      for (const name of OPENIDEA_EXE_NAMES) {
        const full = path.join(root, hint, name);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
        } catch {
          /* 权限 / 编码问题都当没装 */
        }
      }
    }
    // 直接放在盘根下的情况（解压即用的绿色版）
    for (const name of OPENIDEA_EXE_NAMES) {
      const full = path.join(root, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {
        /* ignore */
      }
    }
  }
  return "";
}

/** %VAR%（含 %ProgramFiles(x86)% 这种带括号的）展开成 env 里的值；没有就原样留着 */
function expand(input, env) {
  return String(input || "").replace(/%([A-Za-z_][A-Za-z0-9_]*(?:\([A-Za-z0-9_]*\))?)%/g, (all, key) => {
    const value = env && env[key];
    return value ? String(value) : all;
  });
}

/** 某个 id 的可执行文件路径（第一个真实存在的）；没有返回空串 */
function resolveExe(id, env = process.env, scanRoots = null) {
  const hit = CANDIDATES.find((item) => item.id === id);
  if (!hit) return "";
  for (const raw of hit.paths) {
    const full = expand(raw, env);
    try {
      if (full && fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {
      /* 权限 / 编码问题都当没装 */
    }
  }
  // OpenIDEA 常常不在标准位置，标准路径没命中再扫描盘根下的常见应用目录
  if (hit.id === "openidea") {
    const roots = scanRoots === null ? fixedDrives() : scanRoots;
    const found = scanOpenidea(roots);
    if (found) return found;
  }
  return "";
}

/** 本机装了的白名单编辑器：[{ id, label, exe }]（只把 id / label 给渲染进程，exe 留在主进程） */
function detectEditors(env = process.env, scanRoots = null) {
  const out = [];
  for (const item of CANDIDATES) {
    const exe = resolveExe(item.id, env, scanRoots);
    if (exe) out.push({ id: item.id, label: item.label, exe });
  }
  return out;
}

/**
 * 用户挑的那个编辑器：{ label, exe, kind }；没挑过返回 null。
 * kind = "openidea" 表示挑的就是 OpenIDEA —— 它在白名单里有正经条目，
 * 所以不该再显示成一个匿名的 "custom"。
 */
function readCustom(storeFile) {
  if (!storeFile) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    const exe = String(raw && raw.exe ? raw.exe : "");
    if (!exe || !fs.existsSync(exe)) return null;
    const kind = raw && raw.kind === "openidea" ? "openidea" : "custom";
    return { label: String(raw.label || path.basename(exe, path.extname(exe))), exe, kind };
  } catch {
    return null;
  }
}

function writeCustom(storeFile, entry) {
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  fs.writeFileSync(storeFile, JSON.stringify(entry), "utf8");
}

/** 这个 exe 是不是 OpenIDEA（按文件名判断，OpenIDEA 的可执行文件就叫 openidea.exe） */
function looksLikeOpenidea(exe) {
  return /^openidea\.exe$/i.test(path.basename(String(exe || "")));
}

/**
 * 某个编辑器打开一个路径时该带的参数（纯函数，方便验收直接断言）。
 *
 * OpenIDEA 认 `--line/--column`（`openidea [--line n] [--column n] path`，
 * 选项必须排在路径前面），用来把光标带到指定位置；
 * 别的编辑器命令行格式各不相同，给了行号反而可能把路径解析坏，所以一律不传。
 */
function editorArgs(id, targetPath, opts = {}) {
  const args = [];
  if (String(id || "") === "openidea") {
    const line = Number(opts && opts.line);
    const column = Number(opts && opts.column);
    if (Number.isFinite(line) && line >= 1) {
      args.push("--line", String(Math.floor(line)));
      if (Number.isFinite(column) && column >= 1) args.push("--column", String(Math.floor(column)));
    }
  }
  args.push(String(targetPath || ""));
  return args;
}

/**
 * 一个编辑器登记表（主进程用）。
 * storeFile = userData/editors.json，存用户自己挑的那个 .exe。
 * scanRoots = 探测 OpenIDEA 时要扫的根目录（默认本机固定盘；测试传 [] 让探测与本机无关）。
 */
function createEditorRegistry({ env = process.env, storeFile = "", scanRoots = null } = {}) {
  const find = (id) => {
    const key = String(id || "");
    if (key === "custom" || key === "openidea") {
      const custom = readCustom(storeFile);
      // 用户挑的就是 OpenIDEA → 直接用它（比自动探测更准）
      if (custom && custom.kind === "openidea") {
        return { id: "openidea", label: "OpenIDEA", exe: custom.exe };
      }
      if (key === "custom") return null;
      // 没挑过 → 回落自动探测
      const exe = resolveExe("openidea", env, scanRoots);
      return exe ? { id: "openidea", label: "OpenIDEA", exe } : null;
    }
    const hit = CANDIDATES.find((item) => item.id === key);
    if (!hit) return null;
    const exe = resolveExe(key, env, scanRoots);
    return exe ? { id: key, label: hit.label, exe } : null;
  };

  return {
    /** 给渲染进程的下拉：只有 id + label */
    list() {
      const out = detectEditors(env, scanRoots).map(({ id, label }) => ({ id, label }));
      const custom = readCustom(storeFile);
      if (custom) {
        if (custom.kind === "openidea") {
          // 用户挑的 OpenIDEA 覆盖自动探测结果，别出现两条
          const i = out.findIndex((x) => x.id === "openidea");
          const item = { id: "openidea", label: "OpenIDEA" };
          if (i >= 0) out[i] = item;
          else out.push(item);
        } else {
          out.push({ id: "custom", label: custom.label });
        }
      }
      return out;
    },

    /**
     * 用某个编辑器打开一个路径（文件或文件夹）；id 不认识 / 没装 / 路径不存在都拒绝，不 spawn。
     *
     * opts.line / opts.column：打开后把光标放到指定位置（1 起）。
     *   只有 OpenIDEA 认 —— 它的 CLI 是 `openidea [--line n] [--column n] path`，
     *   选项必须排在路径前面。别的编辑器（VS Code / IDEA…）命令行格式各不相同，
     *   给了行号反而可能把路径解析坏，所以一律不传。
     */
    open(id, target, opts = {}) {
      const entry = find(id);
      if (!entry) {
        const known = CANDIDATES.some((item) => item.id === String(id || "")) || String(id || "") === "custom";
        return { ok: false, error: known ? "这台机器上没找到这个编辑器" : "未知的编辑器" };
      }
      const targetPath = String(target || "");
      if (!targetPath) return { ok: false, error: "没有可打开的路径" };
      let exists = false;
      try {
        exists = fs.existsSync(targetPath);
      } catch {
        exists = false;
      }
      if (!exists) return { ok: false, error: "路径不存在" };
      const args = editorArgs(entry.id, targetPath, opts);
      try {
        const child = spawn(entry.exe, args, { detached: true, stdio: "ignore", windowsHide: false });
        child.on("error", () => {});
        child.unref();
        return { ok: true, id: entry.id };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },

    /** 记下用户挑的编辑器（必须是真实存在的可执行文件；Windows 上必须是 .exe） */
    setCustom(exe) {
      const full = String(exe || "");
      if (!full || !path.isAbsolute(full)) return { ok: false, error: "需要一个绝对路径" };
      if (process.platform === "win32" && !/\.exe$/i.test(full)) return { ok: false, error: "只能选 .exe 可执行文件" };
      let isFile = false;
      try {
        isFile = fs.existsSync(full) && fs.statSync(full).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) return { ok: false, error: "这个文件不存在" };
      if (!storeFile) return { ok: false, error: "没有可写的位置" };
      // 挑的是 OpenIDEA 就记成它自己（白名单里有正经条目），别的才是自定义
      const isOpenidea = looksLikeOpenidea(full);
      const label = isOpenidea ? "OpenIDEA" : path.basename(full, path.extname(full));
      try {
        writeCustom(storeFile, { label, exe: full, kind: isOpenidea ? "openidea" : "custom" });
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
      return { ok: true, id: isOpenidea ? "openidea" : "custom", label };
    },
  };
}

module.exports = {
  CANDIDATES,
  createEditorRegistry,
  detectEditors,
  readCustom,
  resolveExe,
  scanOpenidea,
  fixedDrives,
  looksLikeOpenidea,
  editorArgs,
  OPENIDEA_DIR_HINTS,
  OPENIDEA_EXE_NAMES,
};
