/**
 * 代码高亮语法覆盖验收（2026-12-22）
 *
 * 用法：node ui-react/verify-textmate-langs.mjs
 *
 * 要钉住的事：languages.js 声明了 60+ 种语言，其中 Monaco 没内置的
 * 必须由 TextMate 接管（有语法），否则打开就是一片纯文本 ——
 * 这正是「代码颜色看着简陋」的根因。
 *
 * Monaco 内置语言清单来自 monaco-editor 0.58 的
 * esm/vs/basic-languages/monaco.contribution.js（逐个 import 的定义目录）。
 */
import assert from 'node:assert/strict'
import { TEXTMATE_SCOPES, textMateLanguageIds } from './src/monaco/textmate-langs.js'
import { monacoLanguage } from './src/monaco/languages.js'

/** monaco-editor 0.58 内置的语言 id（basic-languages 贡献的全部定义）。 */
const MONACO_BUILTIN = new Set(
  `abap apex azcli bat bicep cameligo clojure coffee cpp csharp csp css cypher dart dockerfile ecl elixir
   flow9 fsharp freemarker2 fsharp graphql handlebars hcl html ini java javascript julia kotlin less lexon
   liquid lua m3 markdown mdx mips msdax mysql objective-c pascal pascaligo perl pgsql php pla postiats
   powerquery powershell protobuf pug python qsharp r razor redis redshift restructuredtext ruby rust sb scala
   scheme scss shell solidity sophia sparql sql st swift systemverilog tcl twig typescript typespec vb wgsl xml yaml`
    .split(/\s+/)
    .filter(Boolean),
)

let failed = 0
const check = (name, fn) => {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (e) {
    failed += 1
    console.log(`✗ ${name} — ${String(e && e.message ? e.message : e).split('\n')[0]}`)
  }
}

check('scope 表不为空，每一项都有非空 scope', () => {
  const ids = textMateLanguageIds()
  assert.ok(ids.length >= 30, `接管的语言只有 ${ids.length} 种，太少了`)
  for (const [lang, scope] of Object.entries(TEXTMATE_SCOPES)) {
    assert.ok(scope && typeof scope === 'string', `${lang} 的 scope 是空的`)
  }
})

check('scope 不重复（重复会让两个语言抢同一个定义）', () => {
  const seen = new Set()
  for (const [lang, scope] of Object.entries(TEXTMATE_SCOPES)) {
    assert.ok(!seen.has(scope), `${lang} 的 scope ${scope} 重复了`)
    seen.add(scope)
  }
})

check('languages.js 能产出的语言，要么 Monaco 内置，要么有 TextMate 语法', () => {
  const samples = [
    'a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.json', 'a.jsonc', 'a.java', 'a.kt', 'a.rs',
    'a.py', 'a.cs', 'a.c', 'a.h', 'a.cpp', 'a.hpp', 'a.go', 'a.rb', 'a.php', 'a.swift', 'a.lua',
    'a.dart', 'a.scala', 'a.sh', 'a.bash', 'a.ps1', 'a.bat', 'a.md', 'a.mdx', 'a.css', 'a.scss',
    'a.less', 'a.html', 'a.vue', 'a.svelte', 'a.xml', 'a.svg', 'a.yaml', 'a.yml', 'a.toml',
    'a.ini', 'a.sql', 'a.graphql', 'a.proto', 'Dockerfile', 'a.txt',
  ]
  const missing = []
  for (const f of samples) {
    const lang = monacoLanguage(f)
    if (!lang) continue // 不支持的类型走 CodePane，不归这里管
    if (lang === 'plaintext') continue // Monaco 的兜底 id，本来就没有语法
    if (MONACO_BUILTIN.has(lang)) continue
    if (TEXTMATE_SCOPES[lang]) continue
    missing.push(`${f} → ${lang}`)
  }
  assert.equal(missing.length, 0, `这些语言既没有 Monaco 内置也没有 TextMate 语法：${missing.join(', ')}`)
})

check('C / C++ 走 cpp（Monaco 没有独立的 c 语言）', () => {
  assert.equal(monacoLanguage('a.c'), 'cpp')
  assert.equal(monacoLanguage('a.h'), 'cpp')
})

check('vue / svelte 有自己的语法，不再退回 html', () => {
  assert.equal(monacoLanguage('a.vue'), 'vue')
  assert.equal(monacoLanguage('a.svelte'), 'svelte')
  assert.ok(TEXTMATE_SCOPES.vue, 'vue 缺语法')
  assert.ok(TEXTMATE_SCOPES.svelte, 'svelte 缺语法')
})

check('常见语言都接上了（改动这张表时要一起改）', () => {
  for (const lang of [
    'typescript', 'javascript', 'java', 'json', 'xml', 'python', 'rust', 'go', 'cpp', 'csharp',
    'php', 'ruby', 'swift', 'kotlin', 'dart', 'lua', 'scala', 'powershell', 'bat', 'shell',
    'markdown', 'yaml', 'css', 'scss', 'less', 'html', 'sql', 'graphql', 'protobuf',
    'dockerfile', 'ini', 'vue', 'svelte',
  ]) {
    assert.ok(TEXTMATE_SCOPES[lang], `${lang} 没接 TextMate 语法`)
  }
})

console.log(`\n${failed === 0 ? '代码高亮语法覆盖验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
