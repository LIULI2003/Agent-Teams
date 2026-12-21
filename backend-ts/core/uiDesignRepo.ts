/**
 * UI 设计简报的证据层：真实扫描仓库、任务计划与接口契约。
 *
 * 设计简报不能由前端凭关键词猜。这里只做确定性读取，把「仓库里已经有什么」
 * 和「契约里已经定义了什么」整理成模型可读的证据；模型失败时，同一份证据
 * 也用于生成明确标记为 inferred 的草稿，而不是编造页面。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { SKIP_DIRS } from './ignoreDirs.ts'
import { extractMachineContract, type MachineContract } from './contractGate.ts'

export type DesignSource = 'contract' | 'repo' | 'inferred'

export interface RepoField {
  name: string
  type: string
  required: boolean
  source: 'contract' | 'repo'
}

export interface RepoEntity {
  name: string
  fields: RepoField[]
  source: 'contract' | 'repo'
  file: string
}

export interface RepoApiOperation {
  method: string
  path: string
  operationId: string
  responseSchema: string
  source: 'contract'
}

export interface RepoPageFile {
  file: string
  name: string
  route: string
}

export interface RepoScan {
  workspacePath: string
  projectName: string
  framework: 'react' | 'vue' | 'svelte' | 'html' | 'unknown'
  frameworkKey: 'react' | 'vue' | 'svelte' | 'unknown'
  language: 'TypeScript' | 'JavaScript'
  packageName: string
  packageJsonPath: string
  dependencies: string[]
  devDependencies: string[]
  uiLibraryId: string
  uiLibraryName: string
  uiLibraryPackage: string
  contextLine: string
  pageFiles: RepoPageFile[]
  componentFiles: Array<{ name: string; file: string }>
  entities: RepoEntity[]
  apiOperations: RepoApiOperation[]
  contractFiles: string[]
  evidence: string[]
  scannedAt: string
}

const MAX_FILES = 1200
const MAX_DEPTH = 5
const PAGE_FILE = /\.(?:tsx|jsx|vue|svelte)$/i
const IGNORE_DIRS = new Set([...SKIP_DIRS, '.agentteams', 'Release', 'vendor'])

/** 已知 UI 库：依赖包 -> 目录 id / 展示名。 */
const UI_LIBRARY_BY_DEP: Array<{ dep: string; id: string; name: string }> = [
  { dep: 'element-plus', id: 'element-plus', name: 'Element Plus' },
  { dep: 'antd', id: 'antd', name: 'Ant Design' },
  { dep: '@mantine/core', id: 'mantine', name: 'Mantine' },
  { dep: 'vuetify', id: 'vuetify', name: 'Vuetify' },
  { dep: 'primevue', id: 'primevue', name: 'PrimeVue' },
  { dep: '@radix-ui/react-dialog', id: 'radix-themes', name: 'Radix Themes' },
  { dep: 'daisyui', id: 'daisyui', name: 'daisyUI' },
  { dep: 'flowbite-react', id: 'flowbite-react', name: 'Flowbite React' },
  { dep: '@nuxt/ui', id: 'nuxt-ui', name: 'Nuxt UI' },
  { dep: '@headlessui/react', id: 'headless-ui', name: 'Headless UI' },
  { dep: '@headlessui/vue', id: 'headless-ui', name: 'Headless UI' },
  { dep: '@shadcn/ui', id: 'shadcn', name: 'shadcn/ui' },
  { dep: 'shadcn-vue', id: 'shadcn-vue', name: 'shadcn-vue' },
  { dep: 'tailwindcss', id: 'headless-ui', name: 'Headless UI' },
]

function safeRead(file: string, max = 240_000): string {
  try {
    const info = statSync(file)
    if (!info.isFile() || info.size > max) return ''
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function walk(
  root: string,
  shouldVisit: (file: string, depth: number) => boolean,
  limit = MAX_FILES,
): string[] {
  const out: string[] = []
  const visit = (dir: string, depth: number) => {
    if (out.length >= limit || depth > MAX_DEPTH) return
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= limit) return
      if (IGNORE_DIRS.has(entry)) continue
      const full = join(dir, entry)
      let info
      try {
        info = statSync(full)
      } catch {
        continue
      }
      if (info.isDirectory()) visit(full, depth + 1)
      else if (shouldVisit(full, depth)) out.push(full)
    }
  }
  visit(root, 0)
  return out
}

