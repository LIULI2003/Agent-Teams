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
  ["c", "c"],
  ["h", "c"],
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
  ["vue", "html"],
  ["svelte", "html"],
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

/** 这个文件值不值得交给 Monaco（大文件/二进制/未知类型回退 CodePane）。 */
export function isMonacoEligible(file, maxBytes = 8 * 1024 * 1024) {
  if (!file || !file.path) return false;
  if (file.tooBig) return false;
  if (!monacoLanguage(file.path)) return false;
  const text = typeof file.text === "string" ? file.text : "";
  if (!text) return true; // 空文件可以打开
  if (text.length > maxBytes) return false;
  // 二进制文件：前 4KB 出现 NUL 就交回 CodePane（那边会提示/只读）
  return !text.slice(0, 4096).includes("\u0000");
}
