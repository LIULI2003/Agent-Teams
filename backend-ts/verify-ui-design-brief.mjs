#!/usr/bin/env node
/**
 * P0 数据真源验收：UI 设计简报 / 方向必须由后端生成、按 questionId 持久化、
 * 每页带 source + confidence，页面字段必须能在契约里找到，模型失败才是草稿推断。
 *
 * 用法：node backend-ts/verify-ui-design-brief.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  inferDesignBrief,
  inferDirections,
  parseModelBrief,
  parseModelDirections,
  validateDesignBriefPayload,
} from './core/uiDesignBrief.ts'
import { scanDesignRepo } from './core/uiDesignRepo.ts'
import { createUiDesignRpc } from './rpc/uiDesign.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'at-ui-design-'))
  mkdirSync(join(root, 'src', 'pages'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'shop-demo',
    dependencies: { vue: '^3.5.0', 'element-plus': '^2.10.0' },
    devDependencies: { typescript: '^5.6.0' },
  }, null, 2))
  writeFileSync(join(root, 'openapi.json'), JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Shop API', version: '1.0.0' },
    paths: {
      '/login': { post: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } } } } },
      '/products': { get: { responses: { 200: { content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Product' } } } } } } } },
      '/orders': { get: { responses: { 200: { content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Order' } } } } } } } },
    },
    components: {
      schemas: {
        User: { properties: { username: { type: 'string' }, password: { type: 'string' } }, required: ['username', 'password'] },
        Product: { properties: { name: { type: 'string' }, price: { type: 'number' }, stock: { type: 'number' }, coverUrl: { type: 'string' } }, required: ['name', 'price', 'stock'] },
        Order: { properties: { orderNo: { type: 'string' }, status: { type: 'string' }, total: { type: 'number' }, createdAt: { type: 'string' } }, required: ['orderNo', 'status'] },
      },
    },
  }, null, 2))
  writeFileSync(join(root, 'src', 'pages', 'ProductList.vue'), '<template><div /></template>')
  return root
}

const root = workspace()
try {
  const scan = scanDesignRepo(root)
  check('仓库扫描识别 Vue + Element Plus', scan.frameworkKey === 'vue' && scan.uiLibraryId === 'element-plus', `${scan.frameworkKey}/${scan.uiLibraryId}`)
  check('仓库扫描读取 OpenAPI 实体与操作', scan.entities.some((entity) => entity.name === 'Product')
    && scan.apiOperations.some((op) => op.path === '/products'))
  check('仓库扫描读取真实页面文件', scan.pageFiles.some((page) => page.file.endsWith('ProductList.vue')))

  const tasks = [
    { id: 't1', title: '实现商品列表页', owner: 'Qwen', role: '前端', deliverable: ['src/pages/ProductList.vue'] },
    { id: 't2', title: '实现购物车', owner: 'Qwen', role: '前端' },
  ]
  const input = { goal: '做一个商城系统', tasks, workspacePath: root, projectName: 'shop-demo', scan }
  const fallback = inferDesignBrief(input)
  check('商城 fallback 至少六页', fallback.pages.length >= 6)
  check(
    '商城页面覆盖登录/列表/详情/购物车/结算/订单',
    ['/login', '/products', '/products/:id', '/cart', '/checkout', '/orders'].every((route) =>
      fallback.pages.some((page) => page.route === route)),
  )
  check('页面交付真实路由文件且没有 HomePage', fallback.pages.every((page) => page.files.length && page.files.every((file) => /\.vue$/.test(file)))
    && !fallback.pages.some((page) => page.files.some((file) => /HomePage\./.test(file))))
  check('每页都有 source 与 confidence', fallback.pages.every((page) =>
    ['contract', 'repo', 'inferred'].includes(page.source) && Number.isFinite(page.confidence)))
  check('契约实体字段进入对应页面', fallback.pages.find((page) => page.id === 'products')?.fields.some((field) => field.name === 'price' && field.source === 'contract'))

  const modelBrief = {
    goal: '做一个商城系统',
    projectName: 'shop-demo',
    technologyStack: 'Vue · TypeScript · Element Plus',
    uiLibraryId: 'element-plus',
    uiLibraryName: 'Element Plus',
    changeType: 'new',
    primaryPageId: 'products',
    pages: [
      { id: 'login', name: '登录', route: '/login', purpose: '账号登录', files: ['src/pages/Login.vue'], layout: 'auth', components: ['ElForm', 'ElInput', 'ElButton'], fields: [{ name: 'username', source: 'contract', confidence: 0.95 }, { name: 'password', source: 'contract', confidence: 0.95 }], source: 'contract', confidence: 0.95, evidence: ['User'] },
      { id: 'products', name: '商品列表', route: '/products', purpose: '搜索与筛选商品', files: ['src/pages/ProductList.vue'], layout: 'commerce', components: ['ElCard', 'ElInput'], fields: [{ name: 'name', source: 'contract', confidence: 0.95 }, { name: 'price', source: 'contract', confidence: 0.95 }, { name: 'stock', source: 'contract', confidence: 0.9 }], source: 'contract', confidence: 0.95, evidence: ['Product'] },
      { id: 'product-detail', name: '商品详情', route: '/products/:id', purpose: '查看商品详情', files: ['src/pages/ProductDetail.vue'], layout: 'commerce', components: ['ElCard'], fields: [{ name: 'name', source: 'contract', confidence: 0.9 }, { name: 'price', source: 'contract', confidence: 0.9 }], source: 'contract', confidence: 0.9, evidence: ['Product'] },
      { id: 'cart', name: '购物车', route: '/cart', purpose: '修改数量', files: ['src/pages/Cart.vue'], layout: 'commerce', components: ['ElTable'], fields: [{ name: 'quantity', source: 'inferred', confidence: 0.5 }], source: 'inferred', confidence: 0.55, evidence: ['无契约'] },
      { id: 'checkout', name: '结算', route: '/checkout', purpose: '提交订单', files: ['src/pages/Checkout.vue'], layout: 'auth', components: ['ElForm'], fields: [{ name: 'address', source: 'inferred', confidence: 0.5 }], source: 'inferred', confidence: 0.55, evidence: ['无契约'] },
      { id: 'orders', name: '订单', route: '/orders', purpose: '查看订单', files: ['src/pages/Orders.vue'], layout: 'workspace', components: ['ElTable'], fields: [{ name: 'orderNo', source: 'contract', confidence: 0.9 }, { name: 'status', source: 'contract', confidence: 0.9 }], source: 'contract', confidence: 0.9, evidence: ['Order'] },
    ],
    responsive: ['desktop', 'tablet', 'mobile'],
  }
  const parsed = parseModelBrief(JSON.stringify(modelBrief), { ...input, model: 'fake-model' })
  check('合法模型简报通过 schema 校验', parsed.ok, parsed.issues.join('；'))
  check('模型简报引擎为 model', parsed.brief.engine.provider === 'model')

  const badField = JSON.parse(JSON.stringify(modelBrief))
  badField.pages[1].fields.push({ name: 'priceCents', source: 'contract', confidence: 0.8 })
  const badFieldResult = validateDesignBriefPayload(badField, input, scan)
  check('契约里不存在的字段被拒绝', !badFieldResult.ok && badFieldResult.issues.some((issue) => issue.includes('priceCents')), badFieldResult.issues.join('；'))

  const missingSource = JSON.parse(JSON.stringify(modelBrief))
  delete missingSource.pages[0].source
  const missingSourceResult = validateDesignBriefPayload(missingSource, input, scan)
  check('页面缺 source 不能提交', !missingSourceResult.ok && missingSourceResult.issues.some((issue) => issue.includes('source')), missingSourceResult.issues.join('；'))

  const missingPage = JSON.parse(JSON.stringify(modelBrief))
  missingPage.pages = missingPage.pages.filter((page) => page.route !== '/orders')
  const missingPageResult = validateDesignBriefPayload(missingPage, input, scan)
  check('商城缺订单页会被校验拦下', !missingPageResult.ok && missingPageResult.issues.some((issue) => issue.includes('/orders')), missingPageResult.issues.join('；'))

  const badHome = JSON.parse(JSON.stringify(modelBrief))
  badHome.pages[0].files = ['src/pages/HomePage.jsx']
  const badHomeResult = validateDesignBriefPayload(badHome, input, scan)
  check('禁止 HomePage 模板文件', !badHomeResult.ok && badHomeResult.issues.some((issue) => issue.includes('HomePage')), badHomeResult.issues.join('；'))

  const directions = parseModelDirections(JSON.stringify({
    directions: [
      { id: 'quiet', name: '克制', subtitle: '暖白', description: '低噪音', recommended: true, pageId: 'products', layout: 'commerce', tokens: { background: '#F8F7F3', surface: '#FFFFFF', text: '#171717', accent: '#111111', border: '#D8D5CC' }, font: 'Inter', radius: '10px', density: 'standard', components: ['ElCard'], confidence: 0.8 },
      { id: 'precise', name: '精密', subtitle: '冷灰', description: '紧凑', recommended: false, pageId: 'products', layout: 'commerce', tokens: { background: '#F4F6F7', surface: '#FFFFFF', text: '#0F1720', accent: '#1F4B5F', border: '#D4DDE2' }, font: 'IBM Plex Sans', radius: '6px', density: 'compact', components: ['ElTable'], confidence: 0.8 },
      { id: 'soft', name: '柔和', subtitle: '米色', description: '舒适', recommended: false, pageId: 'products', layout: 'commerce', tokens: { background: '#F6F1E8', surface: '#FFFDF9', text: '#231F1A', accent: '#8A4B32', border: '#E0D5C6' }, font: 'Source Serif 4', radius: '16px', density: 'comfortable', components: ['ElCard'], confidence: 0.8 },
    ],
  }), parsed.brief)
  check('方向 schema 校验通过', directions.ok, directions.issues.join('；'))
  check('三套方向使用同一页面', directions.result.directions.every((direction) => direction.pageId === 'products'))
  const fallbackDirections = inferDirections(parsed.brief)
  check(
    '方向 token / 字体 / 圆角 / 密度各不相同',
    new Set(fallbackDirections.directions.map((direction) => direction.tokens.accent)).size === 3
      && new Set(fallbackDirections.directions.map((direction) => direction.font)).size === 3
      && new Set(fallbackDirections.directions.map((direction) => direction.radius)).size === 3
      && new Set(fallbackDirections.directions.map((direction) => direction.density)).size === 3,
  )

  // ── RPC：模型 + 持久化 ──
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE pending_questions (
    id TEXT PRIMARY KEY,gid TEXT NOT NULL,run_id TEXT NOT NULL DEFAULT '',task_id TEXT NOT NULL DEFAULT '',
    dispatch_id TEXT NOT NULL DEFAULT '',asked_by TEXT NOT NULL DEFAULT '',question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'pending',answer TEXT NOT NULL DEFAULT '',
    answered_by TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,answered_at TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '',workspace_hash TEXT NOT NULL DEFAULT '');`)
  db.prepare('INSERT INTO pending_questions (id,gid,question,created_at,kind,detail) VALUES (?1,?2,?3,?4,?5,?6)').run(
    'q-mall', 'g1', '确认商城 UI 方案', new Date().toISOString(), 'ui-design',
    JSON.stringify({ goal: '做一个商城系统', workspacePath: root, projectName: 'shop-demo', tasks, frontendTasks: tasks }),
  )
  let briefCalls = 0
  let directionCalls = 0
  const rpc = createUiDesignRpc({
    db,
    currentGroupId: () => 'g1',
    ensureUiDesignTables: () => {
      db.exec(`CREATE TABLE IF NOT EXISTS ui_design_briefs (question_id TEXT PRIMARY KEY,gid TEXT NOT NULL,brief_json TEXT NOT NULL DEFAULT '',directions_json TEXT NOT NULL DEFAULT '',engine_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT NOT NULL);`)
    },
    completeJson: async ({ user }) => {
      if (user.includes('视觉方向负责人')) {
        directionCalls += 1
        return { ok: true, model: 'fake-model', text: JSON.stringify({ directions: [
          { id: 'quiet', name: '克制', subtitle: '暖白', description: '低噪音', recommended: true, pageId: 'products', layout: 'commerce', tokens: { background: '#F8F7F3', surface: '#FFFFFF', text: '#171717', accent: '#111111', border: '#D8D5CC' }, font: 'Inter', radius: '10px', density: 'standard', components: ['ElCard'], confidence: 0.8 },
          { id: 'precise', name: '精密', subtitle: '冷灰', description: '紧凑', recommended: false, pageId: 'products', layout: 'commerce', tokens: { background: '#F4F6F7', surface: '#FFFFFF', text: '#0F1720', accent: '#1F4B5F', border: '#D4DDE2' }, font: 'IBM Plex Sans', radius: '6px', density: 'compact', components: ['ElTable'], confidence: 0.8 },
          { id: 'soft', name: '柔和', subtitle: '米色', description: '舒适', recommended: false, pageId: 'products', layout: 'commerce', tokens: { background: '#F6F1E8', surface: '#FFFDF9', text: '#231F1A', accent: '#8A4B32', border: '#E0D5C6' }, font: 'Source Serif 4', radius: '16px', density: 'comfortable', components: ['ElCard'], confidence: 0.8 },
        ] }) }
      }
      briefCalls += 1
      return { ok: true, model: 'fake-model', text: JSON.stringify(modelBrief) }
    },
  })
  const briefResult = await rpc.uiDesignBrief({ questionId: 'q-mall' })
  check('RPC 返回模型简报', briefResult.ok && briefResult.engine.provider === 'model' && briefResult.brief.pages.length === 6, JSON.stringify(briefResult.engine))
  check('RPC 扫描结果带接口与实体', briefResult.scan?.operationCount > 0 && briefResult.scan?.entityCount === 3, JSON.stringify(briefResult.scan))
  const cached = await rpc.uiDesignBrief({ questionId: 'q-mall' })
  check('同一 questionId 读取持久化简报', cached.cached === true && briefCalls === 1, `modelCalls=${briefCalls}`)
  const directionResult = await rpc.uiDesignDirections({ questionId: 'q-mall' })
  check('RPC 返回模型三方向', directionResult.ok && directionResult.engine.provider === 'model' && directionResult.directions.length === 3, JSON.stringify(directionResult.engine))
  const cachedDirections = await rpc.uiDesignDirections({ questionId: 'q-mall' })
  check('方向也按 questionId 持久化', cachedDirections.cached === true && directionCalls === 1, `directionCalls=${directionCalls}`)
  const row = db.prepare('SELECT brief_json, directions_json FROM ui_design_briefs WHERE question_id=?1').get('q-mall')
  check('数据库里保存简报和方向', Boolean(row?.brief_json) && Boolean(row?.directions_json))

  const fallbackRpc = createUiDesignRpc({
    db,
    currentGroupId: () => 'g1',
    ensureUiDesignTables: () => {},
    completeJson: async () => ({ ok: false, text: '', model: '', error: '网关超时' }),
  })
  const fallbackResult = await fallbackRpc.uiDesignBrief({ questionId: 'q-mall', refresh: true })
  check('模型失败回退为草稿推断', fallbackResult.brief.engine.provider === 'fallback'
    && fallbackResult.brief.engine.reason.includes('网关超时')
    && fallbackResult.brief.pages.length >= 6)
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? 'UI 设计简报数据真源验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
