/**
 * 路径 → Monaco languageId。
 *
 * 只列我们真的会打开的文本类型；返回 null 表示 Monaco 不适合（走 CodePane）。
 * 注意 Monaco 的 id 与后端 LSP 的 languageId 不完全一样：tsx 在 Monaco 里仍是
 * typescript（靠 jsx 编译选项区分），jsx 仍是 javascript。
 */

const BY_EXT = new Map([
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "typescript"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "javascript"],
  ["json", "json"],
  ["jsonc", "json"],
  ["json5", "json"],
  ["java", "java"],
  ["kt", "kotlin"],
  ["kts", "kotlin"],
  ["rs", "rust"],
  ["py", "python"],
  ["pyi", "python"],
  ["cs", "csharp"],
  // Monaco 没有独立的 "c" 语言（C 代码走 cpp 那一套 tokenizer 与语法）。
  // 以前映射到 "c" → 打开 .c/.h 时没有任何高亮，等于纯文本。
  ["c", "cpp"],
  ["h", "cpp"],
  ["cpp", "cpp"],
  ["cc", "cpp"],
  ["cxx", "cpp"],
  ["hpp", "cpp"],
  ["hh", "cpp"],
  ["go", "go"],
  ["rb", "ruby"],
  ["php", "php"],
  ["swift", "swift"],
  ["lua", "lua"],
  ["dart", "dart"],
  ["scala", "scala"],
  ["sh", "shell"],
  ["bash", "shell"],
  ["zsh", "shell"],
  ["ps1", "powershell"],
  ["psm1", "powershell"],
  ["bat", "bat"],
  ["cmd", "bat"],
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["mdx", "mdx"],
  ["css", "css"],
  ["scss", "scss"],
  ["less", "less"],
  ["html", "html"],
  ["htm", "html"],
  ["xhtml", "html"],
  // vue / svelte 有自己的 TextMate 语法（2026-12-22 接入），不再退回 html
  ["vue", "vue"],
  ["svelte", "svelte"],
  ["xml", "xml"],
  ["svg", "xml"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "ini"],
  ["ini", "ini"],
  ["conf", "ini"],
  ["properties", "ini"],
  ["sql", "sql"],
  ["graphql", "graphql"],
  ["proto", "protobuf"],
  ["dockerfile", "dockerfile"],
  ["makefile", "plaintext"],
  ["txt", "plaintext"],
  ["log", "plaintext"],
  ["env", "plaintext"],
  ["gitignore", "plaintext"],
  ["gitattributes", "plaintext"],
  ["editorconfig", "plaintext"],
  ["csv", "plaintext"],
  ["tsv", "plaintext"],
]);

const BY_NAME = new Map([
  ["dockerfile", "dockerfile"],
  ["makefile", "plaintext"],
  ["cmakelists.txt", "plaintext"],
  [".gitignore", "plaintext"],
  [".gitattributes", "plaintext"],
  [".editorconfig", "plaintext"],
  [".env", "plaintext"],
  [".npmrc", "plaintext"],
  [".prettierrc", "json"],
  ["package.json", "json"],
  ["tsconfig.json", "json"],
  ["jsconfig.json", "json"],
]);

/** 返回 Monaco 的 languageId；不支持的类型返回 null。 */
export function monacoLanguage(path) {
  const raw = String(path || "");
  const base = raw.split(/[\\/]/).pop()?.toLowerCase() || "";
  if (BY_NAME.has(base)) return BY_NAME.get(base);
  if (base.startsWith("dockerfile.")) return "dockerfile";
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1) : "";
  return BY_EXT.get(ext) || null;
}

/**
 * 这段文本是不是二进制（2026-12-25）。
 *
 * 后端 readFile 一律按 utf8 解码（backend-ts/server.ts 的 readTextFile），二进制文件解出来就是
 * 一堆替换字符 + NUL —— 画到代码区就是一屏乱码（用户报的就是这个）。只看前 4KB：
 *   · 出现 NUL → 一定是二进制（原来的判据）；
 *   · 替换字符（U+FFFD）超过 10% → utf8 解码大面积失败，当二进制处理。
 *
 * 代码区（code-pane.jsx）与 Monaco 入口（isMonacoEligible）共用这一条，别各判各的。
 */
export function looksBinary(text) {
  const s = typeof text === "string" ? text.slice(0, 4096) : "";
  if (!s) return false;
  if (s.includes("\u0000")) return true;
  let bad = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 0xfffd) bad += 1;
  return bad / s.length > 0.1;
}

/** 这个文件值不值得交给 Monaco（大文件/二进制/未知类型回退 CodePane）。 */
export function isMonacoEligible(file, maxBytes = 8 * 1024 * 1024) {
  if (!file || !file.path) return false;
  if (file.tooBig) return false;
  if (!monacoLanguage(file.path)) return false;
  const text = typeof file.text === "string" ? file.text : "";
  if (!text) return true; // 空文件可以打开
  if (text.length > maxBytes) return false;
  // 二进制文件交回 CodePane（那边会给出「二进制文件，无法预览」而不是渲染乱码）
  return !looksBinary(text);
}
