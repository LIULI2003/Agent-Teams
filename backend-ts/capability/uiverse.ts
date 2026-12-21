/** Uiverse Galaxy 本地组件库：目录、分类分片、搜索与读取。 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { analyzeStyle, styleProfile, type StyleProfile } from './componentFit.ts'

type Component = {
  id: string
  category: string
  name: string
  creator: string
  tags: string[]
  html: string
  css: string
  sourceUrl: string
  repositoryUrl: string
  license: string
  sha256: string
}

type CatalogItem = Pick<
  Component,
  'id' | 'category' | 'name' | 'creator' | 'tags' | 'sourceUrl' | 'repositoryUrl' | 'license'
>

type RecommendedItem = CatalogItem & {
  recommendedUse: string
  relevance: number
  profile: StyleProfile
}

const CATEGORY_USES: Record<string, string> = {
  Buttons: '操作按钮',
  Cards: '内容与数据卡片',
  Inputs: '文本输入',
  Forms: '表单结构与提交',
  loaders: '加载与等待状态',
  'Toggle-switches': '开关设置',
  Checkboxes: '多选与筛选',
  'Radio-buttons': '单选设置',
  Tooltips: '操作提示',
  Notifications: '状态通知',
  Patterns: '背景与装饰图案',
}

const CATEGORY_HINTS: Record<string, string[]> = {
  Buttons: ['button', '按钮', '提交', '保存', '登录', '注册', '操作', '点击', 'cta', 'action'],
  Cards: ['card', '卡片', '列表', '数据', '商品', '内容', '面板', 'dashboard', 'product'],
  Inputs: ['input', '输入', '搜索', '账号', '密码', '邮箱', '表单', 'search', 'email'],
  Forms: ['form', '表单', '登录', '注册', '提交', '校验', 'login', 'signup'],
  loaders: ['loading', '加载', '等待', '进度', 'spinner', 'skeleton', 'pending'],
  'Toggle-switches': ['toggle', 'switch', '开关', '启用', '禁用', '设置', 'theme', 'dark'],
  Checkboxes: ['checkbox', '复选', '多选', '筛选', '勾选', '权限', 'filter'],
  'Radio-buttons': ['radio', '单选', '选项', '模式', 'priority', 'option'],
  Tooltips: ['tooltip', '提示', '帮助', '说明', 'hover', 'hint'],
  Notifications: ['notification', '通知', '消息', '成功', '失败', '警告', 'toast', 'alert'],
  Patterns: ['pattern', '背景', '图案', '纹理', '装饰', 'background', 'texture'],
}

/** 没有任务关键词命中时兜底的通用分类。 */
const CORE_CATEGORIES = ['Buttons', 'Cards', 'Inputs', 'Forms']

const COLOR_PATTERN = /#[0-9a-f]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/gi
const profileCache = new Map<string, StyleProfile>()

/** 分类与任务描述的命中判断：分类提示词在任务里出现过就算相关。 */
function categoryMatches(category: string, prompt: string): boolean {
  const hints = CATEGORY_HINTS[category] || []
  return hints.some((hint) => prompt.includes(hint.toLowerCase()))
}

let catalogCache: {
  provenance: Record<string, unknown>
  total: number
  categories: Record<string, number>
  items: CatalogItem[]
} | null = null
const shardCache = new Map<string, Component[]>()

