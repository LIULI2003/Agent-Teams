/**
 * DawnUI 本地组件库：目录、合集、检索、读取与预览运行时。
 *
 * 与 Uiverse 的差别：DawnUI 的组件是「运行时注册」的（def(...)），不是一份份静态 HTML。
 * 所以这里存两样东西：
 *   1. 逐组件的元数据与代码段（快照生成时从作者的注册表里读出来的）；
 *   2. 每个合集的运行时（core.js + 该合集的样式与脚本），预览时原样加载。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { styleProfile, type StyleProfile } from './componentFit.ts'

type Bilingual = { en: string; zh: string }

type DawnItem = {
  id: string
  setId: string
  setNo: string
  index: number
  type: string
  typeLabel: Bilingual
  name: Bilingual
  desc: Bilingual
  how: Bilingual | null
  hands: boolean
  code: string
  previewFiles: string[]
  previewIndex: number
  sourceUrl: string
}

type DawnShard = {
  setId: string
  setNo: string
  name: Bilingual
  about: Bilingual
  cssFile: string
  jsFile: string
  css: string
  count: number
  items: DawnItem[]
}

type DawnCatalog = {
  provenance: Record<string, unknown>
  total: number
  sets: Record<string, { setId: string; setNo: string; name: Bilingual; count: number }>
  types: Bilingual[]
  handsOn: number
  autoPlay: number
  items: Array<{
    id: string
    setId: string
    setNo: string
    setName: Bilingual
    type: string
    typeLabel: Bilingual
    name: Bilingual
    desc: Bilingual
    how: Bilingual | null
    hands: boolean
    sourceUrl: string
  }>
}

/** 合集 → 任务关键词。挑参考时按任务挑合集，别把八个合集一股脑推出去。 */
const SET_HINTS: Record<string, string[]> = {
  '04': ['button', '按钮', 'toggle', '开关', 'dial', '旋钮', 'tab', '标签', 'loader', '加载', '弹性', 'elastic'],
  '05': ['loader', '加载', 'reaction', '点赞', 'toggle', '开关', 'status', '状态', 'text', '文字', '微交互'],
  '06': ['mechanism', '机制', 'gear', '齿轮', 'camera', '相机', 'record', '唱片', 'latch', '卡扣', '机构'],
  '07': ['control', '控件', 'slider', '滑块', 'picker', '选择器', 'menu', '菜单', 'input', '输入', 'switch', '开关', 'table', '表格', 'toolbar', '工具栏', '原子控件'],
  '08': ['button', '按钮', 'badge', '徽标', 'sheet', '面板', 'upload', '上传', 'status', '状态', 'product', '产品', '日常组件'],
  '09': ['dashboard', '仪表盘', 'chart', '图表', 'glass', '玻璃', 'widget', '数据组件'],
  '11': ['block', '构件', 'panel', '面板', 'dashboard', '仪表盘', 'chart', '图表'],
  '12': ['list', '列表', 'block', '构件'],
}

/** 没命中任何合集时兜底：先给最贴近真实产品的两个。 */
const CORE_SETS = ['07', '08']

let catalogCache: DawnCatalog | null = null
const shardCache = new Map<string, DawnShard>()
const runtimeCache = new Map<string, DawnRuntime>()

type DawnRuntime = {
  setId: string
  baseCss: string
  coreJs: string
  css: string
  js: Array<{ name: string; code: string }>
}

