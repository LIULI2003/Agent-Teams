#!/usr/bin/env node
/**
 * 将 Uiverse Galaxy 固定提交规范化为后端组件快照。
 *
 * 用法：
 *   node scripts/build-uiverse-snapshot.mjs
 *   $env:UIVERSE_SOURCE_DIR="<解压后的 galaxy 目录>"; node scripts/build-uiverse-snapshot.mjs
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'backend-ts', 'data', 'uiverse')
const COMMIT = process.env.UIVERSE_COMMIT || 'adbd2adde0a299a3956ea288fb444ec01891ca41'
const SOURCE = process.env.UIVERSE_SOURCE_DIR
  ? resolve(process.env.UIVERSE_SOURCE_DIR)
  : resolve(ROOT, '.tmp-uiverse-galaxy', `galaxy-${COMMIT}`)

const CATEGORY_ORDER = [
  'Buttons',
  'Cards',
  'Inputs',
  'Forms',
  'loaders',
  'Toggle-switches',
  'Checkboxes',
  'Radio-buttons',
  'Tooltips',
  'Notifications',
  'Patterns',
]

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function titleFromSlug(slug) {
  return String(slug || '')
    .replace(/-\d+$/, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function sanitizeHtml(value) {
  return String(value || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(".*?"|'.*?'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
}

function splitComponent(raw, category, filePath) {
  const safe = sanitizeHtml(raw)
  const styles = [...safe.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1])
  const html = safe.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').trim()
  const css = styles.join('\n').trim()
  const stem = basename(filePath, '.html')
  const underscore = stem.indexOf('_')
  const creator = underscore > 0 ? stem.slice(0, underscore) : 'Uiverse contributor'
  const slug = underscore > 0 ? stem.slice(underscore + 1) : stem
  const comment = /From Uiverse\.io by\s+(.+?)\s+-\s+Tags:\s*([^*\r\n]+)/i.exec(raw)
  const tags = (comment?.[2] || '')
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)
  return {
    id: `${category}/${stem}`,
    category,
    name: titleFromSlug(slug),
    creator,
    tags,
    html,
    css,
    rawHtml: safe,
    sourceUrl: `https://uiverse.io/${encodeURIComponent(creator)}/${encodeURIComponent(slug)}`,
    repositoryUrl: `https://github.com/uiverse-io/galaxy/blob/${COMMIT}/${category}/${stem}.html`,
    license: 'MIT',
    sha256: sha256(raw),
  }
}

if (!existsSync(SOURCE)) throw new Error(`Uiverse 源目录不存在：${SOURCE}`)
mkdirSync(OUT, { recursive: true })

const categoryCounts = {}
const catalogItems = []
const categoryFiles = []
for (const category of CATEGORY_ORDER) {
  const dir = join(SOURCE, category)
  if (!existsSync(dir)) continue
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.html'))
    .sort()
  const items = files.map((name) => splitComponent(readFileSync(join(dir, name), 'utf8'), category, join(dir, name)))
  const shard = {
    category,
    count: items.length,
    items,
  }
  const fileName = `${category.toLowerCase()}.json`
  const text = `${JSON.stringify(shard)}\n`
  writeFileSync(join(OUT, fileName), text, 'utf8')
  categoryFiles.push({ file: fileName, category, count: items.length, bytes: Buffer.byteLength(text), sha256: sha256(Buffer.from(text)) })
  categoryCounts[category] = items.length
  for (const item of items) {
    catalogItems.push({
      id: item.id,
      category: item.category,
      name: item.name,
      creator: item.creator,
      tags: item.tags,
      sourceUrl: item.sourceUrl,
      repositoryUrl: item.repositoryUrl,
    })
  }
}

copyFileSync(join(SOURCE, 'LICENSE'), join(OUT, 'LICENSE'))
const fetchedAt = new Date().toISOString()
const provenance = {
  provider: 'Uiverse',
  sourceLabel: 'Uiverse Galaxy 官方快照',
  sourceUrl: 'https://uiverse.io',
  repository: 'https://github.com/uiverse-io/galaxy',
  repositoryCommitUrl: `https://github.com/uiverse-io/galaxy/commit/${COMMIT}`,
  commit: COMMIT,
  version: COMMIT.slice(0, 12),
  license: 'MIT',
  licenseUrl: `https://github.com/uiverse-io/galaxy/blob/${COMMIT}/LICENSE`,
  fetchedAt,
  snapshotSchema: 1,
}
const catalog = {
  schemaVersion: 1,
  provenance,
  total: catalogItems.length,
  categories: categoryCounts,
  categoryFiles,
  items: catalogItems,
}
const catalogText = `${JSON.stringify(catalog, null, 2)}\n`
writeFileSync(join(OUT, 'catalog.json'), catalogText, 'utf8')
writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify({
  ...provenance,
  total: catalogItems.length,
  categories: categoryCounts,
  files: categoryFiles,
  catalog: {
    file: 'catalog.json',
    bytes: Buffer.byteLength(catalogText),
    sha256: sha256(Buffer.from(catalogText)),
  },
}, null, 2)}\n`, 'utf8')
writeFileSync(join(OUT, 'README.md'), `# Uiverse Galaxy 组件快照

- 来源：<https://uiverse.io>
- 仓库：<https://github.com/uiverse-io/galaxy>
- 固定提交：\`${COMMIT}\`
- 许可证：MIT
- 组件数：${catalogItems.length}

\`catalog.json\` 是轻量索引，\`manifest.json\` 记录来源、版本、许可证、拉取时间及每个分片的 SHA-256；其余 JSON 按分类保存真实 HTML/CSS。部分组件使用 Tailwind 类，组件代码仍按官方仓库原样保留。

运行时不访问 GitHub。应用通过 \`uiverseCatalog\`、\`uiverseList\`、\`uiverseSearch\`、\`uiverseGet\`、\`uiverseGetMany\`、\`uiverseRecommend\` 六个 RPC 读取；团队成员通过 \`uiverse_search\` / \`uiverse_get\` 获取原代码并适配进项目。

组件检索按任务关键词选相关分类（不指定分类时只推任务命中的分类），每个分类内按「相关性 → 视觉适配度 → 可直接渲染」确定性排序，不再随机抽取。每个组件都带一份由 CSS/HTML 静态分析得到的视觉适配画像：色数、渐变、动画、重投影、外部资源依赖，以及 0-100 的适配分（分越高越接近本项目的视觉语言，分越低越要整块改写）。

项目本身不从这里搬组件：UI 设计方案优先复用项目现有组件与样式令牌，Uiverse 只在确实缺控件时作参考；落到项目里的参考必须改写成本项目的色板与层级，不得引入新的 UI 库或第三方样式依赖。

刷新固定版本时使用 \`scripts/refresh-uiverse-snapshot.mjs\`，然后运行 \`node scripts/build-uiverse-snapshot.mjs\`。
`, 'utf8')

console.log(`Uiverse 快照已生成：${OUT}`)
console.log(`${catalogItems.length} components / ${CATEGORY_ORDER.length} categories`)
