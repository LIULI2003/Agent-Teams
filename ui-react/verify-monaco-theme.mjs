/**
 * Monaco 配色回归：只允许应用配色，并覆盖常用语言 token。
 *
 * 用法：node ui-react/verify-monaco-theme.mjs
 */
import fs from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { defineAgentTeamsTheme } from './src/monaco/theme.js'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

function capture() {
  let definition = null
  const monaco = {
    editor: {
      defineTheme(_name, next) {
        definition = next
      },
    },
  }
  const name = defineAgentTeamsTheme(monaco)
  return { name, definition }
}

const app = capture()
const appTokens = new Set(app.definition.rules.map((rule) => rule.token))
const colorOf = (token) => app.definition.rules.find((rule) => rule.token === token)?.foreground?.toLowerCase()
const expectedTokens = [
  'comment',
  'keyword',
  'string',
  'number',
  'type',
  'function',
  'variable',
  'property',
  'attribute.name',
  'tag',
  'punctuation',
  'invalid',
]

check('应用主题名称正确', app.name === 'agentteams')
check('应用主题不继承外部 token 色', app.definition.inherit === false)
check('使用 Codex 完整主题规则', app.definition.rules.length >= 220, String(app.definition.rules.length))
check('应用主题覆盖常用语言 token', expectedTokens.every((token) => appTokens.has(token)), expectedTokens.join(', '))
check('应用主题保留 Markdown token', appTokens.has('variable.md') && appTokens.has('string.link.md'))
check('关键字使用 Codex 红色', colorOf('keyword') === 'd53538')
check('字符串使用 Codex 绿色', colorOf('string') === '008809')
check('变量和数字使用 Codex 橙蓝色系', colorOf('variable') === 'bd5800' && colorOf('number') === '0071ea')
check('类型和函数使用 Codex 紫色', colorOf('type') === '751ed9' && colorOf('function') === '751ed9')
check('标签使用 Codex 红色', colorOf('tag') === 'd53538')
check('标点使用 Codex 中性灰', colorOf('punctuation') === '666666')

const paneSource = fs.readFileSync(join(import.meta.dirname, 'src/components/monaco-pane.jsx'), 'utf8')
const textmateSource = fs.readFileSync(join(import.meta.dirname, 'src/monaco/textmate.js'), 'utf8')
const codeThemeSource = fs.readFileSync(join(import.meta.dirname, 'src/monaco/code-theme.js'), 'utf8')
check(
  '编辑器只提供应用配色',
  !/at\.monacoColor|agentteams-vscode|VS Code 配色/.test(paneSource),
)
check(
  'TextMate 不再读取 VS Code 主题色',
  !/@shikijs\/themes|light-plus|dark-plus|vscodeThemeRules/.test(textmateSource),
)
check('代码配色使用 Codex 实际主题数据', /codex-theme-data\.js/.test(codeThemeSource))

document.body.setAttribute('data-ds-dark-theme', '')
const dark = capture()
check('浅色主题使用 Codex Light 背景', app.definition.colors['editor.background'].toLowerCase() === '#ffffff')
check('暗色主题使用 Codex Dark 背景', dark.definition.colors['editor.background'].toLowerCase() === '#111111')

if (failures) {
  console.error(`\nMonaco 配色校验失败：${failures} 项`)
  process.exitCode = 1
} else {
  console.log('\nMonaco 配色校验通过')
}
