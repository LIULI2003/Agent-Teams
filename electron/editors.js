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
const { spawn } = require("node:child_process");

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
];

/** %VAR%（含 %ProgramFiles(x86)% 这种带括号的）展开成 env 里的值；没有就原样留着 */
function expand(input, env) {
  return String(input || "").replace(/%([A-Za-z_][A-Za-z0-9_]*(?:\([A-Za-z0-9_]*\))?)%/g, (all, key) => {
    const value = env && env[key];
    return value ? String(value) : all;
  });
}

/** 某个 id 的可执行文件路径（第一个真实存在的）；没有返回空串 */
function resolveExe(id, env = process.env) {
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
  return "";
}

/** 本机装了的白名单编辑器：[{ id, label, exe }]（只把 id / label 给渲染进程，exe 留在主进程） */
function detectEditors(env = process.env) {
  const out = [];
  for (const item of CANDIDATES) {
    const exe = resolveExe(item.id, env);
    if (exe) out.push({ id: item.id, label: item.label, exe });
  }
  return out;
}

/** 用户挑的那个编辑器：{ label, exe }；没挑过返回 null */
function readCustom(storeFile) {
  if (!storeFile) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    const exe = String(raw && raw.exe ? raw.exe : "");
    if (!exe || !fs.existsSync(exe)) return null;
    return { label: String(raw.label || path.basename(exe, path.extname(exe))), exe };
  } catch {
    return null;
  }
}

function writeCustom(storeFile, entry) {
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  fs.writeFileSync(storeFile, JSON.stringify(entry), "utf8");
}

/**
 * 一个编辑器登记表（主进程用）。
 * storeFile = userData/editors.json，存用户自己挑的那个 .exe。
 */
function createEditorRegistry({ env = process.env, storeFile = "" } = {}) {
  const find = (id) => {
    const key = String(id || "");
    if (key === "custom") {
      const custom = readCustom(storeFile);
      return custom ? { id: "custom", label: custom.label, exe: custom.exe } : null;
    }
    const hit = CANDIDATES.find((item) => item.id === key);
    if (!hit) return null;
    const exe = resolveExe(key, env);
    return exe ? { id: key, label: hit.label, exe } : null;
  };

  return {
    /** 给渲染进程的下拉：只有 id + label */
    list() {
      const out = detectEditors(env).map(({ id, label }) => ({ id, label }));
      const custom = readCustom(storeFile);
      if (custom) out.push({ id: "custom", label: custom.label });
      return out;
    },

    /** 用某个编辑器打开一个路径（文件或文件夹）；id 不认识 / 没装 / 路径不存在都拒绝，不 spawn */
    open(id, target) {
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
      try {
        const child = spawn(entry.exe, [targetPath], { detached: true, stdio: "ignore", windowsHide: false });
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
      const label = path.basename(full, path.extname(full));
      try {
        writeCustom(storeFile, { label, exe: full });
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
      return { ok: true, id: "custom", label };
    },
  };
}

module.exports = { CANDIDATES, createEditorRegistry, detectEditors, readCustom, resolveExe };