function dataDir(): string {
  return resolve(import.meta.dirname, '..', 'data', 'dawnui')
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function catalog(): DawnCatalog {
  if (catalogCache) return catalogCache
  const file = join(dataDir(), 'catalog.json')
  if (!existsSync(file)) {
    throw new Error('DawnUI 组件快照不存在，请运行 scripts/build-dawnui-snapshot.mjs')
  }
  catalogCache = readJson(file)
  return catalogCache!
}

function shard(setId: string): DawnShard | null {
  const key = String(setId || '').trim()
  if (!key) return null
  if (shardCache.has(key)) return shardCache.get(key)!
  const file = join(dataDir(), `set-${key}.json`)
  if (!existsSync(file)) return null
  const value = readJson<DawnShard>(file)
  shardCache.set(key, value)
  return value
}

/** 合集的运行时：作者原样的 core.js + 样式 + 脚本。预览按原样加载，不改写。 */
function runtime(setId: string): DawnRuntime | null {
  const key = String(setId || '').trim()
  if (!key) return null
  if (runtimeCache.has(key)) return runtimeCache.get(key)!
  const lib = join(dataDir(), 'lib')
  const coreJsFile = join(lib, 'core.js')
  if (!existsSync(coreJsFile)) return null
  const part = shard(key)
  if (!part) return null
  const js: Array<{ name: string; code: string }> = []
  for (const name of part.items[0]?.previewFiles || []) {
    // set-07 的 previewFiles 里含组件自己的文件，运行时只需要公共的那几个。
    if (key === '07' && /^set-07\/\d+-/.test(name)) continue
    const file = join(lib, name)
    if (!existsSync(file)) continue
    js.push({ name, code: escapeInlineScript(readFileSync(file, 'utf8')) })
  }
  const value: DawnRuntime = {
    setId: key,
    baseCss: readFileSync(join(lib, 'base.css'), 'utf8'),
    coreJs: escapeInlineScript(readFileSync(coreJsFile, 'utf8')),
    css: part.css,
    js,
  }
  runtimeCache.set(key, value)
  return value
}

/** 组件的视觉画像：合集样式 + 组件自身代码。 */
function profileOf(item: DawnItem): StyleProfile {
  const part = shard(item.setId)
  return styleProfile(item.id, { css: part?.css || '', body: item.code, style: 2 })
}

function summary(item: DawnItem, setName: Bilingual) {
  return {
    id: item.id,
    setId: item.setId,
    setNo: item.setNo,
    setName,
    type: item.type,
    typeLabel: item.typeLabel,
    name: item.name,
    desc: item.desc,
    how: item.how,
    hands: item.hands,
    previewIndex: item.previewIndex,
    extraJs: item.setId === '07' ? escapeInlineScript(item.code) : '',
    sourceUrl: item.sourceUrl,
    license: String(catalog().provenance.license || ''),
    licenseNotice: String(catalog().provenance.licenseNotice || ''),
    commercialUse: String(catalog().provenance.commercialUse || ''),
    profile: profileOf(item),
  }
}

function setNameOf(setId: string): Bilingual {
  const meta = catalog().sets?.[setId]
  return meta?.name || { en: setId, zh: setId }
}

/**
 * 内联进 <script> 前必须转义：作者的 set-11 / set-12 里出现了字面量 `</script>`，
 * 原样塞进 HTML 会把脚本提前截断（报 Unexpected end of input）。
 * `\/` 在 JS 字符串、正则、模板里都等价于 `/`，所以这样改不影响运行结果。
 */
function escapeInlineScript(code: string): string {
  return String(code || '').replace(/<\/(script)/gi, '<\\/$1')
}

function allItems(): DawnItem[] {
  const out: DawnItem[] = []
  for (const setId of Object.keys(catalog().sets || {})) {
    const part = shard(setId)
    if (part) out.push(...part.items)
  }
  return out
}

/** 把组件拼成一份可以直接保存运行的单文件。 */
function standalone(item: DawnItem): string {
  const part = shard(item.setId)
  const lib = join(dataDir(), 'lib')
  const coreJs = escapeInlineScript(readFileSync(join(lib, 'core.js'), 'utf8'))
  const baseCss = readFileSync(join(lib, 'base.css'), 'utf8')
  const scripts: string[] = []
  for (const name of item.previewFiles) {
    if (item.setId === '07' && /^set-07\/\d+-/.test(name)) continue
    const file = join(lib, name)
    if (existsSync(file)) scripts.push(escapeInlineScript(readFileSync(file, 'utf8')))
  }
  const extra = item.setId === '07' ? escapeInlineScript(item.code) : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${item.name.zh || item.name.en}</title>
<style>
${baseCss}
${part?.css || ''}
</style>
</head>
<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#f3f4f5">
<div id="dawn-stage"></div>
<script>
${coreJs}
</script>
<script>
${scripts.join('\n')}
</script>
${extra ? `<script>\n${extra}\n</script>` : ''}
<script>
(() => {
  const set = UIM.sets[UIM.sets.length - 1];
  if (!set) return;
  UIM.building = set;
  UIM.active = set;
  const entry = set.items[${item.previewIndex}];
  if (!entry) return;
  const stage = document.getElementById('dawn-stage');
  entry.build(stage);
})();
</script>
</body>
</html>`
}

export function dawnuiMetadata() {
  const data = catalog()
  return {
    provider: 'DawnUI',
    source: 'https://dawnuix.vercel.app',
    repository: 'https://github.com/csuyincs-creator/dawnui',
    total: data.total,
    sets: data.sets,
    types: data.types,
    handsOn: data.handsOn,
    autoPlay: data.autoPlay,
    provenance: data.provenance,
  }
}

export function dawnuiList(body: Record<string, unknown>) {
  const setId = String(body.setId ?? body.set ?? '')
  const type = String(body.type ?? '').trim().toLowerCase()
  const offset = Math.max(0, Number(body.offset ?? 0) || 0)
  const limit = Math.max(1, Math.min(120, Number(body.limit ?? 48) || 48))
  const rows = (setId ? (shard(setId)?.items || []) : allItems())
    .filter((item) => !type || item.type.toLowerCase() === type)
    .map((item) => ({ item, profile: profileOf(item) }))
    .sort(
      (a, b) =>
        b.profile.fit - a.profile.fit
        || a.item.setId.localeCompare(b.item.setId)
        || a.item.index - b.item.index,
    )
  const name = setNameOf(setId)
  return {
    setId,
    type,
    total: rows.length,
    offset,
    limit,
    items: rows.slice(offset, offset + limit).map(({ item }) => summary(item, name)),
  }
}

export function dawnuiSearch(body: Record<string, unknown>) {
  const query = String(body.query ?? '').trim().toLowerCase()
  const setId = String(body.setId ?? body.set ?? '').trim()
  const type = String(body.type ?? '').trim().toLowerCase()
  const limit = Math.max(1, Math.min(80, Number(body.limit ?? 30) || 30))
  const offset = Math.max(0, Number(body.offset ?? 0) || 0)
  const terms = query.split(/\s+/).filter(Boolean)
  const rows = (setId ? (shard(setId)?.items || []) : allItems())
    .filter((item) => !type || item.type.toLowerCase() === type)
    .map((item) => {
      const haystack = [
        item.name.en,
        item.name.zh,
        item.desc.en,
        item.desc.zh,
        item.type,
        item.typeLabel.zh,
        setNameOf(item.setId).zh,
      ].join(' ').toLowerCase()
      let score = terms.length
        ? terms.reduce((sum, term) => sum + (haystack.includes(term) ? Math.max(2, term.length) : 0), 0)
        : 0
      if (query && item.name.zh.includes(query)) score += 12
      return { item, score, profile: profileOf(item) }
    })
    .filter(({ score }) => !query || score > 0)
    .sort(
      (a, b) =>
        b.score - a.score
        || b.profile.fit - a.profile.fit
        || a.item.setId.localeCompare(b.item.setId)
        || a.item.index - b.item.index,
    )
  return {
    query,
    setId,
    type,
    total: rows.length,
    offset,
    limit,
    items: rows
      .slice(offset, offset + limit)
      .map(({ item }) => summary(item, setNameOf(item.setId))),
  }
}

export function dawnuiGet(body: Record<string, unknown>) {
  const id = String(body.id ?? '')
  const setId = id.split('/')[0] || String(body.setId ?? '')
  const item = (shard(setId)?.items || []).find((entry) => entry.id === id)
  if (!item) throw new Error(`找不到 DawnUI 组件：${id}`)
  return {
    ...summary(item, setNameOf(item.setId)),
    code: item.code,
    css: shard(item.setId)?.css || '',
    standaloneHtml: standalone(item),
    provenance: catalog().provenance,
  }
}

export function dawnuiGetMany(body: Record<string, unknown>) {
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter(Boolean).slice(0, 24)
  const found = new Map<string, DawnItem>()
  for (const setId of Object.keys(catalog().sets || {})) {
    for (const item of shard(setId)?.items || []) {
      if (ids.includes(item.id)) found.set(item.id, item)
    }
  }
  return {
    items: ids
      .map((id) => found.get(id))
      .filter((item): item is DawnItem => Boolean(item))
      .map((item) => summary(item, setNameOf(item.setId))),
  }
}

/** 合集运行时：前端拼预览文档用；同一个合集只传一次。 */
export function dawnuiRuntime(body: Record<string, unknown>) {
  const setId = String(body.setId ?? body.set ?? '')
  const value = runtime(setId)
  if (!value) throw new Error(`找不到 DawnUI 合集运行时：${setId}`)
  return value
}

/**
 * 按任务挑参考组件：
 *   · 不指定合集时只推任务真正相关的合集，一个都不命中才退回核心合集；
 *   · 合集内按「相关性 → 适配度 → 序号」确定性排序，不再随机抽。
 */
export function dawnuiRecommend(body: Record<string, unknown>) {
  const prompt = String(body.prompt ?? '').trim().toLowerCase()
  const perSet = Math.max(1, Math.min(16, Number(body.perSet ?? 8) || 8))
  const excludeIds = new Set(
    (Array.isArray(body.excludeIds) ? body.excludeIds : []).map(String).filter(Boolean),
  )
  const allSets = Object.keys(catalog().sets || {})
  const named = Array.isArray(body.setIds)
    ? body.setIds.map(String)
    : typeof body.setId === 'string' && body.setId.trim()
      ? [body.setId.trim()]
      : []
  let selected: string[]
  if (named.length) {
    selected = allSets.filter((setId) => named.includes(setId))
  } else {
    const related = allSets.filter((setId) =>
      (SET_HINTS[setId] || []).some((hint) => prompt.includes(hint.toLowerCase())),
    )
    selected = related.length ? related : allSets.filter((setId) => CORE_SETS.includes(setId))
  }

  const groups = selected.map((setId) => {
    const part = shard(setId)
    const items = (part?.items || [])
      .filter((item) => !excludeIds.has(item.id))
      .map((item) => ({ item, profile: profileOf(item) }))
      .sort(
        (a, b) =>
          b.profile.fit - a.profile.fit
          || a.item.index - b.item.index,
      )
      .slice(0, perSet)
      .map(({ item }) => summary(item, setNameOf(item.setId)))
    return {
      setId,
      setNo: part?.setNo || setId,
      label: part?.name?.zh || setNameOf(item?.id ? item.setId : setId).zh,
      count: items.length,
      items,
    }
  })
  return {
    provider: 'DawnUI',
    perSet,
    scope: named.length ? 'named' : 'task',
    total: groups.reduce((sum, group) => sum + group.count, 0),
    sets: groups.length,
    allSets: allSets.length,
    groups,
    provenance: catalog().provenance,
  }
}
