/**
 * 文件图标主题（2026-12-25）
 *
 * 起因：文件树原来用一张手写的「扩展名 → [图标种类, 颜色]」表（constants.js 的 FILE_TYPES），
 * 覆盖靠人记、颜色靠手填；编辑器那边认得 33 种语言（monaco/textmate-langs.js），
 * 树这边却常常认不出来 —— .graphql / .proto / .ps1 / .bat / .scala / .db-wal 之类
 * 全是同一枚灰文档，点开还可能是一屏乱码。
 *
 * 现在按「语言」而不是「扩展名」组织图标，并且和代码区用同一套判断：
 *   1. 文件名优先（.gitignore / package.json / docker-compose.yml 这类同名不同义的）；
 *   2. 再用 monaco/languages.js 的 monacoLanguage() 认出语言，查 LANG_ICON ——
 *      TEXTMATE_SCOPES 里的 33 种语言每一种都有图标（verify-file-workspace.mjs 钉住）；
 *   3. 认不出语言的文件（图片 / 压缩包 / 数据库 / 日志…）才按扩展名归类。
 *
 * 图标本身来自仓库里已有的那套品牌图标（markdown/code-file-icon-artwork.ts，48 枚）
 * 和 markdown/FileTypeIcon.tsx 的文档形图标；主题里缺的十几枚在 file-icon-artwork.js 里补。
 *
 * 纯数据 + 纯函数：不 import React / JSX，node 里能直接 import（验收脚本要钉覆盖）。
 */
import { monacoLanguage } from "../monaco/languages.js";

/** 只认表里自己有的键：文件名撞上 Object 原型成员（constructor / toString…）时不能把函数当图标。 */
const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "");

/**
 * 语言 → 图标。键是 monacoLanguage() 会返回的 languageId，
 * 33 种与 monaco/textmate-langs.js 的 TEXTMATE_SCOPES 一一对应。
 *
 * 故意不收 plaintext：.log / .csv / .txt / .env 虽然也走 plaintext，
 * 但它们有更贴切的类别图标，落到下面的 EXT_ICON / NAME_ICON 去了。
 */
export const LANG_ICON = {
  typescript: "typescript",
  javascript: "javascript",
  java: "java",
  json: "json",
  xml: "xml",
  python: "python",
  rust: "rust",
  go: "go",
  cpp: "cpp",
  csharp: "csharp",
  php: "php",
  ruby: "ruby",
  swift: "swift",
  kotlin: "kotlin",
  dart: "dart",
  lua: "lua",
  scala: "scala",
  powershell: "powershell",
  bat: "bat",
  shell: "shell",
  markdown: "markdown",
  yaml: "yaml",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  sql: "sql",
  graphql: "graphql",
  protobuf: "protobuf",
  dockerfile: "docker",
  ini: "ini",
  vue: "vue",
  svelte: "svelte",
};

/**
 * 扩展名 → 图标（认不出语言、或压根不是代码的文件）。
 * 语言优先：.svg 走 xml、.sql 走 sql、.properties 走 ini，这里抢不到。
 */
const EXT_ICON = {
  // 图片
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image",
  ico: "image", tif: "image", tiff: "image", avif: "image", heic: "image", heif: "image",
  // 视频 / 音频
  mp4: "video", mov: "video", avi: "video", mkv: "video", webm: "video", m4v: "video",
  mpg: "video", mpeg: "video",
  mp3: "audio", wav: "audio", flac: "audio", ogg: "audio", m4a: "audio", aac: "audio",
  // 文档
  pdf: "pdf",
  doc: "word", docx: "word", rtf: "word", odt: "word",
  xls: "excel", xlsx: "excel", xlsm: "excel", csv: "excel", tsv: "excel",
  ppt: "ppt", pptx: "ppt", key: "ppt",
  mdx: "markdown",
  // 压缩包 / 编译产物
  zip: "archive", tar: "archive", gz: "archive", tgz: "archive", bz2: "archive", xz: "archive",
  rar: "archive", "7z": "archive", jar: "archive", war: "archive",
  exe: "binary", dll: "binary", so: "binary", dylib: "binary", bin: "binary",
  obj: "binary", lib: "binary", pdb: "binary",
  // 字体
  ttf: "font", otf: "font", woff: "font", woff2: "font", eot: "font",
  // 数据库 / 日志 / 锁文件
  db: "database", sqlite: "database", sqlite3: "database",
  log: "log", out: "log",
  lock: "lock",
  // 构建
  gradle: "gradle",
  astro: "astro",
};

/**
 * 少数「语言映射有损」的扩展名：编辑器把 .toml 按 ini 高亮（monaco/languages.js），
 * 主题里却有更贴切的 TOML 图标 —— 认语言之前先看一眼。
 */
