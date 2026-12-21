#!/usr/bin/env node
/**
 * 把 DawnUI 的固定提交规范化为后端组件快照。
 *
 * 用法：
 *   node scripts/build-dawnui-snapshot.mjs
 *   $env:DAWNUI_SOURCE_DIR="<解压后的 dawnui 目录>"; node scripts/build-dawnui-snapshot.mjs
 *
 * 与 Uiverse 快照的关键差别：DawnUI 的组件是「运行时注册」的（def(...)），
 * 不是一份份静态 HTML。所以这里用 Node 的 vm 把作者的 core.js + 合集脚本跑一遍，
 * 直接从注册表里读出每个组件的真实元数据（名称、描述、交互说明、类型），
 * 再按组件切出各自的代码段，供后端做视觉适配度分析。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'backend-ts', 'data', 'dawnui')
const COMMIT = process.env.DAWNUI_COMMIT || 'adbee9041d7f74d7f44da250656eef1cdcaa86be'
const SOURCE = process.env.DAWNUI_SOURCE_DIR
  ? resolve(process.env.DAWNUI_SOURCE_DIR)
  : resolve(ROOT, '.tmp-dawnui', `dawnui-${COMMIT}`)

/** 合集文件 → 展示编号与说明（来自作者的 site/catalog.js）。 */
const SET_META = {
  '04': { no: '01', en: 'Elastic', zh: '弹性', about: ['Springy loops: toggles, tab bars, dials and loaders with a little overshoot.', '带回弹的循环动效：开关、标签栏、旋钮与加载动画。'] },
  '05': { no: '02', en: 'Instant', zh: '瞬间', about: ['Timed micro-interactions: loaders, reactions, toggles, status and text.', '按节奏循环的微交互：加载、点赞、开关、状态与文字。'] },
  '06': { no: '03', en: 'Mechanisms', zh: '机制', about: ['Operated, not watched: mechanisms borrowed from gears, latches, cameras and records.', '可以亲手操作：从齿轮、卡扣、相机和唱片里借来的机械原理。'] },
  '07': { no: '04', en: 'Instruments', zh: '仪器', about: ['Atomic web controls done precisely: sliders, pickers, menus, inputs and switches.', '精确的原子级网页控件：滑块、选择器、菜单、输入框与开关。'] },
  '08': { no: '05', en: 'Essentials', zh: '精简', about: ['Everyday components real products ship: buttons, badges, sheets, uploads and status.', '真实产品里天天用到的组件：按钮、徽标、面板、上传与状态。'] },
  '09': { no: '06', en: 'Dashboard', zh: '仪表盘', about: ['Glass cards, charts and interactive controls for complete interfaces.', '流体玻璃、亚克力卡片、数据图表与交互控件。'] },
  '11': { no: '06', en: 'Blocks', zh: '构件', about: ['Complete blocks: dashboards, panels and controls ready to drop in.', '成块的界面：仪表盘、面板与控件，拿到就能用。'] },
  '12': { no: '06', en: 'Blocks · source 12', zh: '构件 · 源 12', about: ['Complete blocks, source 12.', '成块的界面，源 12。'] },
}