function dataDir(): string {
  return resolve(import.meta.dirname, '..', 'data', 'uiverse')
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function catalog() {
  if (catalogCache) return catalogCache
  const file = join(dataDir(), 'catalog.json')
  if (!existsSync(file)) throw new Error('Uiverse 组件快照不存在，请运行 scripts/build-uiverse-snapshot.mjs')
  catalogCache = readJson(file)
  return catalogCache!
}

function categoryItems(category: string): Component[] {
  const safe = String(category || '').trim()
  if (!safe) return []
  const canonical = Object.keys(catalog().categories || {})
    .find((name) => name.toLowerCase() === safe.toLowerCase())
  if (!canonical) return []
  const key = canonical.toLowerCase()
  const cached = shardCache.get(key)
  if (cached) return cached
  const file = join(dataDir(), `${key}.json`)
  if (!existsSync(file)) return []
  const shard = readJson<{ items?: Component[] }>(file)
  const items = Array.isArray(shard.items) ? shard.items : []
  shardCache.set(key, items)
  return items
}

/** 把组件的 CSS/HTML 折成适配度分析的输入。 */
function fitInput(item: Component | CatalogItem) {
  const css = 'css' in item ? String(item.css || '') : ''
  const html = 'html' in item ? String(item.html || '') : ''
  return { css, body: html, style: styleRank(item) }
}

/** 摘要 + 视觉画像：光看摘要就能判断这个社区组件值不值得改写。 */
function summary(item: Component | CatalogItem) {
  return {
    id: item.id,
    category: item.category,
    name: item.name,
    creator: item.creator,
    tags: item.tags,
    sourceUrl: item.sourceUrl,
    repositoryUrl: item.repositoryUrl,
    license: item.license || 'MIT',
    profile: styleProfile(item.id, fitInput(item)),
  }
}

/** 接口只返回一份清理后的代码；rawHtml 仅用于快照审计，不进入模型和前端。 */
function publicComponent(item: Component) {
  return {
    id: item.id,
    category: item.category,
    name: item.name,
    creator: item.creator,
    tags: item.tags,
    html: item.html,
    css: item.css,
    sourceUrl: item.sourceUrl,
    repositoryUrl: item.repositoryUrl,
    license: item.license,
    sha256: item.sha256,
    profile: styleProfile(item.id, fitInput(item)),
  }
}

/** 按 id 找完整组件（只读需要的那几个分类分片）。 */
function resolveComponents(items: CatalogItem[]): Map<string, Component> {
  const byCategory = new Map<string, Set<string>>()
  for (const item of items) {
    if (!byCategory.has(item.category)) byCategory.set(item.category, new Set())
    byCategory.get(item.category)!.add(item.id)
  }
  const found = new Map<string, Component>()
  for (const [category, ids] of byCategory) {
    for (const item of categoryItems(category)) {
      if (ids.has(item.id)) found.set(item.id, item)
    }
  }
  return found
}

/** 没有独立 CSS 的 Tailwind 示例仍保留，但画廊优先展示可直接渲染的自包含组件。 */
function styleRank(item: Component | CatalogItem): number {
  const css = 'css' in item ? String(item.css || '') : ''
  const html = 'html' in item ? String(item.html || '') : ''
  if (css.trim() || /<style\b/i.test(html)) return 2
  return item.tags.includes('tailwind') || item.tags.includes('tailwindcss') ? 0 : 1
}

function promptTerms(value: string): string[] {
  return [...new Set(
    String(value || '')
      .toLowerCase()
      .split(/[\s,，。.;；:：/\\|()[\]{}"'“”‘’!?！？+-]+/)
      .map((term) => term.trim())
      .filter((term) => term.length >= 2),
  )]
}

function relevanceScore(item: CatalogItem, prompt: string, terms: string[]): number {
  const category = String(item.category || '')
  const haystack = `${item.name} ${item.tags.join(' ')}`
    .toLowerCase()
  const categoryHints = CATEGORY_HINTS[category] || []
  let score = categoryHints.some((hint) => prompt.includes(hint.toLowerCase())) ? 4 : 0
  for (const term of terms) {
    if (haystack.includes(term)) score += Math.min(8, Math.max(2, term.length))
  }
  if (score === 0) score = styleRank(item)
  return score
}

/**
 * 分类内取最贴题的若干个：相关性 → 适配度 → 可直接渲染 → id。
 * 全程确定性：同样的任务永远给同样的一组，不再随机抽。
 */
function recommendCategory(
  category: string,
  prompt: string,
  terms: string[],
  perCategory: number,
  excludeIds: Set<string>,
): RecommendedItem[] {
  return categoryItems(category)
    .filter((item) => !excludeIds.has(item.id))
    .map((item) => {
      const base = summary(item)
      return {
        ...base,
        relevance: relevanceScore(base, prompt, terms),
        recommendedUse: CATEGORY_USES[category] || `${category} 组件`,
      }
    })
    .sort(
      (a, b) =>
        b.relevance - a.relevance
        || b.profile.fit - a.profile.fit
        || b.profile.style - a.profile.style
        || a.id.localeCompare(b.id),
    )
    .slice(0, perCategory)
}

export function uiverseMetadata() {
  const data = catalog()
  return {
    provider: 'Uiverse',
    source: 'https://uiverse.io',
    repository: 'https://github.com/uiverse-io/galaxy',
    total: data.total,
    categories: data.categories,
    provenance: data.provenance,
  }
}

export function uiverseList(body: Record<string, unknown>) {
  const category = String(body.category ?? '')
  const offset = Math.max(0, Number(body.offset ?? 0) || 0)
  const limit = Math.max(1, Math.min(120, Number(body.limit ?? 48) || 48))
  const items = [...categoryItems(category)].sort(
    (a, b) =>
      styleProfile(b.id, fitInput(b)).fit - styleProfile(a.id, fitInput(a)).fit
      || styleRank(b) - styleRank(a)
      || a.id.localeCompare(b.id),
  )
  return {
    category,
    total: items.length,
    offset,
    limit,
    items: items.slice(offset, offset + limit).map(publicComponent),
  }
}

export function uiverseSearch(body: Record<string, unknown>) {
  const query = String(body.query ?? '').trim().toLowerCase()
  const category = String(body.category ?? '').trim().toLowerCase()
  const tags = (Array.isArray(body.tags) ? body.tags : []).map((tag) => String(tag).toLowerCase()).filter(Boolean)
  const limit = Math.max(1, Math.min(80, Number(body.limit ?? 30) || 30))
  const offset = Math.max(0, Number(body.offset ?? 0) || 0)
  const includeCode = body.includeCode === true
  const matches = catalog().items
    .filter((item) => !category || item.category.toLowerCase() === category)
    .map((item) => {
      const haystack = `${item.name} ${item.category} ${item.creator} ${item.tags.join(' ')}`.toLowerCase()
      let score = query
        ? query.split(/\s+/).reduce((sum, term) => sum + (haystack.includes(term) ? Math.max(2, term.length) : 0), 0)
        : 0
      if (query && item.name.toLowerCase().includes(query)) score += 12
      if (tags.length && tags.every((tag) => item.tags.includes(tag))) score += 8
      return { item, score }
    })
    .filter(({ item, score }) => (!query || score > 0) && (!tags.length || tags.every((tag) => item.tags.includes(tag))))
    .sort(
      (a, b) =>
        b.score - a.score
        || styleRank(b.item) - styleRank(a.item)
        || a.item.id.localeCompare(b.item.id),
    )
  const rows = matches.slice(offset, offset + limit)

  // 这一页的组件要算出真实适配度，所以把它们的完整代码取回来（只读用到的分片）。
  const full = resolveComponents(rows.map((row) => row.item))
  const enriched = rows
    .map(({ item, score }) => {
      const component = full.get(item.id)
      return { item, component, score, profile: styleProfile((component || item).id, fitInput(component || item)) }
    })
    .sort(
      (a, b) =>
        b.score - a.score
        || b.profile.fit - a.profile.fit
        || b.profile.style - a.profile.style
        || a.item.id.localeCompare(b.item.id),
    )

  if (!includeCode) {
    return {
      query,
      total: matches.length,
      offset,
      limit,
      items: enriched.map(({ item, profile }) => ({ ...summary(item), profile })),
    }
  }

  return {
    query,
    total: matches.length,
    offset,
    limit,
    items: enriched
      .map(({ component }) => component)
      .filter((item): item is Component => Boolean(item))
      .map(publicComponent),
  }
}

export function uiverseGet(body: Record<string, unknown>) {
  const id = String(body.id ?? '')
  const category = id.split('/')[0] || String(body.category ?? '')
  const item = categoryItems(category).find((entry) => entry.id === id)
  if (!item) throw new Error(`找不到 Uiverse 组件：${id}`)
  return {
    ...publicComponent(item),
    provenance: catalog().provenance,
  }
}

export function uiverseGetMany(body: Record<string, unknown>) {
  const ids = (Array.isArray(body.ids) ? body.ids : [])
    .map(String)
    .filter(Boolean)
    .slice(0, 24)
  const byCategory = new Map<string, Set<string>>()
  for (const id of ids) {
    const category = id.split('/')[0]
    if (!byCategory.has(category)) byCategory.set(category, new Set())
    byCategory.get(category)!.add(id)
  }
  const found = new Map<string, Component>()
  for (const [category, categoryIds] of byCategory) {
    for (const item of categoryItems(category)) {
      if (categoryIds.has(item.id)) found.set(item.id, item)
    }
  }
  return {
    items: ids.map((id) => found.get(id)).filter((item): item is Component => Boolean(item)).map(publicComponent),
  }
}

export function uiverseRecommend(body: Record<string, unknown>) {
  const prompt = String(body.prompt ?? '').trim()
  const taskId = String(body.taskId ?? body.questionId ?? 'uiverse')
  const seed = String(body.seed || taskId)
  const perCategory = Math.max(1, Math.min(16, Number(body.perCategory ?? 8) || 8))
  const excludeIds = new Set(
    (Array.isArray(body.excludeIds) ? body.excludeIds : []).map(String).filter(Boolean),
  )
  const allCategories = Object.keys(catalog().categories || {})
  const lowerPrompt = prompt.toLowerCase()
  const explicit = Array.isArray(body.categories)
    ? body.categories.map(String).filter(Boolean)
    : typeof body.categories === 'string' && body.categories.trim()
      ? [body.categories.trim()]
      : []
  const named = explicit.filter((name) => name.toLowerCase() !== 'all')

  // 分类怎么来的，必须说清楚：
  //   指定了就用指定的；显式 all 才是全部分类；
  //   没指定就只推任务真正相关的分类，一个都不命中才退回通用控件。
  let selected: string[]
  let scope: 'named' | 'all' | 'task'
  if (named.length) {
    selected = allCategories.filter((category) =>
      named.some((name) => name.toLowerCase() === category.toLowerCase()),
    )
    scope = 'named'
  } else if (explicit.length) {
    selected = allCategories
    scope = 'all'
  } else {
    const related = allCategories.filter((category) => categoryMatches(category, lowerPrompt))
    selected = related.length
      ? related
      : allCategories.filter((category) => CORE_CATEGORIES.includes(category))
    scope = 'task'
  }

  const terms = promptTerms(`${prompt}\n${String(body.goal ?? '')}`)
  const groups = selected.map((category) => {
    const items = recommendCategory(category, lowerPrompt, terms, perCategory, excludeIds)
    return {
      category,
      label: CATEGORY_USES[category] || category,
      count: items.length,
      items,
    }
  })
  return {
    provider: 'Uiverse',
    seed,
    scope,
    perCategory,
    total: groups.reduce((sum, group) => sum + group.count, 0),
    categories: groups.length,
    allCategories: allCategories.length,
    groups,
    provenance: catalog().provenance,
  }
}
