#!/usr/bin/env node
/**
 * 将固定提交的 UIUXProMax 官方 CSV 快照规范化为前端可直接读取的 JSON。
 *
 * 用法：node scripts/build-uiuxpro-snapshot.mjs
 * 源目录：ui-react/src/data/uiuxpro
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = join(ROOT, 'ui-react', 'src', 'data', 'uiuxpro')
const COMMIT = process.env.UIUXPRO_MAX_COMMIT || '968fb3156775cd86f2b2be8652fa25971b9ecacd'

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  const input = String(text ?? '').replace(/^\uFEFF/, '')
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    const next = input[index + 1]
    if (quoted) {
      if (char === '"' && next === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''))
      if (row.some((value) => value !== '')) rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  if (field || row.length) {
    row.push(field.replace(/\r$/, ''))
    if (row.some((value) => value !== '')) rows.push(row)
  }
  return rows
}

function csvObjects(fileName) {
  const text = readFileSync(join(DATA_DIR, fileName), 'utf8')
  const rows = parseCsv(text)
  const header = rows.shift() || []
  return rows.map((cells) =>
    Object.fromEntries(header.map((name, index) => [String(name).trim(), String(cells[index] ?? '').trim()])),
  )
}

function splitList(value, separator = ',') {
  return String(value ?? '')
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean)
}

function fileRecord(name) {
  const bytes = readFileSync(join(DATA_DIR, name))
  return {
    file: name,
    bytes: bytes.length,
    sha256: sha256(bytes),
  }
}

const required = [
  'styles.csv',
  'products.csv',
  'colors.csv',
  'typography.csv',
  'ux-guidelines.csv',
  'app-interface.csv',
  'catalog-summary.json',
  'LICENSE',
]
for (const file of required) {
  if (!existsSync(join(DATA_DIR, file))) throw new Error(`缺少 UIUXProMax 快照文件：${file}`)
}

const styles = csvObjects('styles.csv')
  .map((row) => ({
    id: row['Style ID'],
    name: row['Style Category'],
    status: row.Status,
    type: row.Type,
    keywords: splitList(row.Keywords),
    primaryColors: row['Primary Colors'],
    secondaryColors: row['Secondary Colors'],
    effects: row['Effects & Animation'],
    bestFor: row['Best For'],
    doNotUseFor: row['Do Not Use For'],
    lightMode: row['Light Mode ✓'],
    darkMode: row['Dark Mode ✓'],
    performance: row.Performance,
    accessibility: row.Accessibility,
    mobileFriendly: row['Mobile-Friendly'],
    conversionFocused: row['Conversion-Focused'],
    frameworks: splitList(row['Framework Compatibility'], '|'),
    complexity: row.Complexity,
    aiPromptKeywords: row['AI Prompt Keywords'],
    cssKeywords: row['CSS/Technical Keywords'],
    checklist: splitList(row['Implementation Checklist'], '☐'),
    designVariables: row['Design System Variables'],
    aliases: splitList(row.Aliases, '|'),
    preferredMode: row['Preferred Mode'],
    rtlLevel: row.rtl_level,
  }))

const products = csvObjects('products.csv').map((row) => ({
  id: row.No,
  productType: row['Product Type'],
  keywords: splitList(row.Keywords),
  primaryStyle: row['Primary Style Recommendation'],
  secondaryStyles: splitList(row['Secondary Styles']),
  landingPattern: row['Landing Page Pattern'],
  dashboardStyle: row['Dashboard Style (if applicable)'],
  paletteFocus: row['Color Palette Focus'],
  considerations: row['Key Considerations'],
  rtlLevel: row.rtl_level,
}))

const palettes = csvObjects('colors.csv').map((row) => ({
  id: row.No,
  productType: row['Product Type'],
  primary: row.Primary,
  onPrimary: row['On Primary'],
  secondary: row.Secondary,
  onSecondary: row['On Secondary'],
  accent: row.Accent,
  onAccent: row['On Accent'],
  background: row.Background,
  foreground: row.Foreground,
  card: row.Card,
  cardForeground: row['Card Foreground'],
  muted: row.Muted,
  mutedForeground: row['Muted Foreground'],
  border: row.Border,
  destructive: row.Destructive,
  onDestructive: row['On Destructive'],
  ring: row.Ring,
  notes: row.Notes,
}))

const typography = csvObjects('typography.csv').map((row) => ({
  id: row.No,
  name: row['Font Pairing Name'],
  category: row.Category,
  headingFont: row['Heading Font'],
  bodyFont: row['Body Font'],
  mood: splitList(row['Mood/Style Keywords']),
  bestFor: row['Best For'],
  googleFontsUrl: row['Google Fonts URL'],
  cssImport: row['CSS Import'],
  tailwindConfig: row['Tailwind Config'],
  notes: row.Notes,
}))

const uxGuidelines = csvObjects('ux-guidelines.csv').map((row) => ({
  id: row.No,
  category: row.Category,
  issue: row.Issue,
  keywords: splitList(row.Keywords),
  platform: row.Platform,
  description: row.Description,
  do: row.Do,
  dont: row.Don_t || row["Don't"] || row['Don’t'],
  severity: row.Severity,
}))

const appInterface = csvObjects('app-interface.csv').map((row) => ({
  id: row.No,
  category: row.Category,
  issue: row.Issue,
  keywords: splitList(row.Keywords),
  platform: row.Platform,
  description: row.Description,
  do: row.Do,
  dont: row.Don_t || row["Don't"] || row['Don’t'],
  goodExample: row['Code Example Good'],
  badExample: row['Code Example Bad'],
  severity: row.Severity,
}))

const provenance = {
  provider: 'UIUXProMax',
  sourceLabel: 'UIUXProMax 官方快照',
  sourceUrl: 'https://www.uiuxpromax.com',
  website: 'https://www.uiuxpromax.com',
  websiteUrl: 'https://www.uiuxpromax.com',
  repository: 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill',
  repositoryCommitUrl: `https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/commit/${COMMIT}`,
  commit: COMMIT,
  version: COMMIT.slice(0, 12),
  license: 'MIT',
  licenseUrl: `https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/${COMMIT}/LICENSE`,
  fetchedAt: new Date().toISOString(),
  snapshotSchema: 1,
  dataRoot: 'src/ui-ux-pro-max/data',
  files: required.map(fileRecord),
}

const snapshot = {
  schemaVersion: 1,
  provenance,
  counts: {
    styles: styles.length,
    products: products.length,
    palettes: palettes.length,
    typography: typography.length,
    uxGuidelines: uxGuidelines.length,
    appInterface: appInterface.length,
  },
  styles,
  products,
  palettes,
  typography,
  uxGuidelines,
  appInterface,
}

const snapshotPath = join(DATA_DIR, 'snapshot.json')
const snapshotText = `${JSON.stringify(snapshot, null, 2)}\n`
writeFileSync(snapshotPath, snapshotText, 'utf8')
const manifest = {
  ...provenance,
  snapshot: {
    file: 'snapshot.json',
    bytes: Buffer.byteLength(snapshotText),
    sha256: sha256(Buffer.from(snapshotText)),
  },
}
writeFileSync(join(DATA_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

console.log(`UIUXProMax 快照已生成：${snapshotPath}`)
console.log(`${styles.length} styles / ${products.length} products / ${palettes.length} palettes / ${typography.length} font pairings`)