function propType(schema: Record<string, unknown>): string {
  const type = schema?.type
  if (Array.isArray(type)) return type.join('|')
  if (type) return String(type)
  if (schema?.$ref) return String(schema.$ref).split('/').pop() || 'ref'
  if (schema?.items) return `${propType(schema.items as Record<string, unknown>)}[]`
  return 'unknown'
}

function refName(schema: Record<string, unknown> | undefined): string {
  const ref = String(schema?.$ref ?? '')
  if (ref) return ref.split('/').pop() || ''
  const items = schema?.items as Record<string, unknown> | undefined
  if (items?.$ref) return String(items.$ref).split('/').pop() || ''
  return ''
}

/** 从 OpenAPI 文档提取实体与操作。只接受真正带 paths 的文档。 */
export function entitiesFromOpenApi(
  contract: MachineContract,
  file: string,
): { entities: RepoEntity[]; operations: RepoApiOperation[] } {
  const entities: RepoEntity[] = []
  const operations: RepoApiOperation[] = []
  const schemas = (contract.components?.schemas ?? {}) as Record<string, Record<string, unknown>>
  for (const [name, schema] of Object.entries(schemas)) {
    const properties = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>
    const required = new Set((Array.isArray(schema?.required) ? schema.required : []).map(String))
    const fields = Object.entries(properties).map(([field, def]) => ({
      name: field,
      type: propType(def ?? {}),
      required: required.has(field),
      source: 'contract' as const,
    }))
    if (fields.length) entities.push({ name, fields, source: 'contract', file })
  }
  const paths = (contract.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>
  for (const [path, methods] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(methods ?? {})) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) continue
      const responses = (operation?.responses ?? {}) as Record<string, Record<string, unknown>>
      const ok = responses['200'] ?? responses['201'] ?? responses.default ?? {}
      const content = (ok?.content ?? {}) as Record<string, Record<string, unknown>>
      const json = content['application/json'] ?? Object.values(content)[0] ?? {}
      operations.push({
        method: method.toUpperCase(),
        path,
        operationId: String(operation?.operationId ?? ''),
        responseSchema: refName(json?.schema as Record<string, unknown> | undefined),
        source: 'contract',
      })
    }
  }
  return { entities, operations }
}