const TYPES = [
  { key: 'buttons', en: 'Buttons & actions', zh: '按钮与操作' },
  { key: 'toggles', en: 'Toggles & checks', zh: '开关与勾选' },
  { key: 'sliders', en: 'Sliders & dials', zh: '滑块与旋钮' },
  { key: 'inputs', en: 'Inputs & forms', zh: '输入与表单' },
  { key: 'menus', en: 'Menus & navigation', zh: '菜单与导航' },
  { key: 'lists', en: 'Cards & lists', zh: '卡片与列表' },
  { key: 'loaders', en: 'Loaders & progress', zh: '加载与进度' },
  { key: 'status', en: 'Status & feedback', zh: '状态与反馈' },
  { key: 'text', en: 'Text & numbers', zh: '文字与数字' },
  { key: 'charts', en: 'Charts & data', zh: '图表与数据' },
]
/** 兜底用（作者的类型表读出来时以此为准）。 */const FALLBACK_TYPES = {
  '04': 'loaders inputs toggles menus loaders buttons loaders loaders menus toggles loaders toggles lists loaders buttons buttons buttons toggles sliders inputs menus lists sliders lists menus loaders buttons loaders menus toggles toggles sliders toggles text lists buttons',
  '05': 'loaders buttons loaders status loaders loaders sliders status inputs menus buttons loaders menus status status status status text buttons toggles toggles toggles status loaders buttons buttons loaders status lists loaders text status lists inputs loaders loaders',
  '06': 'status inputs buttons menus toggles loaders menus lists buttons lists status inputs inputs menus status buttons lists inputs inputs toggles lists lists status lists sliders inputs buttons toggles buttons sliders buttons buttons buttons buttons status status',
  '07': 'sliders sliders sliders sliders sliders sliders menus menus buttons toggles toggles lists inputs inputs inputs inputs inputs inputs status lists inputs menus menus menus sliders inputs toggles inputs toggles inputs toggles menus status lists buttons status menus',
  '08': 'buttons loaders inputs status menus toggles status loaders buttons loaders inputs status loaders toggles status buttons buttons sliders buttons inputs sliders loaders inputs loaders status buttons inputs status loaders buttons sliders menus buttons lists buttons inputs',
  '11': 'sliders charts charts lists charts loaders toggles text menus charts status charts charts inputs lists inputs lists',
  '09': 'status charts charts charts lists charts text',
  '12': 'lists',
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/* ── 一个够用的 DOM 桩：作者的核心脚本只在加载期用到这几样 ─────────────── */
function createContext() {
  const noop = () => {}
  const makeElement = () => {
    const element = {
      style: {}, dataset: {}, hidden: false, inert: false, textContent: '', innerHTML: '',
      children: [], childNodes: [], parentNode: null, ownerDocument: null,
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      setAttribute: noop, getAttribute: () => '', removeAttribute: noop, hasAttribute: () => false,
      appendChild: noop, append: noop, prepend: noop, insertBefore: noop, replaceChildren: noop,
      removeChild: noop, cloneNode: () => makeElement(), remove: noop, contains: () => false,
      querySelector: () => null, querySelectorAll: () => [], getElementsByTagName: () => [],
      closest: () => null, matches: () => false,
      addEventListener: noop, removeEventListener: noop, dispatchEvent: noop,
      focus: noop, blur: noop, scrollIntoView: noop,
      animate: () => ({ onfinish: null, cancel: noop, finished: Promise.resolve() }),
      getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
      getClientRects: () => [],
    }
    element.ownerDocument = element
    return element
  }
  const context = {
    console,
    document: {
      createElement: () => makeElement(),
      createTextNode: () => makeElement(),
      createDocumentFragment: () => makeElement(),
      getElementById: () => makeElement(),
      querySelector: () => makeElement(),
      querySelectorAll: () => [],
      getElementsByTagName: () => [],
      addEventListener: noop,
      documentElement: makeElement(),
      body: makeElement(),
      head: makeElement(),
    },
    navigator: { language: 'zh-CN' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    performance: { now: () => 0 },
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    addEventListener: noop,
    location: { hash: '' },
    CSS: { escape: (value) => String(value) },
    Math, Date, JSON, String, Number, Boolean, Array, Object, Promise, Symbol, RegExp, Error,
    Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, URL, URLSearchParams, WeakMap, Map, Set,
  }
  vm.createContext(context)
  return context
}

/** 把一段作者代码跑进桩环境。 */
function run(context, code, label) {
  try {
    vm.runInContext(code, context, { filename: label })
  } catch (cause) {
    throw new Error(`加载 ${label} 失败：${cause?.message || cause}`)
  }
}

/** 把合集脚本按「// 01」这类分节标记切成每个组件一段。 */
function splitBySection(source) {
  const marks = [...source.matchAll(/^\/\/ (\d+)\s*$/gm)]
  if (!marks.length) return null
  const parts = []
  for (let index = 0; index < marks.length; index += 1) {
    const start = marks[index].index
    const end = index + 1 < marks.length ? marks[index + 1].index : source.length
    parts.push(source.slice(start, end))
  }
  return parts
}

if (!existsSync(SOURCE)) {
  throw new Error(`DawnUI 源目录不存在：${SOURCE}\n先运行 node scripts/refresh-dawnui-snapshot.mjs`)
}
mkdirSync(OUT, { recursive: true })

const libDir = join(SOURCE, 'lib')
const coreJs = readFileSync(join(libDir, 'core.js'), 'utf8')
const baseCss = readFileSync(join(libDir, 'base.css'), 'utf8')

/** 作者的类型表直接读出来，不手抄。 */
const catalogContext = createContext()
run(catalogContext, readFileSync(join(SOURCE, 'site', 'catalog.js'), 'utf8'), 'site/catalog.js')
const authorCatalog = vm.runInContext('CATALOG', catalogContext)
const SET_TYPES = { ...FALLBACK_TYPES }
for (const [setId, list] of Object.entries(authorCatalog?.TYPE || {})) {
  SET_TYPES[setId] = Array.isArray(list) ? list.join(' ') : String(list).trim().replace(/\s+/g, ' ')
}
const TYPE_LABEL = Object.fromEntries(
  (authorCatalog?.TYPES || TYPES).map((type) => [type.key, type]),
)

const shards = []
const catalogItems = []
const setSummaries = {}
let handsOn = 0
let autoPlay = 0

for (const setId of Object.keys(SET_META).sort()) {
  const meta = SET_META[setId]
  const context = createContext()
  run(context, coreJs, 'lib/core.js')

  const isInstrument = setId === '07'
  const setDir = join(libDir, isInstrument ? 'set-07' : `set-${setId}`)
  const cssFile = isInstrument ? 'set-07/kit.css' : `set-${setId}.css`
  const css = readFileSync(join(libDir, cssFile), 'utf8')

  /** 这个合集要加载哪些 JS 文件（set-07 是每组件一个文件）。 */
  const jsFiles = []
  let componentFiles = []
  if (isInstrument) {
    jsFiles.push('set-07/kit.js')
    run(context, readFileSync(join(setDir, 'kit.js'), 'utf8'), 'lib/set-07/kit.js')
    componentFiles = readdirSync(setDir)
      .filter((name) => /^\d+-.*\.js$/.test(name))
      .sort()
    for (const name of componentFiles) {
      run(context, readFileSync(join(setDir, name), 'utf8'), `lib/set-07/${name}`)
    }
  } else {
    const file = `set-${setId}.js`
    jsFiles.push(file)
    componentFiles = [file]
    run(context, readFileSync(join(libDir, file), 'utf8'), `lib/${file}`)
  }

  const sets = vm.runInContext('UIM.sets', context)
  const set = sets.find((entry) => entry.id === setId) || sets[sets.length - 1]
  if (!set) throw new Error(`合集 ${setId} 没有注册任何组件`)
  const items = set.items || []
  const types = (SET_TYPES[setId] || '').split(/\s+/).filter(Boolean)
  if (types.length !== items.length) {
    throw new Error(`合集 ${setId} 类型表（${types.length}）与注册组件数（${items.length}）对不上`)
  }

  const sections = isInstrument ? null : splitBySection(componentFiles.map((f) => readFileSync(join(libDir, f), 'utf8')).join('\n'))
  if (!isInstrument && sections && sections.length !== items.length) {
    console.warn(`  · 合集 ${setId} 的分节标记（${sections.length}）与组件数（${items.length}）对不上，适配度按整份合集代码算`)
  }

  const shardItems = []
  items.forEach((item, index) => {
    const type = types[index] || 'text'
    const code = isInstrument
      ? readFileSync(join(setDir, componentFiles[index]), 'utf8')
      : sections && sections.length === items.length
        ? sections[index]
        : ''
    const how = Array.isArray(item.how) && item.how.length === 2
      ? { en: item.how[0], zh: item.how[1] }
      : null
    if (how) handsOn += 1
    else autoPlay += 1
    const id = `${setId}/${String(index + 1).padStart(2, '0')}`
    const record = {
      id,
      setId,
      setNo: meta.no,
      index,
      type,
      typeLabel: TYPE_LABEL[type] || { en: type, zh: type },
      name: { en: item.en, zh: item.zh },
      desc: { en: item.dEn, zh: item.dZh },
      how,
      hands: Boolean(how),
      code,
      previewFiles: isInstrument
        ? [...jsFiles, `set-07/${componentFiles[index]}`]
        : [...jsFiles],
      previewIndex: isInstrument ? 0 : index,
      sourceUrl: `https://github.com/${'csuyincs-creator/dawnui'}/blob/${COMMIT}/lib/${isInstrument ? `set-07/${componentFiles[index]}` : `set-${setId}.js`}`,
    }
    shardItems.push(record)
    catalogItems.push({
      id: record.id,
      setId,
      setNo: meta.no,
      setName: { en: meta.en, zh: meta.zh },
      type,
      typeLabel: record.typeLabel,
      name: record.name,
      desc: record.desc,
      how,
      hands: record.hands,
      sourceUrl: record.sourceUrl,
    })
  })

  shards.push({
    setId,
    setNo: meta.no,
    name: { en: meta.en, zh: meta.zh },
    about: { en: meta.about[0], zh: meta.about[1] },
    cssFile,
    jsFile: isInstrument ? 'set-07/kit.js' : `set-${setId}.js`,
    css,
    count: shardItems.length,
    items: shardItems,
  })
  setSummaries[setId] = { setId, setNo: meta.no, name: { en: meta.en, zh: meta.zh }, count: shardItems.length }
}

/* ── 落盘 ───────────────────────────────────────────────────────────── */
const provenance = {
  provider: 'DawnUI',
  sourceLabel: 'DawnUI 官方快照',
  sourceUrl: 'https://dawnuix.vercel.app',
  repository: 'https://github.com/csuyincs-creator/dawnui',
  repositoryCommitUrl: `https://github.com/csuyincs-creator/dawnui/commit/${COMMIT}`,
  commit: COMMIT,
  version: COMMIT.slice(0, 12),
  license: 'PolyForm Noncommercial 1.0.0',
  licenseUrl: 'https://polyformproject.org/licenses/noncommercial/1.0.0',
  licenseNotice:
    'DawnUI 仅限非商业用途；商业使用（含客户项目、产品、公司网站）须先取得作者许可。'
    + 'Required Notice: Copyright 2026 清晨方白晓 (Fang Baixiao in the morning)',
  commercialUse: '需作者书面许可',
  author: '清晨方白晓 · Fang Baixiao in the morning',
  fetchedAt: new Date().toISOString(),
  snapshotSchema: 1,
}

const fileList = []
for (const shard of shards) {
  const fileName = `set-${shard.setId}.json`
  const text = `${JSON.stringify(shard)}\n`
  writeFileSync(join(OUT, fileName), text, 'utf8')
  fileList.push({ file: fileName, setId: shard.setId, count: shard.count, bytes: Buffer.byteLength(text), sha256: sha256(Buffer.from(text)) })
  // 原始库文件按原样保留（预览要用 core.js 与各合集样式）
  const libTarget = join(OUT, 'lib')
  mkdirSync(libTarget, { recursive: true })
  copyFileSync(join(libDir, 'core.js'), join(libTarget, 'core.js'))
  copyFileSync(join(libDir, 'base.css'), join(libTarget, 'base.css'))
  if (shard.setId === '07') {
    mkdirSync(join(libTarget, 'set-07'), { recursive: true })
    for (const name of readdirSync(join(libDir, 'set-07'))) {
      copyFileSync(join(libDir, 'set-07', name), join(libTarget, 'set-07', name))
    }
  } else {
    copyFileSync(join(libDir, shard.cssFile), join(libTarget, basename(shard.cssFile)))
    copyFileSync(join(libDir, shard.jsFile), join(libTarget, basename(shard.jsFile)))
  }
}
copyFileSync(join(SOURCE, 'LICENSE.md'), join(OUT, 'LICENSE.md'))
if (existsSync(join(libDir, 'fluid-glass-LICENSE.txt'))) {
  copyFileSync(join(libDir, 'fluid-glass-LICENSE.txt'), join(OUT, 'lib', 'fluid-glass-LICENSE.txt'))
}

const catalog = {
  schemaVersion: 1,
  provenance,
  total: catalogItems.length,
  sets: setSummaries,
  types: TYPES,
  handsOn,
  autoPlay,
  items: catalogItems,
}
const catalogText = `${JSON.stringify(catalog, null, 2)}\n`
writeFileSync(join(OUT, 'catalog.json'), catalogText, 'utf8')
writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify({
  ...provenance,
  total: catalogItems.length,
  sets: setSummaries,
  files: fileList,
  catalog: { file: 'catalog.json', bytes: Buffer.byteLength(catalogText), sha256: sha256(Buffer.from(catalogText)) },
}, null, 2)}\n`, 'utf8')

writeFileSync(join(OUT, 'README.md'), `# DawnUI 组件快照

- 来源：<https://dawnuix.vercel.app>
- 仓库：<https://github.com/csuyincs-creator/dawnui>
- 固定提交：\`${COMMIT}\`
- 许可证：**PolyForm Noncommercial 1.0.0**（仅限非商业用途）
- 组件数：${catalogItems.length}（${Object.keys(setSummaries).length} 个合集）

## 许可（重要）

DawnUI 是**仅限非商业用途**的社区作品。个人项目、学习研究、教学与非营利用途免费；
商业使用（客户项目、产品、公司官网）**须先取得作者许可**。把这里的代码落到商业交付物里，
必须先拿到授权；否则只应当作交互与视觉参考。

快照按 PolyForm 的要求保留：\`LICENSE.md\` 原文、\`Required Notice\` 行，以及
set-09 用到的第三方授权 \`lib/fluid-glass-LICENSE.txt\`。

## 数据结构

- \`catalog.json\`：所有组件的目录（名称、描述、交互说明、类型、合集、来源链接）。
- \`set-<合集>.json\`：每个合集的样式与逐组件代码段（供视觉适配度分析与交付原代码）。
- \`lib/\`：作者的原始库文件（core.js、base.css、各合集样式与脚本），预览按原样加载。
- \`manifest.json\`：来源、版本、许可、拉取时间与每个分片的 SHA-256。

运行时**不访问网络**。组件按合集 / 类型检索，每个组件都带一份由 CSS/JS 静态分析得到的
视觉适配画像（色数、渐变、动画、重投影、外部资源），并按适配度排序。
`, 'utf8')

console.log(`DawnUI 快照已生成：${OUT}`)
console.log(`${catalogItems.length} components / ${Object.keys(setSummaries).length} sets（可上手 ${handsOn} · 自动演示 ${autoPlay}）`)