const EXT_ICON_FIRST = { toml: "toml" };

/** 文件名优先（同一扩展名但含义不同的文件）。 */
const NAME_ICON = {
  ".gitignore": "git", ".gitattributes": "git", ".gitmodules": "git",
  ".gitconfig": "git", ".mailmap": "git",
  "docker-compose.yml": "docker", "docker-compose.yaml": "docker",
  "compose.yml": "docker", "compose.yaml": "docker", ".dockerignore": "docker",
  ".env": "env", ".env.local": "env",
  "makefile": "makefile", "gnumakefile": "makefile", "bsdmakefile": "makefile",
  "cmakelists.txt": "cmake",
  "package.json": "node", "package-lock.json": "node", "npm-shrinkwrap.json": "node",
  "license": "license", "license.txt": "license", "license.md": "license",
  "licence": "license", "licence.txt": "license", "copying": "license", "notice": "license",
  "gemfile": "ruby", "gemfile.lock": "ruby", "rakefile": "ruby",
  "pom.xml": "maven",
  "cargo.toml": "rust", "cargo.lock": "rust",
  "go.mod": "go", "go.sum": "go",
  "requirements.txt": "python", "pyproject.toml": "python", "pipfile": "python",
  ".editorconfig": "ini",
  "readme": "markdown", "changelog": "markdown", "contributing": "markdown",
};

/** 文件名前缀（.env.production 这类）。dockerfile.* 由 monacoLanguage() 自己认。 */
const NAME_PREFIX_ICON = [
  ["dockerfile.", "docker"],
  [".env.", "env"],
];

/**
 * 每个类型的代表色。图标本身自带配色，用不到它；
 * 留着是给代码页签的文件名着色（main.jsx 里 style={{ color: fm.color }}），
 * 数值沿用原来 FILE_TYPES 的颜色，页签观感不变。
 */
export const TYPE_COLOR = {
  typescript: "#3178C6", javascript: "#E8C547", java: "#E76F00", json: "#CBCB41", xml: "#E37933",
  python: "#3572A5", rust: "#DEA584", go: "#00ADD8", cpp: "#F34B7D", csharp: "#68217A",
  php: "#777BB4", ruby: "#CC342D", swift: "#F05138", kotlin: "#A97BFF", dart: "#00B4AB",
  lua: "#000080", scala: "#DC322F", powershell: "#5391FE", bat: "#C1F12E", shell: "#4EAA25",
  markdown: "#519ABA", yaml: "#CB171E", css: "#42A5F5", scss: "#CD6799", less: "#1D365D",
  html: "#E44D26", sql: "#E38C00", graphql: "#E10098", protobuf: "#8B949E", docker: "#2496ED",
  ini: "#9C4221", vue: "#41B883", svelte: "#FF3E00", toml: "#9C4221",
  image: "#A074C4", video: "#E04F5F", audio: "#E04F5F", pdf: "#E04F5F", word: "#2B579A",
  excel: "#217346", ppt: "#D24726", archive: "#8B949E", binary: "#8B949E", font: "#8B949E",
  database: "#E38C00", log: "#8B949E", lock: "#8B949E", license: "#D4A017",
  git: "#F14E32", node: "#CB3837", maven: "#C71A36", gradle: "#02303A",
  makefile: "#6D8086", cmake: "#6D8086", env: "#F1E05A", astro: "#FF5D01",
  other: "#8B949E", code: "#8B949E",
};

const baseName = (raw) => String(raw || "").split(/[\\/]/).pop() || "";

/**
 * 文件名 / 路径 → { type, lang, ext, color }
 *   type  图标主题里的类型 id（file-icon-artwork.js 里查得到资产）
 *   lang  monacoLanguage() 认出的语言（认不出是空串）
 *   ext   小写扩展名（没有就是空串）
 *   color 代表色，只给代码页签的文件名着色用
 */
export function resolveFileIcon(name) {
  const base = baseName(name);
  const lower = base.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  const lang = monacoLanguage(base) || "";

  let type = own(NAME_ICON, lower);
  if (!type) {
    for (const [prefix, icon] of NAME_PREFIX_ICON) {
      if (lower.startsWith(prefix)) { type = icon; break; }
    }
  }
  if (!type) type = own(EXT_ICON_FIRST, ext);
  if (!type && lang) type = own(LANG_ICON, lang);
  if (!type) type = own(EXT_ICON, ext);
  // SQLite 的旁路文件：crush.db-shm / crush.db-wal / xxx.db-journal —— 扩展名是「db-shm」这种整体
  if (!type && ext.startsWith("db-")) type = "database";
  if (!type) type = "other";

  return { type, lang, ext, color: own(TYPE_COLOR, type) || "#8B949E" };
}
