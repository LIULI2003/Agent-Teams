/**
 * Monaco languageId → TextMate scope 对照表（2026-12-22）
 *
 * 单独成文件是为了能被纯 node 的验收脚本直接读 —— textmate.js 顶层 import 了
 * monaco-editor，node 里 import 不了，但「哪些语言该有语法」这件事本身值得钉住：
 * 以后有人往 languages.js 里加了语言却忘了接语法，高亮就会静悄悄退回纯文本。
 *
 * scope 是 shiki（@shikijs/langs）那边真实的 scopeName，不能瞎猜：
 * bat 是 source.batchfile、scss 是 source.css.scss、vue 是 text.html.vue。
 */
export const TEXTMATE_SCOPES = {
  typescript: "source.ts",
  javascript: "source.js",
  java: "source.java",
  json: "source.json",
  xml: "text.xml",
  python: "source.python",
  rust: "source.rust",
  go: "source.go",
  cpp: "source.cpp",
  csharp: "source.cs",
  php: "source.php",
  ruby: "source.ruby",
  swift: "source.swift",
  kotlin: "source.kotlin",
  dart: "source.dart",
  lua: "source.lua",
  scala: "source.scala",
  powershell: "source.powershell",
  bat: "source.batchfile",
  shell: "source.shell",
  markdown: "text.html.markdown",
  yaml: "source.yaml",
  css: "source.css",
  scss: "source.css.scss",
  less: "source.css.less",
  html: "text.html.basic",
  sql: "source.sql",
  graphql: "source.graphql",
  protobuf: "source.proto",
  dockerfile: "source.dockerfile",
  ini: "source.ini",
  vue: "text.html.vue",
  svelte: "source.svelte",
};

/** 已接管的 Monaco languageId 列表。 */
export function textMateLanguageIds() {
  return Object.keys(TEXTMATE_SCOPES);
}
