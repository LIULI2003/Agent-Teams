/**
 * 语法高亮（前端本地做，零 IPC 往返）。
 *
 * 背景：以前 Rust 版后端有一条 highlight 命令，走 claw 渲染器把 ANSI 颜色
 * 转成带颜色的 span。换成 TS 后端后那条链路没了 —— 后端 highlight 只做
 * & < > 转义，前端拿到的就是一段纯文本，代码区域自然变成"没有颜色"。
 *
 * 这里补回前端的高亮：只装常用语言（core + 十几种语言，几十 KB），
 * 不引整包 highlight.js，避免把首屏 bundle 撑大。
 */
import hljs from 'highlight.js/lib/core';

// 只注册会用到的语言。少一个语言就是少一份体积。
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import less from 'highlight.js/lib/languages/less';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import csharp from 'highlight.js/lib/languages/csharp';
import cpp from 'highlight.js/lib/languages/cpp';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import swift from 'highlight.js/lib/languages/swift';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import lua from 'highlight.js/lib/languages/lua';
import dart from 'highlight.js/lib/languages/dart';
import makefile from 'highlight.js/lib/languages/makefile';
import nginx from 'highlight.js/lib/languages/nginx';
import graphql from 'highlight.js/lib/languages/graphql';
import plaintext from 'highlight.js/lib/languages/plaintext';
import diff from 'highlight.js/lib/languages/diff';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('scss', scss);
hljs.registerLanguage('less', less);
hljs.registerLanguage('json', json);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('python', python);
hljs.registerLanguage('java', java);
hljs.registerLanguage('kotlin', kotlin);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('go', go);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('php', php);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('shell', shell);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('lua', lua);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('makefile', makefile);
hljs.registerLanguage('nginx', nginx);
hljs.registerLanguage('graphql', graphql);
hljs.registerLanguage('plaintext', plaintext);
hljs.registerLanguage('diff', diff);

// 常见别名 → hljs 语言名
const ALIAS = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  vue: 'xml',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  py: 'python',
  pyi: 'python',
  rb: 'ruby',
  rs: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  cs: 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  h: 'cpp',
  hpp: 'cpp',
  sh: 'shell',
  zsh: 'shell',
  bash: 'shell',
  yml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  rst: 'markdown',
  jsonc: 'json',
  json5: 'json',
  conf: 'ini',
  cfg: 'ini',
  properties: 'ini',
  env: 'ini',
  toml: 'ini',
  dockerfile: 'dockerfile',
  text: 'plaintext',
  txt: 'plaintext',
  log: 'plaintext',
  patch: 'diff',
  mk: 'makefile',
  makefile: 'makefile',
  gql: 'graphql',
};

/** 归一化语言名：认扩展名，也认 hljs 的语言名/别名本身 */
export function normalizeLang(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/^\./, '');
  if (!s) return '';
  if (ALIAS[s]) return ALIAS[s];
  if (hljs.getLanguage(s)) return s;
  return '';
}

/** 这个语言有没有被注册（没注册就不能高亮，只能转义） */
export function canHighlight(lang) {
  const n = normalizeLang(lang);
  return Boolean(n) && Boolean(hljs.getLanguage(n));
}

/**
 * 给一段代码上色，返回 HTML 片段（不含外层 <pre>）。
 * 不认识的语言 / 高亮出错 → 返回 null，调用方退回纯转义。
 */
export function highlightCode(code, lang) {
  const n = normalizeLang(lang);
  if (!n) return null;
  try {
    return hljs.highlight(String(code ?? ''), { language: n, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

/**
 * 高亮 markdown 渲染出来的 HTML 里所有 <pre><code> 块。
 *
 * 后端 mdHtml 输出的代码块形如：
 *   <pre data-lang="js"><code class="language-js">…</code></pre>
 * 这里把 code 内部换成带 token 的 span，外层结构原样保留
 * （前端 CSS 依赖 data-lang 画顶部语言栏）。
 *
 * 聊天区每条消息都会重新渲染，所以按 html 原文做一层缓存 ——
 * 同一段 HTML 不会反复走 DOMParser。
 */
const htmlCache = new Map();
const HTML_CACHE_MAX = 200;

export function highlightHtmlBlocks(html) {
  const src = String(html ?? '');
  if (!src || src.indexOf('<code') < 0) return src;
  // 只在有代码块时才走 DOM 解析，避免每条消息都付出解析代价
  if (!/<pre[\s>]/i.test(src)) return src;

  const hit = htmlCache.get(src);
  if (hit !== undefined) return hit;

  let out = src;
  let changed = false;
  let doc;
  try {
    doc = new DOMParser().parseFromString(src, 'text/html');
  } catch {
    return src;
  }
  const codes = doc.querySelectorAll('pre > code');
  codes.forEach((el) => {
    const cls = String(el.getAttribute('class') || '');
    const m = /language-([\w+#.-]+)/.exec(cls);
    const lang = m ? m[1] : el.getAttribute('data-lang') || '';
    const hl = highlightCode(el.textContent ?? '', lang);
    if (hl === null) return;
    el.innerHTML = hl;
    el.classList.add('hljs');
    changed = true;
  });
  // 只有真的改过才用重排后的 DOM —— DOMParser 会规范化标记，
  // 没高亮时保留原始字符串，避免无谓的结构变化。
  if (changed) out = doc.body.innerHTML;

  if (htmlCache.size >= HTML_CACHE_MAX) {
    // 丢掉最早的一条
    const first = htmlCache.keys().next().value;
    if (first !== undefined) htmlCache.delete(first);
  }
  htmlCache.set(src, out);
  return out;
}