/** 极简 Prisma / SQL / TS / Java 实体扫描（只取能确定的字段）。 */
export function entitiesFromSource(text: string, file: string): RepoEntity[] {
  const out: RepoEntity[] = []
  const push = (name: string, block: string, kind: 'repo') => {
    const fields = block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('/*'))
      .map((line) => {
        const match =
          /^(?:private|public|protected)?\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*[?!]?\s*:\s*([^;=]+)/.exec(line)
          || /^(?:private|public|protected)\s+(?:final\s+)?[\w<>, ?[\]]+\s+([A-Za-z_$][\w$]*)\s*;/.exec(line)
          || /^([A-Za-z_$][\w$]*)\s+[\w<>, ?[\]]+\s*;/.exec(line)
        if (!match) return null
        const name = match[1]
        if (['if', 'for', 'while', 'return', 'class', 'interface', 'record', 'extends', 'implements'].includes(name)) return null
        return { name, type: String(match[2] ?? 'unknown').trim().slice(0, 60), required: true, source: kind }
      })
      .filter(Boolean) as RepoField[]
    if (fields.length) out.push({ name, fields, source: 'repo', file })
  }

  for (const match of text.matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\}/g)) {
    push(match[1], match[2], 'repo')
  }
  for (const match of text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(\w+)[`"\]]?\s*\(([\s\S]*?)\)\s*;/gi)) {
    push(match[1], match[2], 'repo')
  }
  for (const match of text.matchAll(/(?:export\s+)?(?:interface|type|class)\s+(\w+)(?:\s*<[^>]*>)?\s*(?:extends[^{]+)?\{([\s\S]*?)\n\}/g)) {
    if (match[2].length < 4000) push(match[1], match[2], 'repo')
  }
  for (const match of text.matchAll(/(?:public\s+)?(?:record|class)\s+(\w+)[^{]*\{([\s\S]*?)\n\}/g)) {
    if (match[2].length < 4000) push(match[1], match[2], 'repo')
  }
  return out
}

function detectFramework(deps: string[]): { framework: RepoScan['framework']; key: RepoScan['frameworkKey'] } {
  if (deps.includes('vue') || deps.includes('nuxt')) return { framework: 'vue', key: 'vue' }
  if (deps.includes('react') || deps.includes('next')) return { framework: 'react', key: 'react' }
  if (deps.includes('svelte') || deps.includes('@sveltejs/kit')) return { framework: 'svelte', key: 'svelte' }
  if (deps.includes('astro')) return { framework: 'html', key: 'html' }
  return { framework: 'unknown', key: 'unknown' }
}

function detectUiLibrary(deps: string[]): { id: string; name: string; pkg: string } {
  for (const item of UI_LIBRARY_BY_DEP) {
    if (deps.includes(item.dep)) return { id: item.id, name: item.name, pkg: item.dep }
  }
  return { id: '', name: '', pkg: '' }
}

function routeFromPageFile(file: string, root: string): string {
  const rel = relative(root, file).replace(/\\/g, '/')
  const base = rel.split('/').pop()?.replace(PAGE_FILE, '') || ''
  const clean = base.replace(/Page$|View$/i, '')
  const words = clean
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase()
  if (!words || /^(home|index|app)$/i.test(words)) return '/'
  return `/${words}`
}

/** 扫描一个真实工作区。任何一步失败都只降级为“没证据”，不抛错。 */
export function scanDesignRepo(
  workspacePath: string,
  options: { planMarkdown?: string; fileNames?: string[] } = {},
): RepoScan {
  const root = resolve(String(workspacePath || process.cwd()))
  const evidence: string[] = []
  let packageJson: Record<string, unknown> = {}
  let packageJsonPath = join(root, 'package.json')
  if (!existsSync(packageJsonPath)) {
    const found = walk(root, (file) => file.endsWith('package.json'), 8)[0]
    if (found) packageJsonPath = found
  }
  try {
    packageJson = JSON.parse(safeRead(packageJsonPath) || '{}') as Record<string, unknown>
  } catch {
    packageJson = {}
  }
  const dependencies = Object.keys((packageJson.dependencies ?? {}) as Record<string, unknown>)
  const devDependencies = Object.keys((packageJson.devDependencies ?? {}) as Record<string, unknown>)
  const allDeps = [...dependencies, ...devDependencies]
  const { framework, key } = detectFramework(allDeps)
  const language: RepoScan['language'] =
    allDeps.includes('typescript') || existsSync(join(root, 'tsconfig.json')) ? 'TypeScript' : 'JavaScript'
  const library = detectUiLibrary(allDeps)
  const packageName = String(packageJson.name ?? '') || root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''

  if (dependencies.length || devDependencies.length) {
    evidence.push(`package.json：${framework === 'unknown' ? '未识别框架' : framework} · ${allDeps.length} 个依赖`)
  }
  if (library.id) evidence.push(`已安装 UI 库：${library.name} (${library.pkg})`)

  const scannedFiles = walk(root, (file) => PAGE_FILE.test(file) || /\.(json|ya?ml|prisma|ts|tsx|js|java|sql)$/i.test(file))
  const pageFiles: RepoPageFile[] = scannedFiles
    .filter((file) => PAGE_FILE.test(file) && /(?:^|[\\/])(pages|views|routes|app)[\\/]/i.test(relative(root, file)))
    .slice(0, 60)
    .map((file) => ({
      file: relative(root, file).replace(/\\/g, '/'),
      name: file.split(/[\\/]/).pop()?.replace(PAGE_FILE, '') || '',
      route: routeFromPageFile(file, root),
    }))
  if (pageFiles.length) evidence.push(`已存在 ${pageFiles.length} 个页面文件，路由以真实文件为准`)

  // ★ 2026-12-06「组件抽屉改用项目真实组件」：扫 components/ui/widgets/shared 下的组件文件。
  const componentFiles = scannedFiles
    .filter(
      (file) =>
        /\.(?:tsx|jsx|vue|svelte)$/i.test(file) &&
        /(?:^|[\\/])(components|ui|widgets|shared)[\\/]/i.test(relative(root, file)),
    )
    .slice(0, 60)
    .map((file) => {
      const rel = relative(root, file).replace(/\\/g, '/')
      const name = rel.split('/').pop()?.replace(/\.(?:tsx|jsx|vue|svelte)$/i, '') || ''
      return { name, file: rel }
    })
  if (componentFiles.length) evidence.push(`已存在 ${componentFiles.length} 个可复用组件文件`)

  const entities: RepoEntity[] = []
  const apiOperations: RepoApiOperation[] = []
  const contractFiles: string[] = []

  if (options.planMarkdown) {
    const { contract } = extractMachineContract(options.planMarkdown)
    if (contract) {
      const fromPlan = entitiesFromOpenApi(contract, 'plan:openapi')
      entities.push(...fromPlan.entities)
      apiOperations.push(...fromPlan.operations)
      contractFiles.push('plan:openapi')
      evidence.push(`任务计划内含 OpenAPI：${fromPlan.operations.length} 个接口、${fromPlan.entities.length} 个实体`)
    }
  }

  const openApiCandidates = scannedFiles.filter((file) => {
    const name = file.split(/[\\/]/).pop()?.toLowerCase() || ''
    return /^(openapi|swagger|api-docs)(\.[\w-]+)?\.json$/.test(name) || /\.openapi\.json$/.test(name)
  })
  for (const file of openApiCandidates.slice(0, 4)) {
    try {
      const parsed = JSON.parse(safeRead(file)) as Record<string, unknown>
      if (!parsed?.paths || !(parsed.openapi || parsed.swagger)) continue
      const fromFile = entitiesFromOpenApi(parsed as unknown as MachineContract, relative(root, file).replace(/\\/g, '/'))
      entities.push(...fromFile.entities)
      apiOperations.push(...fromFile.operations)
      contractFiles.push(relative(root, file).replace(/\\/g, '/'))
    } catch {
      /* 不是合法 JSON 就跳过 */
    }
  }
  if (contractFiles.length) {
    evidence.push(`接口契约：${contractFiles.join('、')}（${apiOperations.length} 个接口）`)
  }

  const entityCandidates = scannedFiles.filter((file) => {
    const name = file.split(/[\\/]/).pop()?.toLowerCase() || ''
    return name.endsWith('.prisma') || /\.(entity|model|dto)\.ts$/.test(name) || name.endsWith('.sql')
  })
  for (const file of entityCandidates.slice(0, 10)) {
    const found = entitiesFromSource(safeRead(file), relative(root, file).replace(/\\/g, '/'))
    if (found.length) entities.push(...found)
  }
  const seenEntity = new Set<string>()
  const uniqueEntities = entities.filter((entity) => {
    const keyName = `${entity.name.toLowerCase()}`
    if (seenEntity.has(keyName)) return false
    seenEntity.add(keyName)
    return true
  })
  if (uniqueEntities.length) evidence.push(`实体字段：${uniqueEntities.slice(0, 8).map((entity) => entity.name).join('、')}`)

  return {
    workspacePath: root,
    projectName: packageName,
    framework,
    frameworkKey: key,
    language,
    packageName,
    packageJsonPath: existsSync(packageJsonPath) ? packageJsonPath : '',
    dependencies,
    devDependencies,
    uiLibraryId: library.id,
    uiLibraryName: library.name,
    uiLibraryPackage: library.pkg,
    contextLine: [
      framework === 'unknown' ? '通用前端' : framework === 'react' ? 'React' : framework === 'vue' ? 'Vue' : framework,
      language,
      library.name ? `UI: ${library.name}` : '',
    ].filter(Boolean).join(' · '),
    pageFiles,
    componentFiles,
    entities: uniqueEntities,
    apiOperations,
    contractFiles,
    evidence,
    scannedAt: new Date().toISOString(),
  }
}

/** 把页面字段与契约实体做名称匹配，返回能证明的字段；没有证据就返回空。 */
export function contractFieldsForPage(
  scan: RepoScan,
  input: { name?: string; route?: string; purpose?: string; keywords?: string[] },
): { entity: string; fields: RepoField[] } | null {
  if (!scan.entities.length) return null
  const route = String(input.route || '').toLowerCase()
  const text = `${input.name || ''} ${input.purpose || ''} ${(input.keywords || []).join(' ')}`.toLowerCase()
  let best: { entity: RepoEntity; score: number } | null = null
  for (const entity of scan.entities) {
    const name = entity.name.toLowerCase()
    let score = 0
    if (route && (route.includes(name) || (name.endsWith('s') && route.includes(name.slice(0, -1))))) score += 5
    if (text.includes(name)) score += 3
    if (name.endsWith('s') && text.includes(name.slice(0, -1))) score += 2
    if (route.includes('/products') && /product|item|goods/i.test(name)) score += 4
    if (route.includes('/orders') && /order/i.test(name)) score += 4
    if (route.includes('/cart') && /cart|basket/i.test(name)) score += 4
    if (route.includes('/login') && /user|account|auth|login/i.test(name)) score += 4
    if (score > (best?.score ?? 0)) best = { entity, score }
  }
  return best && best.score >= 3 ? { entity: best.entity.name, fields: best.entity.fields } : null
}
